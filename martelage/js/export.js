// Exports : tableur (CSV), GeoJSON, Shapefile (LV95, .zip) et fichier de martelage.

import { wgs84ToLV95 } from './swiss.js';

/* ------------------------------------------------------------------ */
/* Livrer un fichier : téléchargement ou partage (téléphone)           */
/* ------------------------------------------------------------------ */

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

export function canShareFiles() {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] }));
  } catch { return false; }
}

export async function share(blob, name, title) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  try {
    await navigator.share({ files: [file], title });
  } catch (e) {
    if (e.name !== 'AbortError') download(blob, name);
  }
}

/** Nom de fichier propre : « martelage_les-rousses_2026-12-01 » */
export function fileBase(m) {
  const slug = String(m.nom || 'martelage').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'martelage';
  return `martelage_${slug}_${m.date || new Date().toISOString().slice(0, 10)}`;
}

/* ------------------------------------------------------------------ */
/* Lignes communes                                                      */
/* ------------------------------------------------------------------ */

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
/** Heure locale « AAAA-MM-JJ HH:MM:SS » */
const localTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ');
};

/** Une ligne par arbre, avec coordonnées LV95. */
export function treeRows(m, ctx) {
  return [...m.arbres].sort((a, b) => a.n - b.n).map((t) => {
    const lv = t.lat != null ? wgs84ToLV95(t.lat, t.lng) : null;
    return {
      n: t.n,
      essence: ctx.essNom(t.ess),
      dhp: t.d,
      sylves: r2(ctx.sylves(t.d)),
      etat: ctx.etatNom(t.etat),
      remarque: t.rem || '',
      E: lv ? r1(lv.E) : null,
      N: lv ? r1(lv.N) : null,
      lat: t.lat ?? null,
      lng: t.lng ?? null,
      precision: t.acc != null ? Math.round(t.acc) : null,
      source: t.src === 'carte' ? 'carte' : t.lat != null ? 'GPS' : '',
      heure: localTime(t.t),
    };
  });
}

/* ------------------------------------------------------------------ */
/* CSV (Excel suisse : point-virgule, UTF-8 avec BOM)                   */
/* ------------------------------------------------------------------ */

export function csv(m, ctx) {
  const rows = treeRows(m, ctx);
  const cell = (v) => {
    if (v == null) return '';
    if (typeof v === 'number') return String(v).replace('.', ',');
    const s = String(v);
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['N°', 'Essence', 'DHP (cm)', 'Sylves', 'État', 'Remarque', 'E (LV95)', 'N (LV95)', 'Latitude', 'Longitude', 'Précision GPS (m)', 'Position', 'Heure'];
  const lines = [head.join(';')];
  for (const r of rows) {
    lines.push([r.n, r.essence, r.dhp, r.sylves, r.etat, r.remarque, r.E, r.N, r.lat, r.lng, r.precision, r.source, r.heure].map(cell).join(';'));
  }
  return new Blob([`﻿${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
}

/* ------------------------------------------------------------------ */
/* GeoJSON (WGS84, avec coordonnées LV95 dans les attributs)            */
/* ------------------------------------------------------------------ */

export function geojson(m, ctx) {
  const features = treeRows(m, ctx).filter((r) => r.lat != null).map((r) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
    properties: { n: r.n, essence: r.essence, dhp_cm: r.dhp, sylves: r.sylves, etat: r.etat, remarque: r.remarque, E_LV95: r.E, N_LV95: r.N, precision_m: r.precision, heure: r.heure },
  }));
  if (m.perimetre && m.perimetre.length > 2) {
    const ring = m.perimetre.map(([lat, lng]) => [lng, lat]);
    ring.push(ring[0]);
    features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { type: 'perimetre', nom: m.nom } });
  }
  return new Blob([JSON.stringify({ type: 'FeatureCollection', name: m.nom, features }, null, 1)], { type: 'application/geo+json' });
}

/* ------------------------------------------------------------------ */
/* Shapefile (points des arbres + périmètre), en CH1903+ / LV95         */
/* ------------------------------------------------------------------ */

const PRJ_LV95 = 'PROJCS["CH1903+_LV95",GEOGCS["GCS_CH1903+",DATUM["D_CH1903+",SPHEROID["Bessel_1841",6377397.155,299.1528128]],'
  + 'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Hotine_Oblique_Mercator_Azimuth_Center"],'
  + 'PARAMETER["False_Easting",2600000.0],PARAMETER["False_Northing",1200000.0],PARAMETER["Scale_Factor",1.0],'
  + 'PARAMETER["Azimuth",90.0],PARAMETER["Longitude_Of_Center",7.439583333333333],'
  + 'PARAMETER["Latitude_Of_Center",46.95240555555556],UNIT["Meter",1.0]]';

/** Écrit .shp et .shx pour une liste de géométries { type: 'point'|'polygon'|null, ... } */
function shpFiles(shapeType, geoms) {
  const contents = geoms.map((g) => {
    if (!g) {
      const b = new DataView(new ArrayBuffer(4));
      b.setInt32(0, 0, true);
      return b.buffer;
    }
    if (shapeType === 1) {
      const b = new DataView(new ArrayBuffer(20));
      b.setInt32(0, 1, true);
      b.setFloat64(4, g.x, true);
      b.setFloat64(12, g.y, true);
      return b.buffer;
    }
    // polygone : une seule partie (anneau fermé, sens horaire)
    const pts = g.ring;
    const b = new DataView(new ArrayBuffer(44 + 4 + pts.length * 16));
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    b.setInt32(0, 5, true);
    b.setFloat64(4, Math.min(...xs), true);
    b.setFloat64(12, Math.min(...ys), true);
    b.setFloat64(20, Math.max(...xs), true);
    b.setFloat64(28, Math.max(...ys), true);
    b.setInt32(36, 1, true);
    b.setInt32(40, pts.length, true);
    b.setInt32(44, 0, true);
    pts.forEach((p, i) => { b.setFloat64(48 + i * 16, p.x, true); b.setFloat64(56 + i * 16, p.y, true); });
    return b.buffer;
  });
  const all = geoms.filter(Boolean).flatMap((g) => (g.ring ? g.ring : [g]));
  const bbox = all.length
    ? [Math.min(...all.map((p) => p.x)), Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.x)), Math.max(...all.map((p) => p.y))]
    : [0, 0, 0, 0];
  const header = (lengthBytes) => {
    const h = new DataView(new ArrayBuffer(100));
    h.setInt32(0, 9994, false);
    h.setInt32(24, lengthBytes / 2, false);
    h.setInt32(28, 1000, true);
    h.setInt32(32, shapeType, true);
    bbox.forEach((v, i) => h.setFloat64(36 + i * 8, v, true));
    return h.buffer;
  };
  const shpLen = 100 + contents.reduce((s, c) => s + 8 + c.byteLength, 0);
  const shp = new Uint8Array(shpLen);
  const shx = new Uint8Array(100 + 8 * contents.length);
  shp.set(new Uint8Array(header(shpLen)), 0);
  shx.set(new Uint8Array(header(shx.length)), 0);
  let off = 100;
  contents.forEach((c, i) => {
    const rh = new DataView(new ArrayBuffer(8));
    rh.setInt32(0, i + 1, false);
    rh.setInt32(4, c.byteLength / 2, false);
    const xh = new DataView(new ArrayBuffer(8));
    xh.setInt32(0, off / 2, false);
    xh.setInt32(4, c.byteLength / 2, false);
    shx.set(new Uint8Array(xh.buffer), 100 + i * 8);
    shp.set(new Uint8Array(rh.buffer), off);
    shp.set(new Uint8Array(c), off + 8);
    off += 8 + c.byteLength;
  });
  return { shp, shx };
}

/** Table attributaire dBASE III (texte en ISO-8859-1). fields: [name, 'C'|'N', length, decimals] */
function dbf(fields, records) {
  const recLen = 1 + fields.reduce((s, f) => s + f[2], 0);
  const headLen = 32 + 32 * fields.length + 1;
  const out = new Uint8Array(headLen + recLen * records.length + 1);
  const v = new DataView(out.buffer);
  const now = new Date();
  out[0] = 0x03;
  out[1] = now.getFullYear() - 1900;
  out[2] = now.getMonth() + 1;
  out[3] = now.getDate();
  v.setUint32(4, records.length, true);
  v.setUint16(8, headLen, true);
  v.setUint16(10, recLen, true);
  const latin1 = (s, len) => {
    const b = new Uint8Array(len).fill(0x20);
    const str = String(s ?? '').replace(/[–—]/g, '-').replace(/[’‘]/g, "'").replace(/[“”«»]/g, '"');
    for (let i = 0; i < Math.min(len, str.length); i++) {
      const c = str.charCodeAt(i);
      b[i] = c < 256 ? c : 0x3f;
    }
    return b;
  };
  fields.forEach(([name, type, len, dec], i) => {
    const o = 32 + i * 32;
    for (let k = 0; k < Math.min(10, name.length); k++) out[o + k] = name.charCodeAt(k);
    out[o + 11] = type.charCodeAt(0);
    out[o + 16] = len;
    out[o + 17] = dec || 0;
  });
  out[headLen - 1] = 0x0d;
  records.forEach((rec, r) => {
    let o = headLen + r * recLen;
    out[o++] = 0x20;
    fields.forEach(([, type, len, dec], i) => {
      const val = rec[i];
      let b;
      if (type === 'N') {
        const s = val == null || val === '' || !Number.isFinite(Number(val)) ? '' : Number(val).toFixed(dec || 0);
        b = latin1(s.length > len ? s.slice(0, len) : s.padStart(len, ' '), len);
      } else {
        b = latin1(val, len);
      }
      out.set(b, o);
      o += len;
    });
  });
  out[out.length - 1] = 0x1a;
  return out;
}

export function shapefileZip(m, ctx) {
  const rows = treeRows(m, ctx);
  const base = fileBase(m);
  const files = [];
  const { shp, shx } = shpFiles(1, rows.map((r) => (r.E != null ? { x: r.E, y: r.N } : null)));
  const fields = [['NUM', 'N', 6, 0], ['ESSENCE', 'C', 20, 0], ['DHP_CM', 'N', 5, 0], ['SYLVES', 'N', 8, 2], ['ETAT', 'C', 16, 0],
    ['REMARQUE', 'C', 80, 0], ['E_LV95', 'N', 12, 1], ['N_LV95', 'N', 12, 1], ['PREC_M', 'N', 5, 0], ['POSITION', 'C', 6, 0], ['DATE', 'C', 10, 0], ['HEURE', 'C', 8, 0], ['MARTELAGE', 'C', 60, 0]];
  const recs = rows.map((r) => [r.n, r.essence, r.dhp, r.sylves, r.etat, r.remarque, r.E, r.N, r.precision, r.source, r.heure.slice(0, 10), r.heure.slice(11, 19), m.nom]);
  const tb = `${base}_arbres`;
  files.push([`${tb}.shp`, shp], [`${tb}.shx`, shx], [`${tb}.dbf`, dbf(fields, recs)], [`${tb}.prj`, PRJ_LV95], [`${tb}.cpg`, 'ISO-8859-1']);
  if (m.perimetre && m.perimetre.length > 2) {
    let ring = m.perimetre.map(([lat, lng]) => { const p = wgs84ToLV95(lat, lng); return { x: r1(p.E), y: r1(p.N) }; });
    let s = 0;
    for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; s += a.x * b.y - b.x * a.y; }
    if (s > 0) ring = ring.reverse(); // anneau extérieur dans le sens horaire
    ring.push(ring[0]);
    const pg = shpFiles(5, [{ ring }]);
    const pb = `${base}_perimetre`;
    files.push([`${pb}.shp`, pg.shp], [`${pb}.shx`, pg.shx],
      [`${pb}.dbf`, dbf([['NOM', 'C', 60, 0], ['SURF_M2', 'N', 12, 0], ['NB_TIGES', 'N', 6, 0], ['SYLVES', 'N', 10, 2]], [[m.nom, ctx.surface, rows.length, ctx.totalSylves]])],
      [`${pb}.prj`, PRJ_LV95], [`${pb}.cpg`, 'ISO-8859-1']);
  }
  return new Blob([zip(files)], { type: 'application/zip' });
}

/* ------------------------------------------------------------------ */
/* ZIP sans compression                                                 */
/* ------------------------------------------------------------------ */

let crcTable;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const nm = enc.encode(name);
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(10, time, true);
    lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nm.length, true);
    parts.push(new Uint8Array(lh.buffer), nm, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(12, time, true);
    ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nm.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nm);
    offset += 30 + nm.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const blobParts = [...parts, ...central, new Uint8Array(end.buffer)];
  const total = blobParts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of blobParts) { out.set(p, o); o += p.length; }
  return out;
}

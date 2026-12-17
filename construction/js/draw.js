// Affichage de la parcelle et des symboles sur une carte Leaflet
// (carte principale et carte de la fiche de secours).

import { SYMBOL_BY_KIND, symbolSvg, symbolArt, mapHeight, arrowHeadSvg, WEDGE_SVG, ZONE_COLORS } from './symbols.js';
import { formatLV95, parcelCenter } from './swiss.js';

export const PARCEL_STYLE = { color: '#f4b6b0', weight: 2.5, fillColor: '#ffffff', fillOpacity: 0.38 };
export const PARCEL_STYLE_OUTLINE = { color: '#ffffff', weight: 5, fill: false, opacity: 0.9, interactive: false };

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Cap (degrés, 0 = nord, sens horaire) de a vers b. */
export function bearing(a, b) {
  const p = L.CRS.EPSG3857.project(L.latLng(a));
  const q = L.CRS.EPSG3857.project(L.latLng(b));
  return ((Math.atan2(q.x - p.x, q.y - p.y) * 180) / Math.PI + 360) % 360;
}

export function lengthOf(pts) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += L.latLng(pts[i - 1]).distanceTo(pts[i]);
  return d;
}

/** Point situé à mi-longueur d'une ligne. */
function midPoint(pts) {
  const half = lengthOf(pts) / 2;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = L.latLng(pts[i - 1]);
    const b = L.latLng(pts[i]);
    const seg = a.distanceTo(b);
    if (acc + seg >= half) {
      const t = seg ? (half - acc) / seg : 0;
      return L.latLng(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t);
    }
    acc += seg;
  }
  return L.latLng(pts[0]);
}

/** Clé des extrémités d'une ligne : le dénivelé enregistré n'est valable que pour ces deux points. */
export const cleExtremites = (pts) => [pts[0], pts[pts.length - 1]].map((p) => p.map((v) => v.toFixed(6)).join(',')).join(';');

/** Dénivelé et pente d'un ouvrage en ligne (ex. « ↗ 3,2 m · pente 26 % · ≈ 19 marches ») ; '' si inconnu. */
export function denivTxt(s) {
  const z = s.dz;
  if (!z || !s.pts || z.cle !== cleExtremites(s.pts) || z.a == null || z.b == null) return '';
  const dz = z.b - z.a, l = lengthOf(s.pts);
  const v = (x) => String(Math.round(Math.abs(x) * 10) / 10).replace('.', ',');
  let t = `${dz >= 0 ? '↗' : '↘'} ${v(dz)} m · pente ${l ? Math.round((Math.abs(dz) / l) * 100) : 0} %`;
  if (s.kind === 'escalier' && Math.abs(dz) >= 0.3) t += ` · ≈ ${Math.round(Math.abs(dz) / 0.17)} marches de 17 cm`;
  return t;
}

/** Longueur lisible : 12,5 m (dixième sous 100 m), 245 m, 1.25 km. */
export const fmtLen = (m) => {
  if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
  if (m < 100) { const d = Math.round(m * 10) / 10; return `${String(d).replace('.', ',')} m`; }
  return `${Math.round(m)} m`;
};

function headMarker(at, angle, color, size, interactive) {
  return L.marker(at, {
    icon: L.divIcon({
      className: 'sym-head',
      html: `<div style="transform:rotate(${angle}deg)">${arrowHeadSvg(color, size)}</div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    }),
    interactive,
    keyboard: false,
  });
}

function labelMarker(at, html, cls, interactive, style = '') {
  return L.marker(at, {
    icon: L.divIcon({ className: `sym-tag ${cls}`, html: `<span style="${style}">${html}</span>`, iconSize: null }),
    interactive,
    keyboard: false,
  });
}

/** Icône d'un symbole ponctuel (avec texte ou coordonnées à côté). */
export function pointIcon(s, scale = 1) {
  const def = SYMBOL_BY_KIND[s.kind];
  if (s.kind === 'texte') {
    return L.divIcon({ className: 'sym sym-textbox', html: `<span>${esc(s.text || 'Texte')}</span>`, iconSize: null });
  }
  const h = Math.round(mapHeight(s.kind) * scale);
  const [vw, vh] = symbolArt(s.kind);
  const w = Math.round((h * vw) / vh);
  let label = '';
  if (def.coordLabel) label = `<span class="sym-label lbl-${s.kind}">${formatLV95(s.lat, s.lng).replace(', ', ' / ')}</span>`;
  else if (s.text) label = `<span class="sym-label">${esc(s.text)}</span>`;
  return L.divIcon({
    className: 'sym',
    html: `${symbolSvg(s.kind, h)}${label}`,
    iconSize: [w, h],
    iconAnchor: [w / 2, h / 2],
  });
}

function wedgeIcon(angle, scale = 1) {
  const size = Math.round(34 * scale);
  const ax = size / 2;
  const ay = (size * 37) / 40; // base du triangle = position de l'arbre
  return L.divIcon({
    className: 'sym sym-wedge',
    html: `<div style="transform-origin:${ax}px ${ay}px;transform:rotate(${angle}deg)"><svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 40 40">${WEDGE_SVG}</svg></div>`,
    iconSize: [size, size],
    iconAnchor: [ax, ay],
  });
}

/** Symbole orienté (piles) : tourné selon s.angle, texte à côté non tourné. */
function orientIcon(s, scale = 1) {
  const h = Math.round(mapHeight(s.kind) * scale);
  const [vw, vh] = symbolArt(s.kind);
  const w = Math.round((h * vw) / vh);
  const box = Math.max(w, h);
  const angle = (s.angle ?? 90) - 90; // dessin horizontal = orienté vers l'est
  const rad = (angle * Math.PI) / 180;
  const ext = Math.abs((w / 2) * Math.cos(rad)) + Math.abs((h / 2) * Math.sin(rad)); // demi-largeur après rotation
  const label = s.text ? `<span class="sym-label sym-label-free" style="left:${box / 2 + ext + 3}px">${esc(s.text)}</span>` : '';
  return L.divIcon({
    className: 'sym sym-orient',
    html: `<div style="position:absolute;left:${(box - w) / 2}px;top:${(box - h) / 2}px;width:${w}px;height:${h}px;transform:rotate(${angle}deg)">${symbolSvg(s.kind, h)}</div>${label}`,
    iconSize: [box, box],
    iconAnchor: [box / 2, box / 2],
  });
}

/**
 * Crée la couche Leaflet d'un symbole.
 * @param {object} s { kind, lat, lng, angle?, lat2?, lng2?, pts?, text? }
 * @param {object} opt { interactive, draggable, scale }
 */
/** Étiquettes des ouvrages en ligne : longueur et pente affichables ou non (réglage du chantier). */
let ETIQ = { long: true, pente: true };
export function setEtiquettes(e) { ETIQ = { long: e?.long !== false, pente: e?.pente !== false }; }

/** Coins d'un rectangle de L × l m centré en (lat, lng), grand côté orienté selon « angle » (cap en degrés). */
export function coinsRect(lat, lng, L_, l_, angle) {
  const a = (angle * Math.PI) / 180;
  const ux = Math.sin(a), uy = Math.cos(a); // grand côté (est, nord)
  const vx = Math.cos(a), vy = -Math.sin(a); // petit côté
  const deg = (Math.PI / 180) * 6371008.8, k = Math.cos((lat * Math.PI) / 180);
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => {
    const e = (i * L_ * ux + j * l_ * vx) / 2, n = (i * L_ * uy + j * l_ * vy) / 2;
    return [lat + n / deg, lng + e / (deg * k)];
  });
}
const fmtM = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
export const dimTxt = (d) => `${fmtM(d[0])} × ${fmtM(d[1])} m`;

/** Couvert à construire dessiné à sa vraie taille (plan : toiture en traitillé, faîte, poteaux d'angle). */
function couvertLayer(s, inter) {
  const g = L.featureGroup();
  const [L_, l_] = s.dim;
  const c = coinsRect(s.lat, s.lng, L_, l_, s.angle ?? 90);
  L.polygon(c, { color: '#6d4c41', weight: 2.5, dashArray: '6 4', fillColor: '#efe3d3', fillOpacity: 0.6, interactive: inter }).addTo(g);
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  L.polyline([mid(c[0], c[1]), mid(c[2], c[3])], { color: '#3e2723', weight: 1.5, interactive: false }).addTo(g);
  c.forEach((p) => L.circleMarker(p, { radius: 3, color: '#3e2723', weight: 1, fillColor: '#3e2723', fillOpacity: 1, interactive: false }).addTo(g));
  const parts = [s.text ? esc(s.text) : '', ETIQ.long ? `<b>${esc(dimTxt(s.dim))}</b>` : ''].filter(Boolean);
  if (parts.length) labelMarker([s.lat, s.lng], parts.join(' · '), 'tag-ouvrage', inter).addTo(g);
  return g;
}

export function symbolLayer(s, opt = {}) {
  const def = SYMBOL_BY_KIND[s.kind];
  if (!def) return null;
  const scale = (opt.scale || 1) * (s.size || 1); // s.size : taille choisie pour ce symbole (1 = normale)
  const inter = !!opt.interactive;

  if (def.mode === 'point') {
    return L.marker([s.lat, s.lng], {
      icon: pointIcon(s, scale),
      draggable: !!opt.draggable,
      interactive: inter,
      keyboard: false,
      zIndexOffset: def.coordLabel ? 1000 : 0,
    });
  }

  if (s.dim && def.mode === 'orient') return couvertLayer(s, inter);

  if (def.mode === 'orient') {
    return L.marker([s.lat, s.lng], { icon: orientIcon(s, scale), draggable: !!opt.draggable, interactive: inter, keyboard: false });
  }

  if (def.mode === 'wedge') {
    return L.marker([s.lat, s.lng], { icon: wedgeIcon(s.angle || 0, scale), draggable: !!opt.draggable, interactive: inter, keyboard: false });
  }

  const g = L.featureGroup();

  if (def.mode === 'arrow') {
    const a = [s.lat, s.lng];
    const b = [s.lat2, s.lng2];
    L.polyline([a, b], { color: '#111', weight: 2.5 * scale, interactive: inter }).addTo(g);
    headMarker(b, bearing(a, b), '#111', Math.round(16 * scale), inter).addTo(g);
    L.circleMarker(a, { radius: 9 * scale, color: '#111', weight: 2, fillColor: def.color, fillOpacity: 1, interactive: inter }).addTo(g);
    return g;
  }

  if (def.mode === 'zone') {
    const pts = s.pts || [];
    if (pts.length < 3) return null;
    const color = s.color || ZONE_COLORS[0];
    L.polygon(pts, { color, weight: 2.5 * scale, dashArray: '7 5', fillColor: color, fillOpacity: 0.18, interactive: inter }).addTo(g);
    if (s.text) {
      // position choisie à la main (s.labelPos), sinon au milieu de la zone
      const c = s.labelPos || parcelCenter(pts.map(([lat, lng]) => ({ lat, lng }))) || L.polygon(pts).getBounds().getCenter();
      const lab = labelMarker(c, esc(s.text), 'tag-zone', inter, `border-color:${color};color:${color}`);
      if (opt.onLabelMove && inter) {
        lab.options.draggable = true;
        lab.on('dragend', () => opt.onLabelMove(lab.getLatLng()));
      }
      lab.addTo(g);
    }
    return g;
  }

  // Lignes
  const pts = s.pts || [];
  if (pts.length < 2) return null;
  if (def.outline) L.polyline(pts, { color: def.outline, weight: (def.weight + 3) * scale, interactive: inter, lineCap: 'round', lineJoin: 'round' }).addTo(g);
  L.polyline(pts, { color: def.color, weight: def.weight * scale, interactive: inter, lineCap: 'round', lineJoin: 'round', dashArray: def.dash }).addTo(g);
  // Motif (poteaux de barrière, marches d'escalier)
  if (def.overlay) L.polyline(pts, { color: def.overlay.color, weight: def.overlay.weight * scale, dashArray: def.overlay.dash, lineCap: 'butt', interactive: inter }).addTo(g);
  const n = pts.length;
  if (def.midArrows) {
    // petites flèches au milieu des tronçons, pour lire le sens du trajet
    for (let i = 1; i < n; i++) {
      const a = L.latLng(pts[i - 1]);
      const b = L.latLng(pts[i]);
      headMarker(L.latLng((a.lat + b.lat) / 2, (a.lng + b.lng) / 2), bearing(a, b), def.color, Math.round(16 * scale), inter).addTo(g);
    }
  }
  const hs = Math.round((def.kind === 'distance' ? 16 : 20) * scale);
  if (def.arrowEnd) headMarker(pts[n - 1], bearing(pts[n - 2], pts[n - 1]), def.color, hs, inter).addTo(g);
  if (def.arrowStart) headMarker(pts[0], bearing(pts[1], pts[0]), def.color, hs, inter).addTo(g);
  if (def.lineLabel) {
    labelMarker(midPoint(pts), `<svg width="14" height="14" viewBox="0 0 14 14"><path d="M8 1L3 8h3.5L5 13l6-8H7.5z" fill="#ffd600" stroke="#111" stroke-width=".8"/></svg>${esc(def.lineLabel)}`, 'tag-elec', inter).addTo(g);
  }
  if (def.measure) labelMarker(midPoint(pts), esc(fmtLen(lengthOf(pts))), 'tag-dist', inter).addTo(g);
  else if (def.ouvrage) {
    // Ouvrage en ligne : description, longueur et pente selon les réglages (ex. « Barrière bois · 24 m · ↗ 2 m »)
    const dzt = denivTxt(s);
    const parts = [s.text ? esc(s.text) : '', ETIQ.long ? `<b>${esc(fmtLen(lengthOf(pts)))}</b>` : '', ETIQ.pente && dzt ? esc(dzt.split(' · ')[0]) : ''].filter(Boolean);
    if (parts.length) labelMarker(midPoint(pts), parts.join(' · '), 'tag-ouvrage', inter).addTo(g);
  } else if (s.text) labelMarker(midPoint(pts), esc(s.text), 'tag-ouvrage', inter).addTo(g);
  return g;
}

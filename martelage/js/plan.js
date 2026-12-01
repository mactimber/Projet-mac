// Plan du martelage dessiné sur une image (pour le procès-verbal imprimé) :
// fond swisstopo + arbres (couleur de l'essence, taille selon le diamètre) + périmètre.

const BASE_URL = {
  gris: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg',
  carte: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg',
  photo: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
};
const MAX_Z = { gris: 18, carte: 18, photo: 19 };

function loadImg(url) {
  return new Promise((resolve) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = url;
  });
}

/**
 * @param m martelage, @param o { base, w, h (px), numeros, radius(d) px à l'écran, couleur(ess) }
 * @returns {Promise<{url, w, h}>}
 */
export async function dessinerPlan(m, o) {
  const crs = L.CRS.EPSG3857;
  const pts = m.arbres.filter((t) => t.lat != null).map((t) => L.latLng(t.lat, t.lng));
  const per = (m.perimetre || []).map(([a, b]) => L.latLng(a, b));
  let bounds = L.latLngBounds([...pts, ...per]);
  if (!bounds.isValid()) return null;
  // au moins ~120 m de côté, + marge
  const c = bounds.getCenter();
  const minDeg = 60 / 111320;
  bounds = bounds.extend([c.lat - minDeg, c.lng - minDeg / Math.cos((c.lat * Math.PI) / 180)])
    .extend([c.lat + minDeg, c.lng + minDeg / Math.cos((c.lat * Math.PI) / 180)]).pad(0.12);

  const W = o.w, H = o.h;
  const size0 = crs.latLngToPoint(bounds.getSouthEast(), 0).subtract(crs.latLngToPoint(bounds.getNorthWest(), 0));
  let z = Math.floor(Math.log2(Math.min(W / size0.x, H / size0.y)));
  z = Math.max(8, Math.min(z, MAX_Z[o.base] || 18));
  const nw = crs.latLngToPoint(bounds.getNorthWest(), z);
  const se = crs.latLngToPoint(bounds.getSouthEast(), z);
  const s = Math.min(W / (se.x - nw.x), H / (se.y - nw.y));
  const ctr = nw.add(se).divideBy(2);
  const origin = L.point(ctr.x - W / 2 / s, ctr.y - H / 2 / s); // pixel monde (zoom z) du coin haut-gauche
  const toPx = (ll) => crs.latLngToPoint(ll, z).subtract(origin).multiplyBy(s);

  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);

  // Tuiles de fond
  const t0x = Math.floor(origin.x / 256), t0y = Math.floor(origin.y / 256);
  const t1x = Math.floor((origin.x + W / s) / 256), t1y = Math.floor((origin.y + H / s) / 256);
  const jobs = [];
  for (let x = t0x; x <= t1x; x++) for (let y = t0y; y <= t1y; y++) {
    const url = (BASE_URL[o.base] || BASE_URL.gris).replace('{z}', z).replace('{x}', x).replace('{y}', y);
    jobs.push(loadImg(url).then((im) => im && g.drawImage(im, (x * 256 - origin.x) * s, (y * 256 - origin.y) * s, 256 * s + 0.5, 256 * s + 0.5)));
  }
  await Promise.all(jobs);
  if (o.base === 'photo') { g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(0, 0, W, H); }

  const k = W / 900; // épaisseurs proportionnelles à la taille de l'image

  // Périmètre
  if (per.length > 2) {
    g.beginPath();
    per.forEach((ll, i) => { const p = toPx(ll); if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); });
    g.closePath();
    g.lineWidth = 3 * k;
    g.strokeStyle = '#d32f2f';
    g.setLineDash([10 * k, 6 * k]);
    g.stroke();
    g.setLineDash([]);
  }

  // Arbres (les gros d'abord pour que les petits restent visibles)
  const trees = m.arbres.filter((t) => t.lat != null).sort((a, b) => b.d - a.d);
  for (const t of trees) {
    const p = toPx(L.latLng(t.lat, t.lng));
    const r = o.radius(t.d) * k * 1.1;
    g.beginPath();
    g.arc(p.x, p.y, r, 0, Math.PI * 2);
    g.fillStyle = o.couleur(t.ess);
    g.globalAlpha = 0.85;
    g.fill();
    g.globalAlpha = 1;
    g.lineWidth = 1.6 * k;
    g.strokeStyle = t.etat ? '#000' : '#fff';
    g.stroke();
  }
  if (o.numeros) {
    g.font = `600 ${Math.round(11 * k)}px system-ui, sans-serif`;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const t of trees) {
      const p = toPx(L.latLng(t.lat, t.lng));
      const r = o.radius(t.d) * k * 1.1;
      g.lineWidth = 3 * k;
      g.strokeStyle = 'rgba(255,255,255,.95)';
      g.strokeText(String(t.n), p.x + r + 2 * k, p.y);
      g.fillStyle = '#111';
      g.fillText(String(t.n), p.x + r + 2 * k, p.y);
    }
  }

  // Échelle
  const mpp = (40075016.686 * Math.cos((c.lat * Math.PI) / 180)) / (256 * 2 ** z) / s; // mètres par pixel de l'image
  const nice = [10, 20, 25, 50, 100, 200, 250, 500, 1000];
  const len = nice.find((n) => n / mpp > W * 0.16) || 1000;
  const bw = len / mpp;
  const x0 = 18 * k, y0 = H - 22 * k;
  g.fillStyle = 'rgba(255,255,255,.85)';
  g.fillRect(x0 - 8 * k, y0 - 24 * k, bw + 16 * k, 36 * k);
  g.fillStyle = '#000';
  g.fillRect(x0, y0, bw / 2, 5 * k);
  g.strokeStyle = '#000';
  g.lineWidth = 1.2 * k;
  g.strokeRect(x0, y0, bw, 5 * k);
  g.font = `${Math.round(12 * k)}px system-ui, sans-serif`;
  g.textBaseline = 'alphabetic';
  g.fillText('0', x0, y0 - 5 * k);
  g.fillText(`${len} m`, x0 + bw - g.measureText(`${len} m`).width, y0 - 5 * k);

  // Nord
  const nx = W - 30 * k, ny = 22 * k;
  g.fillStyle = 'rgba(255,255,255,.85)';
  g.beginPath(); g.arc(nx, ny + 14 * k, 18 * k, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#000';
  g.beginPath();
  g.moveTo(nx, ny); g.lineTo(nx + 8 * k, ny + 24 * k); g.lineTo(nx, ny + 18 * k); g.lineTo(nx - 8 * k, ny + 24 * k); g.closePath();
  g.fill();
  g.font = `700 ${Math.round(11 * k)}px system-ui, sans-serif`;
  g.fillText('N', nx - 4 * k, ny + 38 * k);

  // Source
  g.font = `${Math.round(10 * k)}px system-ui, sans-serif`;
  const src = '© swisstopo';
  g.fillStyle = 'rgba(255,255,255,.85)';
  g.fillRect(W - g.measureText(src).width - 10 * k, H - 16 * k, g.measureText(src).width + 10 * k, 16 * k);
  g.fillStyle = '#333';
  g.fillText(src, W - g.measureText(src).width - 5 * k, H - 4 * k);

  let url;
  try { url = cv.toDataURL('image/jpeg', 0.9); } catch { url = ''; }
  return { url, w: W, h: H };
}

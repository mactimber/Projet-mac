// Martelage — Triage forestier du Vallon.
// Relevé rapide des arbres martelés : essence + diamètre, position GPS, total en sylves,
// carte, procès-verbal imprimable et exports (Shapefile LV95, CSV, GeoJSON).
// Toutes les données restent sur l'appareil.

import { db, uid } from './db.js';
import { wgs84ToLV95, formatLV95, ringArea, formatArea } from './swiss.js';
import { csv, geojson, shapefileZip, download, share, canShareFiles, fileBase } from './export.js';
import { dessinerPlan } from './plan.js';

/* ------------------------------------------------------------------ */
/* Réglages par défaut                                                 */
/* ------------------------------------------------------------------ */

const ESSENCES_DEFAUT = [
  { id: 'epicea', nom: 'Épicéa', court: 'EP', couleur: '#2e7d32', actif: true, principal: true },
  { id: 'meleze', nom: 'Mélèze', court: 'ME', couleur: '#ef6c00', actif: true, principal: true },
  { id: 'arolle', nom: 'Arolle', court: 'AR', couleur: '#6a1b9a', actif: true, principal: true },
  { id: 'pin', nom: 'Pin', court: 'PI', couleur: '#c62828', actif: true },
  { id: 'sapin', nom: 'Sapin', court: 'SA', couleur: '#00838f', actif: true },
  { id: 'feuillus', nom: 'Feuillus', court: 'FE', couleur: '#9e9d24', actif: true },
  { id: 'autre', nom: 'Autre', court: 'AU', couleur: '#616161', actif: false },
];

const ETATS = { '': 'Sain', sec: 'Sec', bostryche: 'Bostryche', chablis: 'Chablis / cassé', danger: 'Dangereux' };

const TYPES_COUPE = ['Coupe d’éclaircie', 'Coupe de régénération', 'Coupe sanitaire (bostryche)', 'Chablis', 'Coupe de protection', 'Soins / divers'];

/** Tarif indicatif (sylves par tige) — à remplacer par le barème du triage. */
function tarifIndicatif(dmin, pas, dmax) {
  const out = [];
  for (let d = dmin; d <= dmax; d += pas) out.push([d, Math.round(0.00045 * d ** 2.2 * 100) / 100]);
  return out;
}

const DEFAUT = () => ({
  version: 1,
  triage: 'Triage forestier du Vallon',
  essences: ESSENCES_DEFAUT.map((e) => ({ ...e })),
  dmin: 16,
  pas: 4,
  dmax: 100,
  roueMin: 8,
  roueMax: 150,
  tarif: tarifIndicatif(16, 4, 100),
  tarifNom: 'Tarif indicatif (à remplacer par le barème du triage)',
  facteur: 0.9, // 1 sylve ≈ 0,9 m³
  marteleurs: '',
});

/* ------------------------------------------------------------------ */
/* État                                                                */
/* ------------------------------------------------------------------ */

const S = {
  set: null,
  list: [], // tous les martelages (sans recharger les arbres à chaque fois)
  m: null, // martelage ouvert
  ess: null, // essence sélectionnée (reste choisie)
  etat: '', // état pour le prochain arbre seulement
  view: 'marteler',
  pos: (() => { try { return localStorage.getItem('mt-pos') || 'gps'; } catch { return 'gps'; } })(),
  base: (() => { try { return localStorage.getItem('mt-base') || 'carte'; } catch { return 'carte'; } })(),
  cadastre: (() => { try { return localStorage.getItem('mt-cadastre') === 'oui'; } catch { return false; } })(),
  follow: true,
  undo: [], // id des derniers arbres ajoutés
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.').replace(/\s/g, '')); return Number.isFinite(n) ? n : 0; };
const f1 = (n) => (Math.round(n * 10) / 10).toLocaleString('fr-CH', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const f2 = (n) => (Math.round(n * 100) / 100).toLocaleString('fr-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const fmtDate = (s) => (s ? new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-CH', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* */ } };

const essOf = (id) => S.set.essences.find((e) => e.id === id) || { id, nom: id || '?', court: '?', couleur: '#777' };
const essNom = (id) => essOf(id).nom;
const couleur = (id) => essOf(id).couleur;
const etatNom = (k) => (k ? ETATS[k] || k : '');
const facteur = () => num(S.m?.facteur) || S.set.facteur || 0.9;

/** Sylves d'une tige selon le tarif (interpolation linéaire entre les classes). */
function sylves(d) {
  const t = S.set.tarif.filter((r) => r[0] > 0).sort((a, b) => a[0] - b[0]);
  if (!t.length || !d) return 0;
  if (d <= t[0][0]) return t[0][1] * (t.length > 1 ? Math.max(0, d / t[0][0]) ** 2 : 1);
  for (let i = 1; i < t.length; i++) {
    if (d <= t[i][0]) {
      const [d0, v0] = t[i - 1], [d1, v1] = t[i];
      return v0 + ((v1 - v0) * (d - d0)) / (d1 - d0);
    }
  }
  const n = t.length;
  if (n < 2) return t[0][1];
  const [d0, v0] = t[n - 2], [d1, v1] = t[n - 1];
  return Math.max(v1, v1 + ((v1 - v0) * (d - d1)) / (d1 - d0));
}

/** Rayon du rond (px à l'écran) selon le diamètre. */
const rayon = (d) => 3.5 + Math.max(0, d - 10) * 0.2;


function toast(msg, { action, onAction, ms = 2600, top = false } = {}) {
  const t = $('#toast');
  $('#toast-txt').textContent = msg;
  const b = $('#toast-btn');
  b.hidden = !action;
  b.textContent = action || '';
  b.onclick = () => { t.classList.remove('on'); onAction && onAction(); };
  t.classList.toggle('top', top || S.view === 'marteler'); // ne jamais cacher les boutons de saisie
  t.classList.add('on');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('on'), ms);
}

/* ------------------------------------------------------------------ */
/* Enregistrement                                                      */
/* ------------------------------------------------------------------ */

function newMartelage(base = {}) {
  return {
    id: uid(),
    nom: base.nom || `Martelage du ${new Date().toLocaleDateString('fr-CH')}`,
    commune: base.commune || '',
    lieu: base.lieu || '',
    parcelle: base.parcelle || '',
    proprietaire: base.proprietaire || '',
    type: base.type || TYPES_COUPE[0],
    date: today(),
    marteleurs: base.marteleurs ?? S.set.marteleurs ?? '',
    facteur: base.facteur || S.set.facteur,
    remarques: '',
    perimetre: null,
    arbres: [],
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
  };
}

let saveTimer;
async function saveM(now = false) {
  if (!S.m) return;
  S.m.updated = new Date().toISOString();
  clearTimeout(saveTimer);
  const doSave = async () => {
    await db.put('martelages', S.m);
    const i = S.list.findIndex((x) => x.id === S.m.id);
    if (i >= 0) S.list[i] = S.m; else S.list.push(S.m);
  };
  if (now) return doSave();
  // l'arbre est déjà en mémoire ; on écrit tout de suite quand même (rapide), sans bloquer la saisie
  saveTimer = setTimeout(() => doSave().catch((e) => alert(`Enregistrement impossible : ${e.message}`)), 0);
}

async function saveSet() { await db.put('kv', { key: 'settings', value: S.set }); }

async function openM(m) {
  S.m = m;
  S.undo = [];
  lsSet('mt-current', m.id);
  $('#m-nom').textContent = m.nom;
  drawTrees();
  drawPerimetre();
  updateStats();
  if (m.arbres.some((t) => t.lat != null) || m.perimetre) fitAll();
}

/* ------------------------------------------------------------------ */
/* Carte                                                               */
/* ------------------------------------------------------------------ */

const SWISS = L.latLngBounds([45.6, 5.7], [47.95, 10.7]);
const wmts = (id) => `https://wmts.geo.admin.ch/1.0.0/${id}/default/current/3857/{z}/{x}/{y}.jpeg`;
const ATTR = '© <a href="https://www.swisstopo.admin.ch" target="_blank" rel="noopener">swisstopo</a>';
const BASES = {
  carte: { label: 'Carte', url: wmts('ch.swisstopo.pixelkarte-farbe'), max: 18 },
  photo: { label: 'Photo aérienne', url: wmts('ch.swisstopo.swissimage'), max: 20 },
  gris: { label: 'Carte grise', url: wmts('ch.swisstopo.pixelkarte-grau'), max: 18 },
};

const map = L.map('map', {
  center: [46.27, 7.53], zoom: 13, minZoom: 8, maxZoom: 21, maxBounds: SWISS.pad(0.3), zoomControl: false,
  preferCanvas: true, tap: true,
});
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
map.attributionControl.setPrefix(false);
map.pm.setLang('fr');
const renderer = L.canvas({ padding: 0.5, tolerance: 8 });
let baseLayer, cadastreLayer;

function applyBase() {
  if (baseLayer) map.removeLayer(baseLayer);
  const b = BASES[S.base] || BASES.carte;
  baseLayer = L.tileLayer(b.url, { maxNativeZoom: b.max, maxZoom: 21, attribution: ATTR, crossOrigin: 'anonymous', bounds: SWISS.pad(0.2) }).addTo(map);
  baseLayer.bringToBack();
  if (S.cadastre && !cadastreLayer) {
    cadastreLayer = L.tileLayer.wms('https://wms.geo.admin.ch/', {
      layers: 'ch.kantone.cadastralwebmap-farbe', format: 'image/png', transparent: true, version: '1.3.0', tileSize: 512,
      maxZoom: 21, opacity: 0.8, crossOrigin: 'anonymous', bounds: SWISS.pad(0.1), attribution: '© geo.admin.ch',
    }).addTo(map);
  } else if (!S.cadastre && cadastreLayer) {
    map.removeLayer(cadastreLayer);
    cadastreLayer = null;
  }
}
applyBase();

const treeLayer = L.featureGroup().addTo(map);
const markers = new Map();
let lastRing = null;
let perLayer = null;

function treeMarker(t) {
  const mk = L.circleMarker([t.lat, t.lng], {
    renderer, radius: rayon(t.d), color: t.etat ? '#000' : '#fff', weight: t.etat ? 2.2 : 1.5,
    fillColor: couleur(t.ess), fillOpacity: 0.88, interactive: false,
  });
  return mk;
}

function drawTrees() {
  treeLayer.clearLayers();
  markers.clear();
  if (!S.m) return;
  // gros arbres dessous, petits dessus
  for (const t of [...S.m.arbres].sort((a, b) => b.d - a.d)) {
    if (t.lat == null) continue;
    const mk = treeMarker(t).addTo(treeLayer);
    markers.set(t.id, mk);
  }
  markLast();
  updateLabels();
  if (S.sel) selectTree(S.sel);
}

function addMarker(t) {
  if (t.lat == null) return;
  const mk = treeMarker(t).addTo(treeLayer);
  markers.set(t.id, mk);
  markLast();
  updateLabels();
}

function markLast() {
  if (lastRing) { map.removeLayer(lastRing); lastRing = null; }
  const t = S.m && [...S.m.arbres].sort((a, b) => b.n - a.n)[0];
  if (t && t.lat != null) {
    lastRing = L.circleMarker([t.lat, t.lng], { renderer, radius: rayon(t.d) + 5, color: '#ffeb3b', weight: 3, fill: false, interactive: false }).addTo(map);
  }
}

// Numéros des arbres quand on est très près
let labelLayer = L.layerGroup().addTo(map);
function updateLabels() {
  labelLayer.clearLayers();
  if (!S.m || map.getZoom() < 19) return;
  const b = map.getBounds();
  let n = 0;
  for (const t of S.m.arbres) {
    if (t.lat == null || !b.contains([t.lat, t.lng])) continue;
    if (++n > 300) break;
    L.tooltip({ permanent: true, direction: 'right', offset: [rayon(t.d), 0], className: 'tree-label', interactive: false })
      .setLatLng([t.lat, t.lng]).setContent(String(t.n)).addTo(labelLayer);
  }
}
map.on('zoomend moveend', updateLabels);

function drawPerimetre() {
  if (perLayer) { map.removeLayer(perLayer); perLayer = null; }
  if (S.m?.perimetre?.length > 2) {
    perLayer = L.polygon(S.m.perimetre, { color: '#d32f2f', weight: 3, dashArray: '8 6', fill: true, fillOpacity: 0.04, interactive: false }).addTo(map);
  }
}

function fitAll() {
  const pts = S.m.arbres.filter((t) => t.lat != null).map((t) => [t.lat, t.lng]);
  if (S.m.perimetre) pts.push(...S.m.perimetre);
  if (!pts.length) return;
  S.follow = false;
  $('#btn-locate').classList.remove('on');
  map.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 19 });
}

/* ------------------------------------------------------------------ */
/* GPS                                                                 */
/* ------------------------------------------------------------------ */

const fixes = []; // dernières positions { lat, lng, acc, t }
let gpsMarker, gpsCircle, watchId, gpsErr = '';

function startGps() {
  if (!('geolocation' in navigator)) { gpsErr = 'GPS indisponible'; updateGpsChip(); return; }
  if (watchId != null) return;
  watchId = navigator.geolocation.watchPosition(onFix, (e) => {
    gpsErr = e.code === 1 ? 'GPS refusé' : 'Pas de signal GPS';
    updateGpsChip();
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}

let firstFix = true;
function onFix(p) {
  gpsErr = '';
  const f = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy || 99, t: Date.now() };
  fixes.push(f);
  while (fixes.length > 30 || (fixes.length && f.t - fixes[0].t > 20000)) fixes.shift();
  const ll = [f.lat, f.lng];
  if (!gpsMarker) {
    gpsCircle = L.circle(ll, { radius: f.acc, color: '#1976d2', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
    gpsMarker = L.circleMarker(ll, { radius: 7, color: '#fff', weight: 3, fillColor: '#1976d2', fillOpacity: 1, interactive: false }).addTo(map);
  } else {
    gpsMarker.setLatLng(ll);
    gpsCircle.setLatLng(ll).setRadius(f.acc);
  }
  if (firstFix && !(S.m?.arbres.some((t) => t.lat != null))) map.setView(ll, 18);
  else if (S.follow && S.view === 'marteler' && !drawing) map.panTo(ll, { animate: true });
  firstFix = false;
  updateGpsChip();
}

/** Position retenue pour l'arbre : moyenne pondérée des positions des 8 dernières secondes. */
function gpsPosition() {
  const now = Date.now();
  const last = fixes[fixes.length - 1];
  if (!last || now - last.t > 30000) return null;
  const recent = fixes.filter((f) => now - f.t < 8000 && L.latLng(f.lat, f.lng).distanceTo([last.lat, last.lng]) < Math.max(8, 2 * last.acc));
  const use = recent.length ? recent : [last];
  let sw = 0, la = 0, ln = 0;
  for (const f of use) { const w = 1 / Math.max(1, f.acc) ** 2; sw += w; la += f.lat * w; ln += f.lng * w; }
  const acc = Math.min(...use.map((f) => f.acc));
  return { lat: la / sw, lng: ln / sw, acc };
}

function updateGpsChip() {
  const c = $('#gps-chip');
  const last = fixes[fixes.length - 1];
  if (S.pos === 'carte') { c.className = 'gps-chip'; c.textContent = '✛ Position = centre de la carte'; return; }
  if (gpsErr && !last) { c.className = 'gps-chip off'; c.textContent = gpsErr; return; }
  if (!last) { c.className = 'gps-chip'; c.textContent = 'Recherche GPS…'; return; }
  const a = Math.round(last.acc);
  const old = Date.now() - last.t > 30000;
  c.className = `gps-chip ${old ? 'off' : a <= 6 ? 'ok' : a <= 15 ? 'moyen' : 'mauvais'}`;
  c.textContent = old ? 'GPS perdu' : `GPS ±${a} m`;
}
setInterval(updateGpsChip, 5000);

$('#btn-locate').addEventListener('click', () => {
  S.follow = true;
  $('#btn-locate').classList.add('on');
  const p = fixes[fixes.length - 1];
  if (p) map.setView([p.lat, p.lng], Math.max(map.getZoom(), 18));
  else toast('Recherche de la position GPS…');
  startGps();
});
$('#btn-locate').classList.add('on');
map.on('dragstart', () => { S.follow = false; $('#btn-locate').classList.remove('on'); });
$('#btn-fit').addEventListener('click', () => (S.m.arbres.length || S.m.perimetre ? fitAll() : toast('Aucun arbre pour l’instant.')));

/* Garder l'écran allumé pendant le martelage */
let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { /* */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.view === 'marteler') keepAwake(); });

/* ------------------------------------------------------------------ */
/* Saisie rapide                                                       */
/* ------------------------------------------------------------------ */

function renderSaisie() {
  const act = S.set.essences.filter((e) => e.actif);
  if (!act.some((e) => e.id === S.ess)) S.ess = act[0]?.id || null;
  $('#ess-row').innerHTML = act.map((e) => `<button type="button" class="ess${e.principal ? '' : ' minor'}${e.id === S.ess ? ' on' : ''}" data-ess="${e.id}" style="--c:${esc(e.couleur)}">${esc(e.nom)}<small data-cnt="${e.id}"></small></button>`).join('');
  const decs = [];
  for (let d = Math.max(20, Math.ceil(rMin() / 10) * 10); d <= Math.min(rMax(), 100); d += 10) decs.push(d);
  $('#dec-row').innerHTML = decs.map((d) => `<button type="button" class="dec" data-dec="${d}">${d}</button>`).join('');
  renderRoue();
  $$('[data-pos]').forEach((b) => b.classList.toggle('on', b.dataset.pos === S.pos));
  $('#crosshair').hidden = S.pos !== 'carte';
  updateStats();
}

$('#ess-row').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ess]');
  if (!b) return;
  S.ess = b.dataset.ess;
  $$('.ess').forEach((x) => x.classList.toggle('on', x === b));
});
// Dizaines : saut direct du rouleau (ex. 40), puis ajustement au cm avec le pouce
$('#dec-row').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dec]');
  if (b) setRoue(Number(b.dataset.dec), false);
});
/* Rouleau des diamètres (au cm près), à faire tourner avec le pouce ------- */

const ITEM_W = 40; // largeur d'un chiffre sur le rouleau (px)
const roue = $('#roue');
const rMin = () => S.set.roueMin || 8;
const rMax = () => S.set.roueMax || 150;
S.d = (() => { try { return Number(localStorage.getItem('mt-d')) || 30; } catch { return 30; } })();

function renderRoue() {
  let h = '';
  for (let d = rMin(); d <= rMax(); d++) h += `<span class="r-it${d % 10 === 0 ? ' dix' : d % 5 === 0 ? ' cinq' : ''}" data-v="${d}">${d}</span>`;
  $('#roue-track').innerHTML = h;
  S.d = Math.min(rMax(), Math.max(rMin(), S.d));
  showD.done = false;
  requestAnimationFrame(() => setRoue(S.d, false));
}

// Pendant un réglage par bouton (dizaine, −/+, clavier), le rouleau est « verrouillé » sur la valeur
// choisie : une fin de défilement ou l'aimantation ne doit pas la changer.
let roueLock = null;
function setRoue(d, smooth = true) {
  d = Math.min(rMax(), Math.max(rMin(), d));
  const left = (d - rMin()) * ITEM_W;
  clearTimeout(roueLock?.timer);
  roueLock = { d, timer: setTimeout(() => { if (Math.abs(roue.scrollLeft - left) > 1) roue.scrollLeft = left; roueLock = null; }, smooth ? 350 : 120) };
  roue.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
  showD(d);
}
// dès que le pouce touche le rouleau, il reprend la main
['pointerdown', 'touchstart'].forEach((ev) => roue.addEventListener(ev, () => { clearTimeout(roueLock?.timer); roueLock = null; }, { passive: true }));

function showD(d) {
  if (d === S.d && showD.done) return;
  showD.done = true;
  S.d = d;
  lsSet('mt-d', String(d));
  $('#d-val').textContent = d;
  $('#d-sv').textContent = `${f2(sylves(d))} sv`;
  $$('.r-it.on', roue).forEach((x) => x.classList.remove('on'));
  $$('.dec').forEach((x) => x.classList.toggle('on', Math.floor(d / 10) * 10 === Number(x.dataset.dec)));
  $(`.r-it[data-v="${d}"]`, roue)?.classList.add('on');
}

let roueRaf = 0, lastTick = 0;
roue.addEventListener('scroll', () => {
  cancelAnimationFrame(roueRaf);
  roueRaf = requestAnimationFrame(() => {
    if (roueLock) return;
    const d = Math.min(rMax(), Math.max(rMin(), rMin() + Math.round(roue.scrollLeft / ITEM_W)));
    if (d !== S.d) {
      showD(d);
      const now = Date.now();
      if (now - lastTick > 60) { try { navigator.vibrate && navigator.vibrate(4); } catch { /* */ } lastTick = now; }
    }
  });
}, { passive: true });
// toucher un chiffre : centrer dessus
roue.addEventListener('click', (e) => {
  const it = e.target.closest('[data-v]');
  if (it) setRoue(Number(it.dataset.v));
});
// molette (ordinateur)
roue.addEventListener('wheel', (e) => {
  e.preventDefault();
  setRoue(S.d + (e.deltaY + e.deltaX > 0 ? 1 : -1));
}, { passive: false });
$$('[data-step]').forEach((b) => b.addEventListener('click', () => setRoue(S.d + Number(b.dataset.step))));
$('#d-val').addEventListener('click', () => askDiametre());
$('#btn-marquer').addEventListener('click', () => {
  const b = $('#btn-marquer');
  b.classList.add('flash');
  setTimeout(() => b.classList.remove('flash'), 200);
  addTree(S.d);
});
$$('[data-pos]').forEach((b) => b.addEventListener('click', () => {
  S.pos = b.dataset.pos;
  lsSet('mt-pos', S.pos);
  renderSaisie();
  updateGpsChip();
  if (S.pos === 'carte') { S.follow = false; $('#btn-locate').classList.remove('on'); toast('Placez la croix rouge sur l’arbre, puis « Marquer ».', { ms: 4000 }); }
}));
$('#btn-fold').addEventListener('click', () => {
  $('#saisie').classList.toggle('folded');
  setTimeout(() => { map.invalidateSize(); placeCrosshair(); }, 50);
});
$('#btn-undo').addEventListener('click', () => undoLast());

function placeCrosshair() {
  const r = $('#map').getBoundingClientRect();
  const v = $('#v-marteler').getBoundingClientRect();
  $('#crosshair').style.setProperty('--cross-y', `${r.top - v.top + r.height / 2}px`);
}
new ResizeObserver(() => { map.invalidateSize(); placeCrosshair(); }).observe($('#map'));

function askDiametre() {
  const dlg = $('#dlg');
  let v = '';
  dlg.innerHTML = `<div class="dlg-form pave">
    <header><h2>Diamètre au clavier</h2><button type="button" class="icon-close" id="p-x" aria-label="Fermer">×</button></header>
    <div class="dialog-body">
      <div class="p-aff"><span id="p-v">–</span> cm <small id="p-ess"></small></div>
      <div class="p-grid">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-k="${n}">${n}</button>`).join('')}
        <button type="button" data-k="del" aria-label="Effacer">⌫</button><button type="button" data-k="0">0</button><button type="button" data-k="ok" class="primary" id="p-ok">✓</button></div>
    </div>
  </div>`;
  dlg.showModal();
  const aff = () => {
    $('#p-v').textContent = v || '–';
    $('#p-ess').textContent = v ? `${essNom(S.ess)} · ${f2(sylves(Number(v)))} sv` : essNom(S.ess);
    $('#p-ok').disabled = !Number(v);
  };
  aff();
  $('#p-x').onclick = () => dlg.close();
  $('.p-grid', dlg).addEventListener('click', (e) => {
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (!k) return;
    if (k === 'del') v = v.slice(0, -1);
    else if (k === 'ok') {
      const d = Number(v);
      if (!d) return;
      dlg.close();
      if (d >= rMin() && d <= rMax()) setRoue(d, false);
      addTree(d);
      return;
    } else if (v.length < 3) v = (v + k).replace(/^0+/, '');
    aff();
  });
}

function addTree(d) {
  if (!S.m) return;
  if (!S.ess) return toast('Choisissez d’abord l’essence.');
  let pos = null, src = '';
  if (S.pos === 'carte') {
    const c = map.getCenter();
    pos = { lat: c.lat, lng: c.lng, acc: null };
    src = 'carte';
  } else {
    pos = gpsPosition();
    src = 'gps';
  }
  const n = S.m.arbres.reduce((mx, t) => Math.max(mx, t.n), 0) + 1;
  const t = {
    id: uid(), n, ess: S.ess, d, etat: '', rem: '',
    lat: pos ? pos.lat : null, lng: pos ? pos.lng : null, acc: pos ? pos.acc : null, src: pos ? src : '',
    t: new Date().toISOString(),
  };
  S.m.arbres.push(t);
  S.undo.push(t.id);
  if (S.undo.length > 50) S.undo.shift();
  saveM();
  addMarker(t);
  updateStats();
  try { navigator.vibrate && navigator.vibrate(35); } catch { /* */ }
  const sy = sylves(d);
  let msg = `N° ${n} · ${essNom(t.ess)} ${d} cm · ${f2(sy)} sv`;
  if (!pos) msg += ' · ⚠ sans position GPS';
  else if (pos.acc > 20) msg += ` · GPS ±${Math.round(pos.acc)} m`;
  toast(msg, { action: 'Annuler', onAction: () => undoLast(t.id), ms: 3000 });
}

function undoLast(id) {
  if (!S.m) return;
  const tid = id || S.undo.pop();
  if (id) S.undo = S.undo.filter((x) => x !== id);
  const t = S.m.arbres.find((x) => x.id === tid);
  if (!t) return;
  removeTree(t);
  toast(`N° ${t.n} supprimé (${essNom(t.ess)} ${t.d} cm)`);
}

function removeTree(t) {
  if (S.sel === t.id) selectTree(null);
  S.m.arbres = S.m.arbres.filter((x) => x.id !== t.id);
  const mk = markers.get(t.id);
  if (mk) { treeLayer.removeLayer(mk); markers.delete(t.id); }
  saveM();
  markLast();
  updateLabels();
  updateStats();
}

/* ------------------------------------------------------------------ */
/* Totaux                                                              */
/* ------------------------------------------------------------------ */

function totaux(m = S.m) {
  const parEss = new Map();
  let n = 0, sv = 0, sansPos = 0;
  for (const t of m.arbres) {
    const s = sylves(t.d);
    n++; sv += s;
    if (t.lat == null) sansPos++;
    const e = parEss.get(t.ess) || { n: 0, sv: 0, sd: 0 };
    e.n++; e.sv += s; e.sd += t.d;
    parEss.set(t.ess, e);
  }
  const surface = m.perimetre?.length > 2 ? ringArea(m.perimetre.map(([lat, lng]) => ({ lat, lng }))) : 0;
  return { n, sv, m3: sv * (num(m.facteur) || S.set.facteur), parEss, sansPos, surface };
}

function updateStats() {
  if (!S.m) return;
  const T = totaux();
  $('#top-count').innerHTML = `<b>${T.n}</b> tiges<br>${f1(T.sv)} sv`;
  const last = [...S.m.arbres].sort((a, b) => b.n - a.n)[0];
  $('#s-stats').innerHTML = `<b>${T.n}</b> tiges · <b>${f1(T.sv)}</b> sylves`
    + `<span class="s-last">${last ? `Dernier : N° ${last.n} ${esc(essNom(last.ess))} ${last.d} cm${last.etat ? ` (${esc(etatNom(last.etat))})` : ''}` : 'Essence → tournez le rouleau → Marquer'}</span>`;
  $('#btn-undo').disabled = !S.undo.length;
  for (const e of S.set.essences) {
    const el = $(`[data-cnt="${e.id}"]`);
    if (el) el.textContent = T.parEss.get(e.id)?.n || '';
  }
}

/** Tableau par classe de diamètre × essence */
function tableauClasses(m, { pas } = {}) {
  const p = pas || S.set.pas;
  const classes = new Map();
  const essIds = [...new Set(m.arbres.map((t) => t.ess))].sort((a, b) => S.set.essences.findIndex((e) => e.id === a) - S.set.essences.findIndex((e) => e.id === b));
  for (const t of m.arbres) {
    const c = Math.floor((t.d - S.set.dmin) / p) * p + S.set.dmin;
    const row = classes.get(c) || { c, n: 0, sv: 0, ess: {} };
    row.n++; row.sv += sylves(t.d);
    row.ess[t.ess] = (row.ess[t.ess] || 0) + 1;
    classes.set(c, row);
  }
  return { rows: [...classes.values()].sort((a, b) => a.c - b.c), essIds, p };
}

/* ------------------------------------------------------------------ */
/* Modifier un arbre                                                   */
/* ------------------------------------------------------------------ */

let moving = null;
function editTree(id) {
  const t = S.m.arbres.find((x) => x.id === id);
  if (!t) return;
  const lv = t.lat != null ? formatLV95(t.lat, t.lng) : '';
  const dlg = $('#dlg');
  dlg.innerHTML = `<form method="dialog" class="dlg-form">
    <header><h2>Arbre N° ${t.n}</h2><button value="x" class="icon-close" aria-label="Fermer">×</button></header>
    <div class="dialog-body">
      <label>Essence<select name="ess">${S.set.essences.filter((e) => e.actif || e.id === t.ess).map((e) => `<option value="${e.id}"${e.id === t.ess ? ' selected' : ''}>${esc(e.nom)}</option>`).join('')}</select></label>
      <label>Diamètre (cm)<input name="d" type="number" inputmode="numeric" value="${t.d}" min="1" max="300"></label>
      <label>Remarque<input name="rem" value="${esc(t.rem || '')}" placeholder="ex. arbre à ne pas abattre vers la route"></label>
      <p class="hint">${f2(sylves(t.d))} sylve(s) · ${new Date(t.t).toLocaleString('fr-CH', { dateStyle: 'short', timeStyle: 'short' })}<br>
      ${lv ? `LV95 ${lv}${t.acc ? ` · GPS ±${Math.round(t.acc)} m` : t.src === 'carte' ? ' · placé sur la carte' : ''}` : '⚠ Pas de position'}</p>
      <button type="button" id="t-move" class="big">📍 ${t.lat != null ? 'Déplacer' : 'Placer'} sur la carte</button>
    </div>
    <footer><button type="button" class="danger" id="t-del">Supprimer</button><span class="spacer"></span><button class="primary" value="ok">OK</button></footer>
  </form>`;
  dlg.showModal();
  const form = $('form', dlg);
  const apply = () => {
    const f = Object.fromEntries(new FormData(form));
    t.ess = f.ess; t.d = Math.round(num(f.d)) || t.d; t.rem = f.rem.trim();
  };
  form.addEventListener('submit', (e) => {
    if (e.submitter?.value !== 'ok') return;
    apply();
    saveM();
    drawTrees();
    updateStats();
    if (S.sel === t.id) selectTree(t.id);
    if (S.view === 'resume') renderResume();
  });
  $('#t-del').onclick = () => {
    dlg.close();
    deleteTree(t);
  };
  $('#t-move').onclick = () => {
    apply();
    dlg.close();
    showView('marteler');
    moving = t;
    S.follow = false;
    $('#btn-locate').classList.remove('on');
    if (t.lat != null) map.setView([t.lat, t.lng], Math.max(map.getZoom(), 19));
    toast(`Touchez la carte à l’endroit de l’arbre N° ${t.n}`, { ms: 6000, action: 'Annuler', onAction: () => { moving = null; } });
  };
}

map.on('click', (e) => {
  if (drawing) return;
  if (moving) {
    const t = moving;
    moving = null;
    t.lat = e.latlng.lat; t.lng = e.latlng.lng; t.acc = null; t.src = 'carte';
    saveM();
    drawTrees();
    selectTree(t.id);
    toast(`N° ${t.n} déplacé`);
    return;
  }
  // arbre le plus proche du doigt (jusqu'à ~30 px autour)
  const p = map.latLngToContainerPoint(e.latlng);
  let best = null;
  for (const t of S.m.arbres) {
    if (t.lat == null) continue;
    const q = map.latLngToContainerPoint([t.lat, t.lng]);
    const dist = q.distanceTo(p) - rayon(t.d);
    if (dist < 30 && (!best || dist < best.dist)) best = { t, dist };
  }
  selectTree(best ? best.t.id : null);
});

/* Arbre sélectionné : barre avec Supprimer / Modifier */
let selRing = null;
function selectTree(id) {
  if (selRing) { map.removeLayer(selRing); selRing = null; }
  const t = id && S.m.arbres.find((x) => x.id === id);
  const bar = $('#sel-bar');
  if (!t) { bar.hidden = true; S.sel = null; return; }
  S.sel = t.id;
  if (t.lat != null) {
    selRing = L.circleMarker([t.lat, t.lng], { renderer, radius: rayon(t.d) + 7, color: '#1976d2', weight: 4, fill: false, interactive: false }).addTo(map);
  }
  bar.innerHTML = `<span class="dot" style="background:${esc(couleur(t.ess))}"></span>
    <span class="sel-txt"><b>N° ${t.n}</b> · ${esc(essNom(t.ess))} <b>${t.d} cm</b> · ${f2(sylves(t.d))} sv</span>
    <button type="button" class="small danger" id="sel-del">🗑 Supprimer</button>
    <button type="button" class="small" id="sel-edit" aria-label="Modifier">✏️</button>
    <button type="button" class="small" id="sel-x" aria-label="Fermer">×</button>`;
  bar.hidden = false;
  $('#sel-del').onclick = () => deleteTree(t);
  $('#sel-edit').onclick = () => editTree(t.id);
  $('#sel-x').onclick = () => selectTree(null);
}

/** Supprimer sans question, avec possibilité d'annuler */
function deleteTree(t) {
  selectTree(null);
  removeTree(t);
  if (S.view === 'resume') renderResume();
  toast(`N° ${t.n} supprimé (${essNom(t.ess)} ${t.d} cm)`, { action: 'Annuler', ms: 5000, onAction: () => {
    S.m.arbres.push(t);
    saveM();
    drawTrees();
    updateStats();
    if (S.view === 'resume') renderResume();
    toast(`N° ${t.n} remis`);
  } });
}

/* ------------------------------------------------------------------ */
/* Périmètre                                                           */
/* ------------------------------------------------------------------ */

let drawing = false;
function startPerimetre() {
  showView('marteler');
  drawing = true;
  S.follow = false;
  $('#btn-locate').classList.remove('on');
  $('#draw-bar').hidden = false;
  map.pm.enableDraw('Polygon', { snappable: false, templineStyle: { color: '#d32f2f' }, hintlineStyle: { color: '#d32f2f', dashArray: '5 5' }, pathOptions: { color: '#d32f2f' } });
}
function stopDraw() {
  drawing = false;
  $('#draw-bar').hidden = true;
  map.pm.disableDraw();
}
$('#draw-cancel').addEventListener('click', stopDraw);
map.on('pm:create', (e) => {
  const ring = e.layer.getLatLngs()[0].map((ll) => [ll.lat, ll.lng]);
  map.removeLayer(e.layer);
  stopDraw();
  S.m.perimetre = ring;
  saveM();
  drawPerimetre();
  toast(`Périmètre enregistré : ${formatArea(ringArea(ring.map(([lat, lng]) => ({ lat, lng }))))}`);
});

/* ------------------------------------------------------------------ */
/* Fond de carte / hors-ligne                                          */
/* ------------------------------------------------------------------ */

$('#btn-layers').addEventListener('click', () => {
  const dlg = $('#dlg');
  dlg.innerHTML = `<form method="dialog" class="dlg-form">
    <header><h2>Carte</h2><button value="x" class="icon-close" aria-label="Fermer">×</button></header>
    <div class="dialog-body">
      <div class="chips">${Object.entries(BASES).map(([k, b]) => `<button type="button" class="chip${S.base === k ? ' on' : ''}" data-base="${k}">${b.label}</button>`).join('')}</div>
      <label class="check" style="margin-top:12px"><input type="checkbox" id="c-cad"${S.cadastre ? ' checked' : ''}> Parcelles du cadastre</label>
      <h3>Périmètre du martelage</h3>
      <div class="row"><button type="button" id="b-per">✏️ ${S.m.perimetre ? 'Redessiner' : 'Dessiner'} le périmètre</button>${S.m.perimetre ? '<button type="button" class="danger" id="b-per-del">Effacer</button>' : ''}</div>
      <h3>Sans réseau en forêt ?</h3>
      <p class="hint">Avant de partir (avec du réseau), centrez la carte sur le secteur puis :</p>
      <button type="button" id="b-offline" class="big">⬇ Enregistrer cette zone de carte</button>
      <progress id="off-prog" hidden style="width:100%"></progress>
      <p id="off-status" class="hint"></p>
      <p class="hint">Le GPS du téléphone fonctionne sans réseau ; seules les images de carte en ont besoin.</p>
    </div>
    <footer><span class="spacer"></span><button class="primary" value="ok">OK</button></footer>
  </form>`;
  dlg.showModal();
  $$('[data-base]', dlg).forEach((b) => b.addEventListener('click', () => {
    S.base = b.dataset.base;
    lsSet('mt-base', S.base);
    $$('[data-base]', dlg).forEach((x) => x.classList.toggle('on', x === b));
    applyBase();
  }));
  $('#c-cad').addEventListener('change', (e) => { S.cadastre = e.target.checked; lsSet('mt-cadastre', S.cadastre ? 'oui' : 'non'); applyBase(); });
  $('#b-per').onclick = () => { dlg.close(); startPerimetre(); };
  if ($('#b-per-del')) $('#b-per-del').onclick = () => { S.m.perimetre = null; saveM(); drawPerimetre(); dlg.close(); };
  $('#b-offline').onclick = saveOffline;
});

async function saveOffline() {
  if (!('caches' in window)) return alert('Non pris en charge par ce navigateur.');
  if (map.getZoom() < 14) return alert('Zoomez d’abord sur le secteur du martelage.');
  const layers = [baseLayer, cadastreLayer].filter(Boolean);
  const urls = new Set();
  const b = map.getBounds().pad(0.3);
  for (const layer of layers) {
    const ts = layer.getTileSize().x;
    const maxN = layer.options.maxNativeZoom ?? 20;
    for (let z = map.getZoom(); z <= Math.min(map.getZoom() + 3, 19); z++) {
      const tz = Math.min(z, maxN);
      const nw = map.project(b.getNorthWest(), tz).divideBy(ts).floor();
      const se = map.project(b.getSouthEast(), tz).divideBy(ts).floor();
      for (let x = nw.x; x <= se.x; x++) for (let y = nw.y; y <= se.y; y++) {
        const c = L.point(x, y);
        c.z = tz;
        const saved = layer._tileZoom;
        layer._tileZoom = tz;
        urls.add(layer.getTileUrl(c));
        layer._tileZoom = saved;
      }
    }
  }
  const list = [...urls];
  if (list.length > 5000) return alert('Zone trop grande : zoomez davantage.');
  navigator.storage?.persist?.();
  const cache = await caches.open('mt-tiles-v1');
  const prog = $('#off-prog');
  prog.hidden = false; prog.max = list.length; prog.value = 0;
  let i = 0, ok = 0;
  const worker = async () => {
    while (i < list.length) {
      const u = list[i++];
      try {
        if (!(await cache.match(u))) {
          const r = await fetch(u, { mode: 'cors' });
          if (r.ok) await cache.put(u, r);
        }
        ok++;
      } catch { /* */ }
      prog.value++;
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  prog.hidden = true;
  $('#off-status').textContent = `✔ Zone enregistrée (${ok} images de carte).`;
}

/* ------------------------------------------------------------------ */
/* Vues                                                                */
/* ------------------------------------------------------------------ */

function showView(v) {
  S.view = v;
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $('#v-marteler').hidden = v !== 'marteler';
  $('#v-page').hidden = v === 'marteler';
  if (v === 'marteler') {
    setTimeout(() => { map.invalidateSize(); placeCrosshair(); }, 30);
    keepAwake();
    startGps();
  } else {
    if (drawing) stopDraw();
    ({ resume: renderResume, documents: renderDocuments, plus: renderPlus })[v]();
    $('#v-page').scrollTop = 0;
  }
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

/* Résumé -------------------------------------------------------------- */

function renderResume() {
  const m = S.m;
  const T = totaux();
  const essRows = [...T.parEss.entries()].sort((a, b) => b[1].sv - a[1].sv);
  const { rows, essIds } = tableauClasses(m);
  const arbres = [...m.arbres].sort((a, b) => b.n - a.n);
  $('#v-page').innerHTML = `
  <div class="card">
    <h2>${esc(m.nom)} <small>${esc(fmtDate(m.date))}</small></h2>
    <div class="kpis">
      <div class="kpi"><b>${T.n}</b><span>tiges</span></div>
      <div class="kpi"><b>${f1(T.sv)}</b><span>sylves</span></div>
      <div class="kpi"><b>${f1(T.m3)}</b><span>m³ estimés<br>(1 sv = ${f2(facteur())} m³)</span></div>
    </div>
    <p class="hint">${T.n ? `Moyenne ${f2(T.sv / T.n)} sv / tige` : ''}${T.surface ? ` · Périmètre ${esc(formatArea(T.surface))} · ${f1(T.sv / (T.surface / 10000))} sv/ha` : ''}</p>
    ${T.sansPos ? `<div class="alert">⚠ ${T.sansPos} arbre(s) sans position GPS : ils sont comptés mais pas sur la carte. Touchez-les dans la liste pour les placer.</div>` : ''}
  </div>
  <div class="card">
    <h2>Par essence</h2>
    ${essRows.length ? `<table class="t"><thead><tr><th>Essence</th><th class="n">Tiges</th><th class="n">Sylves</th><th class="n">%</th><th class="n">Ø moy.</th></tr></thead><tbody>
    ${essRows.map(([id, e]) => `<tr><td><span class="dot" style="background:${esc(couleur(id))}"></span>${esc(essNom(id))}<div class="bar"><i style="width:${(100 * e.sv) / T.sv}%;background:${esc(couleur(id))}"></i></div></td>
      <td class="n">${e.n}</td><td class="n">${f1(e.sv)}</td><td class="n">${Math.round((100 * e.sv) / T.sv)}</td><td class="n">${Math.round(e.sd / e.n)} cm</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td><td class="n">${T.n}</td><td class="n">${f1(T.sv)}</td><td class="n">100</td><td class="n">${T.n ? Math.round(m.arbres.reduce((s, t) => s + t.d, 0) / T.n) : ''} cm</td></tr></tfoot></table>` : '<p class="hint">Aucun arbre martelé pour l’instant.</p>'}
  </div>
  ${rows.length ? `<div class="card">
    <h2>Par classe de diamètre <small>(tiges)</small></h2>
    <div class="scroll-x"><table class="t"><thead><tr><th>Ø cm</th>${essIds.map((id) => `<th class="n"><span class="dot" style="background:${esc(couleur(id))}"></span>${esc(essOf(id).court)}</th>`).join('')}<th class="n">Tiges</th><th class="n">Sylves</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${r.c}${S.set.pas > 1 ? `–${r.c + S.set.pas - 1}` : ''}</td>${essIds.map((id) => `<td class="n${r.ess[id] ? '' : ' z'}">${r.ess[id] || '·'}</td>`).join('')}<td class="n"><b>${r.n}</b></td><td class="n">${f1(r.sv)}</td></tr>`).join('')}
    </tbody></table></div>
  </div>` : ''}
  ${T.n ? `<div class="card">
    <h2>Tous les arbres <small>(touchez pour modifier)</small></h2>
    <ul class="tree-list">${arbres.map((t) => `<li data-id="${t.id}"><span class="num">${t.n}</span><span class="dot" style="background:${esc(couleur(t.ess))}"></span>
      <span class="main">${esc(essNom(t.ess))} <b>${t.d} cm</b>${t.etat ? ` · ${esc(etatNom(t.etat))}` : ''}${t.rem ? `<br><small>${esc(t.rem)}</small>` : ''}${t.lat == null ? '<br><small>⚠ sans position</small>' : ''}</span>
      <span class="sy">${f2(sylves(t.d))}</span></li>`).join('')}</ul>
  </div>` : ''}`;
  $$('.tree-list li').forEach((li) => li.addEventListener('click', () => editTree(li.dataset.id)));
}

/* Documents ----------------------------------------------------------- */

function exportCtx() {
  const T = totaux();
  return { essNom, etatNom, sylves, surface: Math.round(T.surface), totalSylves: Math.round(T.sv * 100) / 100 };
}

function renderDocuments() {
  const m = S.m;
  const share_ = canShareFiles();
  const o = (() => { try { return JSON.parse(localStorage.getItem('mt-pv') || '{}'); } catch { return {}; } })();
  const opt = (k, def) => (o[k] ?? def);
  const fileBtns = (id) => `<div class="row"><button type="button" class="small" data-dl="${id}">⬇ Télécharger</button>${share_ ? `<button type="button" class="small" data-sh="${id}">↗ Envoyer</button>` : ''}</div>`;
  $('#v-page').innerHTML = `
  <div class="card">
    <h2>Documents de fin de martelage</h2>
    <p class="hint">${m.arbres.length} tiges · ${f1(totaux().sv)} sylves · ${esc(m.nom)}</p>
    <div class="doc"><div class="doc-ico">📄</div><div class="doc-main">
      <b>Procès-verbal de martelage (PDF)</b>
      <p>Le document à signer et à transmettre : en-tête (commune, lieu-dit, parcelle, type de coupe, marteleurs), totaux en sylves et m³,
      plan des arbres sur la carte swisstopo, tableau par classe de diamètre et par essence, visas. En annexe : la liste numérotée des arbres avec coordonnées.</p>
      <div class="opts">
        <label class="check"><input type="checkbox" id="o-plan"${opt('plan', true) ? ' checked' : ''}> Plan des arbres</label>
        <label class="check"><input type="checkbox" id="o-num"${opt('num', true) ? ' checked' : ''}> Numéros sur le plan</label>
        <label class="check"><input type="checkbox" id="o-classes"${opt('classes', true) ? ' checked' : ''}> Tableau par classe de diamètre</label>
        <label class="check"><input type="checkbox" id="o-liste"${opt('liste', true) ? ' checked' : ''}> Liste des arbres (annexe)</label>
        <label>Fond du plan<select id="o-base">${[['gris', 'Carte grise (meilleure lisibilité des couleurs)'], ['carte', 'Carte couleur'], ['photo', 'Photo aérienne']].map(([k, t]) => `<option value="${k}"${opt('base', 'gris') === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      </div>
      <button type="button" class="primary big" id="b-pv">Voir le procès-verbal / Imprimer en PDF</button>
    </div></div>
    <div class="doc"><div class="doc-ico">🗺</div><div class="doc-main">
      <b>Shapefile (.zip) — LV95</b>
      <p>Pour le SIG (QGIS, ArcGIS, géoportail du canton) : un point par arbre avec essence, DHP, sylves, état, coordonnées E/N
      ${m.perimetre ? '+ le polygone du périmètre' : ''}. Système CH1903+ / LV95 (EPSG:2056).</p>
      ${fileBtns('shp')}
    </div></div>
    <div class="doc"><div class="doc-ico">📊</div><div class="doc-main">
      <b>Liste Excel (.csv)</b>
      <p>Une ligne par arbre, pour la facturation, le cubage ou un fichier de suivi du triage.</p>
      ${fileBtns('csv')}
    </div></div>
    <div class="doc"><div class="doc-ico">🌐</div><div class="doc-main">
      <b>GeoJSON</b>
      <p>Même contenu que le Shapefile en un seul fichier (WGS84), lisible par QGIS, geo.admin.ch (« Importer ») ou Google My Maps.</p>
      ${fileBtns('geojson')}
    </div></div>
    <div class="doc"><div class="doc-ico">🤝</div><div class="doc-main">
      <b>Fichier de martelage (.json)</b>
      <p>Pour <b>fusionner</b> le travail de deux téléphones (chacun marque une partie, puis « Plus → Importer / fusionner » chez l’un des deux) ou garder une copie.</p>
      ${fileBtns('json')}
    </div></div>
  </div>`;
  const saveOpts = () => lsSet('mt-pv', JSON.stringify({ plan: $('#o-plan').checked, num: $('#o-num').checked, classes: $('#o-classes').checked, liste: $('#o-liste').checked, base: $('#o-base').value }));
  $$('.opts input, .opts select').forEach((el) => el.addEventListener('change', saveOpts));
  $('#b-pv').onclick = () => { saveOpts(); openPV({ plan: $('#o-plan').checked, num: $('#o-num').checked, classes: $('#o-classes').checked, liste: $('#o-liste').checked, base: $('#o-base').value }); };
  const make = (id) => {
    const b = fileBase(m);
    if (id === 'shp') return [shapefileZip(m, exportCtx()), `${b}_shapefile.zip`];
    if (id === 'csv') return [csv(m, exportCtx()), `${b}.csv`];
    if (id === 'geojson') return [geojson(m, exportCtx()), `${b}.geojson`];
    return [new Blob([JSON.stringify({ format: 'martelage-vallon', version: 1, martelage: m, tarif: S.set.tarif, essences: S.set.essences })], { type: 'application/json' }), `${b}.json`];
  };
  $$('[data-dl]').forEach((b) => b.addEventListener('click', () => {
    if (!m.arbres.length && b.dataset.dl !== 'json') return toast('Aucun arbre à exporter.');
    const [blob, name] = make(b.dataset.dl);
    download(blob, name);
  }));
  $$('[data-sh]').forEach((b) => b.addEventListener('click', () => {
    if (!m.arbres.length && b.dataset.sh !== 'json') return toast('Aucun arbre à exporter.');
    const [blob, name] = make(b.dataset.sh);
    share(blob, name, m.nom);
  }));
}

/* Procès-verbal ------------------------------------------------------- */

async function openPV(o) {
  const m = S.m;
  const T = totaux();
  const pv = $('#pv');
  pv.hidden = false;
  pv.innerHTML = '<div class="pv-bar"><button type="button" id="pv-close">← Retour</button><b>Procès-verbal</b></div><p style="color:#fff;text-align:center;padding:40px">Préparation du plan…</p>';
  $('#pv-close').onclick = closePV;
  const ptsAvec = m.arbres.filter((t) => t.lat != null);
  const plan = o.plan && (ptsAvec.length || m.perimetre) ? await dessinerPlan(m, { base: o.base, w: 1500, h: 1150, numeros: o.num, radius: rayon, couleur }) : null;
  const centre = (() => {
    const pts = ptsAvec.length ? ptsAvec : (m.perimetre || []).map(([lat, lng]) => ({ lat, lng }));
    if (!pts.length) return '';
    const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng = pts.reduce((s, p) => s + p.lng, 0) / pts.length;
    return formatLV95(lat, lng);
  })();
  const head = `<header class="pv-h"><img src="img/logo-triage.jpg" alt=""><div><b>${esc(S.set.triage)}</b><br>Procès-verbal de martelage</div><div style="text-align:right">${esc(fmtDate(m.date))}</div></header>`;
  const essRows = [...T.parEss.entries()].sort((a, b) => S.set.essences.findIndex((e) => e.id === a[0]) - S.set.essences.findIndex((e) => e.id === b[0]));
  const usedEss = essRows.map(([id]) => id);
  const sizes = [20, 40, 60, 80];
  const legend = `<div class="pv-leg">${usedEss.map((id) => `<span><i style="background:${esc(couleur(id))};width:10px;height:10px"></i>${esc(essNom(id))}</span>`).join('')}
    <span style="margin-left:auto">Ø :</span>${sizes.map((d) => `<span><i style="background:#888;width:${(rayon(d) * 2 * 0.62).toFixed(1)}px;height:${(rayon(d) * 2 * 0.62).toFixed(1)}px"></i>${d} cm</span>`).join('')}
    ${m.arbres.some((t) => t.etat) ? '<span><i style="background:#888;width:10px;height:10px;border-color:#000;outline-color:#000"></i>sec / bostryche / chablis</span>' : ''}
    ${m.perimetre ? '<span style="color:#d32f2f">- - - périmètre</span>' : ''}</div>`;
  const etatsCount = Object.keys(ETATS).filter((k) => k).map((k) => [k, m.arbres.filter((t) => t.etat === k)]).filter(([, l]) => l.length);

  const page1 = `<section class="pv-page">${head}
    <h1>${esc(m.nom)}</h1>
    <div class="pv-info">
      <div><span>Commune</span> ${esc(m.commune)}</div>
      <div><span>Propriétaire</span> ${esc(m.proprietaire)}</div>
      <div><span>Lieu-dit / forêt</span> ${esc(m.lieu)}</div>
      <div><span>Parcelle / division</span> ${esc(m.parcelle)}</div>
      <div><span>Type de coupe</span> ${esc(m.type)}</div>
      <div><span>Date du martelage</span> ${esc(fmtDate(m.date))}</div>
      <div><span>Marteleur(s)</span> ${esc(m.marteleurs)}</div>
      <div><span>Coord. (LV95)</span> ${esc(centre)}</div>
      ${T.surface ? `<div><span>Surface périmètre</span> ${esc(formatArea(T.surface))}</div><div><span>Intensité</span> ${f1(T.sv / (T.surface / 10000))} sv/ha</div>` : ''}
    </div>
    <div class="pv-tot">
      <div><b>${T.n}</b>tiges</div>
      <div><b>${f1(T.sv)}</b>sylves</div>
      <div><b>${f1(T.m3)}</b>m³ estimés<br><small>1 sylve = ${f2(facteur())} m³</small></div>
      <div><b>${T.n ? f2(T.sv / T.n) : '–'}</b>sylve / tige</div>
    </div>
    <table><thead><tr><th>Essence</th><th class="n">Tiges</th><th class="n">Sylves</th><th class="n">%</th><th class="n">Ø moyen</th><th class="n">m³ estimés</th></tr></thead><tbody>
      ${essRows.map(([id, e]) => `<tr><td><span class="dot" style="background:${esc(couleur(id))}"></span>${esc(essNom(id))}</td><td class="n">${e.n}</td><td class="n">${f1(e.sv)}</td><td class="n">${T.sv ? Math.round((100 * e.sv) / T.sv) : 0}</td><td class="n">${Math.round(e.sd / e.n)} cm</td><td class="n">${f1(e.sv * facteur())}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td><td class="n">${T.n}</td><td class="n">${f1(T.sv)}</td><td class="n">100</td><td class="n">${T.n ? Math.round(m.arbres.reduce((s, t) => s + t.d, 0) / T.n) : ''} cm</td><td class="n">${f1(T.m3)}</td></tr></tfoot></table>
    ${etatsCount.length ? `<p style="margin:4px 0">Dont : ${etatsCount.map(([k, l]) => `${esc(etatNom(k))} ${l.length} tiges (${f1(l.reduce((s, t) => s + sylves(t.d), 0))} sv)`).join(' · ')}</p>` : ''}
    ${plan && plan.url ? `<h2>Plan des arbres martelés</h2><img class="pv-plan" src="${plan.url}" alt="Plan">${legend}` : ''}
  </section>`;

  const { rows, essIds } = tableauClasses(m);
  const page2 = `<section class="pv-page">${head}
    ${o.classes && rows.length ? `<h2>Tableau de martelage par classe de diamètre</h2>
    <table><thead><tr><th>Ø (cm)</th>${essIds.map((id) => `<th class="n">${esc(essNom(id))}</th>`).join('')}<th class="n">Total tiges</th><th class="n">Sylves / tige</th><th class="n">Sylves</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${r.c}${S.set.pas > 1 ? `–${r.c + S.set.pas - 1}` : ''}</td>${essIds.map((id) => `<td class="n${r.ess[id] ? '' : ' z'}">${r.ess[id] || '–'}</td>`).join('')}<td class="n"><b>${r.n}</b></td><td class="n">${f2(r.sv / r.n)}</td><td class="n">${f1(r.sv)}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>Total</td>${essIds.map((id) => `<td class="n">${T.parEss.get(id)?.n || 0}</td>`).join('')}<td class="n">${T.n}</td><td class="n">${T.n ? f2(T.sv / T.n) : ''}</td><td class="n">${f1(T.sv)}</td></tr></tfoot></table>
    <p class="pv-foot">Cubage : ${esc(S.set.tarifNom || 'tarif')} — volume en sylves selon le diamètre à 1,3 m. Volume en m³ estimé avec 1 sylve = ${f2(facteur())} m³.</p>` : ''}
    <h2>Remarques</h2>
    <div class="pv-rem">${esc(m.remarques)}</div>
    <div class="pv-sign"><div>Forestier de triage / marteleur</div><div>Propriétaire / commune</div><div>Service des forêts (visa)</div></div>
    <p class="pv-foot">Établi le ${esc(new Date().toLocaleDateString('fr-CH'))} avec l’application Martelage. Positions GPS du téléphone (précision indicative 3–15 m en forêt). Fond de carte © swisstopo.</p>
  </section>`;

  let annexes = '';
  if (o.liste && m.arbres.length) {
    const list = [...m.arbres].sort((a, b) => a.n - b.n);
    const perPage = 120;
    for (let i = 0; i < list.length; i += perPage) {
      const chunk = list.slice(i, i + perPage);
      const half = Math.ceil(chunk.length / 2);
      const tbl = (arr) => `<table><thead><tr><th class="n">N°</th><th>Essence</th><th class="n">Ø</th><th class="n">sv</th><th>E / N (LV95)</th><th>Rem.</th></tr></thead><tbody>
        ${arr.map((t) => { const lv = t.lat != null ? wgs84ToLV95(t.lat, t.lng) : null; return `<tr><td class="n">${t.n}</td><td>${esc(essOf(t.ess).court)}</td><td class="n">${t.d}</td><td class="n">${f2(sylves(t.d))}</td><td>${lv ? `${Math.round(lv.E)} / ${Math.round(lv.N)}` : '–'}</td><td>${esc([etatNom(t.etat), t.rem].filter(Boolean).join(', '))}</td></tr>`; }).join('')}</tbody></table>`;
      annexes += `<section class="pv-page">${head}<h2>Annexe — liste des arbres ${i + 1}–${i + chunk.length}</h2>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:5mm;font-size:8pt">${tbl(chunk.slice(0, half))}${tbl(chunk.slice(half))}</div>
        <p class="pv-foot">${S.set.essences.filter((e) => usedEss.includes(e.id)).map((e) => `${esc(e.court)} = ${esc(e.nom)}`).join(' · ')}</p></section>`;
    }
  }

  pv.innerHTML = `<div class="pv-bar"><button type="button" id="pv-close">← Retour</button><b>Procès-verbal</b><button type="button" class="primary" id="pv-print">🖨 Imprimer / PDF</button></div>
    <div class="pv-pages"><div class="pv-wrap">${page1}${page2}${annexes}</div></div>`;
  $('#pv-close').onclick = closePV;
  $('#pv-print').onclick = () => {
    const old = document.title;
    document.title = fileBase(m);
    window.print();
    setTimeout(() => { document.title = old; }, 1000);
  };
  fitPV();
}

function fitPV() {
  const wrap = $('.pv-wrap');
  if (!wrap) return;
  const pages = $$('.pv-page', wrap);
  const avail = window.innerWidth - 16;
  const pw = pages[0].offsetWidth;
  const s = Math.min(1, avail / pw);
  pages.forEach((p) => { p.style.transform = s < 1 ? `scale(${s})` : ''; p.style.marginLeft = s < 1 ? '8px' : ''; p.style.marginBottom = s < 1 ? `${-p.offsetHeight * (1 - s) + 12}px` : ''; });
}
window.addEventListener('resize', () => { if (!$('#pv').hidden) fitPV(); });
function closePV() { $('#pv').hidden = true; $('#pv').innerHTML = ''; }

/* Plus : martelages, informations, réglages --------------------------- */

function renderPlus() {
  const m = S.m;
  const list = [...S.list].sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
  const s = S.set;
  $('#v-page').innerHTML = `
  <div class="card">
    <div class="row between"><h2>Martelage en cours</h2></div>
    <form id="f-info">
      <label>Nom<input name="nom" value="${esc(m.nom)}" required></label>
      <div class="grid2">
        <label>Commune<input name="commune" value="${esc(m.commune)}" placeholder="ex. Chalais"></label>
        <label>Propriétaire<input name="proprietaire" value="${esc(m.proprietaire)}" placeholder="ex. Bourgeoisie"></label>
        <label>Lieu-dit / forêt<input name="lieu" value="${esc(m.lieu)}"></label>
        <label>Parcelle / division<input name="parcelle" value="${esc(m.parcelle)}"></label>
        <label>Date<input name="date" type="date" value="${esc(m.date)}"></label>
        <label>Type de coupe<select name="type">${TYPES_COUPE.concat(TYPES_COUPE.includes(m.type) ? [] : [m.type]).map((t) => `<option${t === m.type ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
      </div>
      <label>Marteleur(s)<input name="marteleurs" value="${esc(m.marteleurs)}" placeholder="ex. K. Macheret, J. Dupont"></label>
      <label>Taille de la sylve : 1 sylve = … m³</label>
      <div class="chips" id="facteurs">${[0.8, 0.85, 0.9, 0.95, 1].map((f) => `<button type="button" class="chip${Math.abs(facteur() - f) < 1e-6 ? ' on' : ''}" data-f="${f}">${f2(f)}</button>`).join('')}
        <input name="facteur" type="number" step="0.01" min="0.5" max="1.5" value="${facteur()}" style="width:90px;min-height:36px"></div>
      <label style="margin-top:10px">Remarques (procès-verbal)<textarea name="remarques" rows="3">${esc(m.remarques)}</textarea></label>
    </form>
  </div>

  <div class="card">
    <div class="row between"><h2>Mes martelages</h2><button type="button" class="primary" id="b-new">+ Nouveau</button></div>
    <p class="hint">« Nouveau » reprend la commune, les marteleurs et la taille de sylve du martelage en cours : pratique pour enchaîner.</p>
    <ul class="m-list">${list.map((x) => { const T = totaux(x); return `<li data-id="${x.id}" class="${x.id === m.id ? 'cur' : ''}"><span class="main"><b>${esc(x.nom)}</b><small>${esc([fmtDate(x.date), x.commune, x.lieu].filter(Boolean).join(' · '))}</small><small>${T.n} tiges · ${f1(T.sv)} sv</small></span>${x.id === m.id ? '<span class="tiny">ouvert</span>' : '<span>›</span>'}</li>`; }).join('')}</ul>
    <div class="row" style="margin-top:10px">
      <label class="btn small" style="margin:0">Importer / fusionner (.json)<input type="file" id="i-import" accept=".json,application/json" hidden></label>
      <button type="button" class="small" id="b-backup">Copie de secours (tout)</button>
      <span class="spacer"></span>
      <button type="button" class="small danger" id="b-del">Supprimer ce martelage</button>
    </div>
  </div>

  <div class="card">
    <h2>Réglages</h2>
    <details class="sec"><summary>Essences et couleurs</summary>
      <p class="hint">Cochées = boutons de saisie. Les 3 premières (« grandes ») sont les plus larges.</p>
      ${s.essences.map((e, i) => `<div class="ess-edit"><input type="checkbox" data-ea="${i}"${e.actif ? ' checked' : ''} aria-label="Active"><input data-en="${i}" value="${esc(e.nom)}"><input data-ec="${i}" value="${esc(e.court)}" maxlength="3" aria-label="Abréviation"><input type="color" data-ecol="${i}" value="${esc(e.couleur)}" aria-label="Couleur"></div>`).join('')}
      <button type="button" class="small" id="b-ess-add" style="margin-top:6px">+ Essence</button>
    </details>
    <details class="sec"><summary>Rouleau et classes de diamètre</summary>
      <div class="grid2">
        <label>Rouleau de (cm)<input id="r-rmin" type="number" value="${s.roueMin || 8}" min="1" max="60"></label>
        <label>à (cm)<input id="r-rmax" type="number" value="${s.roueMax || 150}" min="20" max="300"></label>
      </div>
      <p class="hint">On martèle au cm près avec le rouleau. Les classes ci-dessous servent seulement au tarif et aux tableaux du résumé / procès-verbal.</p>
      <div class="grid2" style="grid-template-columns:1fr 1fr 1fr">
        <label>De (cm)<input id="r-dmin" type="number" value="${s.dmin}" min="4" max="60"></label>
        <label>Pas (cm)<input id="r-pas" type="number" value="${s.pas}" min="1" max="10"></label>
        <label>Jusqu’à (cm)<input id="r-dmax" type="number" value="${s.dmax}" min="20" max="200"></label>
      </div>
    </details>
    <details class="sec"><summary>Tarif de cubage (sylves par tige)</summary>
      <label>Nom du tarif<input id="t-nom" value="${esc(s.tarifNom || '')}"></label>
      <p class="hint"><b>Comment c’est calculé :</b> l’application ne calcule aucun cylindre. Pour chaque arbre, elle lit dans ce tableau
      le volume en sylves correspondant à son diamètre à 1,3 m (entre deux lignes, elle prend la valeur intermédiaire),
      puis additionne. La hauteur et la forme de l’arbre sont déjà comprises dans le barème.</p>
      <div class="alert">Les valeurs proposées sont <b>provisoires</b> (≈ 0,8 sv à 30 cm, 2,5 sv à 50 cm, 5 sv à 70 cm).
      Remplacez-les par le barème en sylves de votre triage / du Service des forêts du Valais (« Coller depuis Excel »).</div>
      <div class="tarif" id="tarif">${s.tarif.map(([d, v], i) => `<label><b>${d}</b><input data-ti="${i}" type="number" step="0.01" min="0" value="${v}" inputmode="decimal"></label>`).join('')}</div>
      <div class="row" style="margin-top:8px">
        <button type="button" class="small" id="t-paste">Coller depuis Excel</button>
        <button type="button" class="small" id="t-reset">Tarif indicatif</button>
      </div>
    </details>
    <details class="sec"><summary>Triage</summary>
      <label>Nom (en-tête du procès-verbal)<input id="s-triage" value="${esc(s.triage)}"></label>
      <label>Marteleurs habituels<input id="s-mart" value="${esc(s.marteleurs || '')}"></label>
    </details>
    <p class="hint">Données enregistrées sur ce téléphone uniquement. Faites une copie de secours de temps en temps.</p>
  </div>`;

  // Informations du martelage
  const form = $('#f-info');
  const saveInfo = () => {
    const f = Object.fromEntries(new FormData(form));
    Object.assign(m, { nom: f.nom.trim() || m.nom, commune: f.commune.trim(), proprietaire: f.proprietaire.trim(), lieu: f.lieu.trim(), parcelle: f.parcelle.trim(), date: f.date || m.date, type: f.type, marteleurs: f.marteleurs.trim(), remarques: f.remarques, facteur: num(f.facteur) || m.facteur });
    $('#m-nom').textContent = m.nom;
    $$('#facteurs [data-f]').forEach((b) => b.classList.toggle('on', Math.abs(num(b.dataset.f) - facteur()) < 1e-6));
    saveM();
    updateStats();
  };
  form.addEventListener('input', saveInfo);
  form.addEventListener('change', saveInfo);
  form.addEventListener('submit', (e) => e.preventDefault());
  $$('#facteurs [data-f]').forEach((b) => b.addEventListener('click', () => { form.facteur.value = b.dataset.f; saveInfo(); }));

  // Liste
  $$('.m-list li').forEach((li) => li.addEventListener('click', async () => {
    if (li.dataset.id === m.id) return;
    await saveM(true);
    await openM(S.list.find((x) => x.id === li.dataset.id));
    showView('marteler');
  }));
  $('#b-new').onclick = async () => {
    await saveM(true);
    const nm = newMartelage({ commune: m.commune, proprietaire: m.proprietaire, marteleurs: m.marteleurs, facteur: m.facteur, type: m.type });
    S.list.push(nm);
    await db.put('martelages', nm);
    await openM(nm);
    renderPlus();
    toast('Nouveau martelage créé : donnez-lui un nom.', { top: true });
    setTimeout(() => { const i = $('#f-info [name=nom]'); i.focus(); i.select(); }, 50);
  };
  $('#b-del').onclick = async () => {
    if (!confirm(`Supprimer définitivement « ${m.nom} » (${m.arbres.length} arbres) ?`)) return;
    await db.del('martelages', m.id);
    S.list = S.list.filter((x) => x.id !== m.id);
    let next = [...S.list].sort((a, b) => (b.updated || '').localeCompare(a.updated || ''))[0];
    if (!next) { next = newMartelage(); S.list.push(next); await db.put('martelages', next); }
    await openM(next);
    renderPlus();
  };
  $('#b-backup').onclick = async () => {
    await saveM(true);
    download(new Blob([JSON.stringify({ format: 'martelage-vallon', version: 1, settings: S.set, martelages: S.list })], { type: 'application/json' }), `copie-secours-martelages_${today()}.json`);
  };
  $('#i-import').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { await importFile(JSON.parse(await file.text())); } catch (err) { alert(`Import impossible : ${err.message}`); }
    renderPlus();
  };

  // Réglages
  const reSaisie = () => { saveSet(); renderSaisie(); drawTrees(); };
  $$('[data-ea]').forEach((el) => el.addEventListener('change', () => { s.essences[el.dataset.ea].actif = el.checked; reSaisie(); }));
  $$('[data-en]').forEach((el) => el.addEventListener('change', () => { s.essences[el.dataset.en].nom = el.value.trim() || s.essences[el.dataset.en].nom; reSaisie(); }));
  $$('[data-ec]').forEach((el) => el.addEventListener('change', () => { s.essences[el.dataset.ec].court = el.value.trim().toUpperCase(); reSaisie(); }));
  $$('[data-ecol]').forEach((el) => el.addEventListener('change', () => { s.essences[el.dataset.ecol].couleur = el.value; reSaisie(); }));
  $('#b-ess-add').onclick = () => {
    const nom = prompt('Nom de l’essence');
    if (!nom) return;
    s.essences.push({ id: uid(), nom: nom.trim(), court: nom.trim().slice(0, 2).toUpperCase(), couleur: '#795548', actif: true });
    reSaisie();
    renderPlus();
    $$('details.sec')[0].open = true;
  };
  const rangeChange = () => {
    const dmin = Math.max(1, Math.round(num($('#r-dmin').value))), pas = Math.max(1, Math.round(num($('#r-pas').value))), dmax = Math.round(num($('#r-dmax').value));
    if (!dmin || !pas || dmax <= dmin) return;
    s.dmin = dmin; s.pas = pas; s.dmax = dmax;
    // compléter le tarif pour les nouvelles classes (valeurs interpolées)
    const have = new Set(s.tarif.map((r) => r[0]));
    for (let d = dmin; d <= dmax; d += pas) if (!have.has(d)) s.tarif.push([d, Math.round(sylves(d) * 100) / 100]);
    s.tarif.sort((a, b) => a[0] - b[0]);
    reSaisie();
    const open = $$('details.sec').map((d) => d.open);
    renderPlus();
    $$('details.sec').forEach((d, i) => { d.open = open[i]; });
  };
  ['#r-dmin', '#r-pas', '#r-dmax'].forEach((id) => $(id).addEventListener('change', rangeChange));
  const roueChange = () => {
    const a = Math.round(num($('#r-rmin').value)), b = Math.round(num($('#r-rmax').value));
    if (a >= 1 && b > a) { s.roueMin = a; s.roueMax = b; saveSet(); renderRoue(); }
  };
  ['#r-rmin', '#r-rmax'].forEach((id) => $(id).addEventListener('change', roueChange));
  $$('[data-ti]').forEach((el) => el.addEventListener('change', () => { s.tarif[el.dataset.ti][1] = num(el.value); saveSet(); updateStats(); showD.done = false; showD(S.d); }));
  $('#t-nom').onchange = (e) => { s.tarifNom = e.target.value; saveSet(); };
  $('#t-reset').onclick = () => {
    if (!confirm('Remplacer le tarif par le tarif indicatif ?')) return;
    s.tarif = tarifIndicatif(s.dmin, s.pas, s.dmax);
    s.tarifNom = DEFAUT().tarifNom;
    saveSet(); updateStats(); renderPlus(); $$('details.sec')[2].open = true;
  };
  $('#t-paste').onclick = () => pasteTarif();
  $('#s-triage').onchange = (e) => { s.triage = e.target.value.trim() || s.triage; saveSet(); };
  $('#s-mart').onchange = (e) => { s.marteleurs = e.target.value.trim(); saveSet(); };
}

function pasteTarif() {
  const dlg = $('#dlg');
  dlg.innerHTML = `<form method="dialog" class="dlg-form">
    <header><h2>Coller un tarif</h2><button value="x" class="icon-close" aria-label="Fermer">×</button></header>
    <div class="dialog-body"><p class="hint">Deux colonnes copiées depuis Excel ou tapées : <b>diamètre</b> puis <b>sylves</b>, une classe par ligne.</p>
      <textarea id="tp" rows="12" placeholder="16	0.20&#10;20	0.33&#10;24	0.49&#10;…"></textarea></div>
    <footer><span class="spacer"></span><button value="x">Annuler</button><button class="primary" value="ok">Remplacer le tarif</button></footer>
  </form>`;
  dlg.showModal();
  $('form', dlg).addEventListener('submit', (e) => {
    if (e.submitter?.value !== 'ok') return;
    const rows = $('#tp').value.split(/\r?\n/).map((l) => l.trim().split(/[\t;]+|\s{2,}|\s(?=\d)/).map(num)).filter((r) => r.length >= 2 && r[0] > 0 && r[1] >= 0).map((r) => [r[0], r[1]]);
    if (rows.length < 2) { e.preventDefault(); alert('Au moins deux lignes « diamètre  sylves » sont nécessaires.'); return; }
    S.set.tarif = rows.sort((a, b) => a[0] - b[0]);
    S.set.tarifNom = 'Tarif du triage';
    saveSet(); updateStats(); renderPlus(); $$('details.sec')[2].open = true;
    toast(`${rows.length} classes importées`);
  });
}

async function importFile(data) {
  if (data.format !== 'martelage-vallon') throw new Error('fichier non reconnu');
  const incoming = data.martelages || (data.martelage ? [data.martelage] : []);
  let nouveaux = 0, fusion = 0;
  for (const x of incoming) {
    const local = S.list.find((m) => m.id === x.id);
    if (!local) {
      S.list.push(x);
      await db.put('martelages', x);
      nouveaux++;
      continue;
    }
    // Même martelage sur deux téléphones : on ajoute les arbres manquants (renumérotés à la suite)
    const ids = new Set(local.arbres.map((t) => t.id));
    const add = x.arbres.filter((t) => !ids.has(t.id)).sort((a, b) => (a.t || '').localeCompare(b.t || ''));
    let n = local.arbres.reduce((mx, t) => Math.max(mx, t.n), 0);
    for (const t of add) local.arbres.push({ ...t, n: ++n });
    if (!local.perimetre && x.perimetre) local.perimetre = x.perimetre;
    local.updated = new Date().toISOString();
    await db.put('martelages', local);
    fusion += add.length;
  }
  if (data.settings && confirm('Ce fichier contient aussi des réglages (essences, tarif). Les reprendre ?')) {
    S.set = { ...DEFAUT(), ...data.settings };
    await saveSet();
    renderSaisie();
  }
  if (S.m) await openM(S.list.find((m) => m.id === S.m.id) || S.m);
  toast(`${nouveaux} martelage(s) ajouté(s)${fusion ? `, ${fusion} arbre(s) fusionné(s)` : ''}`, { top: true, ms: 4000 });
}

/* Changer de martelage depuis le titre */
$('#btn-martelages').addEventListener('click', () => showView('plus'));

/* ------------------------------------------------------------------ */
/* Démarrage                                                           */
/* ------------------------------------------------------------------ */

(async () => {
  const kv = await db.get('kv', 'settings');
  S.set = { ...DEFAUT(), ...(kv?.value || {}) };
  S.list = await db.all('martelages');
  const cur = (() => { try { return localStorage.getItem('mt-current'); } catch { return null; } })();
  let m = S.list.find((x) => x.id === cur) || [...S.list].sort((a, b) => (b.updated || '').localeCompare(a.updated || ''))[0];
  if (!m) {
    m = newMartelage();
    S.list.push(m);
    await db.put('martelages', m);
  }
  renderSaisie();
  await openM(m);
  showView('marteler');
})().catch((e) => {
  console.error(e);
  alert(`Erreur au démarrage : ${e.message}`);
});

window.addEventListener('pagehide', () => { if (S.m) db.put('martelages', S.m); });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    if (!hadController || reloading) return;
    reloading = true;
    if (S.m) await db.put('martelages', S.m);
    location.reload();
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reg.update().catch(() => {}));
  }).catch(() => {});
}

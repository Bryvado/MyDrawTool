// app.js: Texas district painter.
// Shapes come from pre-cut vector tiles (data/texas.pmtiles). District colours and borders are feature-state,
// so painting never re-uploads geometry. Totals are kept as running sums.
(() => {
const CFG = window.PAINTER_CONFIG;
const $ = id => document.getElementById(id);
const fmt = n => Math.round(n).toLocaleString('en-US');
const url = f => new URL(CFG.dataBase + f, location.href).href;
const MAXD = 200;

const S = { n: 31, cur: 1, tool: 'paint', view: 'dist', basis: null, elec: null, asg: null, undo: [], stroke: null,
  space: false, painting: false, ready: false, lastMs: 0 };
let U, NB, COL = {}, pop, eD, eR, edges, adjStart, adjNbr, adjEdge, edgeOn, members, map, worker;
const T = { P: new Float64Array(MAXD + 1), D: new Float64Array(MAXD + 1), R: new Float64Array(MAXD + 1), total: 0 };
let pieces = new Uint16Array(MAXD + 1);
const dirtyD = new Set(); let allDirty = true, raf = 0;

function color(d) { const h = (d * 137.508) % 360, l = d % 3 === 0 ? 46 : d % 3 === 1 ? 58 : 38, s = d % 2 ? 68 : 52; return `hsl(${h.toFixed(0)},${s}%,${l}%)`; }
function matchExpr(empty) { const e = ['match', ['coalesce', ['feature-state', 'd'], 0]]; for (let d = 1; d <= S.n; d++) e.push(d, color(d)); e.push(empty); return e; }
const SH = ['to-number', ['feature-state', 'sh'], -1];
const LEAN = ['case', ['<', SH, 0], '#d9d9d9', ['interpolate', ['linear'], SH, 0.15, '#a50f15', 0.35, '#ef6548', 0.45, '#fdd0a2', 0.5, '#f7f7f7', 0.55, '#c6dbef', 0.65, '#4292c6', 0.85, '#08306b']];
function msg(t, ms) { const m = $('msg'); if (!t) { m.style.display = 'none'; return; } m.textContent = t; m.style.display = 'block'; if (ms) setTimeout(() => { if (m.textContent === t) m.style.display = 'none'; }, ms); }

// ---------- data ----------
async function loadData() {
  const [u, cb, eb] = await Promise.all([fetch(url('units.json')).then(r => r.json()), fetch(url('columns.bin')).then(r => r.arrayBuffer()), fetch(url('edges.bin')).then(r => r.arrayBuffer())]);
  U = u; NB = u.n;
  u.columns.forEach((c, k) => { COL[c] = new Int32Array(cb, k * NB * 4, NB); });
  edges = new Uint32Array(eb);
  const ne = edges.length / 2, deg = new Uint32Array(NB + 1);
  for (let e = 0; e < ne; e++) { deg[edges[2 * e] + 1]++; deg[edges[2 * e + 1] + 1]++; }
  adjStart = new Uint32Array(NB + 1); for (let i = 0; i < NB; i++) adjStart[i + 1] = adjStart[i] + deg[i + 1];
  adjNbr = new Uint32Array(2 * ne); adjEdge = new Uint32Array(2 * ne); const fill = adjStart.slice(0, NB);
  for (let e = 0; e < ne; e++) { const a = edges[2 * e], b = edges[2 * e + 1]; adjNbr[fill[a]] = b; adjEdge[fill[a]++] = e; adjNbr[fill[b]] = a; adjEdge[fill[b]++] = e; }
  edgeOn = new Uint8Array(ne);
  members = U.counties.map(() => []); for (let i = 0; i < NB; i++) members[U.county[i]].push(i);
  S.asg = new Uint16Array(NB);
  S.basis = U.populations[0]; S.elec = U.elections[0];
  for (const p of U.populations) $('basis').add(new Option((CFG.populationLabels || {})[p] || p, p));
  for (const e of U.elections) $('elec').add(new Option((CFG.electionLabels || {})[e] || e, e));
  worker = new Worker('worker.js'); worker.postMessage({ type: 'init', ids: U.ids, blk: U.blk }); worker.onmessage = onWorker;
}
function bindColumns() { pop = COL[S.basis]; eD = COL[S.elec + '_D']; eR = COL[S.elec + '_R']; }
function recount() { T.P.fill(0); T.D.fill(0); T.R.fill(0); let t = 0; for (let i = 0; i < NB; i++) { const d = S.asg[i]; T.P[d] += pop[i]; T.D[d] += eD[i]; T.R[d] += eR[i]; t += pop[i]; } T.total = t; allDirty = true; }
function countPieces() {
  pieces.fill(0); const seen = new Uint8Array(NB), st = [];
  for (let s = 0; s < NB; s++) { const d = S.asg[s]; if (!d || seen[s]) continue; pieces[d]++; seen[s] = 1; st.push(s);
    while (st.length) { const x = st.pop(); for (let k = adjStart[x]; k < adjStart[x + 1]; k++) { const y = adjNbr[k]; if (!seen[y] && S.asg[y] === d) { seen[y] = 1; st.push(y); } } } }
}

// ---------- map state ----------
const bgState = (i, s) => map.setFeatureState({ source: 'tx', sourceLayer: 'bg', id: i + 1 }, s);
function setEdge(e, on) { if (edgeOn[e] === on) return; edgeOn[e] = on; map.setFeatureState({ source: 'tx', sourceLayer: 'edge', id: e + 1 }, { on: !!on }); }
function setOne(i, d) {
  const o = S.asg[i]; if (o === d) return;
  if (S.stroke) S.stroke.push(i, o);
  S.asg[i] = d; T.P[o] -= pop[i]; T.P[d] += pop[i]; T.D[o] -= eD[i]; T.D[d] += eD[i]; T.R[o] -= eR[i]; T.R[d] += eR[i];
  dirtyD.add(o); dirtyD.add(d); bgState(i, { d });
  for (let k = adjStart[i]; k < adjStart[i + 1]; k++) setEdge(adjEdge[k], S.asg[adjNbr[k]] !== d ? 1 : 0);
}
function applyAll() {
  for (let i = 0; i < NB; i++) bgState(i, { d: S.asg[i] });
  const ne = edges.length / 2; for (let e = 0; e < ne; e++) { edgeOn[e] = 2; setEdge(e, S.asg[edges[2 * e]] !== S.asg[edges[2 * e + 1]] ? 1 : 0); }
  recount(); countPieces(); schedule();
}
function applyLean() { for (let i = 0; i < NB; i++) { const v = eD[i] + eR[i]; bgState(i, { sh: v > 0 ? eD[i] / v : -1 }); } }
function setView(v) {
  S.view = v; document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  if (!S.ready) return;
  map.setPaintProperty('bg-fill', 'fill-color', v === 'dist' ? matchExpr('rgba(120,120,120,0.06)') : LEAN);
  map.setPaintProperty('edge-on', 'line-color', v === 'dist' ? '#111' : '#000');
}

// ---------- table ----------
let rows = [];
function buildTable() {
  const tb = $('tb'); tb.textContent = ''; rows = [null];
  for (let d = 1; d <= S.n; d++) {
    const tr = document.createElement('tr'); tr.dataset.d = d;
    tr.innerHTML = `<td><span class="sw" style="background:${color(d)}"></span>${d}</td><td></td><td></td><td></td><td></td>`;
    tb.appendChild(tr); rows.push({ tr, pop: tr.children[1], dev: tr.children[2], dem: tr.children[3], pcs: tr.children[4] });
  }
  allDirty = true;
}
function drawRow(d, ideal, tol) {
  const r = rows[d]; if (!r) return; const p = T.P[d], v = T.D[d] + T.R[d], dev = p / ideal - 1;
  r.pop.textContent = fmt(p); r.dev.textContent = p > 0 ? (dev >= 0 ? '+' : '') + (100 * dev).toFixed(2) + '%' : '';
  r.dev.className = p > 0 && Math.abs(dev) > tol ? 'bad' : ''; r.dem.textContent = v > 0 ? (100 * T.D[d] / v).toFixed(1) + '%' : '';
  r.pcs.textContent = pieces[d] > 1 ? pieces[d] : ''; r.pcs.className = pieces[d] > 1 ? 'bad' : '';
  r.tr.className = d === S.cur ? 'cur' : '';
}
function render() {
  const ideal = T.total / S.n, tol = (+$('tol').value || 0) / 100;
  if (allDirty) { for (let d = 1; d <= S.n; d++) drawRow(d, ideal, tol); } else { for (const d of dirtyD) if (d) drawRow(d, ideal, tol); }
  allDirty = false; dirtyD.clear();
  let w50 = 0, w55 = 0, mn = Infinity, mx = -Infinity, drawn = 0, split = 0;
  for (let d = 1; d <= S.n; d++) { const p = T.P[d]; if (p <= 0) continue; drawn++; const dev = p / ideal - 1; if (dev < mn) mn = dev; if (dev > mx) mx = dev;
    const v = T.D[d] + T.R[d], sh = v ? T.D[d] / v : 0; if (sh > 0.5) w50++; if (sh > 0.55) w55++; if (pieces[d] > 1) split++; }
  $('sum').innerHTML = `<span>Ideal <b>${fmt(ideal)}</b></span><span>Unassigned <b>${fmt(T.P[0])}</b></span><span>Drawn <b>${drawn}</b> of ${S.n}</span><span>Spread <b>${drawn ? (100 * (mx - mn)).toFixed(2) + '%' : 'n/a'}</b></span><span>Dem above 50% <b>${w50}</b></span><span>Dem above 55% <b>${w55}</b></span><span>Not contiguous <b>${split}</b></span><span>Paint <b>${S.lastMs.toFixed(1)} ms</b></span>`;
}
function schedule() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; render(); }); }
function select(d) { const o = S.cur; S.cur = d; dirtyD.add(o); dirtyD.add(d); schedule(); if (rows[d]) rows[d].tr.scrollIntoView({ block: 'nearest' }); }

// ---------- painting ----------
function hit(pt) { const f = map.queryRenderedFeatures(pt, { layers: ['bg-fill'] }); return f.length ? f[0].id - 1 : -1; }
function paintAt(pt) {
  const t0 = performance.now(), r = +$('brush').value, d = S.tool === 'erase' ? 0 : S.cur, only = $('onlyun').checked && S.tool !== 'erase';
  const f = r > 0 ? map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: ['bg-fill'] }) : map.queryRenderedFeatures(pt, { layers: ['bg-fill'] });
  const byCounty = $('unit').value === 'county', seen = new Set();
  for (const x of f) { const i = x.id - 1;
    if (byCounty) { const k = U.county[i]; if (seen.has(k)) continue; seen.add(k); for (const j of members[k]) { if (only && S.asg[j]) continue; setOne(j, d); } }
    else { if (seen.has(i)) continue; seen.add(i); if (only && S.asg[i]) continue; setOne(i, d); } }
  S.lastMs = performance.now() - t0; schedule();
}
let hoverT = 0;
function hover(pt) {
  const now = performance.now(); if (now - hoverT < 60 || !S.ready) return; hoverT = now; const i = hit(pt), h = $('hover');
  if (i < 0) { h.textContent = 'Hover a block group for details'; return; }
  const v = eD[i] + eR[i], d = S.asg[i];
  h.innerHTML = `<b>${U.counties[U.county[i]]} County</b> · ${U.ids[i]}<br>Population ${fmt(pop[i])} · Dem ${v ? (100 * eD[i] / v).toFixed(1) + '%' : 'n/a'} · ${d ? 'District ' + d : 'Unassigned'}`;
}
function endStroke() { if (!S.painting) return; S.painting = false; if (S.stroke && S.stroke.length) { S.undo.push(S.stroke); if (S.undo.length > 300) S.undo.shift(); } S.stroke = null; countPieces(); allDirty = true; schedule(); autosave(); }

// ---------- saved plans (IndexedDB) ----------
let dbp = null;
function db() { if (!dbp) dbp = new Promise((res, rej) => { const q = indexedDB.open('txpainter', 1); q.onupgradeneeded = () => q.result.createObjectStore('plans'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); return dbp; }
async function idb(mode, fn) { const d = await db(); return new Promise((res, rej) => { const tx = d.transaction('plans', mode), rq = fn(tx.objectStore('plans')); tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error); }); }
const snapshot = () => ({ n: S.n, basis: S.basis, elec: S.elec, asg: S.asg.slice(), at: Date.now() });
let saveT = 0;
function autosave() { clearTimeout(saveT); saveT = setTimeout(() => { idb('readwrite', s => s.put(snapshot(), '__autosave')).catch(() => {}); }, 400); }
async function listPlans() { try { const keys = await idb('readonly', s => s.getAllKeys()); const sel = $('pload'); sel.length = 1; for (const k of keys) if (k !== '__autosave') sel.add(new Option(k, k)); } catch (e) {} }
function loadSnapshot(p) {
  if (!p || !p.asg || p.asg.length !== NB) return false;
  S.n = p.n || 31; $('nd').value = S.n; if (U.populations.includes(p.basis)) S.basis = p.basis; if (U.elections.includes(p.elec)) S.elec = p.elec;
  $('basis').value = S.basis; $('elec').value = S.elec; S.asg.set(p.asg); S.undo = []; if (S.cur > S.n) S.cur = 1; bindColumns(); buildTable(); return true;
}

// ---------- import / export ----------
function onWorker(e) {
  const m = e.data;
  if (m.type === 'imported') {
    if (!m.lines) { msg('No block rows found in that file.', 6000); return; }
    if (m.max > S.n) { S.n = m.max; $('nd').value = S.n; buildTable(); }
    S.asg.set(m.asg); S.undo = []; applyAll(); setView(S.view); autosave(); msg(`Imported ${fmt(m.lines)} blocks into ${m.max} districts.`, 5000);
  } else if (m.type === 'exported') {
    const u = URL.createObjectURL(m.blob), a = document.createElement('a'); a.href = u; a.download = ($('pname').value.trim() || 'painter') + ' block assignments.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); msg(`Exported ${fmt(m.rows)} blocks.`, 4000);
  }
}

// ---------- start ----------
async function start() {
  await loadData(); bindColumns(); buildTable(); recount(); render();
  let style = null, base = true;
  try { const r = await fetch(CFG.basemap); if (r.ok) style = await r.json(); } catch (e) {}
  if (!style) { base = false; style = { version: 8, sources: {}, layers: [{ id: 'blank', type: 'background', paint: { 'background-color': '#f4f4f2' } }] }; msg('Basemap unavailable. County lines only.', 6000); }
  maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
  map = new maplibregl.Map({ container: 'map', style, bounds: [[-106.8, 25.7], [-93.4, 36.7]], dragRotate: false, boxZoom: false, pitchWithRotate: false, attributionControl: { compact: true } });
  window.painter = { S, T, map, applyAll, applyLean, stats: () => ({ P: T.P, D: T.D, R: T.R, ideal: T.total / S.n, pieces }) };
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('load', async () => {
    map.addSource('tx', { type: 'vector', url: 'pmtiles://' + url('texas.pmtiles') });
    const first = base ? map.getStyle().layers.find(l => l.type === 'symbol') : null, before = first && first.id;
    const ON = ['boolean', ['feature-state', 'on'], false];
    map.addLayer({ id: 'bg-fill', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': matchExpr('rgba(120,120,120,0.06)'), 'fill-opacity': 0.6, 'fill-antialias': false } }, before);
    map.addLayer({ id: 'edge-thin', type: 'line', source: 'tx', 'source-layer': 'edge', minzoom: 10, paint: { 'line-color': 'rgba(40,40,40,0.22)', 'line-width': 0.4 } }, before);
    map.addLayer({ id: 'cty-line', type: 'line', source: 'tx', 'source-layer': 'cty', paint: { 'line-color': '#333', 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 10, 1.2] } }, before);
    map.addLayer({ id: 'edge-on', type: 'line', source: 'tx', 'source-layer': 'edge', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#111', 'line-opacity': ['case', ON, 1, 0], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 9, 1.8, 13, 3] } }, before);
    if (base) { try { map.addLayer({ id: 'cty-lab', type: 'symbol', source: 'tx', 'source-layer': 'ctyp', minzoom: 6.5, maxzoom: 11, layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 1.2 } }); } catch (e) {} }
    try { const p = await idb('readonly', s => s.get('__autosave')); loadSnapshot(p); } catch (e) {}
    S.ready = true; applyLean(); applyAll(); setView(S.view); listPlans();
    map.getCanvas().style.cursor = 'crosshair'; $('hover').textContent = 'Hover a block group for details';
  });
  map.on('mousedown', e => {
    if (!S.ready || S.space || S.tool === 'pan' || e.originalEvent.button !== 0) return;
    e.preventDefault();
    if (S.tool === 'pick') { const i = hit(e.point); if (i >= 0 && S.asg[i]) select(S.asg[i]); return; }
    S.painting = true; S.stroke = []; paintAt(e.point);
  });
  map.on('mousemove', e => { if (S.painting) paintAt(e.point); else hover(e.point); });
  window.addEventListener('mouseup', endStroke);
}

// ---------- controls ----------
document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { S.tool = b.dataset.tool; document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x === b)); if (map) map.getCanvas().style.cursor = S.tool === 'pan' ? '' : 'crosshair'; });
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => setView(b.dataset.view));
$('op').oninput = e => { if (S.ready) map.setPaintProperty('bg-fill', 'fill-opacity', +e.target.value / 100); };
$('tb').onclick = e => { const r = e.target.closest('tr'); if (r) select(+r.dataset.d); };
$('basis').onchange = e => { S.basis = e.target.value; bindColumns(); recount(); schedule(); autosave(); };
$('elec').onchange = e => { S.elec = e.target.value; bindColumns(); recount(); if (S.ready) applyLean(); schedule(); autosave(); };
$('tol').oninput = () => { allDirty = true; schedule(); };
$('nd').onchange = e => {
  const n = Math.max(1, Math.min(MAXD, Math.round(+e.target.value) || 31)); e.target.value = n; S.n = n;
  for (let i = 0; i < NB; i++) if (S.asg[i] > n) S.asg[i] = 0;
  if (S.cur > n) S.cur = n; S.undo = []; buildTable(); if (S.ready) { applyAll(); setView(S.view); } autosave();
};
$('undo').onclick = () => { const s = S.undo.pop(); if (!s) return; for (let k = s.length - 2; k >= 0; k -= 2) setOne(s[k], s[k + 1]); countPieces(); allDirty = true; schedule(); autosave(); };
let clrArm = 0;
$('clr').onclick = e => { const now = Date.now(); if (now - clrArm > 4000) { clrArm = now; e.target.textContent = 'Click again to clear'; setTimeout(() => { e.target.textContent = 'Clear all'; }, 4000); return; }
  clrArm = 0; e.target.textContent = 'Clear all'; S.asg.fill(0); S.undo = []; if (S.ready) applyAll(); autosave(); };
$('imp').onclick = () => $('impf').click();
$('impf').onchange = e => { const f = e.target.files[0]; if (!f) return; msg('Reading ' + f.name); f.text().then(text => worker.postMessage({ type: 'import', text })); e.target.value = ''; };
$('exp').onclick = () => { msg('Building export'); worker.postMessage({ type: 'export', asg: S.asg.slice() }); };
$('psave').onclick = async () => { const k = $('pname').value.trim(); if (!k) { msg('Type a plan name first.', 4000); return; } await idb('readwrite', s => s.put(snapshot(), k)); await listPlans(); $('pload').value = k; msg('Saved ' + k + '.', 3000); };
$('pload').onchange = async e => { const k = e.target.value; if (!k) return; const p = await idb('readonly', s => s.get(k)); if (loadSnapshot(p)) { $('pname').value = k; applyLean(); applyAll(); setView(S.view); autosave(); msg('Loaded ' + k + '.', 3000); } };
$('pdel').onclick = async () => { const k = $('pload').value; if (!k) { msg('Choose a saved plan to delete.', 4000); return; } await idb('readwrite', s => s.delete(k)); await listPlans(); msg('Deleted ' + k + '.', 3000); };
window.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'range') return;
  if (e.code === 'Space') { S.space = true; e.preventDefault(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); $('undo').click(); }
  else if (e.key === '[') $('brush').value = Math.max(0, +$('brush').value - 4);
  else if (e.key === ']') $('brush').value = Math.min(60, +$('brush').value + 4);
  else if (e.key === 'ArrowDown') { e.preventDefault(); select(Math.min(S.n, S.cur + 1)); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); select(Math.max(1, S.cur - 1)); }
});
window.addEventListener('keyup', e => { if (e.code === 'Space') S.space = false; });
start().catch(e => { msg('Could not start: ' + e.message); console.error(e); });
})();

// app.js: Texas district painter.
// Shapes come from pre-cut vector tiles. District colours and borders are feature-state, so painting never
// re-uploads geometry. A block group holds one district, or is "split" and carries a district per block.
// Totals are running sums.
(() => {
const CFG = window.PAINTER_CONFIG;
const $ = id => document.getElementById(id);
const fmt = n => Math.round(n).toLocaleString('en-US');
const url = f => new URL(CFG.dataBase + f, location.href).href;
const MAXD = 200, SPLIT = 65535, BLKZ = 12;

const S = { n: 31, cur: 1, tool: 'paint', view: 'dist', basis: null, elec: null, asg: null, ov: new Map(), undo: [], stroke: null,
  space: false, painting: false, ready: false, lastMs: 0 };
let U, NB, NBLK, COL = {}, BCOL = {}, pop, eD, eR, bpop, bD, bR, bStart, suffix, blkBG, edges, adjStart, adjNbr, adjEdge, edgeOn, disp, members, map, worker;
const T = { P: new Float64Array(MAXD + 1), D: new Float64Array(MAXD + 1), R: new Float64Array(MAXD + 1), total: 0 };
let pieces = new Uint16Array(MAXD + 1);
const dirtyD = new Set(); let allDirty = true, raf = 0;

function color(d) { const h = (d * 137.508) % 360, l = d % 3 === 0 ? 46 : d % 3 === 1 ? 58 : 38, s = d % 2 ? 68 : 52; return `hsl(${h.toFixed(0)},${s}%,${l}%)`; }
function matchExpr(empty, fn) { const e = ['match', ['coalesce', ['feature-state', 'd'], 0]]; for (let d = 1; d <= S.n; d++) e.push(d, (fn || color)(d)); e.push(empty); return e; }
// Partisan scale, shared by the block-group lean view and the district margin view.
const STOPS = [[0.15, [165, 15, 21]], [0.35, [239, 101, 72]], [0.45, [253, 208, 162]], [0.5, [247, 247, 247]], [0.55, [198, 219, 239]], [0.65, [66, 146, 198]], [0.85, [8, 48, 107]]];
function shareColor(s) { if (s <= STOPS[0][0]) return `rgb(${STOPS[0][1]})`; for (let k = 1; k < STOPS.length; k++) if (s <= STOPS[k][0]) { const [a, ca] = STOPS[k - 1], [b, cb] = STOPS[k], f = (s - a) / (b - a); return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * f))})`; } return `rgb(${STOPS[STOPS.length - 1][1]})`; }
function marginColor(d) { const v = T.D[d] + T.R[d]; return v > 0.5 ? shareColor(T.D[d] / v) : '#bdbdbd'; }
const SH = ['to-number', ['feature-state', 'sh'], -1];
const LEAN = ['case', ['<', SH, 0], '#d9d9d9', ['interpolate', ['linear'], SH, ...STOPS.flatMap(([s, c]) => [s, `rgb(${c})`])]];
const CLEAR = 'rgba(0,0,0,0.01)';
// ---------- theme ----------
let THEME = 'light';
try { THEME = localStorage.getItem('txpainter.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); } catch (e) {}
document.documentElement.dataset.theme = THEME;
const PAL = { light: { line: '#111', thin: 'rgba(40,40,40,0.22)', thin2: 'rgba(40,40,40,0.35)', cty: '#333', lab: '#222', halo: '#fff', faint: 'rgba(120,120,120,0.06)', blank: '#f4f4f2' },
  dark: { line: '#f2f2f2', thin: 'rgba(230,230,230,0.22)', thin2: 'rgba(230,230,230,0.35)', cty: '#c9ced6', lab: '#e8e8e8', halo: '#111', faint: 'rgba(200,200,200,0.07)', blank: '#15181d' } };
let C = PAL[THEME], FAINT = C.faint;
async function loadStyle() {
  let style = null, base = true;
  try { const r = await fetch(THEME === 'dark' ? (CFG.basemapDark || CFG.basemap) : CFG.basemap); if (r.ok) style = await r.json(); } catch (e) {}
  if (!style) { base = false; style = { version: 8, sources: {}, layers: [{ id: 'blank', type: 'background', paint: { 'background-color': C.blank } }] }; msg('Basemap unavailable. County lines only.', 6000); }
  return { style, base };
}
function msg(t, ms) { const m = $('msg'); if (!t) { m.style.display = 'none'; return; } m.textContent = t; m.style.display = 'block'; if (ms) setTimeout(() => { if (m.textContent === t) m.style.display = 'none'; }, ms); }

// ---------- data ----------
async function loadData() {
  const bin = f => fetch(url(f)).then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.arrayBuffer(); });
  const [u, cb, eb, sb, fb, bb] = await Promise.all([fetch(url('units.json')).then(r => r.json()), bin('columns.bin'), bin('edges.bin'), bin('bg_start.bin'), bin('blk_suffix.bin'), bin('blk_columns.bin')]);
  U = u; NB = u.n; NBLK = u.nblk;
  u.columns.forEach((c, k) => { COL[c] = new Float32Array(cb, k * NB * 4, NB); BCOL[c] = new Float32Array(bb, k * NBLK * 4, NBLK); });
  bStart = new Uint32Array(sb); suffix = new Uint16Array(fb);
  blkBG = new Uint32Array(NBLK); for (let i = 0; i < NB; i++) for (let b = bStart[i]; b < bStart[i + 1]; b++) blkBG[b] = i;
  edges = new Uint32Array(eb);
  const ne = edges.length / 2, deg = new Uint32Array(NB + 1);
  for (let e = 0; e < ne; e++) { deg[edges[2 * e] + 1]++; deg[edges[2 * e + 1] + 1]++; }
  adjStart = new Uint32Array(NB + 1); for (let i = 0; i < NB; i++) adjStart[i + 1] = adjStart[i] + deg[i + 1];
  adjNbr = new Uint32Array(2 * ne); adjEdge = new Uint32Array(2 * ne); const fill = adjStart.slice(0, NB);
  for (let e = 0; e < ne; e++) { const a = edges[2 * e], b = edges[2 * e + 1]; adjNbr[fill[a]] = b; adjEdge[fill[a]++] = e; adjNbr[fill[b]] = a; adjEdge[fill[b]++] = e; }
  edgeOn = new Uint8Array(ne); disp = new Uint16Array(NB);
  members = U.counties.map(() => []); for (let i = 0; i < NB; i++) members[U.county[i]].push(i);
  S.asg = new Uint16Array(NB);
  S.basis = U.populations[0]; S.elec = U.elections[0];
  for (const p of U.populations) $('basis').add(new Option((CFG.populationLabels || {})[p] || p, p));
  for (const e of U.elections) $('elec').add(new Option((CFG.electionLabels || {})[e] || e, e));
  worker = new Worker('worker.js'); worker.postMessage({ type: 'init', ids: U.ids, bStart, suffix }); worker.onmessage = onWorker;
}
function bindColumns() { pop = COL[S.basis]; eD = COL[S.elec + '_D']; eR = COL[S.elec + '_R']; bpop = BCOL[S.basis]; bD = BCOL[S.elec + '_D']; bR = BCOL[S.elec + '_R']; }
function recount() {
  T.P.fill(0); T.D.fill(0); T.R.fill(0); let t = 0;
  for (let i = 0; i < NB; i++) { const d = S.asg[i]; t += pop[i];
    if (d !== SPLIT) { T.P[d] += pop[i]; T.D[d] += eD[i]; T.R[d] += eR[i]; }
    else { const v = S.ov.get(i), s = bStart[i]; for (let k = 0; k < v.length; k++) { const dd = v[k]; T.P[dd] += bpop[s + k]; T.D[dd] += bD[s + k]; T.R[dd] += bR[s + k]; } } }
  T.total = t; allDirty = true;
}
// A split block group counts as part of every district it holds, so thin block-level links are not exact here.
function countPieces() {
  pieces.fill(0); const lists = []; for (let d = 0; d <= S.n; d++) lists.push([]);
  const sets = new Map();
  for (let i = 0; i < NB; i++) { const a = S.asg[i]; if (a === SPLIT) { const st = new Set(S.ov.get(i)); sets.set(i, st); for (const d of st) if (d && d <= S.n) lists[d].push(i); } else if (a && a <= S.n) lists[a].push(i); }
  const stamp = new Uint16Array(NB), st = [];
  for (let d = 1; d <= S.n; d++) for (const s0 of lists[d]) { if (stamp[s0] === d) continue; pieces[d]++; stamp[s0] = d; st.push(s0);
    while (st.length) { const x = st.pop(); for (let k = adjStart[x]; k < adjStart[x + 1]; k++) { const y = adjNbr[k]; if (stamp[y] === d) continue; const a = S.asg[y]; if (a === d || (a === SPLIT && sets.get(y).has(d))) { stamp[y] = d; st.push(y); } } } }
}

// ---------- map state ----------
const bgState = (i, s) => map.setFeatureState({ source: 'tx', sourceLayer: 'bg', id: i + 1 }, s);
const blkState = (b, s) => map.setFeatureState({ source: 'blk', sourceLayer: 'blk', id: b + 1 }, s);
function setEdge(e, on) { if (edgeOn[e] === on) return; edgeOn[e] = on; map.setFeatureState({ source: 'tx', sourceLayer: 'edge', id: e + 1 }, { on }); }
function setDisp(i, d, split) {
  disp[i] = d; bgState(i, { d, split });
  for (let k = adjStart[i]; k < adjStart[i + 1]; k++) { const j = adjNbr[k]; setEdge(adjEdge[k], split || S.asg[j] === SPLIT ? 2 : disp[j] !== d ? 1 : 0); }
}
function plurality(i, v) { const w = new Map(), s = bStart[i]; let best = v[0], bw = -1; for (let k = 0; k < v.length; k++) { const x = (w.get(v[k]) || 0) + bpop[s + k] + 1e-3; w.set(v[k], x); if (x > bw) { bw = x; best = v[k]; } } return best; }
function clearBlocks(i) { for (let b = bStart[i]; b < bStart[i + 1]; b++) map.removeFeatureState({ source: 'blk', sourceLayer: 'blk', id: b + 1 }); }
function setBG(i, d) {
  const o = S.asg[i]; if (o === d) return;
  if (o === SPLIT) { const v = S.ov.get(i), s = bStart[i];
    if (S.stroke) S.stroke.push({ i, o, ov: v.slice() });
    for (let k = 0; k < v.length; k++) { const dd = v[k]; T.P[dd] -= bpop[s + k]; T.D[dd] -= bD[s + k]; T.R[dd] -= bR[s + k]; dirtyD.add(dd); }
    S.ov.delete(i); clearBlocks(i);
  } else { if (S.stroke) S.stroke.push({ i, o }); T.P[o] -= pop[i]; T.D[o] -= eD[i]; T.R[o] -= eR[i]; dirtyD.add(o); }
  S.asg[i] = d; T.P[d] += pop[i]; T.D[d] += eD[i]; T.R[d] += eR[i]; dirtyD.add(d); setDisp(i, d, false);
}
function setBlock(b, d) {
  const i = blkBG[b], s = bStart[i], k = b - s; let v = S.ov.get(i);
  const cur = v ? v[k] : S.asg[i]; if (cur === d) return;
  if (S.stroke) S.stroke.push({ b, o: cur });
  if (!v) { const o = S.asg[i]; v = new Uint16Array(bStart[i + 1] - s).fill(o); S.ov.set(i, v); S.asg[i] = SPLIT; for (let x = 0; x < v.length; x++) blkState(s + x, { d: o }); }
  v[k] = d; T.P[cur] -= bpop[b]; T.P[d] += bpop[b]; T.D[cur] -= bD[b]; T.D[d] += bD[b]; T.R[cur] -= bR[b]; T.R[d] += bR[b]; dirtyD.add(cur); dirtyD.add(d);
  let same = true; for (let x = 1; x < v.length; x++) if (v[x] !== v[0]) { same = false; break; }
  if (same) { S.ov.delete(i); S.asg[i] = v[0]; clearBlocks(i); setDisp(i, v[0], false); } else { blkState(b, { d }); setDisp(i, plurality(i, v), true); }
}
function applyAll() {
  map.removeFeatureState({ source: 'blk', sourceLayer: 'blk' });
  for (let i = 0; i < NB; i++) { const a = S.asg[i];
    if (a === SPLIT) { const v = S.ov.get(i), s = bStart[i]; disp[i] = plurality(i, v); bgState(i, { d: disp[i], split: true }); for (let k = 0; k < v.length; k++) blkState(s + k, { d: v[k] }); }
    else { disp[i] = a; bgState(i, { d: a, split: false }); } }
  const ne = edges.length / 2; for (let e = 0; e < ne; e++) { const a = edges[2 * e], b = edges[2 * e + 1]; edgeOn[e] = 9; setEdge(e, S.asg[a] === SPLIT || S.asg[b] === SPLIT ? 2 : disp[a] !== disp[b] ? 1 : 0); }
  recount(); countPieces(); schedule(); refreshMargin(true);
}
function applyLean() { for (let i = 0; i < NB; i++) { const v = eD[i] + eR[i]; bgState(i, { sh: v > 0 ? eD[i] / v : -1 }); } }
// In the margin view a district's colour follows its running share, so the colours are refreshed as totals move.
let marginT = 0;
function refreshMargin(force) { if (S.view !== 'margin' || !S.ready) return; const now = performance.now(); if (!force && now - marginT < 300) return; marginT = now;
  map.setPaintProperty('bg-fill', 'fill-color', matchExpr(FAINT, marginColor)); map.setPaintProperty('blk-fill', 'fill-color', matchExpr(CLEAR, marginColor)); }
const ON = ['to-number', ['feature-state', 'on'], 0];
// Three independent layers: block-group lean underneath, district fill over it, borders on top. Each has its own opacity.
function setView(v) {
  if (v !== 'margin') v = 'dist';
  S.view = v; document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  if (!S.ready) return; const op = +$('op').value / 100, lo = +$('oplean').value / 100, bo = +$('opline').value / 100, fn = v === 'margin' ? marginColor : color;
  map.setPaintProperty('bg-lean', 'fill-opacity', lo);
  map.setPaintProperty('bg-fill', 'fill-color', matchExpr(lo > 0 ? CLEAR : FAINT, fn));
  map.setPaintProperty('bg-fill', 'fill-opacity', ['step', ['zoom'], op, BLKZ, ['case', ['boolean', ['feature-state', 'split'], false], 0, op]]);
  map.setPaintProperty('blk-fill', 'fill-color', matchExpr(CLEAR, fn));
  map.setPaintProperty('blk-fill', 'fill-opacity', op);
  map.setPaintProperty('edge-on', 'line-opacity', ['match', ON, 1, bo, 0]);
  map.setPaintProperty('edge-split', 'line-opacity', ['match', ON, 2, 0.55 * bo, 0]);
  map.setLayoutProperty('blk-line', 'visibility', $('unit').value === 'blk' ? 'visible' : 'none');
  marginT = performance.now();
  try { localStorage.setItem('txpainter.opacity2', JSON.stringify([$('op').value, $('oplean').value, $('opline').value])); } catch (e) {}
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
  const r = rows[d]; if (!r) return; const p = T.P[d], v = T.D[d] + T.R[d], dev = p / ideal - 1, has = p > 0.5;
  r.pop.textContent = fmt(p); r.dev.textContent = has ? (dev >= 0 ? '+' : '') + (100 * dev).toFixed(2) + '%' : '';
  r.dev.className = has && Math.abs(dev) > tol ? 'bad' : ''; r.dem.textContent = v > 0.5 ? (100 * T.D[d] / v).toFixed(1) + '%' : '';
  r.pcs.textContent = pieces[d] > 1 ? pieces[d] : ''; r.pcs.className = pieces[d] > 1 ? 'bad' : '';
  r.tr.className = d === S.cur ? 'cur' : '';
}
function render() {
  const ideal = T.total / S.n, tol = (+$('tol').value || 0) / 100;
  if (allDirty) { for (let d = 1; d <= S.n; d++) drawRow(d, ideal, tol); } else { for (const d of dirtyD) if (d) drawRow(d, ideal, tol); }
  allDirty = false; dirtyD.clear();
  let w50 = 0, w55 = 0, mn = Infinity, mx = -Infinity, drawn = 0, split = 0;
  for (let d = 1; d <= S.n; d++) { const p = T.P[d]; if (p <= 0.5) continue; drawn++; const dev = p / ideal - 1; if (dev < mn) mn = dev; if (dev > mx) mx = dev;
    const v = T.D[d] + T.R[d], sh = v ? T.D[d] / v : 0; if (sh > 0.5) w50++; if (sh > 0.55) w55++; if (pieces[d] > 1) split++; }
  $('sum').innerHTML = `<span>Ideal <b>${fmt(ideal)}</b></span><span>Unassigned <b>${fmt(Math.max(0, T.P[0]))}</b></span><span>Drawn <b>${drawn}</b> of ${S.n}</span><span>Spread <b>${drawn ? (100 * (mx - mn)).toFixed(2) + '%' : 'n/a'}</b></span><span>Dem above 50% <b>${w50}</b></span><span>Dem above 55% <b>${w55}</b></span><span>Not contiguous <b>${split}</b></span><span>Split block groups <b>${S.ov.size}</b></span><span>Paint <b>${S.lastMs.toFixed(1)} ms</b></span>`;
}
function schedule() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; render(); }); }
function select(d) { const o = S.cur; S.cur = d; dirtyD.add(o); dirtyD.add(d); schedule(); if (rows[d]) rows[d].tr.scrollIntoView({ block: 'nearest' }); }

// ---------- painting ----------
const level = () => $('unit').value;
const blocksUsable = () => level() === 'blk' && map.getZoom() >= BLKZ;
function query(pt, r, layer) { return r > 0 ? map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: [layer] }) : map.queryRenderedFeatures(pt, { layers: [layer] }); }
function paintAt(pt) {
  const t0 = performance.now(), r = +$('brush').value, d = S.tool === 'erase' ? 0 : S.cur, only = $('onlyun').checked && S.tool !== 'erase', seen = new Set(), lv = level();
  if (lv === 'blk') {
    if (map.getZoom() < BLKZ) { msg('Zoom in to paint blocks.', 2500); return; }
    for (const x of query(pt, r, 'blk-hit')) { const b = x.id - 1; if (seen.has(b)) continue; seen.add(b);
      if (only) { const i = blkBG[b], v = S.ov.get(i); if (v ? v[b - bStart[i]] : S.asg[i]) continue; } setBlock(b, d); }
  } else for (const x of query(pt, r, 'bg-hit')) { const i = x.id - 1;
    if (lv === 'county') { const k = U.county[i]; if (seen.has(k)) continue; seen.add(k); for (const j of members[k]) { if (only && S.asg[j]) continue; setBG(j, d); } }
    else { if (seen.has(i)) continue; seen.add(i); if (only && S.asg[i]) continue; setBG(i, d); } }
  S.lastMs = performance.now() - t0; schedule(); refreshMargin(false);
}
let hoverT = 0;
function hover(pt) {
  const now = performance.now(); if (now - hoverT < 60 || !S.ready) return; hoverT = now; const h = $('hover');
  if (blocksUsable()) { const f = query(pt, 0, 'blk-hit'); if (f.length) { const b = f[0].id - 1, i = blkBG[b], v = S.ov.get(i), d = v ? v[b - bStart[i]] : S.asg[i], vt = bD[b] + bR[b];
    h.innerHTML = `<b>${U.counties[U.county[i]]} County</b> · block ${U.ids[i]}${String(suffix[b]).padStart(3, '0')}<br>Population ${fmt(bpop[b])} · Dem ${vt > 0.05 ? (100 * bD[b] / vt).toFixed(1) + '%' : 'n/a'} · ${d ? 'District ' + d : 'Unassigned'}`; return; } }
  const f = query(pt, 0, 'bg-hit'); if (!f.length) { h.textContent = 'Hover the map for details'; return; }
  const i = f[0].id - 1, v = eD[i] + eR[i], a = S.asg[i];
  h.innerHTML = `<b>${U.counties[U.county[i]]} County</b> · ${U.ids[i]}<br>Population ${fmt(pop[i])} · Dem ${v > 0.05 ? (100 * eD[i] / v).toFixed(1) + '%' : 'n/a'} · ${a === SPLIT ? 'Split between districts' : a ? 'District ' + a : 'Unassigned'}`;
}
function endStroke() { if (!S.painting) return; S.painting = false; if (S.stroke && S.stroke.length) { S.undo.push(S.stroke); if (S.undo.length > 300) S.undo.shift(); } S.stroke = null; countPieces(); allDirty = true; schedule(); refreshMargin(true); autosave(); }
function undo() {
  const s = S.undo.pop(); if (!s) return;
  for (let k = s.length - 1; k >= 0; k--) { const u = s[k];
    if (u.b !== undefined) setBlock(u.b, u.o);
    else if (u.ov) { setBG(u.i, u.ov[0]); const st = bStart[u.i]; for (let x = 0; x < u.ov.length; x++) if (u.ov[x] !== u.ov[0]) setBlock(st + x, u.ov[x]); }
    else setBG(u.i, u.o); }
  countPieces(); allDirty = true; schedule(); refreshMargin(true); autosave();
}

// ---------- saved plans (IndexedDB) ----------
let dbp = null;
function db() { if (!dbp) dbp = new Promise((res, rej) => { const q = indexedDB.open('txpainter', 1); q.onupgradeneeded = () => q.result.createObjectStore('plans'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); return dbp; }
async function idb(mode, fn) { const d = await db(); return new Promise((res, rej) => { const tx = d.transaction('plans', mode), rq = fn(tx.objectStore('plans')); tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error); }); }
const ovList = () => [...S.ov.entries()].map(([i, v]) => [i, v.slice()]);
const snapshot = () => ({ n: S.n, basis: S.basis, elec: S.elec, asg: S.asg.slice(), ov: ovList(), at: Date.now() });
let saveT = 0;
function autosave() { clearTimeout(saveT); saveT = setTimeout(() => { idb('readwrite', s => s.put(snapshot(), '__autosave')).catch(() => {}); }, 400); }
async function listPlans() { try { const keys = await idb('readonly', s => s.getAllKeys()); const sel = $('pload'); sel.length = 1; for (const k of keys) if (k !== '__autosave') sel.add(new Option(k, k)); } catch (e) {} }
function loadSnapshot(p) {
  if (!p || !p.asg || p.asg.length !== NB) return false;
  const ov = new Map(); for (const [i, v] of (p.ov || [])) { if (v.length !== bStart[i + 1] - bStart[i]) return false; ov.set(i, Uint16Array.from(v)); }
  for (let i = 0; i < NB; i++) if (p.asg[i] === SPLIT && !ov.has(i)) return false;
  S.n = p.n || 31; $('nd').value = S.n; if (U.populations.includes(p.basis)) S.basis = p.basis; if (U.elections.includes(p.elec)) S.elec = p.elec;
  $('basis').value = S.basis; $('elec').value = S.elec; S.asg.set(p.asg); S.ov = ov; S.undo = []; if (S.cur > S.n) S.cur = 1; bindColumns(); buildTable(); return true;
}

// ---------- import / export ----------
function onWorker(e) {
  const m = e.data;
  if (m.type === 'imported') {
    if (!m.lines) { msg('No block rows found in that file.', 6000); return; }
    if (m.max > S.n) { S.n = m.max; $('nd').value = S.n; buildTable(); }
    S.asg.set(m.asg); S.ov = new Map(); let o = 0; for (const i of m.split) { const len = bStart[i + 1] - bStart[i]; S.ov.set(i, m.data.slice(o, o + len)); o += len; }
    S.undo = []; applyAll(); setView(S.view); autosave(); msg(`Imported ${fmt(m.lines)} blocks into ${m.max} districts.` + (m.miss ? ` ${fmt(m.miss)} rows did not match a block.` : ''), 6000);
  } else if (m.type === 'exported') {
    const u = URL.createObjectURL(m.blob), a = document.createElement('a'); a.href = u; a.download = ($('pname').value.trim() || 'painter') + ' block assignments.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); msg(`Exported ${fmt(m.rows)} blocks.`, 4000);
  }
}

// ---------- start ----------
function addLayers(base) {
  map.addSource('tx', { type: 'vector', url: 'pmtiles://' + url('texas.pmtiles') });
  map.addSource('blk', { type: 'vector', url: 'pmtiles://' + (CFG.blockTiles || url('blocks.pmtiles')) });
  // Sit above the basemap's land, water and roads but under its labels: insert before the first label layer that follows the last non-label layer.
  let before; if (base) { const ls = map.getStyle().layers; let last = -1; ls.forEach((l, k) => { if (l.type !== 'symbol') last = k; }); before = ls[last + 1] && ls[last + 1].id; }
  map.addLayer({ id: 'bg-hit', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': CLEAR, 'fill-antialias': false } }, before);
  map.addLayer({ id: 'blk-hit', type: 'fill', source: 'blk', 'source-layer': 'blk', minzoom: BLKZ, paint: { 'fill-color': CLEAR, 'fill-antialias': false } }, before);
  map.addLayer({ id: 'bg-lean', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': LEAN, 'fill-opacity': 1, 'fill-antialias': false } }, before);
  map.addLayer({ id: 'bg-fill', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': matchExpr(FAINT), 'fill-opacity': 0.6, 'fill-antialias': false } }, before);
  map.addLayer({ id: 'blk-fill', type: 'fill', source: 'blk', 'source-layer': 'blk', minzoom: BLKZ, paint: { 'fill-color': matchExpr(CLEAR), 'fill-opacity': 0.6, 'fill-antialias': false } }, before);
  map.addLayer({ id: 'blk-line', type: 'line', source: 'blk', 'source-layer': 'blk', minzoom: 13, layout: { visibility: 'none' }, paint: { 'line-color': C.thin2, 'line-width': 0.4 } }, before);
  map.addLayer({ id: 'edge-thin', type: 'line', source: 'tx', 'source-layer': 'edge', minzoom: 10, paint: { 'line-color': C.thin, 'line-width': 0.4 } }, before);
  map.addLayer({ id: 'cty-line', type: 'line', source: 'tx', 'source-layer': 'cty', paint: { 'line-color': C.cty, 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 10, 1.2] } }, before);
  map.addLayer({ id: 'edge-on', type: 'line', source: 'tx', 'source-layer': 'edge', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.line, 'line-opacity': ['match', ON, 1, 1, 0], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 9, 1.8, 13, 3] } }, before);
  map.addLayer({ id: 'edge-split', type: 'line', source: 'tx', 'source-layer': 'edge', paint: { 'line-color': C.line, 'line-opacity': ['match', ON, 2, 0.55, 0], 'line-width': 1, 'line-dasharray': [2, 2] } }, before);
  if (base) { try { map.addLayer({ id: 'cty-lab', type: 'symbol', source: 'tx', 'source-layer': 'ctyp', minzoom: 6.5, maxzoom: 11, layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': C.lab, 'text-halo-color': C.halo, 'text-halo-width': 1.2 } }); } catch (e) {} }
}
async function setTheme(th) {
  THEME = th; C = PAL[th]; FAINT = C.faint; document.documentElement.dataset.theme = th; $('theme').textContent = th === 'dark' ? 'Light mode' : 'Dark mode';
  try { localStorage.setItem('txpainter.theme', th); } catch (e) {}
  if (!S.ready) return; const { style, base } = await loadStyle();
  S.ready = false; map.setStyle(style, { diff: false });
  map.once('style.load', () => { addLayers(base); S.ready = true; applyLean(); applyAll(); setView(S.view); });
}
async function start() {
  await loadData(); bindColumns(); buildTable(); recount(); render();
  const { style, base } = await loadStyle();
  maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
  map = new maplibregl.Map({ container: 'map', style, bounds: [[-106.8, 25.7], [-93.4, 36.7]], dragRotate: false, boxZoom: false, pitchWithRotate: false, attributionControl: { compact: true } });
  window.painter = { S, T, map, applyAll, applyLean, stats: () => ({ P: T.P, D: T.D, R: T.R, ideal: T.total / S.n, pieces, split: S.ov.size }) };
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('load', async () => {
    addLayers(base);
    try { const p = await idb('readonly', s => s.get('__autosave')); loadSnapshot(p); } catch (e) {}
    S.ready = true; applyLean(); applyAll(); setView(S.view); listPlans();
    map.getCanvas().style.cursor = 'crosshair'; $('hover').textContent = 'Hover the map for details';
  });
  map.on('mousedown', e => {
    if (!S.ready || S.space || S.tool === 'pan' || e.originalEvent.button !== 0) return;
    e.preventDefault();
    if (S.tool === 'pick') { const f = query(e.point, 0, 'bg-hit'); if (f.length) { let d = disp[f[0].id - 1];
        if (blocksUsable()) { const g = query(e.point, 0, 'blk-hit'); if (g.length) { const b = g[0].id - 1, i = blkBG[b], v = S.ov.get(i); d = v ? v[b - bStart[i]] : S.asg[i]; } }
        if (d && d !== SPLIT) select(d); } return; }
    S.painting = true; S.stroke = []; paintAt(e.point);
  });
  map.on('mousemove', e => { if (S.painting) paintAt(e.point); else hover(e.point); });
  window.addEventListener('mouseup', endStroke);
}

// ---------- controls ----------
document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { S.tool = b.dataset.tool; document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x === b)); if (map) map.getCanvas().style.cursor = S.tool === 'pan' ? '' : 'crosshair'; });
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => setView(b.dataset.view));
try { const o = JSON.parse(localStorage.getItem('txpainter.opacity2') || 'null'); if (o) { $('op').value = o[0]; $('oplean').value = o[1]; $('opline').value = o[2]; } } catch (e) {}
for (const id of ['op', 'oplean', 'opline']) $(id).oninput = () => setView(S.view);
$('unit').onchange = () => { setView(S.view); if (level() === 'blk' && map && map.getZoom() < BLKZ) msg('Blocks appear from zoom 12. Zoom in to paint them.', 4000); };
$('tb').onclick = e => { const r = e.target.closest('tr'); if (r) select(+r.dataset.d); };
$('basis').onchange = e => { S.basis = e.target.value; bindColumns(); recount(); schedule(); refreshMargin(true); autosave(); };
$('elec').onchange = e => { S.elec = e.target.value; bindColumns(); recount(); if (S.ready) applyLean(); schedule(); refreshMargin(true); autosave(); };
$('tol').oninput = () => { allDirty = true; schedule(); };
$('nd').onchange = e => {
  const n = Math.max(1, Math.min(MAXD, Math.round(+e.target.value) || 31)); e.target.value = n; S.n = n;
  for (let i = 0; i < NB; i++) if (S.asg[i] !== SPLIT && S.asg[i] > n) S.asg[i] = 0;
  for (const [i, v] of [...S.ov]) { for (let k = 0; k < v.length; k++) if (v[k] > n) v[k] = 0; if (v.every(x => x === v[0])) { S.ov.delete(i); S.asg[i] = v[0]; } }
  if (S.cur > n) S.cur = n; S.undo = []; buildTable(); if (S.ready) { applyAll(); setView(S.view); } autosave();
};
$('undo').onclick = undo;
$('theme').textContent = THEME === 'dark' ? 'Light mode' : 'Dark mode';
$('theme').onclick = () => setTheme(THEME === 'dark' ? 'light' : 'dark');
let clrArm = 0;
$('clr').onclick = e => { const now = Date.now(); if (now - clrArm > 4000) { clrArm = now; e.target.textContent = 'Click again to clear'; setTimeout(() => { e.target.textContent = 'Clear all'; }, 4000); return; }
  clrArm = 0; e.target.textContent = 'Clear all'; S.asg.fill(0); S.ov = new Map(); S.undo = []; if (S.ready) applyAll(); autosave(); };
$('imp').onclick = () => $('impf').click();
$('impf').onchange = e => { const f = e.target.files[0]; if (!f) return; msg('Reading ' + f.name); f.text().then(text => worker.postMessage({ type: 'import', text })); e.target.value = ''; };
$('exp').onclick = () => { msg('Building export'); worker.postMessage({ type: 'export', asg: S.asg.slice(), ov: ovList() }); };
$('psave').onclick = async () => { const k = $('pname').value.trim(); if (!k) { msg('Type a plan name first.', 4000); return; } await idb('readwrite', s => s.put(snapshot(), k)); await listPlans(); $('pload').value = k; msg('Saved ' + k + '.', 3000); };
$('pload').onchange = async e => { const k = e.target.value; if (!k) return; const p = await idb('readonly', s => s.get(k)); if (loadSnapshot(p)) { $('pname').value = k; applyLean(); applyAll(); setView(S.view); autosave(); msg('Loaded ' + k + '.', 3000); } };
$('pdel').onclick = async () => { const k = $('pload').value; if (!k) { msg('Choose a saved plan to delete.', 4000); return; } await idb('readwrite', s => s.delete(k)); await listPlans(); msg('Deleted ' + k + '.', 3000); };
window.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'range') return;
  if (e.code === 'Space') { S.space = true; e.preventDefault(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
  else if (e.key === '[') $('brush').value = Math.max(0, +$('brush').value - 4);
  else if (e.key === ']') $('brush').value = Math.min(60, +$('brush').value + 4);
  else if (e.key === 'ArrowDown') { e.preventDefault(); select(Math.min(S.n, S.cur + 1)); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); select(Math.max(1, S.cur - 1)); }
});
window.addEventListener('keyup', e => { if (e.code === 'Space') S.space = false; });
start().catch(e => { msg('Could not start: ' + e.message); console.error(e); });
})();

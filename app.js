// app.js: Texas district painter.
// Shapes come from pre-cut vector tiles. District colours and borders are feature-state, so painting never
// re-uploads geometry. A precinct holds one district, or is "split" and carries a district per block.
// Blocks are only drawn for the precinct being edited (the focus), fetched on demand from the block tiles.
// Totals are running sums.
(() => {
const CFG = window.PAINTER_CONFIG;
const $ = id => document.getElementById(id);
const fmt = n => Math.round(n).toLocaleString('en-US');
const url = f => new URL(CFG.dataBase + f, location.href).href;
const MAXD = 200, SPLIT = 65535, BLKZ = 12;

const S = { n: 31, cur: 1, tool: 'paint', view: 'dist', basis: null, elec: null, asg: null, ov: new Map(), undo: [], redo: [], stroke: null,
  space: false, painting: false, ready: false, lastMs: 0, locked: new Uint8Array(MAXD + 1), strokeErase: false };
let U, NB, NBLK, COL = {}, BCOL = {}, pop, eD, eR, bpop, bD, bR, bStart, bgeoid, area, bbox, blkBG, PM, edges, adjStart, adjNbr, adjEdge, edgeOn, disp, members, map, worker;
const T = { P: new Float64Array(MAXD + 1), D: new Float64Array(MAXD + 1), R: new Float64Array(MAXD + 1), total: 0 };
let pieces = new Uint16Array(MAXD + 1);
const dirtyD = new Set(); let allDirty = true, raf = 0;

function color(d) { let h = (d * 137.508) % 360; const near = (x, c) => Math.abs(((x - c + 540) % 360) - 180) < 15; if (near(h, 6) || near(h, 208)) h = (h + 34) % 360;
  const dk = typeof THEME !== 'undefined' && THEME === 'dark', l = (dk ? 62 : 58) + (d % 3 === 0 ? -9 : d % 3 === 1 ? 0 : 8), s = (dk ? 50 : 55) + (d % 2 ? 8 : -4); return `hsl(${h.toFixed(0)},${s}%,${l}%)`; }
function matchExpr(empty, fn) { const e = ['match', ['coalesce', ['feature-state', 'd'], 0]]; for (let d = 1; d <= S.n; d++) e.push(d, (fn || color)(d)); e.push(empty); return e; }
// Partisan scale, shared by the block-group lean view and the district margin view.
const STOPS = [[0.15, [169, 48, 46]], [0.30, [201, 87, 74]], [0.40, [227, 154, 126]], [0.45, [243, 210, 191]], [0.5, [244, 241, 234]], [0.55, [203, 221, 234]], [0.60, [141, 181, 214]], [0.70, [74, 136, 189]], [0.85, [42, 96, 158]]];
function shareColor(s) { if (s <= STOPS[0][0]) return `rgb(${STOPS[0][1]})`; for (let k = 1; k < STOPS.length; k++) if (s <= STOPS[k][0]) { const [a, ca] = STOPS[k - 1], [b, cb] = STOPS[k], f = (s - a) / (b - a); return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * f))})`; } return `rgb(${STOPS[STOPS.length - 1][1]})`; }
function marginColor(d) { const v = T.D[d] + T.R[d]; return v > 0.5 ? shareColor(T.D[d] / v) : '#c9c5bc'; }
const SH = ['to-number', ['feature-state', 'sh'], -1];
const LEAN = ['case', ['<', SH, 0], '#d9d9d9', ['interpolate', ['linear'], SH, ...STOPS.flatMap(([s, c]) => [s, `rgb(${c})`])]];
const CLEAR = 'rgba(0,0,0,0.01)';
// ---------- theme ----------
let THEME = 'light';
try { THEME = localStorage.getItem('txpainter.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); } catch (e) {}
document.documentElement.dataset.theme = THEME;
const PAL = { light: { line: '#14213a', thin: 'rgba(20,33,58,0.22)', thin2: 'rgba(20,33,58,0.35)', cty: '#14213a', lab: '#14213a', halo: '#fbf9f4', faint: 'rgba(20,33,58,0.05)', empty: 'rgba(255,255,255,0.75)', blank: '#f1ede4' },
  dark: { line: '#f3efe6', thin: 'rgba(243,239,230,0.24)', thin2: 'rgba(243,239,230,0.36)', cty: '#aab6cc', lab: '#f3efe6', halo: '#0e1626', faint: 'rgba(243,239,230,0.06)', empty: 'rgba(22,33,58,0.8)', blank: '#0a101c' } };
let C = PAL[THEME], FAINT = C.faint, BASE = 'plain';
try { BASE = localStorage.getItem('txpainter.base') || 'plain'; } catch (e) {}
// Street background: keep motorways as drawn, fade the other main roads, drop local streets, paths, rail and their names.
function calmRoads(style) {
  const drop = /service_track|minor|street|path|one_way|rail|road_area|aeroway_taxiway/, out = [];
  for (const l of style.layers) {
    const sl = l['source-layer'];
    if (sl === 'transportation' || sl === 'aeroway') {
      if (drop.test(l.id) || (/link/.test(l.id) && !/motorway_link/.test(l.id))) continue;
      if (l.type === 'line' && /secondary_tertiary/.test(l.id)) { l.minzoom = Math.max(l.minzoom || 0, 11); l.paint = Object.assign({}, l.paint, { 'line-opacity': 0.35 }); }
      else if (l.type === 'line' && /trunk_primary/.test(l.id)) l.paint = Object.assign({}, l.paint, { 'line-opacity': 0.6 });
    }
    if (sl === 'transportation_name') {
      if (l.id === 'highway-name-path' || l.id === 'highway-name-minor') continue;
      if (l.id === 'highway-name-major') l.minzoom = Math.max(l.minzoom || 0, 12);
    }
    out.push(l);
  }
  style.layers = out;
}
async function loadStyle() {
  let style = null, base = true;
  try { const r = await fetch(BASE === 'streets' ? (CFG.basemapStreets || CFG.basemap) : THEME === 'dark' ? (CFG.basemapDark || CFG.basemap) : CFG.basemap); if (r.ok) style = await r.json(); } catch (e) {}
  if (style && BASE === 'streets') calmRoads(style);
  if (!style) { base = false; style = { version: 8, sources: {}, layers: [{ id: 'blank', type: 'background', paint: { 'background-color': C.blank } }] }; msg('Basemap unavailable. County lines only.', 6000); }
  return { style, base };
}
function msg(t, ms) { const m = $('msg'); if (!t) { m.style.display = 'none'; return; } m.textContent = t; m.style.display = 'block'; if (ms) setTimeout(() => { if (m.textContent === t) m.style.display = 'none'; }, ms); }

// ---------- data ----------
async function loadData() {
  const bin = f => fetch(url(f)).then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.arrayBuffer(); });
  const [u, cb, eb, sb, fb, bb, ab, xb] = await Promise.all([fetch(url('units.json')).then(r => r.json()), bin('columns.bin'), bin('edges.bin'), bin('unit_start.bin'), bin('blk_geoid.bin'), bin('blk_columns.bin'), bin('area.bin'), bin('bbox.bin')]);
  U = u; NB = u.n; NBLK = u.nblk;
  u.columns.forEach((c, k) => { COL[c] = new Float32Array(cb, k * NB * 4, NB); BCOL[c] = new Float32Array(bb, k * NBLK * 4, NBLK); });
  bStart = new Uint32Array(sb); bgeoid = new Float64Array(fb); area = new Float32Array(ab); bbox = new Float32Array(xb);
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
  // More contests: precinct totals in one file, spread over a split precinct's blocks by each block's weight.
  try { const [ej, eb2, wb] = await Promise.all([fetch(url('elections.json')).then(r => r.ok ? r.json() : null), bin('elections.bin'), bin('blk_weight.bin')]);
    if (ej && ej.n === NB) { BW = new Float32Array(wb); ej.elections.forEach((m, k) => { COL[m.id + '_D'] = new Float32Array(eb2, 2 * k * NB * 4, NB); COL[m.id + '_R'] = new Float32Array(eb2, (2 * k + 1) * NB * 4, NB); U.elections.push(m.id); EMETA[m.id] = m; }); } } catch (e) { console.warn('extra elections not loaded', e); }
  const sel = $('elec'), groups = new Map(), pct = (D, R) => D + R > 0 ? ' · ' + (100 * D / (D + R)).toFixed(1) + '%' : '';
  const groupOf = name => { if (!groups.has(name)) { const g = document.createElement('optgroup'); g.label = name; sel.appendChild(g); groups.set(name, g); } return groups.get(name); };
  for (const e of U.elections) { const m = EMETA[e]; let D = 0, R = 0; if (!m) { const cd = COL[e + '_D'], cr = COL[e + '_R']; for (let i = 0; i < NB; i++) { D += cd[i]; R += cr[i]; } }
    groupOf(m ? m.group : 'Composites').appendChild(new Option(m ? (m.group === 'Composites' ? '' : m.year + ' ') + m.label + pct(m.D, m.R) : ((CFG.electionLabels || {})[e] || e) + pct(D, R), e)); }
  worker = new Worker('worker.js'); worker.postMessage({ type: 'init', ids: U.ids, bStart, geoid: bgeoid }); worker.onmessage = onWorker;
}
let BW = null, LAZY = null; const EMETA = {};
// Block votes for a contest stored by precinct: the precinct's votes times each block's weight. One contest is kept at a time.
function blockVotes(e) {
  if (LAZY && LAZY.e === e) return LAZY; const D = new Float32Array(NBLK), R = new Float32Array(NBLK), cd = COL[e + '_D'], cr = COL[e + '_R'];
  for (let b = 0; b < NBLK; b++) { const i = blkBG[b], w = BW[b]; D[b] = cd[i] * w; R[b] = cr[i] * w; }
  return LAZY = { e, D, R };
}
function bindColumns() { pop = COL[S.basis]; eD = COL[S.elec + '_D']; eR = COL[S.elec + '_R']; bpop = BCOL[S.basis];
  if (BCOL[S.elec + '_D']) { bD = BCOL[S.elec + '_D']; bR = BCOL[S.elec + '_R']; } else { const v = blockVotes(S.elec); bD = v.D; bR = v.R; } }
function recount() {
  T.P.fill(0); T.D.fill(0); T.R.fill(0); let t = 0;
  for (let i = 0; i < NB; i++) { const d = S.asg[i]; t += pop[i];
    if (d !== SPLIT) { T.P[d] += pop[i]; T.D[d] += eD[i]; T.R[d] += eR[i]; }
    else { const v = S.ov.get(i), s = bStart[i]; for (let k = 0; k < v.length; k++) { const dd = v[k]; T.P[dd] += bpop[s + k]; T.D[dd] += bD[s + k]; T.R[dd] += bR[s + k]; } } }
  // With a limit on, unassigned people outside the area are not part of the plan.
  if (LIM.on) for (let i = 0; i < NB; i++) { const u = LIM.u[i]; if (u === 2) continue; const a = S.asg[i], s = bStart[i], e = bStart[i + 1];
    if (a === 0 && u === 0) { T.P[0] -= pop[i]; T.D[0] -= eD[i]; T.R[0] -= eR[i]; t -= pop[i]; }
    else if (a === 0 || a === SPLIT) { const v = a === SPLIT ? S.ov.get(i) : null; for (let b = s; b < e; b++) if (!LIM.blk[b] && (!v || !v[b - s])) { T.P[0] -= bpop[b]; T.D[0] -= bD[b]; T.R[0] -= bR[b]; t -= bpop[b]; } } }
  T.total = t; allDirty = true;
}
// Limit: restrict the plan to one county or one city. Painting cannot leave it, and population outside it is not
// counted, so the ideal is the area's population divided by the number of districts.
const LIM = { on: false, kind: '', name: '', blk: null, u: null }; let PLACES = [], BPLACE = null;
async function setLimit(text, quiet) {
  text = (text || '').trim(); const was = LIM.u; let kind = '', k = -1;
  if (text) { const lc = text.toLowerCase().replace(/\s+/g, ' '), all = U.counties.map((c, j) => ({ n: c + ' County', kind: 'county', k: j })).concat(PLACES.map((c, j) => ({ n: c, kind: 'city', k: j })));
    // exact name first (a bare "Tarrant" means the county when no city has that name), then anything starting with what was typed
    let hit = all.filter(o => o.n.toLowerCase() === lc); if (!hit.length) hit = all.filter(o => o.kind === 'county' && o.n.toLowerCase() === lc + ' county'); if (!hit.length) hit = all.filter(o => o.n.toLowerCase().startsWith(lc));
    const note = $('limnote');
    if (hit.length !== 1) { const t = hit.length ? `"${text}" matches ${hit.length}: ${hit.slice(0, 6).map(o => o.n).join(', ')}${hit.length > 6 ? '…' : ''}. Type more of the name.` : `No county or city starts with "${text}".`; note.textContent = t; note.className = 'cap bad'; msg(t, 6000); return; }
    kind = hit[0].kind; k = hit[0].k; }
  if (kind === 'city' && !BPLACE) { msg('Loading city boundaries…'); BPLACE = new Uint16Array(await (await fetch(url('blk_place.bin'))).arrayBuffer()); }
  if (!kind) { LIM.on = false; LIM.kind = LIM.name = ''; LIM.blk = LIM.u = null; }
  else { const blk = new Uint8Array(NBLK), u = new Uint8Array(NB);
    for (let i = 0; i < NB; i++) { const s = bStart[i], e = bStart[i + 1]; let n = 0; if (kind === 'county') { if (U.county[i] === k) { n = e - s; blk.fill(1, s, e); } } else for (let b = s; b < e; b++) if (BPLACE[b] === k + 1) { blk[b] = 1; n++; }
      u[i] = n === 0 ? 0 : n === e - s ? 2 : 1; }
    LIM.on = true; LIM.kind = kind; LIM.name = kind === 'county' ? U.counties[k] + ' County' : PLACES[k]; LIM.blk = blk; LIM.u = u; }
  try { localStorage.setItem('usaredraw.limit', LIM.name); } catch (e) {}
  $('limit').value = LIM.name; $('limnote').className = 'cap'; limPaint(was); recount(); countPieces(); schedule(); scheduleLabels();
  if (LIM.on && !quiet) { const us = []; for (let i = 0; i < NB; i++) if (LIM.u[i]) us.push(i); map.fitBounds(boundsOf(us), { padding: 60, duration: 600 }); msg(`Limited to ${LIM.name}: ${fmt(T.total)} people, ideal ${fmt(T.total / S.n)} for ${S.n} districts. Everything outside is dimmed and cannot be painted.`, 8000); }
  else if (!quiet) msg('Limit removed.', 2500);
  $('limnote').textContent = LIM.on ? `Limited to ${LIM.name}: ${fmt(T.total)} people counted, ideal ${fmt(T.total / S.n)}.` : '';
}
function limPaint(was) { if (!map || !map.getLayer('bg-mask')) return; for (let i = 0; i < NB; i++) { const o = LIM.on && LIM.u[i] === 0, w = !!was && was[i] === 0; if (o !== w || (!was && o)) bgState(i, { out: o }); } }
// A split precinct counts as part of every district it holds, so thin block-level links are not exact here.
// District numbers on the map: one label per district, on the precinct nearest its population centre.
let labT = 0;
function scheduleLabels() { clearTimeout(labT); labT = setTimeout(drawLabels, 150); }
function drawLabels() {
  const src = map && map.getSource('dlab'); if (!src || !S.ready) return; const feats = [];
  if ($('dlabels').checked) { const n = S.n + 1, sx = new Float64Array(n), sy = new Float64Array(n), sw = new Float64Array(n), best = new Int32Array(n).fill(-1), bd = new Float64Array(n).fill(Infinity);
    const dOf = i => { const d = S.asg[i] === SPLIT ? disp[i] : S.asg[i]; return d > 0 && d <= S.n ? d : 0; };
    for (let i = 0; i < NB; i++) { const d = dOf(i); if (!d) continue; const w = pop[i] + 1; sx[d] += w * (bbox[4 * i] + bbox[4 * i + 2]) / 2; sy[d] += w * (bbox[4 * i + 1] + bbox[4 * i + 3]) / 2; sw[d] += w; }
    for (let i = 0; i < NB; i++) { const d = dOf(i); if (!d) continue; const x = (bbox[4 * i] + bbox[4 * i + 2]) / 2 - sx[d] / sw[d], y = (bbox[4 * i + 1] + bbox[4 * i + 3]) / 2 - sy[d] / sw[d], q = x * x + y * y; if (q < bd[d]) { bd[d] = q; best[d] = i; } }
    for (let d = 1; d < n; d++) if (best[d] >= 0) { const i = best[d]; feats.push({ type: 'Feature', properties: { n: String(d) }, geometry: { type: 'Point', coordinates: [(bbox[4 * i] + bbox[4 * i + 2]) / 2, (bbox[4 * i + 1] + bbox[4 * i + 3]) / 2] } }); } }
  src.setData({ type: 'FeatureCollection', features: feats });
}
function countPieces() { scheduleLabels(); houseTally(S.ready && !!HOUSE.st); checkFind(); if (GOALS.out && !$('w-goals').hidden) drawGoals();
  pieces.fill(0); const lists = []; for (let d = 0; d <= S.n; d++) lists.push([]);
  const sets = new Map();
  for (let i = 0; i < NB; i++) { const a = S.asg[i]; if (a === SPLIT) { const st = new Set(S.ov.get(i)); sets.set(i, st); for (const d of st) if (d && d <= S.n) lists[d].push(i); } else if (a && a <= S.n) lists[a].push(i); }
  const stamp = new Uint16Array(NB), st = [];
  for (let d = 1; d <= S.n; d++) for (const s0 of lists[d]) { if (stamp[s0] === d) continue; pieces[d]++; stamp[s0] = d; st.push(s0);
    while (st.length) { const x = st.pop(); for (let k = adjStart[x]; k < adjStart[x + 1]; k++) { const y = adjNbr[k]; if (stamp[y] === d) continue; const a = S.asg[y]; if (a === d || (a === SPLIT && sets.get(y).has(d))) { stamp[y] = d; st.push(y); } } } }
}

// Connected groups of precincts that hold district d (0 = unassigned), each with its population in d.
function groupsOf(d) {
  const seen = new Uint8Array(NB), out = [], st = [];
  const popIn = i => { if (S.asg[i] !== SPLIT) return pop[i]; const v = S.ov.get(i), s = bStart[i]; let t = 0; for (let k = 0; k < v.length; k++) if (v[k] === d) t += bpop[s + k]; return t; };
  for (let i = 0; i < NB; i++) { if (seen[i] || !unitHas(i, d)) continue; const g = { d, units: [], pop: 0 }; seen[i] = 1; st.push(i);
    while (st.length) { const x = st.pop(); g.units.push(x); g.pop += popIn(x); for (let k = adjStart[x]; k < adjStart[x + 1]; k++) { const y = adjNbr[k]; if (!seen[y] && unitHas(y, d)) { seen[y] = 1; st.push(y); } } }
    out.push(g); }
  return out;
}
// Strays: small unassigned pockets and small cut-off pieces of a district. Each is judged on its population and on
// how it sits: what share of its surroundings is one district, and how its vote share and density compare with that
// district's precincts beside it. Clear accidents are assigned and outlined until confirmed; anything that could be a
// deliberate gap is outlined and left alone.
const STRAY = { items: [], cap: 0 };
function boundsOf(units) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const i of units) { x0 = Math.min(x0, bbox[4 * i]); y0 = Math.min(y0, bbox[4 * i + 1]); x1 = Math.max(x1, bbox[4 * i + 2]); y1 = Math.max(y1, bbox[4 * i + 3]); } return [[x0, y0], [x1, y1]]; }
function strayJudge(g) {
  const d = g.d, G = new Set(g.units), tally = new Map(), add = (k, w) => tally.set(k, (tally.get(k) || 0) + w); let D = 0, R = 0, ar = 0, whole = true;
  for (const x of g.units) {
    if (S.asg[x] === SPLIT) { whole = false; const v = S.ov.get(x), st = bStart[x], oth = new Set(); for (let k = 0; k < v.length; k++) { if (v[k] === d) { D += bD[st + k]; R += bR[st + k]; } else oth.add(v[k]); } for (const o of oth) add(o, 2); }
    else { D += eD[x]; R += eR[x]; ar += area[x]; }
    for (let k = adjStart[x]; k < adjStart[x + 1]; k++) { const y = adjNbr[k]; if (G.has(y)) continue; if (S.asg[y] === SPLIT) { const u = [...new Set(S.ov.get(y))]; for (const o of u) add(o, 1 / u.length); } else add(S.asg[y], 1); } }
  let tot = 0, to = 0, tw = 0, second = 0, sw = 0; for (const [k, w] of tally) { if (k === d) continue; tot += w; if (!k || k > S.n) continue; if (w > tw) { second = to; sw = tw; to = k; tw = w; } else if (w > sw) { second = k; sw = w; } }
  const it = { d, to, units: g.units.slice(), pop: g.pop, why: '', sure: false, status: '' }; if (!to) return null;
  const share = tw / tot, v = D + R, sh = v > 0 ? D / v : NaN; let nD = 0, nR = 0, nP = 0, nA = 0;
  for (const x of g.units) for (let k = adjStart[x]; k < adjStart[x + 1]; k++) { const y = adjNbr[k]; if (!G.has(y) && S.asg[y] === to) { nD += eD[y]; nR += eR[y]; nP += pop[y]; nA += area[y]; } }
  if (nD + nR < 1) { nD = T.D[to]; nR = T.R[to]; nA = 0; } const nsh = nD + nR > 0 ? nD / (nD + nR) : NaN, gap = v >= 20 && !isNaN(nsh) ? 100 * (sh - nsh) : 0;
  const dens = whole && ar > 0 && nA > 0 && g.pop >= 50 && nP > 0 ? (g.pop / ar) / (nP / nA) : 1;
  if (S.locked[to] || (d && S.locked[d])) it.why = `District ${S.locked[to] ? to : d} is locked`;
  else if (share < 0.6) it.why = second ? `sits between Districts ${to} and ${second}` : `only ${Math.round(100 * share)}% of its edge is District ${to}; the rest is unassigned`;
  else if (Math.abs(gap) > 12) it.why = `${Math.abs(gap).toFixed(0)} points more ${gap > 0 ? 'Democratic' : 'Republican'} than District ${to} beside it`;
  else if (dens > 5 || dens < 0.2) it.why = `much ${dens > 1 ? 'denser' : 'sparser'} than District ${to} beside it`;
  else it.sure = true;
  return it;
}
// Move an item's precincts or blocks from one district to another, as one undoable step.
function strayMove(it, from, to) {
  S.stroke = [];
  for (const x of it.units) { if (S.asg[x] === SPLIT) { const v = S.ov.get(x), st = bStart[x], bs = []; for (let k = 0; k < v.length; k++) if (v[k] === from) bs.push(st + k); for (const b of bs) setBlock(b, to); } else if (S.asg[x] === from) setBG(x, to); }
  const r = S.stroke; S.stroke = null; return r;
}
function strayCommit(recs) { if (recs.length) { recs.t = performance.now(); S.undo.push(recs); if (S.undo.length > 300) S.undo.shift(); S.redo = []; } countPieces(); allDirty = true; schedule(); refreshMargin(true); schedulePieces(); autosave(); }
function strayPaint() { if (!map || !map.getLayer('bg-stray')) return; const want = new Map(); for (const it of STRAY.items) for (const x of it.units) want.set(x, it.status === 'fixed' ? 1 : 2);
  for (const x of STRAY.lit || []) if (!want.has(x)) bgState(x, { stray: 0 }); for (const [x, k] of want) bgState(x, { stray: k }); STRAY.lit = [...want.keys()]; }
function strayScan() {
  const ideal = T.total / S.n, cap = STRAY.cap = Math.max(0, +$('straycap').value || 0), found = [];
  for (let d = 0; d <= S.n; d++) { const gs = groupsOf(d); if (d) { if (gs.length < 2) continue; gs.sort((p, q) => q.pop - p.pop || q.units.length - p.units.length); gs.shift(); }
    for (const g of gs) { if (g.pop > cap) continue; const it = strayJudge(g); if (it) found.push(it); } }
  const all = []; let nf = 0, pf = 0, nl = 0;
  for (const it of found) { if (it.sure) { const r = strayMove(it, it.d, it.to); if (r.length) { all.push(...r); it.status = 'fixed'; nf++; pf += it.pop; } else continue; } else { it.status = 'left'; nl++; } }
  STRAY.items = found.filter(it => it.status); strayCommit(all); strayPaint(); drawStray();
  msg(nf || nl ? `Strays: assigned ${nf} (${fmt(pf)} people)${nl ? `, left ${nl} alone as possibly deliberate` : ''}. Outlined on the map until you confirm them.` : 'No strays found at this size.', 9000);
}
function strayAct(k, act) {
  const it = STRAY.items[k]; if (!it) return;
  if (act === 'jump') { map.fitBounds(boundsOf(it.units), { padding: 160, maxZoom: 14, duration: 500 }); return; }
  if (act === 'revert') strayCommit(strayMove(it, it.to, it.d));
  if (act === 'assign') { strayCommit(strayMove(it, it.d, it.to)); }
  STRAY.items.splice(k, 1); strayPaint(); drawStray(); schedule();
}
function drawStray() {
  const el = $('straybody'); if (!el) return; const fx = STRAY.items.filter(it => it.status === 'fixed'), lf = STRAY.items.filter(it => it.status === 'left');
  const what = it => `${it.d ? 'Piece of District ' + it.d : 'Unassigned'} · ${plural(it.units.length, 'precinct')}${it.units.some(x => S.asg[x] === SPLIT) ? ' (blocks)' : ''} · ${fmt(it.pop)} people`;
  const row = (it, body, btns) => `<div class="sr" data-k="${STRAY.items.indexOf(it)}"><div class="st" data-a="jump" title="Show on the map">${body}</div><div class="sb">${btns}</div></div>`;
  let h = '';
  if (fx.length) h += `<div class="heading">Assigned, waiting for you <button data-a="keepall">Keep all</button></div>` + fx.map(it => row(it, `${what(it)} <b>→ District ${it.to}</b>`, `<button data-a="keep">Keep</button><button data-a="revert">Put back</button>`)).join('');
  if (lf.length) h += `<div class="heading" style="margin-top:8px">Left alone, could be deliberate</div>` + lf.map(it => row(it, `${what(it)}<br><span class="cap">${it.why}</span>`, `<button data-a="assign">Assign to ${it.to}</button><button data-a="keep">Leave</button>`)).join('');
  el.innerHTML = h || '<div class="cap">Nothing waiting. Scan to look for small unassigned pockets and small cut-off pieces of districts.</div>';
}
// Jump through problem spots one click at a time, as DRA does.
const FIND = { nc: -1, un: -1 }; let findMark = null, findWhat = null;
// Take the marker away once the spot it points at is fixed: the stray piece rejoined or reassigned, or the pocket filled.
function checkFind() {
  if (!findMark || !findWhat) return; const { kind, d, units } = findWhat; let open = false;
  if (kind === 'cr') open = !!(HOUSE.on && HOUSE.st && HOUSE.st[findWhat.k].n);
  else if (kind === 'un') open = units.some(i => unitHas(i, 0));
  else { const left = units.filter(i => unitHas(i, d)); if (left.length) { const g = groupsOf(d); if (g.length > 1) { g.sort((p, q) => q.pop - p.pop || q.units.length - p.units.length); const main = new Set(g[0].units); open = left.some(i => !main.has(i)); } } }
  if (!open) { findMark.remove(); findMark = null; findWhat = null; msg(''); }
}
function findNext(kind) {
  let list = [];
  if (kind === 'nc') { for (let d = 1; d <= S.n; d++) { const g = groupsOf(d); if (g.length < 2) continue; g.sort((p, q) => q.pop - p.pop || q.units.length - p.units.length); for (let k = 1; k < g.length; k++) list.push(g[k]); } }
  else { list = groupsOf(0); list.sort((p, q) => p.units.length - q.units.length || p.pop - q.pop); }
  if (findMark) { findMark.remove(); findMark = null; findWhat = null; }
  if (!list.length) { FIND[kind] = -1; msg(kind === 'nc' ? 'Every district is in one piece.' : 'Nothing is unassigned.', 3000); return; }
  const at = FIND[kind] = (FIND[kind] + 1) % list.length, g = list[at];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const i of g.units) { x0 = Math.min(x0, bbox[4 * i]); y0 = Math.min(y0, bbox[4 * i + 1]); x1 = Math.max(x1, bbox[4 * i + 2]); y1 = Math.max(y1, bbox[4 * i + 3]); }
  map.fitBounds([[x0, y0], [x1, y1]], { padding: 140, maxZoom: 14, duration: 500 });
  const el = document.createElement('div'); el.className = 'findmark'; findMark = new maplibregl.Marker({ element: el }).setLngLat([(x0 + x1) / 2, (y0 + y1) / 2]).addTo(map); findWhat = { kind, d: g.d, units: g.units.slice() };
  const part = g.units.some(i => S.asg[i] === SPLIT) ? ', part at block level' : '', n = g.units.length;
  msg(`${kind === 'nc' ? 'District ' + g.d + ' stray piece' : 'Unassigned'} ${at + 1} of ${list.length} · ${fmt(n)} precinct${n > 1 ? 's' : ''}${part} · population ${fmt(g.pop)}`, 8000);
}

// ---------- goals: pack, mid and reach targets for either party ----------
// Sort precincts from the other party's best to this party's best. The first P districts' worth of people, plus a slack,
// is what a pack can be. The votes left over, shared among the other seats, are what those seats can average.
const GOALS = { party: 'D', reach: 2, rfloor: 0.51, slack: 0.025, seats: 0, key: '', out: null };
try { Object.assign(GOALS, JSON.parse(localStorage.getItem('usaredraw.goals') || '{}'), { key: '', out: null }); } catch (e) {}
function goalRow(P, floor) {
  const n = S.n, W = n - P, ideal = T.total / n, G = GOALS; let lo = 0, hi = NB - 1; const want = P * ideal;
  while (lo < hi) { const m = (lo + hi) >> 1; if (G.cp[m] < want) lo = m + 1; else hi = m; }
  const t = P ? G.cT[lo] : 0, pack = P ? G.cA[lo] / Math.max(1, t) + G.slack : 0, avail = (G.totA - pack * t) / Math.max(1, G.totT - t), kr = Math.min(G.reach, W), need = ((W - kr) * floor + kr * G.rfloor) / W;
  return { P, W, pack, avail, need, spare: avail - need, reach: kr, mid: W - kr };
}
function goalCompute() {
  if (!S.ready) return; const G = GOALS, RP = G.party === 'R', key = S.elec + '|' + S.basis + '|' + G.party, floor = Math.min(0.7, Math.max(0.5, (+$('floor').value || 55) / 100));
  if (G.key !== key) { const A = RP ? eR : eD, B = RP ? eD : eR, sh = new Float32Array(NB), ord = new Uint32Array(NB); for (let i = 0; i < NB; i++) { ord[i] = i; const v = A[i] + B[i]; sh[i] = v > 0 ? A[i] / v : 0.5; }
    ord.sort((x, y) => sh[x] - sh[y]); G.cp = new Float64Array(NB); G.cA = new Float64Array(NB); G.cT = new Float64Array(NB); let p = 0, av = 0, tv = 0;
    for (let k = 0; k < NB; k++) { const i = ord[k]; p += pop[i]; av += A[i]; tv += A[i] + B[i]; G.cp[k] = p; G.cA[k] = av; G.cT[k] = tv; } G.totA = av; G.totT = tv; G.key = key; }
  const sig = [key, S.n, floor, G.reach, G.rfloor, G.slack, G.seats, T.total].join('|'); if (sig === G.sig && G.out) { if (!$('w-goals').hidden && !S.painting) drawGoals(); return; } G.sig = sig;
  const rows = []; for (let P = 0; P < S.n; P++) rows.push(goalRow(P, floor));
  let pick = G.seats ? rows.find(r => r.W === G.seats) : rows.find(r => r.spare >= 0); if (!pick) pick = rows[rows.length - 1];
  G.out = { rows, pick, pack: pick.pack, floor }; drawGoals();
}
function drawGoals() {
  const G = GOALS, o = G.out, el = $('gbody'); if (!o || !el) return; const RP = G.party === 'R', pn = RP ? 'Rep' : 'Dem', pc = v => (100 * v).toFixed(1), k = o.pick;
  $('gparty').value = G.party; $('gfloor').value = +(100 * o.floor).toFixed(1); $('greach').value = G.reach; $('grfloor').value = +(100 * G.rfloor).toFixed(1); $('gslack').value = +(100 * G.slack).toFixed(1);
  const sel = $('gseats'); if (sel.options.length !== S.n + 1) { sel.textContent = ''; sel.add(new Option('Most that fit', 0)); for (let w = S.n; w >= 1; w--) sel.add(new Option(w + ' seats', w)); } sel.value = G.seats;
  let h = `<div class="tiers"><div class="tier"><span class="lab">Pack</span><span class="big">${plural(k.P, 'district')}</span><span class="cap">${k.P ? `at or under ${pc(k.pack)}% ${pn}` : 'none needed'}</span></div><div class="tier"><span class="lab">Mid</span><span class="big">${plural(k.mid, 'district')}</span><span class="cap">${pc(o.floor)}% ${pn} or more</span></div><div class="tier"><span class="lab">Reach</span><span class="big">${plural(k.reach, 'district')}</span><span class="cap">${pc(G.rfloor)}% ${pn} or more</span></div></div>`;
  h += `<div><span class="chip ${k.spare >= 0 ? 'ok' : 'warn'}">${k.spare >= 0 ? `Fits with ${(100 * k.spare).toFixed(1)} points to spare` : `${(100 * -k.spare).toFixed(1)} points short`}</span> <span class="cap">An upper bound: it ignores how the precincts are laid out.</span></div>`;
  h += '<div><div class="lab">Other seat counts</div><div class="alt">'; const at = o.rows.indexOf(k);
  for (let j = Math.max(0, at - 2); j <= Math.min(o.rows.length - 1, at + 3); j++) { const r = o.rows[j], c = r === k ? ' pick' : ''; h += `<span class="${c}" data-w="${r.W}">${plural(r.W, 'seat')}, ${plural(r.P, 'pack')}</span><span class="${c}" data-w="${r.W}">needs ${pc(r.need)}</span><span class="${c}${r.spare < 0 ? ' short' : ''}" data-w="${r.W}">${(100 * Math.abs(r.spare)).toFixed(1)} ${r.spare < 0 ? 'short' : 'spare'}</span>`; }
  h += '</div></div>'; let np = 0, nm = 0, nr = 0, nb = 0;
  for (let d = 1; d <= S.n; d++) { const v = T.D[d] + T.R[d]; if (v < 0.5) continue; const s = (RP ? T.R[d] : T.D[d]) / v; if (s >= o.floor) nm++; else if (s >= G.rfloor) nr++; else if (s <= k.pack + 0.05) np++; else nb++; }
  h += `<div class="row"><span class="lab">As drawn</span><span class="chip">${plural(np, 'pack')}</span><span class="chip">${nm} mid</span><span class="chip">${nr} reach</span><span class="chip${nb ? ' warn' : ''}">${nb} between tiers</span></div>`;
  el.innerHTML = h;
}
function goalSet() {
  const G = GOALS, num = (id, d) => { const x = +$(id).value; return isFinite(x) ? x : d; };
  G.party = $('gparty').value; G.reach = Math.max(0, Math.round(num('greach', 2))); G.rfloor = Math.min(0.7, Math.max(0.5, num('grfloor', 51) / 100)); G.slack = Math.min(0.2, Math.max(0, num('gslack', 2.5) / 100)); G.seats = +$('gseats').value || 0;
  $('floor').value = Math.min(70, Math.max(50, num('gfloor', 55)));
  try { localStorage.setItem('usaredraw.goals', JSON.stringify({ party: G.party, reach: G.reach, rfloor: G.rfloor, slack: G.slack, seats: G.seats })); localStorage.setItem('txpainter.floor', $('floor').value); } catch (e) {}
  goalCompute(); allDirty = true; schedule();
}

// ---------- Texas House county rule ----------
// Tex. Const. art. III, s. 26 as read in Smith v. Craddick (Tex. 1971) and Clements v. Valles (Tex. 1981), in the form
// worked out for MyMosaic's county rule. With I the ideal district, v the legal variation and r = county population / I:
//   Exact fit  some whole number N has N(1-v) <= r <= N(1+v): the county is N whole districts and nothing crosses its line.
//   Small      r < 1 otherwise: the county stays whole inside one district.
//   Surplus    r > 1 otherwise: floor(r) districts wholly inside, and the surplus goes to one district shared with a neighbour.
// The mode reports population and county-line facts only. It never looks at votes.
const SMALL = 0, EXACT = 1, SURPLUS = 2, HOUSE = { on: false, v: 0.05, cpop: null, cls: null, need: null, st: null, V: 0, dist: null, cadj: null, boxed: null };
try { HOUSE.on = localStorage.getItem('usaredraw.house') === '1'; const hv = +localStorage.getItem('usaredraw.housev'); if (hv > 0) HOUSE.v = hv; } catch (e) {}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function houseClassify() {
  const nC = U.counties.length, I = T.total / S.n, v = HOUSE.v; HOUSE.cpop = new Float64Array(nC); HOUSE.cls = new Uint8Array(nC); HOUSE.need = new Uint16Array(nC);
  for (let i = 0; i < NB; i++) HOUSE.cpop[U.county[i]] += pop[i];
  for (let k = 0; k < nC; k++) { const r = HOUSE.cpop[k] / I, lo = Math.max(1, Math.ceil(r / (1 + v) - 1e-9)), hi = Math.floor(r / (1 - v) + 1e-9);
    if (lo <= hi) { HOUSE.cls[k] = EXACT; HOUSE.need[k] = lo; } else if (r < 1) { HOUSE.cls[k] = SMALL; HOUSE.need[k] = 0; } else { HOUSE.cls[k] = SURPLUS; HOUSE.need[k] = Math.floor(r); } }
  const adj = HOUSE.cadj = Array.from({ length: nC }, () => new Set()), ne = edges.length / 2;
  for (let e = 0; e < ne; e++) { const a = U.county[edges[2 * e]], b = U.county[edges[2 * e + 1]]; if (a !== b) { adj[a].add(b); adj[b].add(a); } }
  HOUSE.boxed = new Array(nC).fill(null); for (let k = 0; k < nC; k++) if (HOUSE.cls[k] === SMALL) HOUSE.boxed[k] = houseBoxed(k, I, v);
}
// A small county is boxed in when no group of whole small counties around it, with or without a surplus county's
// leftover, can make a legal district. Then one neighbour has to give up a piece. Returns null when a whole-county
// grouping exists (or the search runs out, which is treated as "not shown to be boxed"), else the people it needs
// and which exact-fit neighbours could give them and still fill their own districts.
function houseBoxed(k, I, v) {
  const lo = I * (1 - v), hi = I * (1 + v), cp = HOUSE.cpop, cls = HOUSE.cls, need = HOUSE.need, adj = HOUSE.cadj, seen = new Set(); let budget = 6000, ok = false;
  const fits = (set, P) => { if (P >= lo) return true; for (const c of set) for (const n of adj[c]) if (cls[n] === SURPLUS) { const smin = Math.max(1, cp[n] - need[n] * hi), smax = cp[n] - need[n] * lo; if (smax >= lo - P && smin <= hi - P) return true; } return false; };
  const go = (set, P) => { if (ok || budget-- <= 0) return; const key = [...set].sort((a, b) => a - b).join(','); if (seen.has(key)) return; seen.add(key); if (fits(set, P)) { ok = true; return; }
    for (const c of set) for (const n of adj[c]) if (cls[n] === SMALL && !set.has(n) && P + cp[n] <= hi) { set.add(n); go(set, P + cp[n]); set.delete(n); if (ok) return; } };
  go(new Set([k]), cp[k]); if (ok || budget <= 0) return null;
  const donors = [...adj[k]].filter(n => cls[n] === EXACT && cp[n] - need[n] * lo >= lo - cp[k]);
  return { lo: lo - cp[k], hi: hi - cp[k], donors };
}
// County by district populations, then each county's count of districts touching it, wholly inside it and crossing its line.
function houseTally(announce) {
  if (!HOUSE.on || !S.ready) return; if (!HOUSE.cls) houseClassify();
  const nC = U.counties.length, cd = Array.from({ length: nC }, () => new Map()), un = new Float64Array(nC), dist = new Map();
  const add = (k, d, p) => { if (p <= 0) return; if (!d || d > S.n) { un[k] += p; return; } cd[k].set(d, (cd[k].get(d) || 0) + p); let m = dist.get(d); if (!m) dist.set(d, m = new Map()); m.set(k, (m.get(k) || 0) + p); };
  for (let i = 0; i < NB; i++) { const a = S.asg[i], k = U.county[i]; if (a !== SPLIT) add(k, a, pop[i]); else { const v = S.ov.get(i), s = bStart[i]; for (let x = 0; x < v.length; x++) add(k, v[x], bpop[s + x]); } }
  const st = new Array(nC), old = HOUSE.st; let V = 0, news = '';
  for (let k = 0; k < nC; k++) { const touching = [...cd[k].keys()], crossing = touching.filter(d => dist.get(d).size > 1), inside = touching.length - crossing.length, cls = HOUSE.cls[k], need = HOUSE.need[k], done = un[k] < 0.5 && touching.length > 0;
    let n = 0, why = '', forced = null;
    const nm = U.counties[k] + ' County';
    if (cls === SMALL) { n = Math.max(0, touching.length - 1); if (n) why = `${nm} is too small for a district and must stay whole in one; it is in ${touching.length}.`; }
    else if (cls === EXACT && crossing.length === 1 && (forced = houseForced(k, crossing[0], dist)) && forced.ok) { n = done ? Math.max(0, need - inside) : 0; if (n) why = `${nm} must hold ${plural(need, 'whole district')}; it has ${inside}.`; }
    else if (cls === EXACT) { n = crossing.length + (done ? Math.max(0, need - inside) : 0); if (forced) why = `${nm} gives ${fmt(forced.taken)} to District ${forced.d} for boxed-in ${U.counties[forced.j]}, which leaves its ${plural(need, 'district')} under the minimum.`; else if (crossing.length) why = `${nm} fits ${plural(need, 'whole district')}, so nothing may cross its line; ${plural(crossing.length, 'district')} (${crossing.join(', ')}) cross${crossing.length === 1 ? 'es' : ''} it.`; else if (n) why = `${nm} must hold ${plural(need, 'whole district')}; it has ${inside}.`; }
    else { const extra = Math.max(0, crossing.length - 1), short = done ? Math.max(0, need - inside) : 0; n = extra + short; if (extra) why = `${nm}'s surplus may go to one district shared with a neighbour; ${crossing.length} districts (${crossing.join(', ')}) cross its line.`; else if (short) why = `${nm} is owed ${plural(need, 'district')} wholly inside it; it has ${inside}.`; }
    st[k] = { touching, crossing, inside, un: un[k], n, why, forced: forced && forced.ok ? forced : null }; V += n;
    if (announce && old && n > old[k].n && !news) news = why; }
  HOUSE.st = st; HOUSE.V = V; HOUSE.dist = dist;
  if (news) msg('County rule: ' + news, 9000);
  drawHousePanel();
}
// District d crosses exact-fit county k. That is a forced cut, and allowed, when d also holds a boxed-in small county
// next to k and what is left of k still fills its districts.
function houseForced(k, d, dist) {
  const m = dist.get(d), I = T.total / S.n; let j = -1; for (const c of m.keys()) if (c !== k && HOUSE.boxed[c] && HOUSE.cadj[k].has(c)) { j = c; break; }
  if (j < 0) return null; const taken = m.get(k); return { d, j, taken, ok: HOUSE.cpop[k] - taken >= HOUSE.need[k] * I * (1 - HOUSE.v) - 0.5 };
}
// One or two lines on a county: what the rule asks of it and where it stands.
function houseText(k) {
  const I = T.total / S.n, p = HOUSE.cpop[k], r = p / I, cls = HOUSE.cls[k], need = HOUSE.need[k], s = HOUSE.st && HOUSE.st[k]; let ask, now = '';
  const bx = HOUSE.boxed[k], names = a => a.map(c => U.counties[c]).join(a.length === 2 ? ' or ' : ', ');
  if (cls === SMALL && bx) ask = `Small county, ${r.toFixed(2)} of a district, and boxed in: no group of whole counties around it makes a legal district. Keep it whole and take ${fmt(bx.lo)} to ${fmt(bx.hi)} people from one neighbour${bx.donors.length ? ' (' + names(bx.donors) + ' can spare them)' : ''}.`;
  else if (cls === SMALL) ask = `Small county, ${r.toFixed(2)} of a district: keep it whole in one district.`;
  else if (cls === EXACT && s && s.forced) { const each = (p - s.forced.taken) / need; ask = `Exact fit giving ${fmt(s.forced.taken)} to District ${s.forced.d} because ${U.counties[s.forced.j]} is boxed in (permitted): ${plural(need, 'whole district')} of ${fmt(each)} from what is left.`; }
  else if (cls === EXACT) { const each = p / need; ask = `Exact fit: ${plural(need, 'whole district')} of ${fmt(each)} (${each >= I ? '+' : '−'}${(100 * Math.abs(each / I - 1)).toFixed(2)}% of ideal), and nothing crosses the county line.`; }
  else { const sur = p - need * I; ask = `Surplus county, ${r.toFixed(2)} districts: ${plural(need, 'district')} wholly inside, and about ${fmt(sur)} left over for one district shared with a neighbour.`; }
  if (s && s.touching.length) { if (cls === SMALL) now = s.touching.length === 1 ? `Whole in District ${s.touching[0]}${s.un > 0.5 ? ' so far' : ''}.` : `In ${s.touching.length} districts.`;
    else now = `${s.inside} of ${need} inside${s.crossing.length ? `; crossing: ${s.crossing.join(', ')}${cls === SURPLUS && s.crossing.length === 1 ? ' (the permitted shared district)' : ''}` : ''}.`; }
  return { ask, now, bad: !!(s && s.n), why: s ? s.why : '' };
}
function houseHover(h, k) { if (!HOUSE.on || !HOUSE.cls) return; HOUSE.hk = k; const t = houseText(k); h.innerHTML += `<br><span class="hrule${t.bad ? ' bad' : ''}">${t.ask} ${t.bad ? t.why : t.now}</span>`; }
// What the rule says about one district: wholly inside a county, a permitted shared district, or a crossing that breaks it.
function houseDistrict(d) {
  if (!HOUSE.on || !HOUSE.dist) return ''; const m = HOUSE.dist.get(d); if (!m) return ''; const ks = [...m.keys()].sort((x, y) => m.get(y) - m.get(x));
  if (ks.length === 1) return `Wholly inside ${U.counties[ks[0]]} County.`;
  const out = []; for (const k of ks) { const cls = HOUSE.cls[k], s = HOUSE.st[k], nm = U.counties[k];
    if (cls === SMALL) out.push(s.touching.length === 1 ? `${nm} whole` : `${nm} split (breaks the rule)`);
    else if (cls === EXACT) out.push(s.forced && s.forced.d === d ? `${nm} gives a piece because ${U.counties[s.forced.j]} is boxed in (permitted)` : `${nm} is an exact fit and may not be crossed (breaks the rule)`);
    else out.push(s.crossing.length === 1 ? `${nm}'s surplus (permitted)` : `${nm} is crossed by ${s.crossing.length} districts (breaks the rule)`); }
  return 'Crosses county lines: ' + out.join('; ') + '.';
}
// The population a district should aim for. In House mode a district whose people are mostly in an exact-fit county
// aims for that county's own figure (county population / its districts), not the statewide ideal.
function targetOf(d, ideal) {
  if (HOUSE.on && HOUSE.dist && HOUSE.cls) { const m = HOUSE.dist.get(d); if (m) { let k = -1, b = 0; for (const [c, p] of m) if (p > b) { b = p; k = c; }
    if (k >= 0 && HOUSE.cls[k] === EXACT) { const f = HOUSE.st && HOUSE.st[k] && HOUSE.st[k].forced; if (!f) return { t: HOUSE.cpop[k] / HOUSE.need[k], k }; if (f.d !== d) return { t: (HOUSE.cpop[k] - f.taken) / HOUSE.need[k], k }; } } }
  return { t: ideal, k: -1 };
}
function drawHousePanel() {
  const el = $('hbody'); if (!el) return; $('house').checked = HOUSE.on; $('hvar').value = +(100 * HOUSE.v).toFixed(2);
  if (!HOUSE.on || !HOUSE.st) { el.innerHTML = '<div class="cap">Turn the rule on to check county lines as you draw. It sets 150 districts and reads population only, never votes.</div>'; return; }
  const c = [0, 0, 0]; for (const x of HOUSE.cls) c[x]++; const bad = []; for (let k = 0; k < HOUSE.st.length; k++) if (HOUSE.st[k].n) bad.push(k);
  bad.sort((x, y) => U.counties[x].localeCompare(U.counties[y]));
  let h = `<div class="counts"><span><b>${c[SMALL]}</b> small</span><span><b>${c[EXACT]}</b> exact fit</span><span><b>${c[SURPLUS]}</b> surplus</span><span>ideal <b>${fmt(T.total / S.n)}</b></span></div>`;
  h += `<div class="heading" style="margin-top:8px">${HOUSE.V ? plural(HOUSE.V, 'violation') + ' in ' + plural(bad.length, 'county').replace('countys', 'counties') : 'No violations so far'}</div>`;
  h += bad.map(k => `<div class="hv" data-k="${k}" title="Jump to ${U.counties[k]} County"><b>${U.counties[k]}</b> ${HOUSE.st[k].why.replace(U.counties[k] + ' County', '').replace(/^'s /, 'Its ').replace(/^ /, '')}</div>`).join('');
  const fc = []; for (let k = 0; k < HOUSE.st.length; k++) if (HOUSE.st[k].forced) fc.push(k);
  if (fc.length) h += `<div class="cap" style="margin-top:8px">Forced cuts, not counted: ` + fc.map(k => `${U.counties[k]} to District ${HOUSE.st[k].forced.d} for ${U.counties[HOUSE.st[k].forced.j]}`).join('; ') + '.</div>';
  const bx = []; for (let k = 0; k < HOUSE.boxed.length; k++) if (HOUSE.boxed[k]) bx.push(U.counties[k]);
  if (bx.length) h += `<div class="cap" style="margin-top:6px">Boxed-in small counties: ${bx.sort().join(', ')}.</div>`;
  el.innerHTML = h;
}
function jumpCounty(k) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const i of members[k]) { x0 = Math.min(x0, bbox[4 * i]); y0 = Math.min(y0, bbox[4 * i + 1]); x1 = Math.max(x1, bbox[4 * i + 2]); y1 = Math.max(y1, bbox[4 * i + 3]); }
  map.fitBounds([[x0, y0], [x1, y1]], { padding: 120, maxZoom: 12, duration: 500 });
  if (findMark) findMark.remove(); const el = document.createElement('div'); el.className = 'findmark'; findMark = new maplibregl.Marker({ element: el }).setLngLat([(x0 + x1) / 2, (y0 + y1) / 2]).addTo(map); findWhat = { kind: 'cr', k };
  msg('County rule: ' + (HOUSE.st[k].why || houseText(k).ask), 9000);
}
let houseAt = -1;
function nextViolation() { if (!HOUSE.on || !HOUSE.st) return; const bad = []; for (let k = 0; k < HOUSE.st.length; k++) if (HOUSE.st[k].n) bad.push(k); if (!bad.length) { msg('No county rule violations.', 3000); return; } bad.sort((x, y) => U.counties[x].localeCompare(U.counties[y])); houseAt = (houseAt + 1) % bad.length; jumpCounty(bad[houseAt]); }
function setHouse(on) {
  HOUSE.on = on; try { localStorage.setItem('usaredraw.house', on ? '1' : '0'); localStorage.setItem('usaredraw.housev', HOUSE.v); } catch (e) {}
  if (on) { if (S.n !== 150) { $('nd').value = 150; $('nd').onchange({ target: $('nd') }); } $('tol').value = +(100 * HOUSE.v).toFixed(2); HOUSE.cls = null; HOUSE.st = null; houseTally(false); } else { HOUSE.st = null; drawHousePanel(); }
  allDirty = true; schedule();
}

// ---------- map state ----------
const bgState = (i, s) => map.setFeatureState({ source: 'tx', sourceLayer: 'bg', id: i + 1 }, s);
// Block shapes exist in two small GeoJSON sources only: 'focus' for the precincts open for editing, and 'pieces' for
// precincts that are split between districts. GEO caches each precinct's block shapes once fetched.
const FOCUS = new Set(), focusBlocks = new Set(), GEO = new Map(), RIM = new Map(), PCU = new Set(), pcDirty = new Set(), LINES = new Map();
const blkState = (b, s) => { if (focusBlocks.has(b)) map.setFeatureState({ source: 'focus', id: b + 1 }, s); else { map.setFeatureState({ source: 'pieces', id: b + 1 }, s); pcDirty.add(blkBG[b]); } };
function setEdge(e, on) { if (edgeOn[e] === on) return; edgeOn[e] = on; map.setFeatureState({ source: 'tx', sourceLayer: 'edge', id: e + 1 }, { on }); }
function unitHas(i, d) { if (!d && LIM.on && LIM.u[i] < 2) { if (!LIM.u[i]) return false; const s = bStart[i], v = S.asg[i] === SPLIT ? S.ov.get(i) : null; if (!v && S.asg[i]) return false; for (let k = bStart[i + 1] - s - 1; k >= 0; k--) if (LIM.blk[s + k] && (!v || !v[k])) return true; return false; }
  const a = S.asg[i]; if (a !== SPLIT) return a === d; const v = S.ov.get(i); for (let k = 0; k < v.length; k++) if (v[k] === d) return true; return false; }
// Border between two precincts: 1 = solid (no district in common), 2 = dashed (a split precinct shares a district with its neighbour), 0 = none.
function edgeVal(a, b) {
  if ((PCU.has(a) && RIM.has(a)) || (PCU.has(b) && RIM.has(b))) return 0;
  const sa = S.asg[a] === SPLIT, sb = S.asg[b] === SPLIT; if (!sa && !sb) return S.asg[a] !== S.asg[b] ? 1 : 0;
  if (!sa) return unitHas(b, S.asg[a]) ? 2 : 1; const v = S.ov.get(a); for (let k = 0; k < v.length; k++) if (unitHas(b, v[k])) return 2; return 1;
}
function setDisp(i, d, split) {
  disp[i] = d; bgState(i, { d, split });
  for (let k = adjStart[i]; k < adjStart[i + 1]; k++) setEdge(adjEdge[k], edgeVal(i, adjNbr[k]));
}
const reEdge = i => { for (let k = adjStart[i]; k < adjStart[i + 1]; k++) setEdge(adjEdge[k], edgeVal(i, adjNbr[k])); };
// A stitched neighbour draws the shared border itself, so it must be redrawn when this precinct changes.
const nudge = i => { for (let k = adjStart[i]; k < adjStart[i + 1]; k++) if (S.asg[adjNbr[k]] === SPLIT) pcDirty.add(adjNbr[k]); };
function plurality(i, v) { const w = new Map(), s = bStart[i]; let best = v[0], bw = -1; for (let k = 0; k < v.length; k++) { const x = (w.get(v[k]) || 0) + bpop[s + k] + 1e-3; w.set(v[k], x); if (x > bw) { bw = x; best = v[k]; } } return best; }
function clearBlocks(i) { pcDirty.add(i); }
function setBG(i, d) {
  const o = S.asg[i]; if (o === d) return; nudge(i);
  if (o === SPLIT) { const v = S.ov.get(i), s = bStart[i];
    if (S.stroke) S.stroke.push({ i, o, ov: v.slice() });
    for (let k = 0; k < v.length; k++) { const dd = v[k]; T.P[dd] -= bpop[s + k]; T.D[dd] -= bD[s + k]; T.R[dd] -= bR[s + k]; dirtyD.add(dd); }
    S.ov.delete(i); clearBlocks(i);
  } else { if (S.stroke) S.stroke.push({ i, o }); T.P[o] -= pop[i]; T.D[o] -= eD[i]; T.R[o] -= eR[i]; dirtyD.add(o); }
  S.asg[i] = d; T.P[d] += pop[i]; T.D[d] += eD[i]; T.R[d] += eR[i]; dirtyD.add(d); setDisp(i, d, false);
  if (FOCUS.has(i)) for (let b = bStart[i]; b < bStart[i + 1]; b++) blkState(b, { d });
}
function setBlock(b, d) {
  const i = blkBG[b], s = bStart[i], k = b - s; let v = S.ov.get(i);
  const cur = v ? v[k] : S.asg[i]; if (cur === d) return; nudge(i);
  if (S.stroke) S.stroke.push({ b, o: cur });
  if (!v) { const o = S.asg[i]; v = new Uint16Array(bStart[i + 1] - s).fill(o); S.ov.set(i, v); S.asg[i] = SPLIT; for (let x = 0; x < v.length; x++) blkState(s + x, { d: o }); pcDirty.add(i); }
  v[k] = d; T.P[cur] -= bpop[b]; T.P[d] += bpop[b]; T.D[cur] -= bD[b]; T.D[d] += bD[b]; T.R[cur] -= bR[b]; T.R[d] += bR[b]; dirtyD.add(cur); dirtyD.add(d);
  let same = true; for (let x = 1; x < v.length; x++) if (v[x] !== v[0]) { same = false; break; }
  if (same) { S.ov.delete(i); S.asg[i] = v[0]; clearBlocks(i); setDisp(i, v[0], false); } else { blkState(b, { d }); setDisp(i, plurality(i, v), true); }
}
function applyAll() {
  for (let i = 0; i < NB; i++) { const a = S.asg[i];
    if (a === SPLIT) { const v = S.ov.get(i), s = bStart[i]; disp[i] = plurality(i, v); bgState(i, { d: disp[i], split: true }); for (let k = 0; k < v.length; k++) blkState(s + k, { d: v[k] }); }
    else { disp[i] = a; bgState(i, { d: a, split: false }); if (FOCUS.has(i)) for (let b = bStart[i]; b < bStart[i + 1]; b++) blkState(b, { d: a }); } }
  const ne = edges.length / 2; for (let e = 0; e < ne; e++) { const a = edges[2 * e], b = edges[2 * e + 1]; edgeOn[e] = 9; setEdge(e, edgeVal(a, b)); }
  for (const i of S.ov.keys()) pcDirty.add(i);
  recount(); countPieces(); schedule(); refreshMargin(true); schedulePieces();
}
// sh = Democratic share; nd = net Democratic votes per square km (negative when Republican).
function applyLean() { for (let i = 0; i < NB; i++) { const v = eD[i] + eR[i]; bgState(i, { sh: v > 0 ? eD[i] / v : -1, nd: area[i] > 0 ? (eD[i] - eR[i]) / area[i] : 0 }); } }
// In the margin view a district's colour follows its running share, so the colours are refreshed as totals move.
let marginT = 0;
function refreshMargin(force) { if (S.view !== 'margin' || !S.ready || !map.getLayer('bg-fill')) return; const now = performance.now(); if (!force && now - marginT < 300) return; marginT = now; const fn = marginColor;
  map.setPaintProperty('bg-fill', 'fill-color', matchExpr(+$('oplean').value > 0 ? CLEAR : FAINT, fn)); map.setPaintProperty('pc-fill', 'fill-color', matchExpr('rgba(0,0,0,0)', fn)); map.setPaintProperty('focus-fill', 'fill-color', matchExpr(C.empty, fn)); }
const ON = ['to-number', ['feature-state', 'on'], 0];
// Three independent layers: precinct shading underneath, district fill over it, borders on top. Each has its own opacity.
function setView(v) {
  if (v !== 'margin') v = 'dist';
  S.view = v; try { localStorage.setItem('usaredraw.view', v); } catch (e) {} document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  if (!S.ready) return; const op = +$('op').value / 100, lo = +$('oplean').value / 100, bo = +$('opline').value / 100, fn = v === 'margin' ? marginColor : color;
  const dens = $('leanmode').value === 'dens', k = 1 / Math.log(801), gam = Math.pow(+$('mult').value || 1, -0.7), ND = ['to-number', ['feature-state', 'nd'], 0];
  map.setPaintProperty('bg-lean', 'fill-color', dens ? ['case', ['>=', ND, 0], '#2a609e', '#a9302e'] : LEAN);
  map.setPaintProperty('bg-lean', 'fill-opacity', dens ? ['*', lo, ['^', ['min', 1, ['*', k, ['ln', ['+', 1, ['abs', ND]]]]], gam]] : lo);
  const FOC = ['boolean', ['feature-state', 'focus'], false];
  map.setPaintProperty('bg-fill', 'fill-color', matchExpr(lo > 0 ? CLEAR : FAINT, fn));
  map.setPaintProperty('bg-fill', 'fill-opacity', ['case', ['any', FOC, ['boolean', ['feature-state', 'pc'], false]], 0, op]);
  map.setPaintProperty('focus-fill', 'fill-color', matchExpr(C.empty, fn));
  map.setPaintProperty('focus-fill', 'fill-opacity', Math.max(op, 0.45));
  map.setPaintProperty('pc-fill', 'fill-color', matchExpr('rgba(0,0,0,0)', fn));
  map.setPaintProperty('pc-fill', 'fill-opacity', op);
  map.setPaintProperty('pc-line', 'line-opacity', bo);
  map.setPaintProperty('edge-on', 'line-opacity', ['match', ON, 1, bo, 0]);
  map.setPaintProperty('edge-split', 'line-opacity', ['match', ON, 2, 0.55 * bo, 0]);
  marginT = performance.now();
  try { localStorage.setItem('txpainter.opacity2', JSON.stringify([$('op').value, $('oplean').value, $('opline').value, $('leanmode').value, $('mult').value])); } catch (e) {}
}

// ---------- table ----------
let rows = [];
function buildTable() {
  const tb = $('tb'); tb.textContent = ''; rows = [null];
  for (let d = 1; d <= S.n; d++) {
    const tr = document.createElement('tr'); tr.dataset.d = d;
    tr.innerHTML = `<td><span class="sw" style="background:${color(d)}"></span>${d}</td><td></td><td></td><td></td><td></td><td><input type="checkbox" class="lk" data-d="${d}" title="Lock district ${d}"${S.locked[d] ? ' checked' : ''}></td>`;
    tb.appendChild(tr); rows.push({ tr, pop: tr.children[1], dev: tr.children[2], dem: tr.children[3], pcs: tr.children[4] });
  }
  allDirty = true;
}
function drawRow(d, ideal, tol) {
  const r = rows[d]; if (!r) return; const p = T.P[d], v = T.D[d] + T.R[d], tg = targetOf(d, ideal), dev = p / tg.t - 1, legal = p / ideal - 1, has = p > 0.5;
  r.pop.textContent = fmt(p); { const pc = 100 * dev, m = Math.abs(pc); r.dev.textContent = !has ? '' : m < 0.00005 ? '0%' : (pc > 0 ? '+' : '−') + m.toFixed(m < 0.005 ? 4 : m < 0.1 ? 3 : 2) + '%'; }
  r.dev.title = has && tg.k >= 0 ? `Against ${U.counties[tg.k]} County's figure of ${fmt(tg.t)} a district (${plural(HOUSE.need[tg.k], 'district')}). ${legal >= 0 ? '+' : '−'}${(100 * Math.abs(legal)).toFixed(2)}% of the state ideal.` : '';
  r.dev.className = (has && (Math.abs(legal) > tol || (tg.k >= 0 && Math.abs(dev) > 0.01)) ? 'bad' : '') + (has && tg.k >= 0 ? ' cty' : ''); r.dem.textContent = v > 0.5 ? (100 * T.D[d] / v).toFixed(1) + '%' : '';
  r.pcs.textContent = pieces[d] > 1 ? pieces[d] : ''; r.pcs.className = pieces[d] > 1 ? 'bad' : '';
  r.tr.className = d === S.cur ? 'cur' : '';
}
let SHOWEMPTY = false;
function render() {
  const ideal = T.total / S.n, tol = (+$('tol').value || 0) / 100;
  if (allDirty) { for (let d = 1; d <= S.n; d++) drawRow(d, ideal, tol); } else { for (const d of dirtyD) if (d) drawRow(d, ideal, tol); }
  allDirty = false; dirtyD.clear();
  { const un = Math.max(0, T.P[0]), uv = T.D[0] + T.R[0], ru = $('trun').children, rd = $('trdr').children; let n = 0, dp = 0, dt = 0, off = 0, dD = 0, dR = 0;
    for (let d = 1; d <= S.n; d++) { if (T.P[d] <= 0.5) continue; const t = targetOf(d, ideal).t; n++; dp += T.P[d]; dt += t; off += Math.abs(T.P[d] - t); dD += T.D[d]; dR += T.R[d]; }
    const net = dp - n * ideal, sg = x => { const m = Math.abs(x); return m < 0.5 ? '0' : (x > 0 ? '+' : '−') + fmt(m); }, pc = dt > 0 ? 100 * off / dt : 0;
    ru[1].textContent = fmt(un); ru[2].innerHTML = un > 0.5 ? (un / ideal).toFixed(2) + '<small> seats</small>' : ''; ru[2].title = "How many districts' worth of people are left"; ru[3].textContent = uv > 0.5 ? (100 * T.D[0] / uv).toFixed(1) + '%' : '';
    $('trun').classList.toggle('go', un > 0.5);
    rd[0].textContent = `Drawn ${n}`; rd[1].textContent = fmt(dp); rd[2].textContent = n ? '±' + pc.toFixed(pc < 0.1 ? 3 : 2) + '%' : '';
    rd[2].title = n ? `Off target by ${fmt(off)} people in all, ${pc.toFixed(2)}% of the ${n} drawn districts' combined targets. Each district is measured against its own target${HOUSE.on ? ', which is its county figure in exact-fit counties' : ''}, and misses over and under both count. Against the state ideal the drawn districts are ${sg(net)} net, so the ${S.n - n} still to draw average ${S.n - n > 0 ? sg(-net / (S.n - n)) : 'n/a'} each.` : '';
    rd[3].textContent = dD + dR > 0.5 ? (100 * dD / (dD + dR)).toFixed(1) + '%' : ''; }
  $('undo').disabled = !S.undo.length; $('redo').disabled = !S.redo.length;
  { let first = 0, hid = 0; for (let d = 1; d <= S.n; d++) { const r = rows[d]; if (!r) continue; const empty = T.P[d] <= 0.5; if (empty && !first) first = d; const h = !SHOWEMPTY && empty && d !== S.cur && d !== first; r.tr.hidden = h; if (h) hid++; }
    const er = $('emptyrow'); if (er) { er.hidden = !hid && !SHOWEMPTY; er.firstChild.innerHTML = (first ? `<button data-next="${first}" title="Select the lowest-numbered empty district">Start District ${first}</button> ` : '') + `<span>${SHOWEMPTY ? 'Hide empty districts' : `${hid} more empty · show`}</span>`; } }
  let w50 = 0, w55 = 0, mn = Infinity, mx = -Infinity, drawn = 0, split = 0;
  for (let d = 1; d <= S.n; d++) { const p = T.P[d]; if (p <= 0.5) continue; drawn++; const dev = p / ideal - 1; if (dev < mn) mn = dev; if (dev > mx) mx = dev;
    const v = T.D[d] + T.R[d], sh = v ? (GOALS.party === 'R' ? T.R[d] : T.D[d]) / v : 0; if (sh > 0.5) w50++; if (sh > 0.55) w55++; if (pieces[d] > 1) split++; }
  const un = Math.max(0, T.P[0]);
  $('sum').innerHTML = `<span${HOUSE.on ? ' title="Exact-fit counties use their own figure; the Dev column and the drawer follow it"' : ''}>${HOUSE.on ? 'State ideal' : 'Ideal'} <b>${fmt(ideal)}</b></span><span>Drawn <b>${drawn}</b> of ${S.n}</span><span class="go ${un > 0.5 ? 'warn' : 'ok'}" data-find="un" title="Jump to the next unassigned pocket, smallest first">Unassigned <b>${fmt(un)}</b></span><span class="go ${split ? 'warn' : 'ok'}" data-find="nc" title="Jump to the next piece of a district cut off from its main body">Not contiguous <b>${split}</b></span><span>Spread <b>${drawn ? (100 * (mx - mn)).toFixed(2) + '%' : 'n/a'}</b></span><span>Above 50% <b>${w50}</b></span><span>Above 55% <b>${w55}</b></span><span>Split precincts <b>${S.ov.size}</b></span>` + (HOUSE.on && HOUSE.st ? `<span class="go ${HOUSE.V ? 'warn' : 'ok'}" data-find="cr" title="Jump to the next county that breaks the Texas House county rule">County rule <b>${HOUSE.V}</b></span>` : '');
  if (LIM.on) $('sum').insertAdjacentHTML('afterbegin', `<span class="go" data-find="lim" title="Change or remove the limit in the Plan panel">Limited to <b>${LIM.name}</b></span>`);
  { const np = STRAY.items.length; if (np) $('sum').insertAdjacentHTML('beforeend', `<span class="go warn" data-find="st" title="Open the Strays panel">Strays to confirm <b>${np}</b></span>`); }
  goalCompute(); renderMonitor(ideal, tol);
}
// ---------- plan monitor (top-left of the map) ----------
// Seat ladder: every district as a dot on one Democratic-share axis. Swing line: seats that survive a uniform shift.
// Bullets: the selected district against its population and share targets.
const MW = 316, XS = s => 10 + (Math.min(0.75, Math.max(0.15, s)) - 0.15) / 0.6 * (MW - 20);
function renderMonitor(ideal, tol) {
  const floor = Math.min(0.7, Math.max(0.5, (+$('floor').value || 55) / 100)), ds = [], RP = GOALS.party === 'R', own = s => RP ? 1 - s : s, PX = v => XS(own(v)), wx = Math.min(PX(0.35), PX(0.5)), ww = Math.abs(PX(0.5) - PX(0.35));
  for (let d = 1; d <= S.n; d++) { const p = T.P[d], v = T.D[d] + T.R[d]; if (p > 0.5 && v > 0.5) ds.push({ d, s: T.D[d] / v, part: p < 0.5 * ideal }); }
  ds.sort((a, b) => a.s - b.s);
  if (!$('mon').hidden) {
  const r = ds.length > 60 ? 2.3 : 3.4, step = 2 * r + 0.8, lv = []; let maxL = 0;
  for (const q of ds) { q.x = XS(q.s); let l = 0; while (lv.some(o => o.l === l && Math.abs(o.x - q.x) < step)) l++; q.l = l; lv.push(q); if (l > maxL) maxL = l; }
  const base = 12 + maxL * step + r, H = base + r + 18; let g = '', cnt = [0, 0, 0, 0];
  g += `<rect class="waste" x="${wx}" y="4" width="${ww}" height="${base + r - 3}"/>`;
  g += `<line class="ax" x1="10" x2="${MW - 10}" y1="${base + r + 1}" y2="${base + r + 1}"/>`;
  for (const tk of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) g += `<text x="${XS(tk)}" y="${H - 3}" text-anchor="middle">${Math.round(tk * 100)}</text>`;
  g += `<line class="ref" x1="${XS(0.5)}" x2="${XS(0.5)}" y1="2" y2="${base + r + 1}"/><line class="flr" x1="${PX(floor)}" x2="${PX(floor)}" y1="2" y2="${base + r + 1}"/>`;
  if (GOALS.out) for (const [v, nm] of [[GOALS.out.pack, 'Pack target'], [GOALS.rfloor, 'Reach floor']]) g += `<line class="gl" x1="${PX(v)}" x2="${PX(v)}" y1="2" y2="${base + r + 1}"><title>${nm}: ${(100 * v).toFixed(1)}% ${RP ? 'Rep' : 'Dem'}</title></line>`;
  for (const q of ds) { const o = own(q.s); cnt[o < 0.35 ? 0 : o < 0.5 ? 1 : o < floor ? 2 : 3]++;
    g += `<circle data-d="${q.d}" cx="${q.x.toFixed(1)}" cy="${(base - q.l * step).toFixed(1)}" r="${q.d === S.cur ? r + 1.2 : r}" class="dot${q.part ? ' part' : ''}${q.d === S.cur ? ' cur' : ''}"${q.d === S.cur ? ` style="stroke:${color(q.d)}"` : ''}><title>District ${q.d}: ${(100 * q.s).toFixed(1)}%</title></circle>`; }
  const lad = $('ladder'); lad.setAttribute('viewBox', `0 0 ${MW} ${H}`); lad.innerHTML = g;
  if (!ds.length) $('ladcap').innerHTML = '<span>Each district you draw appears above as a dot at its share. The shaded band is the wasted zone and the solid line is your floor.</span>'; else
  $('ladcap').innerHTML = `<span><b>${cnt[0]}</b> packed</span><span><b>${cnt[1]}</b> wasted, 35 to 50</span><span><b>${cnt[2]}</b> thin</span><span><b>${cnt[3]}</b> at ${Math.round(floor * 100)}+</span>`;
  // swing line
  const K = 8, n = S.n, sx = k => 22 + k * (MW - 44) / K, sy = c => 46 - c / n * 34, held = []; for (let k = 0; k <= K; k++) held.push(ds.filter(q => own(q.s) - k / 100 > 0.5).length); $('swcap').textContent = `Seats held if the state swings ${RP ? 'Democratic' : 'Republican'}, in points`;
  let s = `<line class="maj" x1="14" x2="${MW - 8}" y1="${sy(Math.floor(n / 2) + 1)}" y2="${sy(Math.floor(n / 2) + 1)}"/><text x="${sx(1)}" y="${sy(Math.floor(n / 2) + 1) - 3}" text-anchor="middle">majority ${Math.floor(n / 2) + 1}</text>`;
  let pth = `M${sx(0)},${sy(held[0])}`; for (let k = 1; k <= K; k++) pth += `H${sx(k)}V${sy(held[k])}`;
  s += `<path class="sw" d="${pth}"/>`;
  for (let k = 0; k <= K; k += 2) s += `<circle class="swp" cx="${sx(k)}" cy="${sy(held[k])}" r="2.6"/><text class="num" x="${sx(k)}" y="${sy(held[k]) - 6}" text-anchor="middle">${held[k]}</text><text x="${sx(k)}" y="58" text-anchor="middle">${k ? '−' + k : 'as drawn'}</text>`;
  $('swing').innerHTML = s;
  const u0 = Math.max(0, T.P[0]) / ideal, vv = T.D[0] + T.R[0];
  $('left').textContent = u0 < 0.005 ? 'Nothing left to assign.' : `Left to assign: ${u0.toFixed(2)} districts' worth at ${vv > 0.5 ? (100 * T.D[0] / vv).toFixed(1) + '% Dem' : 'n/a'}`;
  }
  if ($('drawer').hidden) return;
  // selected district
  const d = S.cur, p = T.P[d], v = T.D[d] + T.R[d], sh = v > 0.5 ? T.D[d] / v : NaN, tg = targetOf(d, ideal), diff = p - tg.t, mx = 1.25 * ideal, px = x => 10 + Math.min(1, x / mx) * (MW - 20);
  const inTol = tg.k >= 0 ? Math.abs(diff) <= 0.01 * tg.t && Math.abs(p - ideal) <= tol * ideal : Math.abs(diff) <= tol * ideal, tname = tg.k >= 0 ? ` of ${U.counties[tg.k]} County's ${fmt(tg.t)}` : '';
  $('curt').innerHTML = `<span class="sw" style="background:${color(d)}"></span>District ${d}`;
  $('curpop').innerHTML = `<rect class="trk" x="10" y="5" width="${MW - 20}" height="8"/><rect class="band" x="${px(ideal * (1 - tol))}" y="2" width="${Math.max(1.5, px(ideal * (1 + tol)) - px(ideal * (1 - tol)))}" height="14"/><rect class="bar${inTol ? ' ok' : ''}" x="10" y="6.5" width="${px(p) - 10}" height="5"/><line class="ref" x1="${px(tg.t)}" x2="${px(tg.t)}" y1="1" y2="17"/>`;
  $('curpopt').textContent = p < 0.5 ? 'empty' : `${fmt(p)} · ${inTol ? (tg.k >= 0 ? 'on' + tname : 'within limit') : fmt(Math.abs(diff)) + (diff < 0 ? ' short' : ' over') + tname}`;
  $('cursh').innerHTML = `<rect class="trk" x="10" y="5" width="${MW - 20}" height="8"/><rect class="waste" x="${wx}" y="5" width="${ww}" height="8"/><line class="ref" x1="${XS(0.5)}" x2="${XS(0.5)}" y1="1" y2="17"/><line class="flr" x1="${PX(floor)}" x2="${PX(floor)}" y1="1" y2="17"/>` + (isNaN(sh) ? '' : `<circle class="dot cur" cx="${XS(sh)}" cy="9" r="4.6" style="stroke:${color(d)}"/>`);
  $('cursht').textContent = isNaN(sh) ? 'no votes yet' : `${(100 * own(sh)).toFixed(1)}% ${RP ? 'Rep' : 'Dem'} · ${own(sh) >= floor ? 'at floor' : (100 * (floor - own(sh))).toFixed(1) + ' under floor'}`;
  $('dpop').textContent = p < 0.5 ? 'Empty' : `${fmt(p)} · ${diff >= 0 ? '+' : '−'}${(100 * Math.abs(diff) / tg.t).toFixed(2)}%`;
  $('dshare').textContent = isNaN(sh) ? 'No votes' : (100 * sh).toFixed(1) + '%'; $('delec').textContent = $('elec').selectedOptions[0] ? $('elec').selectedOptions[0].textContent.replace(/ · [\d.]+%$/, '') : '';
  $('dlock').checked = !!S.locked[d]; if (!S.painting) scheduleDrawer();
}
let drT = 0;
function scheduleDrawer() { clearTimeout(drT); drT = setTimeout(drawDrawer, 120); }
// The share of each precinct that lies in district d: 1 if whole, else the weight of its blocks in d.
function drawDrawer() {
  if ($('drawer').hidden || !S.ready) return; const d = S.cur, E = U.elections, nE = E.length, eD0 = E.map(e => COL[e + '_D']), eR0 = E.map(e => COL[e + '_R']), sD = new Float64Array(nE), sR = new Float64Array(nE), cp = new Map(); let nSplit = 0, nUnits = 0;
  for (let i = 0; i < NB; i++) { const a = S.asg[i]; let f = 0, pp = 0;
    if (a === d) { f = 1; pp = pop[i]; } else if (a === SPLIT) { const v = S.ov.get(i), s = bStart[i]; let wt = 0, all = 0; for (let k = 0; k < v.length; k++) { const w = BW ? BW[s + k] : bpop[s + k]; all += w; if (v[k] === d) { wt += w; pp += bpop[s + k]; } } if (!wt && !pp) continue; f = all > 0 ? wt / all : 0; nSplit++; } else continue;
    nUnits++; for (let e = 0; e < nE; e++) { sD[e] += f * eD0[e][i]; sR[e] += f * eR0[e][i]; } const c = U.county[i]; cp.set(c, (cp.get(c) || 0) + pp); }
  let h = '', grp = null; for (let e = 0; e < nE; e++) { const m = EMETA[E[e]], g = m ? m.group : 'Composites', name = m ? m.label : (CFG.electionLabels || {})[E[e]] || E[e], v = sD[e] + sR[e], sh = v > 0.5 ? sD[e] / v : NaN;
    if (g !== grp) { grp = g; h += `<div class="egrp">${g}</div>`; }
    h += `<div class="erow${E[e] === S.elec ? ' cur' : ''}"><span>${name}</span><span class="fig">${isNaN(sh) ? '' : (100 * sh).toFixed(1) + '%'}</span><span class="axis">${isNaN(sh) ? '' : `<i style="left:${(100 * Math.min(1, Math.max(0, (sh - 0.35) / 0.3))).toFixed(1)}%"></i>`}</span></div>`; }
  $('dels').innerHTML = h;
  const tot = T.P[d] || 1, cs = [...cp].filter(x => x[1] > 0.5).sort((x, y) => y[1] - x[1]); $('dctyn').textContent = cs.length ? `(${cs.length})` : '';
  $('dcty').innerHTML = cs.slice(0, 40).map(([c, p]) => `<div class="crow"><span>${U.counties[c]}</span><span class="fig">${fmt(p)}</span><span class="fig">${(100 * p / tot).toFixed(0)}%</span></div>`).join('') || '<div class="cap">No precincts yet.</div>';
  $('dshape').textContent = `${fmt(nUnits)} precincts · ${nSplit} split · ${pieces[d] > 1 ? pieces[d] + ' pieces' : 'one piece'}`;
  $('dhouse').textContent = houseDistrict(d); $('dhousew').hidden = !HOUSE.on;
}
function schedule() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; render(); }); }
function select(d) { const o = S.cur; S.cur = d; dirtyD.add(o); dirtyD.add(d); schedule(); if (rows[d]) rows[d].tr.scrollIntoView({ block: 'nearest' }); }

// ---------- painting ----------
const level = () => $('unit').value;
function query(pt, r, layer) { return r > 0 ? map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: [layer] }) : map.queryRenderedFeatures(pt, { layers: [layer] }); }
const blkDist = b => { const i = blkBG[b], v = S.ov.get(i); return v ? v[b - bStart[i]] : S.asg[i]; };
// A change is refused if the unit's current district is locked, and in a toggle-erase stroke only the selected district is removed.
function tryBlock(b, d, only, er) { if (LIM.on && !LIM.blk[b]) return; const c = blkDist(b); if (c === d || S.locked[c] || (only && c) || (er && c !== S.cur)) return; setBlock(b, d); }
function tryBG(i, d, only, er) {
  if (LIM.on && LIM.u[i] < 2) { if (LIM.u[i] === 1) for (let b = bStart[i]; b < bStart[i + 1]; b++) tryBlock(b, d, only, er); return; }
  const a = S.asg[i];
  if (a === SPLIT) { const s = bStart[i], n = bStart[i + 1] - s; let free = !only && !er; if (free) { const v = S.ov.get(i); for (let k = 0; k < n; k++) if (S.locked[v[k]]) { free = false; break; } }
    if (free) setBG(i, d); else for (let k = 0; k < n; k++) tryBlock(s + k, d, only, er); return; }
  if (a === d || S.locked[a] || (only && a) || (er && a !== S.cur)) return; setBG(i, d);
}
// Which blocks of a precinct touch, from their shared edges. Shapes never change, so this is kept.
const BADJ = new Map();
function blockAdj(i) {
  let adj = BADJ.get(i); if (adj) return adj; adj = new Map(); const seg = new Map(), key = q => q[0].toFixed(6) + ',' + q[1].toFixed(6);
  for (const f of GEO.get(i) || []) { const b = f.id - 1, g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates; if (!adj.has(b)) adj.set(b, new Set());
    for (const poly of polys) for (const ring of poly) for (let k = 0; k < ring.length - 1; k++) { const p = key(ring[k]), q = key(ring[k + 1]), kk = p < q ? p + '|' + q : q + '|' + p, o = seg.get(kk);
      if (o === undefined) seg.set(kk, b); else if (o !== b) { adj.get(o).add(b); adj.get(b).add(o); } } }
  BADJ.set(i, adj); return adj;
}
// One piece of a split precinct: the blocks joined to a hit block through blocks of the same district.
function pieceOf(i, hits) {
  const adj = blockAdj(i), out = new Set(), st = [];
  for (const h of hits) { if (out.has(h)) continue; const d = blkDist(h); out.add(h); st.push(h);
    while (st.length) { const x = st.pop(); for (const y of adj.get(x) || []) if (!out.has(y) && blkDist(y) === d) { out.add(y); st.push(y); } } }
  return out;
}
function paintAt(pt) {
  const t0 = performance.now(), r = +$('brush').value, er = S.tool === 'paint' && S.strokeErase, d = S.tool === 'erase' || er ? 0 : S.cur, only = $('onlyun').checked && d !== 0, seen = new Set(), lv = level(); let under = null;
  if (d && S.locked[d]) { msg(`District ${d} is locked.`, 2000); return; }
  if (FOCUS.size) { for (const x of query(pt, r, 'focus-hit')) { const b = x.id - 1; if (seen.has(b)) continue; seen.add(b); tryBlock(b, d, only, er); } }
  else for (const x of query(pt, r, 'bg-hit')) { const i = x.id - 1;
    if (lv === 'county') { const k = U.county[i]; if (seen.has(k)) continue; seen.add(k); for (const j of members[k]) tryBG(j, d, only, er); }
    else { if (seen.has(i)) continue; seen.add(i);
      // A split precinct gives up only the piece under the brush: the connected run of blocks in one district.
      if (S.asg[i] === SPLIT && PCU.has(i)) { if (!under) { under = new Map(); for (const f of query(pt, r, 'pc-fill')) { const b = f.id - 1, u = blkBG[b]; if (!under.has(u)) under.set(u, new Set()); under.get(u).add(b); } }
        const hits = under.get(i); if (hits) for (const b of pieceOf(i, hits)) tryBlock(b, d, only, er); }
      else tryBG(i, d, only, er); } }
  S.lastMs = performance.now() - t0; schedule(); refreshMargin(false);
}
// ---------- focus: edit the blocks of one precinct (and optionally its neighbours) ----------
// Block shapes come from the zoom-12 block tiles, fetched and decoded only for the tiles the focused precincts touch,
// then drawn from a small GeoJSON source, so they show at any zoom.
// Block tiles carry a margin of overlap. Trim every ring to its own tile so a block that crosses tiles is not drawn twice.
function clipRing(ring, ext) {
  let pts = ring.slice(0, -1);
  const cut = (ax, keep, lim) => { const out = [], n = pts.length;
    for (let k = 0; k < n; k++) { const a = pts[k], b = pts[(k + 1) % n], ia = keep(a[ax]), ib = keep(b[ax]);
      if (ia !== ib) { const lo = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? a : b, hi = lo === a ? b : a, t = (lim - lo[ax]) / (hi[ax] - lo[ax]), o = 1 - ax, q = [0, 0]; q[ax] = lim; q[o] = lo[o] + t * (hi[o] - lo[o]); if (ia) { out.push(a, q); } else out.push(q); }
      else if (ia) out.push(a); }
    pts = out; };
  let inside = true; for (const q of pts) if (q[0] < 0 || q[1] < 0 || q[0] > ext || q[1] > ext) { inside = false; break; }
  if (inside) return ring;
  cut(0, v => v >= 0, 0); cut(0, v => v <= ext, ext); cut(1, v => v >= 0, 0); cut(1, v => v <= ext, ext);
  if (pts.length < 3) return []; pts.push(pts[0]); return pts;
}
function decodeTile(buf, z, x, y, want) {
  const u8 = new Uint8Array(buf), out = []; let p = 0;
  const vi = () => { let r = 0, s = 0, b; do { b = u8[p++]; r += (b & 127) * Math.pow(2, s); s += 7; } while (b & 128); return r; };
  const skip = w => { if (w === 0) vi(); else if (w === 2) p += vi(); else if (w === 5) p += 4; else if (w === 1) p += 8; };
  const n = Math.pow(2, z), toLL = (px, py, ext) => { const X = (x + px / ext) / n, Y = (y + py / ext) / n; return [X * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * Y))) * 180 / Math.PI]; };
  while (p < u8.length) { const tag = vi(); if (tag >> 3 !== 3 || (tag & 7) !== 2) { skip(tag & 7); continue; }
    const lend = p + vi(), feats = []; let ext = 4096, name = '';
    while (p < lend) { const tg = vi(), f = tg >> 3, w = tg & 7;
      if (f === 1 && w === 2) { const l = vi(); name = new TextDecoder().decode(u8.subarray(p, p + l)); p += l; }
      else if (f === 2 && w === 2) { const l = vi(); feats.push([p, p + l]); p += l; }
      else if (f === 5 && w === 0) ext = vi(); else skip(w); }
    if (name !== 'blk') continue;
    for (const [fs, fe] of feats) { p = fs; let id = 0, gs = 0, ge = 0;
      while (p < fe) { const tg = vi(), f = tg >> 3, w = tg & 7; if (f === 1 && w === 0) id = vi(); else if (f === 4 && w === 2) { const l = vi(); gs = p; ge = p + l; p = ge; } else skip(w); }
      if (!id || !want(id - 1)) continue;
      p = gs; let cx = 0, cy = 0, ring = null; const rings = [];
      while (p < ge) { const c = vi(), cmd = c & 7, cnt = c >> 3;
        if (cmd === 7) { if (ring) { ring.push(ring[0]); rings.push(ring); ring = null; } continue; }
        for (let k = 0; k < cnt; k++) { const a = vi(), b = vi(); cx += (a % 2 ? -(a + 1) / 2 : a / 2); cy += (b % 2 ? -(b + 1) / 2 : b / 2); if (cmd === 1) ring = [[cx, cy]]; else ring.push([cx, cy]); } }
      const polys = []; let sign = 0;
      for (let rg of rings) { rg = clipRing(rg, ext); if (rg.length < 4) continue; let ar = 0; for (let k = 0; k < rg.length - 1; k++) ar += rg[k][0] * rg[k + 1][1] - rg[k + 1][0] * rg[k][1]; if (!sign) sign = ar >= 0 ? 1 : -1;
        const ll = rg.map(q => toLL(q[0], q[1], ext)); if ((ar >= 0 ? 1 : -1) === sign || !polys.length) polys.push([ll]); else polys[polys.length - 1].push(ll); }
      if (polys.length) out.push({ type: 'Feature', id, properties: {}, geometry: polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys } }); }
    p = lend; }
  return out;
}
async function tileBytes(z, x, y) { const r = await PM.getZxy(z, x, y); if (!r || !r.data) return null; let d = r.data; const h = new Uint8Array(d, 0, 2);
  if (h[0] === 0x1f && h[1] === 0x8b) d = await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); return d; }
// Fetch and cache the block shapes of the given precincts.
async function fetchUnits(units) {
  const need = units.filter(i => !GEO.has(i)); if (!need.length) return;
  const z = BLKZ, n = Math.pow(2, z), tiles = new Set(), bucket = new Map(need.map(i => [i, []]));
  const tx = lon => Math.floor((lon + 180) / 360 * n), ty = lat => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
  for (const i of need) { const x0 = tx(bbox[4 * i]), x1 = tx(bbox[4 * i + 2]), y0 = ty(bbox[4 * i + 3]), y1 = ty(bbox[4 * i + 1]); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.add(x + '/' + y); }
  const near = new Set(need); for (const i of need) for (let k = adjStart[i]; k < adjStart[i + 1]; k++) near.add(adjNbr[k]);
  const rim = new Map(need.map(i => [i, []])), key = q => q[0].toFixed(6) + ',' + q[1].toFixed(6);
  const eachSeg = (f, fn) => { const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates; for (const poly of polys) for (const ring of poly) for (let k = 0; k < ring.length - 1; k++) { const p = key(ring[k]), q = key(ring[k + 1]); fn(p < q ? p + '|' + q : q + '|' + p, ring[k], ring[k + 1]); } };
  const list = [...tiles], want = b => near.has(blkBG[b]); let at = 0;
  // Within one tile, a block edge shared with a block of another precinct is a piece of the precinct's outer border.
  const run = async () => { while (at < list.length) { const [x, y] = list[at++].split('/').map(Number), d = await tileBytes(z, x, y); if (!d) continue;
    const feats = decodeTile(d, z, x, y, want), segs = new Map(), others = [];
    for (const f of feats) { const b = f.id - 1, ui = blkBG[b]; if (!bucket.has(ui)) { others.push(f); continue; } bucket.get(ui).push(f);
      eachSeg(f, (kk, p, q) => { const o = segs.get(kk); if (!o) segs.set(kk, { b, p, q }); else if (o.b >= 0) { const uo = blkBG[o.b]; if (uo !== ui) { rim.get(ui).push([p, q, b, o.b]); rim.get(uo).push([p, q, o.b, b]); } o.b = -1; } }); }
    for (const f of others) { const b = f.id - 1; eachSeg(f, kk => { const o = segs.get(kk); if (o && o.b >= 0) rim.get(blkBG[o.b]).push([o.p, o.q, o.b, b]); }); } } };
  await Promise.all(Array.from({ length: 8 }, run));
  for (const [i, f] of bucket) { GEO.set(i, f); RIM.set(i, rim.get(i)); }
}
function tilesFor(i) { const n = Math.pow(2, BLKZ), tx = lon => Math.floor((lon + 180) / 360 * n), ty = lat => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
  return (tx(bbox[4 * i + 2]) - tx(bbox[4 * i]) + 1) * (ty(bbox[4 * i + 1]) - ty(bbox[4 * i + 3]) + 1); }
// District borders inside one split precinct: block edges whose two sides are in different districts.
// Block outlines for the open precinct, leaving out the cuts made where a block crosses a tile edge.
function blockEdges(feats) {
  const n = Math.pow(2, BLKZ), fx = q => (q[0] + 180) / 360 * n, fy = q => { const r = q[1] * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n; };
  const onGrid = (u, v) => { const r = Math.round(u); return Math.abs(u - r) < 1e-4 && Math.abs(v - r) < 1e-4; }, out = [];
  for (const f of feats) { const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    for (const poly of polys) for (const ring of poly) { let run = [ring[0]];
      for (let k = 0; k < ring.length - 1; k++) { const p = ring[k], q = ring[k + 1];
        if (onGrid(fx(p), fx(q)) || onGrid(fy(p), fy(q))) { if (run.length > 1) out.push(run); run = [q]; } else run.push(q); }
      if (run.length > 1) out.push(run); } }
  return out;
}
function unitLines(i) {
  const v = S.ov.get(i), s = bStart[i], seen = new Map(), out = [], key = q => q[0].toFixed(6) + ',' + q[1].toFixed(6);
  for (const f of GEO.get(i)) { const d = v[f.id - 1 - s], g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    for (const poly of polys) for (const ring of poly) for (let k = 0; k < ring.length - 1; k++) { const a = key(ring[k]), b = key(ring[k + 1]), kk = a < b ? a + '|' + b : b + '|' + a, o = seen.get(kk);
      if (o === undefined) seen.set(kk, d); else if (o !== d && o !== -1) { out.push([ring[k], ring[k + 1]]); seen.set(kk, -1); } } }
  for (const r of RIM.get(i) || []) if (blkDist(r[2]) !== blkDist(r[3])) out.push([r[0], r[1]]);
  return out;
}
// Redraw the split precincts as pieces: each block filled with its district, borders sewn along the new lines.
let pcT = 0, pcBusy = false;
function schedulePieces() { clearTimeout(pcT); pcT = setTimeout(rebuildPieces, 40); }
async function rebuildPieces() {
  if (!S.ready || pcBusy) { if (pcBusy) schedulePieces(); return; }
  const target = [], missing = []; for (const i of S.ov.keys()) { if (FOCUS.has(i)) continue; if (GEO.has(i)) target.push(i); else if (tilesFor(i) <= 600) missing.push(i); }
  if (missing.length) { pcBusy = true; if (missing.length > 20) msg(`Stitching ${fmt(missing.length)} split precincts`);
    try { await fetchUnits(missing); } catch (e) { console.error(e); } pcBusy = false; if (missing.length > 20) msg(''); if (missing.some(i => GEO.has(i))) { for (const i of missing) pcDirty.add(i); schedulePieces(); } if (!target.length) return; }
  const same = target.length === PCU.size && target.every(i => PCU.has(i)); if (same && !pcDirty.size) return;
  const old = new Set(PCU); PCU.clear(); for (const i of target) PCU.add(i);
  if (!same) { const feats = []; for (const i of target) for (const f of GEO.get(i)) feats.push(f); map.getSource('pieces').setData({ type: 'FeatureCollection', features: feats }); }
  for (const i of target) if (!old.has(i) || pcDirty.has(i)) { const v = S.ov.get(i), s = bStart[i]; bgState(i, { pc: true }); for (let k = 0; k < v.length; k++) map.setFeatureState({ source: 'pieces', id: s + k + 1 }, { d: v[k] }); LINES.set(i, unitLines(i)); reEdge(i); }
  for (const i of old) if (!PCU.has(i)) { bgState(i, { pc: false }); LINES.delete(i); reEdge(i); }
  pcDirty.clear(); const segs = []; for (const i of target) for (const sg of LINES.get(i) || []) segs.push(sg);
  map.getSource('pclines').setData({ type: 'FeatureCollection', features: segs.length ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: segs } }] : [] });
}
let focusBusy = false;
function placeRecon() {
  const b = $('recon'); if (!FOCUS.size) { b.style.display = 'none'; return; }
  let x1 = -Infinity, y1 = -Infinity; for (const i of FOCUS) { if (bbox[4 * i + 2] > x1) x1 = bbox[4 * i + 2]; if (bbox[4 * i + 3] > y1) y1 = bbox[4 * i + 3]; }
  const p = map.project([x1, y1]), box = map.getContainer().getBoundingClientRect();
  b.style.display = 'block'; b.style.left = Math.max(8, Math.min(box.width - b.offsetWidth - 8, p.x + 10)) + 'px'; b.style.top = Math.max(8, Math.min(box.height - 44, p.y - 34)) + 'px';
}
// Close the block view. Precincts left split are redrawn as pieces along the new lines; untouched ones return to whole.
function exitFocus(quiet) {
  if (!FOCUS.size) return; const units = [...FOCUS]; FOCUS.clear(); focusBlocks.clear();
  if (map.getSource('focus')) { map.removeFeatureState({ source: 'focus' }); map.getSource('focus').setData({ type: 'FeatureCollection', features: [] }); map.getSource('focuslines').setData({ type: 'FeatureCollection', features: [] }); }
  for (const i of units) { bgState(i, { focus: false }); pcDirty.add(i); }
  placeRecon(); schedulePieces(); if (!quiet) msg('');
}
async function setFocus(units) {
  if (focusBusy) return; focusBusy = true;
  try {
    exitFocus(true); units = units.filter(i => tilesFor(i) <= 600);
    if (!units.length) { msg('That precinct is too large to open at block level.', 5000); return; }
    if (units.some(i => !GEO.has(i))) msg('Loading blocks');
    await fetchUnits(units);
    for (const i of units) { FOCUS.add(i); for (let b = bStart[i]; b < bStart[i + 1]; b++) focusBlocks.add(b); bgState(i, { focus: true, pc: false }); }
    await rebuildPieces();
    const feats = []; for (const i of units) for (const f of GEO.get(i)) feats.push(f);
    map.getSource('focus').setData({ type: 'FeatureCollection', features: feats });
    map.getSource('focuslines').setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: blockEdges(feats) } }] });
    for (const b of focusBlocks) map.setFeatureState({ source: 'focus', id: b + 1 }, { d: blkDist(b) });
    placeRecon(); msg(`Editing blocks in ${units.length === 1 ? 'precinct ' + (U.names[units[0]] || '') : units.length + ' precincts'}. Press Reconsolidate, double-click outside or press Esc when done.`);
  } catch (e) { console.error(e); msg('Could not load blocks: ' + e.message, 6000); } finally { focusBusy = false; }
}
// ---------- box and lasso selection (Ctrl-drag and Alt-drag) ----------
let SEL = null;
function drawSel() {
  const s = $('sel'); if (!SEL || SEL.pts.length < 2) { s.innerHTML = ''; return; }
  if (SEL.type === 'box') { const a = SEL.pts[0], b = SEL.pts[SEL.pts.length - 1]; s.innerHTML = `<rect x="${Math.min(a.x, b.x)}" y="${Math.min(a.y, b.y)}" width="${Math.abs(a.x - b.x)}" height="${Math.abs(a.y - b.y)}"/>`; }
  else s.innerHTML = `<polygon points="${SEL.pts.map(p => p.x + ',' + p.y).join(' ')}"/>`;
}
function inPoly(x, y, p) { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const a = p[i], b = p[j]; if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; }
function finishSel() {
  const s = SEL; SEL = null; drawSel(); if (!s || s.pts.length < 2) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of s.pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  if (x1 - x0 < 3 && y1 - y0 < 3) return;
  const lv = level(), blk = FOCUS.size > 0, d = S.tool === 'erase' ? 0 : S.cur, only = $('onlyun').checked && d !== 0;
  if (d && S.locked[d]) { msg(`District ${d} is locked.`, 2000); return; }
  const ids = new Set(), out = new Set();
  for (const f of map.queryRenderedFeatures([[x0, y0], [x1, y1]], { layers: [blk ? 'focus-hit' : 'bg-hit'] })) {
    if (ids.has(f.id) || out.has(f.id)) continue;
    if (s.type === 'lasso') { const g = f.geometry, ring = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0][0]; let sx = 0, sy = 0; for (const c of ring) { const q = map.project(c); sx += q.x; sy += q.y; }
      if (!inPoly(sx / ring.length, sy / ring.length, s.pts)) { out.add(f.id); continue; } }
    ids.add(f.id);
  }
  // Split precincts in the selection give up only the pieces the selection reaches.
  const pcHits = new Map(); if (!blk && lv !== 'county') for (const f of map.queryRenderedFeatures([[x0, y0], [x1, y1]], { layers: ['pc-fill'] })) {
    if (s.type === 'lasso') { const g = f.geometry, ring = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0][0]; let sx = 0, sy = 0; for (const c of ring) { const q = map.project(c); sx += q.x; sy += q.y; } if (!inPoly(sx / ring.length, sy / ring.length, s.pts)) continue; }
    const b = f.id - 1, u = blkBG[b]; if (!pcHits.has(u)) pcHits.set(u, new Set()); pcHits.get(u).add(b); }
  S.painting = true; S.strokeErase = false; S.stroke = []; const seen = new Set(), t0 = performance.now();
  for (const id of ids) { const u = id - 1;
    if (blk) tryBlock(u, d, only, false);
    else if (lv === 'county') { const k = U.county[u]; if (seen.has(k)) continue; seen.add(k); for (const j of members[k]) tryBG(j, d, only, false); }
    else if (S.asg[u] === SPLIT && PCU.has(u)) { const h = pcHits.get(u); if (h) for (const b of pieceOf(u, h)) tryBlock(b, d, only, false); }
    else tryBG(u, d, only, false); }
  S.lastMs = performance.now() - t0; endStroke();
}
let hoverT = 0;
function hover(pt) {
  const now = performance.now(); if (now - hoverT < 60 || !S.ready) return; hoverT = now; const h = $('hover');
  if (FOCUS.size) { const f = query(pt, 0, 'focus-hit'); if (f.length) { const b = f[0].id - 1, i = blkBG[b], d = blkDist(b), vt = bD[b] + bR[b];
    h.innerHTML = `<b>${U.counties[U.county[i]]} County</b> · block ${bgeoid[b]}<br>Population ${fmt(bpop[b])} · Dem ${vt > 0.05 ? (100 * bD[b] / vt).toFixed(1) + '%' : 'n/a'} · ${d ? 'District ' + d : 'Unassigned'}`; houseHover(h, U.county[i]); return; } }
  const f = query(pt, 0, 'bg-hit'); if (!f.length) { h.textContent = 'Hover the map for details'; return; }
  if (level() === 'county') { const k = U.county[f[0].id - 1], ms = members[k]; let p = 0, d = 0, r = 0; const ds = new Set();
    for (const j of ms) { p += pop[j]; d += eD[j]; r += eR[j]; const a = S.asg[j]; if (a === SPLIT) for (const x of S.ov.get(j)) ds.add(x); else ds.add(a); }
    const un = ds.delete(0), list = [...ds].sort((x, y) => x - y);
    h.innerHTML = `<b>${U.counties[k]} County</b> · ${fmt(ms.length)} precincts<br>Population ${fmt(p)} · Dem ${d + r > 0.05 ? (100 * d / (d + r)).toFixed(1) + '%' : 'n/a'} · ${list.length ? (list.length > 6 ? list.length + ' districts' : 'District' + (list.length > 1 ? 's ' : ' ') + list.join(', ')) + (un ? ', part unassigned' : '') : 'Unassigned'}`; houseHover(h, k); return; }
  const i = f[0].id - 1, v = eD[i] + eR[i], a = S.asg[i];
  h.innerHTML = `<b>${U.counties[U.county[i]]} County</b> · precinct ${U.names[i] || U.ids[i]}<br>Population ${fmt(pop[i])} · Dem ${v > 0.05 ? (100 * eD[i] / v).toFixed(1) + '%' : 'n/a'} · ${a === SPLIT ? 'Split between districts' : a ? 'District ' + a : 'Unassigned'}`; houseHover(h, U.county[i]);
}
function endStroke() { if (!S.painting) return; S.painting = false; if (S.stroke && S.stroke.length) { S.stroke.t = performance.now(); S.undo.push(S.stroke); if (S.undo.length > 300) S.undo.shift(); S.redo = []; } S.stroke = null; countPieces(); allDirty = true; schedule(); refreshMargin(true); schedulePieces(); autosave(); }
// Replaying a step in reverse records its own reverse, so undo and redo are the same operation on two stacks.
function replay(from, to) {
  if (S.painting) return; const s = from.pop(); if (!s) return;
  S.stroke = [];
  for (let k = s.length - 1; k >= 0; k--) { const u = s[k];
    if (u.b !== undefined) setBlock(u.b, u.o);
    else if (u.ov) { setBG(u.i, u.ov[0]); const st = bStart[u.i]; for (let x = 0; x < u.ov.length; x++) if (u.ov[x] !== u.ov[0]) setBlock(st + x, u.ov[x]); }
    else setBG(u.i, u.o); }
  const r = S.stroke; S.stroke = null; r.t = 0; to.push(r); if (to.length > 300) to.shift();
  countPieces(); allDirty = true; schedule(); refreshMargin(true); schedulePieces(); autosave();
}
function undo() { replay(S.undo, S.redo); }
function redo() { replay(S.redo, S.undo); }

// ---------- saved plans (IndexedDB) ----------
let dbp = null;
function db() { if (!dbp) dbp = new Promise((res, rej) => { const q = indexedDB.open('txpainter', 1); q.onupgradeneeded = () => q.result.createObjectStore('plans'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); return dbp; }
async function idb(mode, fn) { const d = await db(); return new Promise((res, rej) => { const tx = d.transaction('plans', mode), rq = fn(tx.objectStore('plans')); tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error); }); }
const ovList = () => [...S.ov.entries()].map(([i, v]) => [i, v.slice()]);
const snapshot = () => ({ n: S.n, basis: S.basis, elec: S.elec, asg: S.asg.slice(), ov: ovList(), locked: Array.from(S.locked), at: Date.now() });
let saveT = 0;
function autosave() { clearTimeout(saveT); saveT = setTimeout(() => { idb('readwrite', s => s.put(snapshot(), '__autosave')).catch(() => {}); }, 400); }
async function listPlans() { try { const keys = await idb('readonly', s => s.getAllKeys()); const sel = $('pload'); sel.length = 1; for (const k of keys) if (k !== '__autosave') sel.add(new Option(k, k)); } catch (e) {} }
function loadSnapshot(p) {
  if (!p || !p.asg || p.asg.length !== NB) return false;
  const ov = new Map(); for (const [i, v] of (p.ov || [])) { if (v.length !== bStart[i + 1] - bStart[i]) return false; ov.set(i, Uint16Array.from(v)); }
  for (let i = 0; i < NB; i++) if (p.asg[i] === SPLIT && !ov.has(i)) return false;
  S.n = p.n || 31; $('nd').value = S.n; if (U.populations.includes(p.basis)) S.basis = p.basis; if (U.elections.includes(p.elec)) S.elec = p.elec;
  $('basis').value = S.basis; $('elec').value = S.elec; S.asg.set(p.asg); S.ov = ov; S.locked.fill(0); (p.locked || []).forEach((x, d) => { if (d <= MAXD) S.locked[d] = x ? 1 : 0; }); S.undo = []; S.redo = []; if (S.cur > S.n) S.cur = 1; bindColumns(); buildTable(); return true;
}

// ---------- import / export ----------
function onWorker(e) {
  const m = e.data;
  if (m.type === 'imported') {
    if (!m.lines) { msg('No block rows found in that file.', 6000); return; }
    if (m.max > S.n) { S.n = m.max; $('nd').value = S.n; buildTable(); }
    S.asg.set(m.asg); S.ov = new Map(); let o = 0; for (const i of m.split) { const len = bStart[i + 1] - bStart[i]; S.ov.set(i, m.data.slice(o, o + len)); o += len; }
    exitFocus(true); S.undo = []; S.redo = []; applyAll(); setView(S.view); autosave(); msg(`Imported ${fmt(m.lines)} ${m.kind} into ${m.max} districts.` + (m.miss ? ` ${fmt(m.miss)} rows did not match a block.` : ''), 6000);
  } else if (m.type === 'exported') {
    const u = URL.createObjectURL(m.blob), a = document.createElement('a'); a.href = u; a.download = ($('pname').value.trim() || 'painter') + ' block assignments.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); msg(`Exported ${fmt(m.rows)} blocks.`, 4000);
  }
}

// ---------- start ----------
function addLayers(base) {
  map.addSource('tx', { type: 'vector', url: 'pmtiles://' + url('texas.pmtiles') });
  map.addSource('pieces', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0 });
  map.addSource('pclines', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0 });
  // Sit above the basemap's land, water and roads but under its labels: insert before the first label layer that follows the last non-label layer.
  let before; if (base) { const ls = map.getStyle().layers; let last = -1; ls.forEach((l, k) => { if (l.type !== 'symbol') last = k; }); before = ls[last + 1] && ls[last + 1].id; }
  // On the street basemap the shading goes under the roads, so streets stay readable through it.
  const under = before;
  map.addLayer({ id: 'bg-hit', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': CLEAR, 'fill-antialias': false } }, before);
  map.addSource('focus', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0 });
  map.addSource('dlab', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('focuslines', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0 });
  map.addLayer({ id: 'bg-lean', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': LEAN, 'fill-opacity': 1, 'fill-antialias': false } }, under);
  map.addLayer({ id: 'bg-fill', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': matchExpr(FAINT), 'fill-opacity': 0.6, 'fill-antialias': false } }, under);
  map.addLayer({ id: 'pc-fill', type: 'fill', source: 'pieces', paint: { 'fill-color': matchExpr('rgba(0,0,0,0)'), 'fill-opacity': 0.6, 'fill-antialias': false } }, under);
  map.addLayer({ id: 'focus-hit', type: 'fill', source: 'focus', paint: { 'fill-color': CLEAR, 'fill-antialias': false } }, before);
  map.addLayer({ id: 'focus-fill', type: 'fill', source: 'focus', paint: { 'fill-color': matchExpr(C.empty), 'fill-opacity': 0.6, 'fill-antialias': false } }, under);
  map.addLayer({ id: 'focus-line', type: 'line', source: 'focuslines', paint: { 'line-color': C.line, 'line-opacity': 0.55, 'line-width': 0.7 } }, before);
  map.addLayer({ id: 'edge-thin', type: 'line', source: 'tx', 'source-layer': 'edge', minzoom: 10, paint: { 'line-color': C.thin, 'line-width': 0.4 } }, before);
  map.addLayer({ id: 'cty-line', type: 'line', source: 'tx', 'source-layer': 'cty', layout: { visibility: $('ctyb').checked ? 'visible' : 'none' }, paint: { 'line-color': C.cty, 'line-opacity': 0.75, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.6, 10, 1.6] } }, before);
  map.addLayer({ id: 'edge-on', type: 'line', source: 'tx', 'source-layer': 'edge', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.line, 'line-opacity': ['match', ON, 1, 1, 0], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 9, 1.8, 13, 3] } }, before);
  map.addLayer({ id: 'pc-line', type: 'line', source: 'pclines', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.line, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1, 9, 1.8, 13, 3] } }, before);
  map.addLayer({ id: 'bg-mask', type: 'fill', source: 'tx', 'source-layer': 'bg', paint: { 'fill-color': THEME === 'dark' ? '#0e1626' : '#fbf9f4', 'fill-opacity': ['case', ['boolean', ['feature-state', 'out'], false], 0.78, 0] } }, before);
  map.addLayer({ id: 'bg-stray', type: 'line', source: 'tx', 'source-layer': 'bg', paint: { 'line-color': ['match', ['to-number', ['feature-state', 'stray'], 0], 1, '#e0a100', '#12a594'], 'line-width': 3, 'line-opacity': ['case', ['>', ['to-number', ['feature-state', 'stray'], 0], 0], 1, 0] } }, before);
  map.addLayer({ id: 'edge-split', type: 'line', source: 'tx', 'source-layer': 'edge', paint: { 'line-color': C.line, 'line-opacity': ['match', ON, 2, 0.55, 0], 'line-width': 1, 'line-dasharray': [2, 2] } }, before);
  if (base) { try { map.addLayer({ id: 'cty-lab', type: 'symbol', source: 'tx', 'source-layer': 'ctyp', minzoom: 6.5, maxzoom: 11, layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': C.lab, 'text-halo-color': C.halo, 'text-halo-width': 1.2 } }); } catch (e) {} }
  if (base) { try { map.addLayer({ id: 'dlab', type: 'symbol', source: 'dlab', layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 5, 12, 10, 20], 'text-allow-overlap': false, 'text-ignore-placement': false, 'text-padding': 1 }, paint: { 'text-color': C.lab, 'text-halo-color': C.halo, 'text-halo-width': 2 } }); } catch (e) {} }
  scheduleLabels(); applyBorders();
}
// Border colour and thickness, per kind of line. A null colour means the theme's own.
const BORD = { dist: { c: null, w: 1 }, cty: { c: null, w: 1 }, prec: { c: null, w: 1 } };
try { const b = JSON.parse(localStorage.getItem('usaredraw.borders') || 'null'); if (b) for (const k in BORD) if (b[k]) { BORD[k].c = b[k].c || null; BORD[k].w = +b[k].w || 1; } } catch (e) {}
function applyBorders() {
  const zw = (m, st) => ['interpolate', ['linear'], ['zoom'], ...st.flatMap(([z, w]) => [z, w * m])], D = BORD.dist, K = BORD.cty, P = BORD.prec, set = (id, p, v) => { if (map && map.getLayer(id)) map.setPaintProperty(id, p, v); };
  for (const id of ['edge-on', 'pc-line']) { set(id, 'line-color', D.c || C.line); set(id, 'line-width', zw(D.w, [[5, 1], [9, 1.8], [13, 3]])); }
  set('edge-split', 'line-color', D.c || C.line); set('edge-split', 'line-width', D.w);
  set('cty-line', 'line-color', K.c || C.cty); set('cty-line', 'line-width', zw(K.w, [[5, 0.6], [10, 1.6]]));
  set('edge-thin', 'line-color', P.c || C.thin); set('edge-thin', 'line-width', 0.4 * P.w); set('focus-line', 'line-color', P.c || C.line); set('focus-line', 'line-width', 0.7 * P.w);
  for (const k in BORD) { const ci = $('bc-' + k); if (!ci) continue; ci.value = BORD[k].c || C.line; $('bw-' + k).value = Math.round(BORD[k].w * 100); $('bv-' + k).textContent = '×' + BORD[k].w.toFixed(2).replace(/\.?0+$/, ''); }
  try { localStorage.setItem('usaredraw.borders', JSON.stringify(BORD)); } catch (e) {}
}
async function restyle() {
  if (!S.ready) return; const { style, base } = await loadStyle();
  FOCUS.clear(); focusBlocks.clear(); PCU.clear(); LINES.clear(); placeRecon(); msg('');
  S.ready = false; map.setStyle(style, { diff: false });
  map.once('style.load', () => { addLayers(base); S.ready = true; applyLean(); applyAll(); setView(S.view); STRAY.lit = []; strayPaint(); limPaint(null); });
}
async function setTheme(th) {
  THEME = th; C = PAL[th]; FAINT = C.faint; document.documentElement.dataset.theme = th; $('theme').textContent = th === 'dark' ? 'Dark' : 'Light'; if (S.ready) { buildTable(); schedule(); }
  try { localStorage.setItem('txpainter.theme', th); } catch (e) {}
  await restyle();
}
async function start() {
  await loadData(); bindColumns(); buildTable(); recount(); render();
  const { style, base } = await loadStyle();
  PM = new pmtiles.PMTiles(CFG.blockTiles || url('blocks.pmtiles')); const proto = new pmtiles.Protocol(); proto.add(PM); maplibregl.addProtocol('pmtiles', proto.tile);
  map = new maplibregl.Map({ container: 'map', style, bounds: [[-106.8, 25.7], [-93.4, 36.7]], dragRotate: false, boxZoom: false, doubleClickZoom: false, pitchWithRotate: false, attributionControl: { compact: true } });
  window.painter = { get bbox() { return bbox; }, get U() { return U; }, redraw: () => { allDirty = true; schedule(); }, pieceOf, blockAdj, S, T, map, applyAll, applyLean, setFocus, exitFocus, FOCUS, stats: () => ({ P: T.P, D: T.D, R: T.R, ideal: T.total / S.n, pieces, split: S.ov.size }) };
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('load', async () => {
    { const at = document.querySelector('.maplibregl-ctrl-attrib'); if (at) { at.classList.remove('maplibregl-compact-show'); at.removeAttribute('open'); } }
    addLayers(base);
    try { const p = await idb('readonly', s => s.get('__autosave')); loadSnapshot(p); } catch (e) {}
    S.ready = true; applyLean(); applyAll(); setView(S.view); listPlans();
    $('limlist').innerHTML = U.counties.map(c => `<option value="${c} County">`).join('');
    fetch(url('places.json')).then(r => r.json()).then(p => { PLACES = p; $('limlist').innerHTML = U.counties.map(c => `<option value="${c} County">`).join('') + p.map(c => `<option value="${c.replace(/"/g, '&quot;')}">`).join(''); let sv = ''; try { sv = localStorage.getItem('usaredraw.limit') || ''; } catch (e) {} if (sv) setLimit(sv, true); }).catch(() => {});
    map.getCanvas().style.cursor = 'crosshair'; $('hover').textContent = 'Hover the map for details';
  });
  map.on('mousedown', e => {
    if (!S.ready || S.space || S.tool === 'pan' || e.originalEvent.button !== 0) return;
    e.preventDefault();
    const oe = e.originalEvent;
    if (oe.ctrlKey || oe.metaKey || oe.altKey) { SEL = { type: oe.altKey ? 'lasso' : 'box', pts: [{ x: e.point.x, y: e.point.y }] }; return; }
    const fg = FOCUS.size ? query(e.point, 0, 'focus-hit') : [];
    if (FOCUS.size && !fg.length) return;
    if (S.tool === 'pick') { const f = query(e.point, 0, 'bg-hit'); if (f.length) { const d = fg.length ? blkDist(fg[0].id - 1) : disp[f[0].id - 1]; if (d && d !== SPLIT) select(d); } return; }
    S.strokeErase = false;
    S.painting = true; S.stroke = []; paintAt(e.point);
  });
  map.on('move', placeRecon);
  map.on('mousemove', e => { if (SEL) { const q = { x: e.point.x, y: e.point.y }; if (SEL.type === 'box') SEL.pts[1] = q; else SEL.pts.push(q); drawSel(); } else if (S.painting) paintAt(e.point); else hover(e.point); });
  // Double-click a precinct to open its blocks (with its neighbours if that option is on). The two clicks are undone first.
  map.on('dblclick', e => {
    if (!S.ready || S.space || S.tool === 'pan') return;
    // With the option on, leaving the block view takes a double-click outside it, so a stray click cannot close it.
    if (FOCUS.size) { if (!query(e.point, 0, 'focus-hit').length) exitFocus(); return; }
    const f = query(e.point, 0, 'bg-hit'); if (!f.length) return;
    const now = performance.now(); for (let k = 0; k < 2 && S.undo.length && now - S.undo[S.undo.length - 1].t < 800; k++) undo(); S.redo = [];
    const i = f[0].id - 1, units = [i]; if ($('nbr').checked) for (let k = adjStart[i]; k < adjStart[i + 1]; k++) units.push(adjNbr[k]);
    setFocus(units);
  });
  window.addEventListener('mouseup', () => { if (SEL) finishSel(); else endStroke(); });
}

// ---------- controls ----------
document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { S.tool = b.dataset.tool; document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x === b)); if (map) map.getCanvas().style.cursor = S.tool === 'pan' ? '' : 'crosshair'; });
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => setView(b.dataset.view));
try { $('dlabels').checked = localStorage.getItem('txpainter.dlabels') !== '0'; $('ctyb').checked = localStorage.getItem('txpainter.ctyb') !== '0'; } catch (e) {}
$('ctyb').onchange = e => { try { localStorage.setItem('txpainter.ctyb', e.target.checked ? '1' : '0'); } catch (x) {} if (map.getLayer('cty-line')) map.setLayoutProperty('cty-line', 'visibility', e.target.checked ? 'visible' : 'none'); };
$('dlabels').onchange = e => { try { localStorage.setItem('txpainter.dlabels', e.target.checked ? '1' : '0'); } catch (x) {} drawLabels(); };
try { const o = JSON.parse(localStorage.getItem('txpainter.opacity2') || 'null'); if (o) { $('op').value = o[0]; $('oplean').value = o[1]; $('opline').value = o[2]; if (o[3]) $('leanmode').value = o[3]; if (o[4]) $('mult').value = o[4]; } } catch (e) {}
for (const id of ['op', 'oplean', 'opline']) $(id).oninput = () => setView(S.view);
for (const id of ['leanmode', 'mult']) $(id).onchange = () => setView(S.view);
$('unit').onchange = () => exitFocus();
$('tb').onclick = e => { if (e.target.classList.contains('lk')) { S.locked[+e.target.dataset.d] = e.target.checked ? 1 : 0; autosave(); return; } const r = e.target.closest('tr'); if (r) select(+r.dataset.d); };
$('tb').ondblclick = e => { if (e.target.closest('tr') && !e.target.classList.contains('lk')) setDrawer(true); };
$('lkall').onclick = () => { let any = false; for (let d = 1; d <= S.n; d++) if (S.locked[d]) any = true; for (let d = 1; d <= S.n; d++) S.locked[d] = any ? 0 : 1; document.querySelectorAll('.lk').forEach(c => { c.checked = !any; }); autosave(); };
$('basis').onchange = e => { S.basis = e.target.value; bindColumns(); recount(); HOUSE.cls = null; houseTally(false); schedule(); refreshMargin(true); autosave(); };
$('elec').onchange = e => { S.elec = e.target.value; bindColumns(); recount(); if (S.ready) applyLean(); schedule(); refreshMargin(true); autosave(); };
$('tol').oninput = () => { allDirty = true; schedule(); };
$('nd').onchange = e => {
  const n = Math.max(1, Math.min(MAXD, Math.round(+e.target.value) || 31)); e.target.value = n; S.n = n;
  for (let i = 0; i < NB; i++) if (S.asg[i] !== SPLIT && S.asg[i] > n) S.asg[i] = 0;
  for (const [i, v] of [...S.ov]) { for (let k = 0; k < v.length; k++) if (v[k] > n) v[k] = 0; if (v.every(x => x === v[0])) { S.ov.delete(i); S.asg[i] = v[0]; } }
  exitFocus(true); if (S.cur > n) S.cur = n; S.undo = []; S.redo = []; HOUSE.cls = null; HOUSE.st = null; buildTable(); if (S.ready) { applyAll(); setView(S.view); } autosave();
};
$('undo').onclick = undo; $('redo').onclick = redo;
$('recon').onclick = () => exitFocus();
try { const f = localStorage.getItem('txpainter.floor'); if (f) $('floor').value = f; } catch (e) {}
$('floor').oninput = () => { try { localStorage.setItem('txpainter.floor', $('floor').value); } catch (e) {} allDirty = true; schedule(); };
$('sum').onclick = e => { const g = e.target.closest('[data-find]'); if (!g) return; if (g.dataset.find === 'lim') { if ($('w-plan').hidden) document.querySelector('[data-win="w-plan"]').click(); } else if (g.dataset.find === 'st') { if ($('w-stray').hidden) $('straybtn').click(); } else if (g.dataset.find === 'cr') nextViolation(); else findNext(g.dataset.find); };
for (const id of ['gparty', 'gfloor', 'greach', 'grfloor', 'gslack', 'gseats']) $(id).onchange = goalSet;
$('gbody').onclick = e => { const r = e.target.closest('[data-w]'); if (r) { $('gseats').value = r.dataset.w; goalSet(); } };
$('house').onchange = e => setHouse(e.target.checked);
$('hvar').onchange = e => { HOUSE.v = Math.min(0.2, Math.max(0.005, (+e.target.value || 5) / 100)); if (HOUSE.on) setHouse(true); else drawHousePanel(); };
$('hbody').onclick = e => { const r = e.target.closest('[data-k]'); if (r) jumpCounty(+r.dataset.k); };
drawHousePanel();
// district drawer
const setDrawer = open => { $('drawer').hidden = !open; $('drawtog').classList.toggle('on', open); try { localStorage.setItem('usaredraw.drawer', open ? '1' : '0'); } catch (e) {} allDirty = true; schedule(); if (map) setTimeout(() => map.resize(), 0); setTimeout(() => window.winReflow && window.winReflow(), 0); };
$('drawtog').onclick = () => setDrawer($('drawer').hidden); $('dclose').onclick = () => setDrawer(false);
$('dprev').onclick = () => select(S.cur > 1 ? S.cur - 1 : S.n); $('dnext').onclick = () => select(S.cur < S.n ? S.cur + 1 : 1);
$('dlock').onchange = e => { S.locked[S.cur] = e.target.checked ? 1 : 0; const c = document.querySelector(`.lk[data-d="${S.cur}"]`); if (c) c.checked = e.target.checked; autosave(); };
const setSide = open => { $('side').hidden = !open; $('sidetog').classList.toggle('on', open); try { localStorage.setItem('usaredraw.side', open ? '1' : '0'); } catch (e) {} if (open) { allDirty = true; schedule(); } };
$('sidetog').onclick = () => setSide($('side').hidden);
try { if (localStorage.getItem('usaredraw.side') === '0') { $('side').hidden = true; $('sidetog').classList.remove('on'); } } catch (e) {}
try { if (localStorage.getItem('usaredraw.drawer') === '1') { $('drawer').hidden = false; $('drawtog').classList.add('on'); } } catch (e) {}
if (window.ResizeObserver) new ResizeObserver(() => { if (map) map.resize(); }).observe($('map'));
$('ladder').onclick = e => { const d = e.target.dataset && +e.target.dataset.d; if (d) select(d); };
$('theme').textContent = THEME === 'dark' ? 'Dark' : 'Light'; $('theme').title = 'Switch between light and dark';
const brushLabel = () => { $('brushv').textContent = +$('brush').value ? $('brush').value + ' px' : 'one unit'; }; $('brush').addEventListener('input', brushLabel); brushLabel();
$('emptyrow').onclick = e => { const nb = e.target.closest('[data-next]'); if (nb) { select(+nb.dataset.next); return; } SHOWEMPTY = !SHOWEMPTY; allDirty = true; schedule(); };
try { const sv = localStorage.getItem('usaredraw.view'); if (sv === 'margin') S.view = sv; } catch (e) {}
$('theme').onclick = () => setTheme(THEME === 'dark' ? 'light' : 'dark');
for (const k in BORD) { $('bc-' + k).oninput = e => { BORD[k].c = e.target.value; applyBorders(); }; $('bw-' + k).oninput = e => { BORD[k].w = +e.target.value / 100; applyBorders(); }; }
$('trun').onclick = () => findNext('un');
// Edge sizes: how much room the district list, tool rail, drawer and bottom strip take.
{ let ED = {}; try { ED = JSON.parse(localStorage.getItem('usaredraw.edges') || '{}') || {}; } catch (e) {}
  for (const k of ['side', 'rail', 'drawer', 'strip']) { const el = $('ed-' + k); if (ED[k] && [...el.options].some(o => o.value === ED[k])) el.value = ED[k]; document.documentElement.dataset[k] = el.value;
    el.onchange = () => { ED[k] = el.value; document.documentElement.dataset[k] = el.value; try { localStorage.setItem('usaredraw.edges', JSON.stringify(ED)); } catch (e) {} if (k === 'drawer') $('drawer').style.width = ''; setTimeout(() => { if (map) map.resize(); if (window.winReflow) window.winReflow(); }, 0); }; } }
$('limgo').onclick = () => setLimit($('limit').value); $('limit').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setLimit($('limit').value); } });
$('limit').addEventListener('input', e => { const v = $('limit').value; if ([...$('limlist').options].some(o => o.value === v)) setLimit(v); }); $('limclr').onclick = () => setLimit('');
$('strayscan').onclick = strayScan;
$('straybody').onclick = e => { const b = e.target.closest('[data-a]'); if (!b) return; if (b.dataset.a === 'keepall') { STRAY.items = STRAY.items.filter(it => it.status !== 'fixed'); strayPaint(); drawStray(); schedule(); return; } const r = b.closest('.sr'); if (r) strayAct(+r.dataset.k, b.dataset.a); };
$('breset').onclick = () => { for (const k in BORD) { BORD[k].c = null; BORD[k].w = 1; } applyBorders(); };
$('dispbtn').addEventListener('mousedown', e => e.stopPropagation());
$('base').value = BASE;
$('base').onchange = e => { BASE = e.target.value; try { localStorage.setItem('txpainter.base', BASE); } catch (x) {} restyle(); };
let clrArm = 0;
$('clr').onclick = e => { const now = Date.now(); if (now - clrArm > 4000) { clrArm = now; e.target.textContent = 'Click again to clear'; e.target.classList.add('armed'); setTimeout(() => { e.target.textContent = 'Clear all'; e.target.classList.remove('armed'); }, 4000); return; }
  clrArm = 0; e.target.textContent = 'Clear all'; e.target.classList.remove('armed'); exitFocus(true); S.asg.fill(0); S.ov = new Map(); S.undo = []; S.redo = []; if (S.ready) applyAll(); autosave(); };
$('imp').onclick = () => $('impf').click();
$('impf').onchange = e => { const f = e.target.files[0]; if (!f) return; msg('Reading ' + f.name); f.text().then(text => worker.postMessage({ type: 'import', text })); e.target.value = ''; };
$('exp').onclick = () => { msg('Building export'); worker.postMessage({ type: 'export', asg: S.asg.slice(), ov: ovList() }); };
$('psave').onclick = async () => { const k = $('pname').value.trim(); if (!k) { msg('Type a plan name first.', 4000); return; } await idb('readwrite', s => s.put(snapshot(), k)); await listPlans(); $('pload').value = k; msg('Saved ' + k + '.', 3000); };
$('pload').onchange = async e => { const k = e.target.value; if (!k) return; const p = await idb('readonly', s => s.get(k)); if ((exitFocus(true), loadSnapshot(p))) { $('pname').value = k; applyLean(); applyAll(); setView(S.view); autosave(); msg('Loaded ' + k + '.', 3000); } };
$('pdel').onclick = async () => { const k = $('pload').value; if (!k) { msg('Choose a saved plan to delete.', 4000); return; } await idb('readwrite', s => s.delete(k)); await listPlans(); msg('Deleted ' + k + '.', 3000); };
window.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'range') return;
  if (e.code === 'Space') { S.space = true; e.preventDefault(); }
  else if (e.key === 'Escape') exitFocus();
  else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); redo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
  else if (e.key === '[') { $('brush').value = Math.max(0, +$('brush').value - 4); brushLabel(); }
  else if (e.key === ']') { $('brush').value = Math.min(60, +$('brush').value + 4); brushLabel(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); select(Math.min(S.n, S.cur + 1)); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); select(Math.max(1, S.cur - 1)); }
});
window.addEventListener('keyup', e => { if (e.code === 'Space') S.space = false; });
start().catch(e => { msg('Could not start: ' + e.message); console.error(e); });
})();

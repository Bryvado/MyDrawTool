// worker.js: plan import and export, off the main thread.
// Import accepts a DRA block assignment file (15-digit block GEOID, district) or a DRA precinct assignment
// file (precinct GEOID, district). Export is always a block assignment file.
let ids, bStart, geoid, unitIdx, blkIdx = null;
const SPLIT = 65535;
onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { ids = m.ids; bStart = m.bStart; geoid = m.geoid; unitIdx = new Map(ids.map((s, i) => [s, i])); return; }
  if (m.type === 'import') {
    if (!blkIdx) { blkIdx = new Map(); for (let b = 0; b < geoid.length; b++) blkIdx.set(geoid[b], b); }
    const t = m.text, nb = ids.length, blk = new Uint16Array(geoid.length); let mx = 0, pos = 0, lines = 0, miss = 0, byUnit = 0;
    while (pos < t.length) {
      let nl = t.indexOf('\n', pos); if (nl < 0) nl = t.length;
      const c = t.indexOf(',', pos);
      if (c > pos && c < nl) {
        const g = t.slice(pos, c).replace(/"/g, '').trim(), d = parseInt(t.slice(c + 1, nl).replace(/"/g, ''), 10);
        if (d > 0 && d <= 200) {
          if (/^\d{15}$/.test(g)) { const b = blkIdx.get(+g); if (b !== undefined) { blk[b] = d; lines++; if (d > mx) mx = d; } else miss++; }
          else { const i = unitIdx.get(g); if (i !== undefined) { blk.fill(d, bStart[i], bStart[i + 1]); lines++; byUnit++; if (d > mx) mx = d; } else if (g && !/^geoid/i.test(g)) miss++; }
        }
      }
      pos = nl + 1;
    }
    const asg = new Uint16Array(nb), split = []; let total = 0;
    for (let i = 0; i < nb; i++) { const s = bStart[i], en = bStart[i + 1], d0 = blk[s]; let same = true; for (let b = s + 1; b < en; b++) if (blk[b] !== d0) { same = false; break; }
      if (same) asg[i] = d0; else { asg[i] = SPLIT; split.push(i); total += en - s; } }
    const data = new Uint16Array(total); let o = 0; for (const i of split) { data.set(blk.subarray(bStart[i], bStart[i + 1]), o); o += bStart[i + 1] - bStart[i]; }
    postMessage({ type: 'imported', asg, split, data, lines, miss, max: mx, kind: byUnit > lines / 2 ? 'precincts' : 'blocks' }, [asg.buffer, data.buffer]);
    return;
  }
  if (m.type === 'export') {
    const asg = m.asg, ov = new Map(m.ov), out = ['GEOID20,District'];
    for (let i = 0; i < asg.length; i++) {
      const a = asg[i]; if (!a) continue; const s = bStart[i], en = bStart[i + 1], v = a === SPLIT ? ov.get(i) : null;
      for (let b = s; b < en; b++) { const d = v ? v[b - s] : a; if (d) out.push(geoid[b] + ',' + d); }
    }
    postMessage({ type: 'exported', blob: new Blob([out.join('\n') + '\n'], { type: 'text/csv' }), rows: out.length - 1 });
  }
};

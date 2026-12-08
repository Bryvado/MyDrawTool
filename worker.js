// worker.js: block-file import and export, off the main thread.
let ids, bStart, suffix, idIdx;
const SPLIT = 65535;
onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { ids = m.ids; bStart = m.bStart; suffix = m.suffix; idIdx = new Map(ids.map((s, i) => [s, i])); return; }
  if (m.type === 'import') {
    const t = m.text, nb = ids.length, blk = new Uint16Array(suffix.length); let mx = 0, pos = 0, lines = 0, miss = 0;
    while (pos < t.length) {
      let nl = t.indexOf('\n', pos); if (nl < 0) nl = t.length;
      const c = t.indexOf(',', pos);
      if (c > pos && c < nl) {
        const g = t.slice(pos, c).replace(/"/g, '').trim(), i = idIdx.get(g.slice(0, 12)), d = parseInt(t.slice(c + 1, nl).replace(/"/g, ''), 10);
        if (i !== undefined && g.length === 15 && d > 0 && d <= 200) {
          const s = bStart[i], k = suffix.subarray(s, bStart[i + 1]).indexOf(+g.slice(12));
          if (k >= 0) { blk[s + k] = d; if (d > mx) mx = d; lines++; } else miss++;
        }
      }
      pos = nl + 1;
    }
    const asg = new Uint16Array(nb), split = []; let total = 0;
    for (let i = 0; i < nb; i++) { const s = bStart[i], en = bStart[i + 1], d0 = blk[s]; let same = true; for (let b = s + 1; b < en; b++) if (blk[b] !== d0) { same = false; break; }
      if (same) asg[i] = d0; else { asg[i] = SPLIT; split.push(i); total += en - s; } }
    const data = new Uint16Array(total); let o = 0; for (const i of split) { data.set(blk.subarray(bStart[i], bStart[i + 1]), o); o += bStart[i + 1] - bStart[i]; }
    postMessage({ type: 'imported', asg, split, data, lines, miss, max: mx }, [asg.buffer, data.buffer]);
    return;
  }
  if (m.type === 'export') {
    const asg = m.asg, ov = new Map(m.ov), out = ['GEOID20,District'];
    for (let i = 0; i < asg.length; i++) {
      const a = asg[i]; if (!a) continue; const p = ids[i], s = bStart[i], en = bStart[i + 1], v = a === SPLIT ? ov.get(i) : null;
      for (let b = s; b < en; b++) { const d = v ? v[b - s] : a; if (d) out.push(p + String(suffix[b]).padStart(3, '0') + ',' + d); }
    }
    postMessage({ type: 'exported', blob: new Blob([out.join('\n') + '\n'], { type: 'text/csv' }), rows: out.length - 1 });
  }
};

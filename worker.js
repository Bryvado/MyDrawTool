// worker.js: block-file import and export, off the main thread.
let ids = null, blk = null, idIdx = null;
onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { ids = m.ids; blk = m.blk; idIdx = new Map(ids.map((s, i) => [s, i])); return; }
  if (m.type === 'import') {
    const t = m.text, n = ids.length, cnt = new Map(); let mx = 0, pos = 0, lines = 0;
    while (pos < t.length) {
      let nl = t.indexOf('\n', pos); if (nl < 0) nl = t.length;
      const c = t.indexOf(',', pos);
      if (c > pos && c < nl) {
        const i = idIdx.get(t.slice(pos, c).replace(/"/g, '').trim().slice(0, 12));
        const d = parseInt(t.slice(c + 1, nl).replace(/"/g, ''), 10);
        if (i !== undefined && d > 0 && d <= 200) { const k = i * 256 + d; cnt.set(k, (cnt.get(k) || 0) + 1); if (d > mx) mx = d; lines++; }
      }
      pos = nl + 1;
    }
    const best = new Int32Array(n), asg = new Uint16Array(n);
    for (const [k, v] of cnt) { const i = Math.floor(k / 256), d = k % 256; if (v > best[i]) { best[i] = v; asg[i] = d; } }
    postMessage({ type: 'imported', asg, lines, max: mx }, [asg.buffer]);
    return;
  }
  if (m.type === 'export') {
    const asg = m.asg, out = ['GEOID20,District'];
    for (let i = 0; i < asg.length; i++) {
      const d = asg[i]; if (!d) continue; const p = ids[i];
      for (const part of blk[i].split(',')) {
        const ab = part.split('-'), a = +ab[0], b = ab.length > 1 ? +ab[1] : a;
        for (let s = a; s <= b; s++) out.push(p + String(s).padStart(3, '0') + ',' + d);
      }
    }
    postMessage({ type: 'exported', blob: new Blob([out.join('\n') + '\n'], { type: 'text/csv' }), rows: out.length - 1 });
  }
};

// ui.js: floating panels. Each <section class="win"> gets a title bar; a [data-win] button toggles it.
// Drag by the title, resize from the corner, pin to keep it open. Position, size, pin and open state are remembered.
(() => {
  const KEY = id => 'usaredraw.win2.' + id, wins = new Map(); let top = 20;
  const load = id => { try { return JSON.parse(localStorage.getItem(KEY(id)) || 'null'); } catch (e) { return null; } };
  const save = w => { try { localStorage.setItem(KEY(w.el.id), JSON.stringify({ open: !w.el.hidden, pin: w.pin, auto: !!w.auto, x: w.el.offsetLeft, y: w.el.offsetTop, w: w.el.offsetWidth, h: w.sized ? w.el.offsetHeight : 0 })); } catch (e) {} };
  const clamp = w => { const el = w.el, mx = Math.max(0, innerWidth - 60), my = Math.max(0, innerHeight - 40); el.style.left = Math.min(mx, Math.max(0, el.offsetLeft)) + 'px'; el.style.top = Math.min(my, Math.max(0, el.offsetTop)) + 'px'; };
  const redraw = () => { if (window.painter && painter.redraw) painter.redraw(); };
  const setPin = (w, pin) => { w.pin = pin; w.pinBtn.textContent = pin ? 'Unpin' : 'Pin'; w.pinBtn.title = pin ? 'Let this panel close when you click elsewhere' : 'Keep this panel open'; };
  const sync = w => document.querySelectorAll(`[data-win="${w.el.id}"]`).forEach(b => b.classList.toggle('on', !w.el.hidden));
  function open(w, near) {
    const el = w.el; el.hidden = false; el.style.zIndex = ++top;
    if (!w.placed) { w.placed = true; const st = w.state; let x, y;
      if (st && st.x != null && !(st.auto && el.dataset.anchor === 'map')) { x = st.x; y = st.y; } else if (near) { const r = near.getBoundingClientRect(); const mr = document.getElementById('map').getBoundingClientRect(); x = Math.max(mr.left + 8, Math.min(r.left, mr.right - el.offsetWidth - 8)); y = r.bottom + 6; if (r.left < 120) { x = r.right + 6; y = r.top; } } else if (el.dataset.anchor === 'map') { const r = document.getElementById('map').getBoundingClientRect(); x = r.left + 10; y = r.top + 10; w.auto = true; } else { x = +el.dataset.x || 120; y = +el.dataset.y || 60; }
      // a first placement keeps clear of the tool rail, drawer and district list; it overlaps them only when the panel is bigger than the map
      if (!(st && st.x != null) || (st.auto && el.dataset.anchor === 'map')) { const mr = document.getElementById('map').getBoundingClientRect(); x = Math.max(mr.left + 8, Math.min(x, mr.right - el.offsetWidth - 8)); y = Math.max(mr.top + 8, Math.min(y, mr.bottom - el.offsetHeight - 8)); }
      el.style.left = x + 'px'; el.style.top = y + 'px'; }
    clamp(w); sync(w); save(w); redraw();
  }
  function close(w) { w.el.hidden = true; sync(w); save(w); redraw(); }
  document.querySelectorAll('.win').forEach(el => {
    const st = load(el.id), body = document.createElement('div'); body.className = 'win-b'; while (el.firstChild) body.appendChild(el.firstChild);
    const head = document.createElement('div'); head.className = 'win-h'; head.innerHTML = `<span class="heading"></span><button type="button"></button><button type="button" title="Close">&times;</button>`;
    head.firstChild.textContent = el.dataset.title || el.id; el.append(head, body);
    const w = { el, state: st, pin: false, placed: false, sized: !!(st && st.h), pinBtn: head.children[1] }; wins.set(el.id, w);
    el.style.width = ((st && st.w) || +el.dataset.w || 300) + 'px'; if (st && st.h) el.style.height = st.h + 'px';
    setPin(w, st ? !!st.pin : el.dataset.pin === '1');
    w.pinBtn.onclick = () => { setPin(w, !w.pin); save(w); };
    head.children[2].onclick = () => close(w);
    el.addEventListener('mousedown', () => { el.style.zIndex = ++top; }, true);
    head.addEventListener('mousedown', e => { if (e.target.tagName === 'BUTTON') return; e.preventDefault(); const ox = e.clientX - el.offsetLeft, oy = e.clientY - el.offsetTop;
      w.auto = false; const mv = m => { el.style.left = (m.clientX - ox) + 'px'; el.style.top = (m.clientY - oy) + 'px'; }, up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); clamp(w); save(w); };
      addEventListener('mousemove', mv); addEventListener('mouseup', up); });
    if (window.ResizeObserver) { let first = true; new ResizeObserver(() => { if (first) { first = false; return; } if (el.hidden) return; if (el.style.height) w.sized = true; save(w); redraw(); }).observe(el); }
    if (st ? st.open : el.dataset.open === '1') open(w);
  });
  document.querySelectorAll('[data-win]').forEach(b => { const w = wins.get(b.dataset.win); if (!w) return; sync(w); b.addEventListener('click', () => { if (w.el.hidden) open(w, b); else close(w); }); });
  // an unpinned panel closes when you click anywhere outside it
  addEventListener('mousedown', e => { for (const w of wins.values()) { if (w.el.hidden || w.pin) continue; if (w.el.contains(e.target) || e.target.closest(`[data-win="${w.el.id}"]`)) continue; close(w); } }, true);
  addEventListener('keydown', e => { if (e.key !== 'Escape') return; let best = null; for (const w of wins.values()) if (!w.el.hidden && !w.pin && (!best || +w.el.style.zIndex > +best.el.style.zIndex)) best = w; if (best) close(best); });
  // a panel still sitting at its default spot on the map follows the map's edge when the drawer opens or closes
  window.winReflow = () => { for (const w of wins.values()) if (w.auto && !w.el.hidden) { const r = document.getElementById('map').getBoundingClientRect(); w.el.style.left = (r.left + 10) + 'px'; w.el.style.top = (r.top + 10) + 'px'; save(w); } };
  addEventListener('resize', () => { window.winReflow(); for (const w of wins.values()) if (!w.el.hidden) clamp(w); });
})();

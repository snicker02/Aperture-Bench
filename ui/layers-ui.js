// Layers panel: list, per-layer controls, and moving / scaling a layer on the picture.
import { BLENDS } from '../engine/layers.js';
import { outToSrc } from '../engine/transform.js';

const $ = (id) => document.getElementById(id);

export function initLayersUI(ctx) {
  const { stack, canvas, canvasInner } = ctx;
  const list = $('layerList'), ctl = $('layerCtl'), hint = $('layerHint');
  const blendSel = $('lyBlend');
  blendSel.innerHTML = BLENDS.map(b => `<option value="${b[0]}">${b[1]}</option>`).join('');
  let syncing = false, moveOn = false;

  // sliders: [id, read from layer, write to layer, text]
  const S = {
    lyOpacity: [l => Math.round(l.opacity * 100), (l, v) => { l.opacity = v / 100; }, v => v + '%'],
    lyX: [l => Math.round((l.cx - 0.5) * 100), (l, v) => { l.cx = 0.5 + v / 100; }, v => v + '%'],
    lyY: [l => Math.round((l.cy - 0.5) * 100), (l, v) => { l.cy = 0.5 + v / 100; }, v => v + '%'],
    lyScale: [l => Math.round(l.scale * 100), (l, v) => { l.scale = Math.max(0.01, v / 100); }, v => v + '%'],
    lyRot: [l => Math.round(l.rot), (l, v) => { l.rot = v; }, v => v + '°'],
    lyMatchColor: [l => l.matchColor, (l, v) => { l.matchColor = v; }, v => v],
    lyMatchTone: [l => l.matchTone, (l, v) => { l.matchTone = v; }, v => v],
    lySeam: [l => l.seam, (l, v) => { l.seam = v; }, v => v],
    lyFeather: [l => l.feather, (l, v) => { l.feather = v; }, v => v],
    lySoften: [l => l.soften, (l, v) => { l.soften = v; }, v => v],
    lyShadow: [l => l.shadow, (l, v) => { l.shadow = v; }, v => v],
  };
  function setInput(el, v) { el.value = v; syncing = true; el.dispatchEvent(new Event('input', { bubbles: true })); syncing = false; }

  function renderList() {
    list.innerHTML = '';
    if (!stack.layers.length) { list.innerHTML = '<div class="ly-empty">No layers yet. The picture on the bench is the base.</div>'; }
    // top of the stack first
    for (let i = stack.layers.length - 1; i >= 0; i--) {
      const L = stack.layers[i];
      const row = document.createElement('div');
      row.className = 'ly-row' + (L.id === stack.selId ? ' sel' : '') + (L.visible ? '' : ' off');
      const eye = document.createElement('button'); eye.className = 'ly-eye'; eye.type = 'button'; eye.title = 'Show / hide';
      eye.textContent = L.visible ? '●' : '○';
      eye.addEventListener('click', (e) => { e.stopPropagation(); L.visible = !L.visible; renderList(); syncControls(); ctx.commit(); });
      const th = stack.thumb(L); th.className = 'ly-thumb';
      const nm = document.createElement('span'); nm.className = 'ly-name'; nm.textContent = L.name;
      row.append(eye, th, nm);
      row.addEventListener('click', () => { stack.selId = L.id; renderList(); syncControls(); });
      list.append(row);
    }
    const base = document.createElement('div'); base.className = 'ly-row base';
    base.innerHTML = '<span class="ly-eye">▣</span><span class="ly-name">Picture on the bench (base)</span>';
    list.append(base);
  }

  function syncControls() {
    const L = stack.sel;
    ctl.style.display = L ? '' : 'none';
    if (!L) return;
    Object.keys(S).forEach(id => { const el = $(id), v = S[id][0](L); setInput(el, v); const t = $(id + 'V'); if (t) t.textContent = S[id][2](v); });
    setInput(blendSel, L.blend);
    const vis = $('lyVisible'); vis.checked = L.visible; syncing = true; vis.dispatchEvent(new Event('change', { bubbles: true })); syncing = false;
    $('lyFlipH').classList.toggle('active', L.flipH); $('lyFlipV').classList.toggle('active', L.flipV);
  }

  function refresh() { renderList(); syncControls(); $('layerBatchRow').style.display = stack.layers.length ? '' : 'none'; }

  // ----- adding -----
  $('layerAdd').addEventListener('click', () => { if (!ctx.hasImage()) { hint.textContent = 'Open a picture first, then add layers on top of it.'; return; } $('layerFile').click(); });
  $('layerFile').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files); e.target.value = '';
    for (const f of files) {
      if (!f.type.startsWith('image/')) { hint.textContent = f.name + ' is not an image.'; continue; }
      try {
        const url = URL.createObjectURL(f);
        const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('could not decode')); im.src = url; });
        let src = img;
        const big = Math.max(img.naturalWidth, img.naturalHeight);
        if (big > 6000) { const k = 6000 / big, c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); src = c; }
        stack.add(src, f.name.replace(/\.[^.]+$/, ''));
        hint.textContent = 'Added ' + f.name + '. Drag it on the picture ("Move on picture") or use the sliders.';
      } catch (err) { hint.textContent = 'Could not load ' + f.name + ': ' + err.message; }
    }
    refresh(); ctx.commit();
  });

  // ----- controls -----
  Object.keys(S).forEach(id => {
    const el = $(id);
    el.addEventListener('input', () => {
      if (syncing) return; const L = stack.sel; if (!L) return;
      const v = parseFloat(el.value); S[id][1](L, v);
      const t = $(id + 'V'); if (t) t.textContent = S[id][2](v);
      if (id === 'lyOpacity') { /* thumbnails don't change */ }
      ctx.live();
    });
    el.addEventListener('change', () => { if (!syncing) ctx.commit(); });
  });
  blendSel.addEventListener('change', () => { if (syncing) return; const L = stack.sel; if (L) { L.blend = blendSel.value; ctx.commit(); } });
  $('lyVisible').addEventListener('change', () => { if (syncing) return; const L = stack.sel; if (L) { L.visible = $('lyVisible').checked; renderList(); ctx.commit(); } });
  $('lyFlipH').addEventListener('click', () => { const L = stack.sel; if (L) { L.flipH = !L.flipH; syncControls(); ctx.commit(); } });
  $('lyFlipV').addEventListener('click', () => { const L = stack.sel; if (L) { L.flipV = !L.flipV; syncControls(); ctx.commit(); } });
  $('lyAuto').addEventListener('click', () => {
    const L = stack.sel; if (!L) return;
    const s = stack.suggest(L); Object.assign(L, s); syncControls(); ctx.commit();
    hint.textContent = 'Auto blend set colour ' + s.matchColor + ', light ' + s.matchTone + ', seam ' + s.seam + ', edge ' + s.feather + ', detail ' + s.soften + ', shadow ' + s.shadow + '. Adjust any of them.';
  });
  $('lyFit').addEventListener('click', () => { const L = stack.sel; if (L) { stack.fit(L.id, false); syncControls(); ctx.commit(); } });
  $('lyFill').addEventListener('click', () => { const L = stack.sel; if (L) { stack.fit(L.id, true); syncControls(); ctx.commit(); } });
  $('lyUp').addEventListener('click', () => { const L = stack.sel; if (L && stack.move(L.id, 1)) { renderList(); ctx.commit(); } });
  $('lyDown').addEventListener('click', () => { const L = stack.sel; if (L && stack.move(L.id, -1)) { renderList(); ctx.commit(); } });
  $('lyDup').addEventListener('click', () => { const L = stack.sel; if (L) { stack.duplicate(L.id); refresh(); ctx.commit(); } });
  $('lyDel').addEventListener('click', () => { const L = stack.sel; if (L) { stack.remove(L.id); if (!stack.layers.length) setMove(false); refresh(); ctx.commit(); } });
  $('layerBatch').addEventListener('change', () => { stack.inBatch = $('layerBatch').checked; });

  // ----- move / scale on the picture -----
  const moveBtn = $('lyMove');
  function setMove(on) {
    moveOn = on && !!stack.sel && ctx.hasImage();
    document.body.classList.toggle('ly-moving', moveOn);
    moveBtn.classList.toggle('active', moveOn);
    moveBtn.textContent = moveOn ? 'Dragging on the picture… (click to stop)' : 'Move on picture';
    if (moveOn && ctx.ui) ctx.ui.setTool('');
  }
  moveBtn.addEventListener('click', () => setMove(!moveOn));
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && moveOn) setMove(false); });
  const toSrc = (clientX, clientY) => {
    const r = canvas.getBoundingClientRect();
    return outToSrc(ctx.getT(), (clientX - r.left) / r.width, (clientY - r.top) / r.height);
  };
  let drag = null;
  canvasInner.addEventListener('pointerdown', (e) => {
    if (!moveOn) return;
    const L = stack.sel; if (!L) return;
    e.preventDefault(); e.stopImmediatePropagation();
    drag = { id: e.pointerId, last: toSrc(e.clientX, e.clientY) };
    try { canvasInner.setPointerCapture(e.pointerId); } catch (err) {}
  }, true);
  canvasInner.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const L = stack.sel; if (!L) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const p = toSrc(e.clientX, e.clientY);
    L.cx += p[0] - drag.last[0]; L.cy += p[1] - drag.last[1]; drag.last = p;
    syncControls(); ctx.live();
  }, true);
  const end = (e) => { if (drag && e.pointerId === drag.id) { drag = null; ctx.commit(); } };
  canvasInner.addEventListener('pointerup', end, true);
  canvasInner.addEventListener('pointercancel', end, true);
  canvasInner.addEventListener('wheel', (e) => {
    if (!moveOn) return; const L = stack.sel; if (!L) return;
    e.preventDefault();
    L.scale = Math.min(5, Math.max(0.01, L.scale * Math.exp(-e.deltaY * 0.0015)));
    syncControls(); ctx.live(); clearTimeout(initLayersUI._t); initLayersUI._t = setTimeout(() => ctx.commit(), 250);
  }, { passive: false, capture: true });

  refresh();
  return { refresh, setMove };
}

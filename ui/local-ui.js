// Panel + on-picture interaction for local adjustments (radial / graduated / brush) and spot removal.
import { ADJ, T_RADIAL, T_GRAD, T_BRUSH } from '../engine/local.js';
import { outToSrc, srcToOut } from '../engine/transform.js';

const NS = 'http://www.w3.org/2000/svg';
const $ = (id) => document.getElementById(id);

export function initLocalUI(ctx){
  const { canvas, canvasInner, local, healer } = ctx;
  const layerEl = $('localLayer'), svg = $('localSvg');
  const cropOverlay = $('cropOverlay');

  let paintOn = false, healOn = false;
  let pointer = null;                 // last pointer position over the picture (screen px, layer-relative)
  let drag = null;                    // active handle drag
  let stroke = null;                  // active brush / heal stroke
  let healSrc = null;                 // manual source point {u,v} (source UV)
  let healOffset = null;              // fixed offset once stamping started {du,dv}
  let built = '';                     // signature of the SVG currently built
  let H = {};                         // handle element refs
  let rafId = 0;

  // ---------- geometry helpers ----------
  const asp = () => { const s = ctx.getImg(); return s.w / s.h; };
  function rect(){ return canvas.getBoundingClientRect(); }
  function toOut(e){
    const r = rect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  }
  function toSrc(e){ const o = toOut(e); return outToSrc(ctx.getT(), o[0], o[1]); }
  function srcPx(u, v){                   // source UV -> layer pixel coords
    const o = srcToOut(ctx.getT(), u, v), r = rect();
    return [o[0] * r.width, o[1] * r.height];
  }
  const longSide = () => { const s = ctx.getImg(); return Math.max(s.w, s.h); };
  const brushR = () => Math.max(1, (+$('lSize').value) * longSide() / 2000);
  const healR = () => Math.max(3, (+$('hSize').value) * longSide() / 2000);
  const ringPx = (rSrc) => rSrc * rect().width / canvas.width;

  // ---------- overlay layer ----------
  function placeLayer(){
    const r = rect(), p = canvasInner.getBoundingClientRect();
    layerEl.style.left = (r.left - p.left) + 'px';
    layerEl.style.top = (r.top - p.top) + 'px';
    layerEl.style.width = r.width + 'px';
    layerEl.style.height = r.height + 'px';
  }

  function mk(tag, attrs){
    const el = document.createElementNS(NS, tag);
    for(const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }
  const styleLine = (el, dash) => {
    el.setAttribute('fill', 'none'); el.setAttribute('stroke', 'rgba(0,0,0,.55)'); el.setAttribute('stroke-width', '3');
    el.style.pointerEvents = 'none';
    const top = el.cloneNode(); top.setAttribute('stroke', '#fff'); top.setAttribute('stroke-width', '1.4');
    if(dash) top.setAttribute('stroke-dasharray', dash);
    el._top = top; return el;
  };

  function handle(kind, filled){
    const r = ctx.coarse ? 15 : 8;
    const g = mk('g', { class: 'hdl' });
    g.appendChild(mk('circle', { r: r + 2, fill: 'rgba(0,0,0,.45)' }));
    g.appendChild(mk('circle', { r, fill: filled ? '#e8934a' : 'rgba(255,255,255,.15)', stroke: '#fff', 'stroke-width': 2 }));
    g.dataset.k = kind;
    g.addEventListener('pointerdown', (e) => startDrag(e, kind));
    return g;
  }

  function build(){
    svg.replaceChildren();
    H = {};
    const L = local.selected();
    if(!ctx.hasImage() || cropOverlay.style.display === 'block') return;
    if(paintOn || healOn){
      H.ring = styleLine(mk('circle', { r: 10 }), null); svg.appendChild(H.ring); svg.appendChild(H.ring._top);
      if(healOn){
        H.src = mk('g', {}); H.src.style.pointerEvents = 'none';
        H.srcC = mk('circle', { r: 10, fill: 'none', stroke: '#6cf', 'stroke-width': 2 });
        H.src.appendChild(H.srcC); svg.appendChild(H.src);
      }
      return;
    }
    if(!L || !L.visible) return;
    if(L.type === T_RADIAL){
      H.poly = styleLine(mk('polygon', {}), null); svg.appendChild(H.poly); svg.appendChild(H.poly._top);
      H.axis = styleLine(mk('line', {}), '4 4'); svg.appendChild(H.axis); svg.appendChild(H.axis._top);
      H.c = handle('c', true); H.hx = handle('hx', false); H.hy = handle('hy', false);
      svg.append(H.c, H.hx, H.hy);
    } else if(L.type === T_GRAD){
      H.l0 = styleLine(mk('line', {}), '6 4'); H.l1 = styleLine(mk('line', {}), '6 4'); H.lm = styleLine(mk('line', {}), null);
      [H.l0, H.l1, H.lm].forEach(l => { svg.appendChild(l); svg.appendChild(l._top); });
      H.p0 = handle('p0', true); H.p1 = handle('p1', false); H.pm = handle('pm', false);
      svg.append(H.pm, H.p0, H.p1);
    }
  }

  function setLine(l, a, b){
    [l, l._top].forEach(e => { e.setAttribute('x1', a[0]); e.setAttribute('y1', a[1]); e.setAttribute('x2', b[0]); e.setAttribute('y2', b[1]); });
  }
  const place = (g, p) => g.setAttribute('transform', `translate(${p[0]},${p[1]})`);

  function update(){
    const L = local.selected();
    const A = asp();
    if(H.ring){
      if(pointer){ [H.ring, H.ring._top].forEach(e => { e.setAttribute('cx', pointer[0]); e.setAttribute('cy', pointer[1]); e.setAttribute('r', Math.max(2, ringPx(paintOn ? brushR() : healR()))); e.style.display = ''; }); }
      else [H.ring, H.ring._top].forEach(e => { e.style.display = 'none'; });
      if(H.src){
        if(healSrc){ const p = srcPx(healSrc.u, healSrc.v); H.src.style.display = ''; H.srcC.setAttribute('cx', p[0]); H.srcC.setAttribute('cy', p[1]); H.srcC.setAttribute('r', Math.max(3, ringPx(healR()))); }
        else H.src.style.display = 'none';
      }
      return;
    }
    if(!L) return;
    if(L.type === T_RADIAL && H.poly){
      const g = L.geo, c = Math.cos(g.angle), s = Math.sin(g.angle), pts = [];
      const at = (qx, qy) => srcPx(g.cx + (c * qx - s * qy) / A, g.cy + (s * qx + c * qy));
      for(let i = 0; i < 72; i++){
        const t = i / 72 * Math.PI * 2, p = at(g.rx * Math.cos(t), g.ry * Math.sin(t));
        pts.push(p[0].toFixed(1) + ',' + p[1].toFixed(1));
      }
      const pts2 = pts.join(' ');
      H.poly.setAttribute('points', pts2); H.poly._top.setAttribute('points', pts2);
      const pc = srcPx(g.cx, g.cy), px = at(g.rx, 0), py = at(0, g.ry);
      setLine(H.axis, at(-g.rx, 0), px);
      place(H.c, pc); place(H.hx, px); place(H.hy, py);
    } else if(L.type === T_GRAD && H.p0){
      const g = L.geo, a = [g.x0 * A, g.y0], b = [g.x1 * A, g.y1];
      let dx = b[0] - a[0], dy = b[1] - a[1]; const len = Math.hypot(dx, dy) || 1e-6;
      dx /= len; dy /= len;
      const nx = -dy, ny = dx, ext = 3;
      const P = (pt, k) => srcPx((pt[0] + nx * k) / A, pt[1] + ny * k);
      setLine(H.l0, P(a, -ext), P(a, ext)); setLine(H.l1, P(b, -ext), P(b, ext));
      const m = [(g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2];
      setLine(H.lm, srcPx(g.x0, g.y0), srcPx(g.x1, g.y1));
      place(H.p0, srcPx(g.x0, g.y0)); place(H.p1, srcPx(g.x1, g.y1)); place(H.pm, srcPx(m[0], m[1]));
    }
  }

  function redraw(){
    const need = ctx.hasImage();
    layerEl.classList.toggle('on', need);
    layerEl.classList.toggle('paint', need && (paintOn || healOn) && cropOverlay.style.display !== 'block');
    if(!need) return;
    placeLayer();
    const L = local.selected();
    const sig = [paintOn, healOn, L && L.id, L && L.type, L && L.visible, cropOverlay.style.display].join('|');
    if(sig !== built){ built = sig; build(); }
    update();
  }

  // ---------- handle dragging ----------
  function startDrag(e, kind){
    if(e.button > 0) return;
    const L = local.selected(); if(!L) return;
    drag = { kind, id: e.pointerId, L, start: toSrc(e), geo: { ...L.geo }, moved: false };
    e.preventDefault(); e.stopPropagation();
  }
  window.addEventListener('pointermove', (e) => {
    if(!drag || e.pointerId !== drag.id) return;
    const L = drag.L, g = L.geo, A = asp(), p = toSrc(e), o = drag.geo;
    drag.moved = true;
    const clamp = (v) => Math.min(1.5, Math.max(-0.5, v));
    if(L.type === T_RADIAL){
      if(drag.kind === 'c'){ g.cx = clamp(o.cx + p[0] - drag.start[0]); g.cy = clamp(o.cy + p[1] - drag.start[1]); }
      else {
        const dx = (p[0] - g.cx) * A, dy = p[1] - g.cy;
        if(drag.kind === 'hx'){ g.angle = Math.atan2(dy, dx); g.rx = Math.max(0.01, Math.hypot(dx, dy)); }
        else { const cs = Math.cos(g.angle), sn = Math.sin(g.angle); g.ry = Math.max(0.01, Math.abs(-sn * dx + cs * dy)); }
      }
    } else if(L.type === T_GRAD){
      const du = p[0] - drag.start[0], dv = p[1] - drag.start[1];
      if(drag.kind === 'p0'){ g.x0 = clamp(p[0]); g.y0 = clamp(p[1]); }
      else if(drag.kind === 'p1'){ g.x1 = clamp(p[0]); g.y1 = clamp(p[1]); }
      else { g.x0 = o.x0 + du; g.y0 = o.y0 + dv; g.x1 = o.x1 + du; g.y1 = o.y1 + dv; }
    }
    update(); ctx.render(); ctx.scheduleHistogram();
  });
  const endDrag = (e) => {
    if(!drag || (e && e.pointerId !== drag.id)) return;
    const moved = drag.moved; drag = null;
    if(moved) ctx.pushHistory();
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  // ---------- painting + spot tool on the picture ----------
  const layerXY = (e) => { const r = rect(); return [e.clientX - r.left, e.clientY - r.top]; };

  function paintAt(e){
    const L = local.selected(); if(!L || L.type !== T_BRUSH) return;
    const p = toSrc(e), img = ctx.getImg();
    const flow = (+$('lFlow').value) / 100 * 0.35;
    local.paint(L, p[0], p[1], brushR(), (+$('lHard').value) / 100, flow, $('lErase').checked, img.w);
    local.flush();
    if(!rafId) rafId = requestAnimationFrame(() => { rafId = 0; ctx.render(); });
  }

  function stampHeal(u, v, mode, su, sv){
    ctx.applySpot({ dx: u, dy: v, sx: su, sy: sv, r: healR(), feather: (+$('hFeather').value) / 100, mode });
  }

  function healDown(e){
    const p = toSrc(e), img = ctx.getImg();
    if(p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1) return;
    const mode = $('hMode').value, auto = mode === 'heal' && $('hAuto').checked;
    if(mode === 'redeye'){
      stampHeal(p[0], p[1], 'redeye', p[0], p[1]);
      stroke = { kind: 'heal', n: 1 };
      return;
    }
    if(auto){
      const s = ctx.autoSource(p[0], p[1], healR());
      stampHeal(p[0], p[1], 'heal', s[0], s[1]);
      stroke = { kind: 'heal', n: 1 };
      return;
    }
    if(e.altKey || !healSrc){            // set / replace the source point
      healSrc = { u: p[0], v: p[1] }; healOffset = null;
      $('hHint').textContent = 'Source set. Now paint or click over the area to cover. Alt-click (or toggle the tool) picks a new source.';
      stroke = null; update(); return;
    }
    healOffset = healOffset || { du: healSrc.u - p[0], dv: healSrc.v - p[1] };
    stampHeal(p[0], p[1], mode, p[0] + healOffset.du, p[1] + healOffset.dv);
    stroke = { kind: 'heal', last: p, n: 1 };
  }

  layerEl.addEventListener('pointerdown', (e) => {
    if(!layerEl.classList.contains('paint') || e.button > 0) return;
    e.preventDefault(); e.stopPropagation();
    try{ layerEl.setPointerCapture(e.pointerId); }catch(err){}
    pointer = layerXY(e);
    if(paintOn){
      const L = local.selected(); if(!L || L.type !== T_BRUSH) return;
      local.beginStroke(L); stroke = { kind: 'brush', id: L.id }; paintAt(e);
    } else if(healOn) healDown(e);
    update();
  });
  layerEl.addEventListener('pointermove', (e) => {
    pointer = layerXY(e);
    if(stroke && stroke.kind === 'brush') paintAt(e);
    else if(stroke && stroke.kind === 'heal' && stroke.last && healOffset){
      const p = toSrc(e), r = healR();
      const d = Math.hypot((p[0] - stroke.last[0]) * ctx.getImg().w, (p[1] - stroke.last[1]) * ctx.getImg().h);
      if(d > r * 0.6){ stampHeal(p[0], p[1], $('hMode').value, p[0] + healOffset.du, p[1] + healOffset.dv); stroke.last = p; stroke.n++; }
    }
    update();
  });
  layerEl.addEventListener('pointerleave', () => { if(!stroke){ pointer = null; update(); } });
  const endStroke = () => {
    if(!stroke) return;
    const s = stroke; stroke = null;
    if(s.kind === 'brush'){ const L = local.get(s.id); if(L) local.endStroke(L); ctx.render(); ctx.pushHistory(); }
    else { ctx.render(); ctx.scheduleHistogram(); ctx.pushHistory(); }
    refresh();
  };
  layerEl.addEventListener('pointerup', endStroke);
  layerEl.addEventListener('pointercancel', endStroke);

  // ---------- panel ----------
  const adjRows = {};
  ADJ.forEach(([key, label, min, max]) => {
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = `<label>${label}</label><input type="range" min="${min}" max="${max}" value="0"><span class="val">0</span>`;
    const inp = row.querySelector('input'), val = row.querySelector('.val');
    inp.addEventListener('input', () => {
      const L = local.selected(); if(!L) return;
      L.adj[key] = +inp.value; val.textContent = inp.value; ctx.render(); ctx.scheduleHistogram();
    });
    inp.addEventListener('change', () => ctx.pushHistory());
    adjRows[key] = { inp, val };
    $('lAdj').appendChild(row);
  });

  function bindRange(id, onInput){
    const el = $(id), v = $(id + 'V');
    el.addEventListener('input', () => { v.textContent = el.value; onInput(+el.value); });
    el.addEventListener('change', () => ctx.pushHistory());
  }
  bindRange('lOpacity', (v) => { const L = local.selected(); if(L){ L.opacity = v; ctx.render(); } });
  bindRange('lFeather', (v) => { const L = local.selected(); if(L){ L.feather = v; ctx.render(); } });
  ['lSize', 'lHard', 'lFlow', 'hSize', 'hFeather'].forEach(id => {
    const el = $(id), v = $(id + 'V');
    el.addEventListener('input', () => { v.textContent = el.value; update(); });
  });
  $('lInvert').addEventListener('change', (e) => { const L = local.selected(); if(L){ L.invert = e.target.checked; ctx.render(); ctx.pushHistory(); } });
  $('lShowMask').addEventListener('change', (e) => { local.showMask = e.target.checked; ctx.render(); });

  function setTool(which){
    paintOn = which === 'paint' && !!(local.selected() && local.selected().type === T_BRUSH);
    healOn = which === 'heal';
    $('lPaint').checked = paintOn;
    $('hOn').checked = healOn;
    if(!healOn){ healSrc = null; healOffset = null; }
    pointer = null; built = ''; redraw();
  }
  $('lPaint').addEventListener('change', (e) => setTool(e.target.checked ? 'paint' : ''));
  $('hOn').addEventListener('change', (e) => setTool(e.target.checked ? 'heal' : ''));
  $('hMode').addEventListener('change', () => {
    healSrc = null; healOffset = null;
    $('hAutoRow').style.display = $('hMode').value === 'heal' ? '' : 'none';
    $('hHint').textContent = $('hMode').value === 'redeye'
      ? 'Click an eye and size the circle to just cover the pupil. Red is removed, catchlights stay.'
      : $('hMode').value === 'heal' && $('hAuto').checked
      ? 'Click a dust spot or blemish. Size it just larger than the spot.'
      : 'Click once to choose the source area, then paint over what you want to cover.';
    update();
  });
  $('hAuto').addEventListener('change', () => { healSrc = null; healOffset = null; $('hMode').dispatchEvent(new Event('change')); });
  $('hClear').addEventListener('click', () => { if(ctx.clearSpots()){ ctx.pushHistory(); } });

  function addLayer(type){
    if(!ctx.hasImage()) return;
    const hint = $('lHint');
    if(local.isFull){ hint.textContent = 'Limit reached (' + local.maxLayers + ' filters on this device). Remove one first.'; return; }
    const L = local.add(type);
    if(!L){ hint.textContent = 'Could not add another filter.'; return; }
    const T = ctx.getT();
    if(type === T_RADIAL){ const c = outToSrc(T, 0.5, 0.5); L.geo.cx = c[0]; L.geo.cy = c[1]; L.geo.rx = 0.3; L.geo.ry = 0.2; }
    if(type === T_GRAD){ const a = outToSrc(T, 0.5, 0.12), b = outToSrc(T, 0.5, 0.45); L.geo.x0 = a[0]; L.geo.y0 = a[1]; L.geo.x1 = b[0]; L.geo.y1 = b[1]; }
    if(type === T_RADIAL) L.adj.exposure = -30;
    if(type === T_GRAD) L.adj.exposure = -40;
    if(type === T_BRUSH) L.adj.exposure = 25;
    $('localSec').open = true;
    refresh();
    if(type === T_BRUSH) setTool('paint'); else setTool('');
    ctx.render(); ctx.pushHistory();
  }
  $('lAddRadial').addEventListener('click', () => addLayer(T_RADIAL));
  $('lAddGrad').addEventListener('click', () => addLayer(T_GRAD));
  $('lAddBrush').addEventListener('click', () => addLayer(T_BRUSH));
  $('lReset').addEventListener('click', () => {
    const L = local.selected(); if(!L) return;
    ADJ.forEach(([k]) => { L.adj[k] = 0; });
    refresh(); ctx.render(); ctx.pushHistory();
  });
  $('lClearMask').addEventListener('click', () => {
    const L = local.selected(); if(!L || L.type !== T_BRUSH) return;
    local.clearMask(L); ctx.render(); ctx.pushHistory();
  });
  $('lClearAll').addEventListener('click', () => {
    local.clearAll(); setTool(''); refresh(); ctx.render(); ctx.pushHistory();
  });

  function refresh(){
    if(!ctx.hasImage()){ layerEl.classList.remove('on'); return; }
    const list = $('lList'); list.replaceChildren();
    local.layers.forEach(L => {
      const row = document.createElement('div');
      row.className = 'local-item' + (L.id === local.d.selId ? ' sel' : '') + (L.visible ? '' : ' off');
      const eye = document.createElement('button'); eye.type = 'button'; eye.textContent = L.visible ? '◉' : '○'; eye.title = 'Show / hide';
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = L.name;
      const del = document.createElement('button'); del.type = 'button'; del.textContent = '✕'; del.title = 'Remove';
      row.append(eye, nm, del);
      row.addEventListener('click', () => { local.select(L.id); if(paintOn && L.type !== T_BRUSH) setTool(''); refresh(); redraw(); ctx.render(); });
      eye.addEventListener('click', (e) => { e.stopPropagation(); L.visible = !L.visible; refresh(); redraw(); ctx.render(); ctx.pushHistory(); });
      del.addEventListener('click', (e) => { e.stopPropagation(); local.remove(L.id); if(paintOn) setTool(''); refresh(); redraw(); ctx.render(); ctx.pushHistory(); });
      list.appendChild(row);
    });
    const L = local.selected();
    $('lCtl').style.display = L ? '' : 'none';
    $('lHint').style.display = L ? 'none' : '';
    $('lClearAll').style.display = local.layers.length ? '' : 'none';
    if(L){
      $('lOpacity').value = L.opacity; $('lOpacityV').textContent = L.opacity;
      $('lFeather').value = L.feather; $('lFeatherV').textContent = L.feather;
      $('lFeatherRow').style.display = L.type === T_BRUSH ? 'none' : '';
      $('lInvert').checked = L.invert;
      $('lBrushCtl').style.display = L.type === T_BRUSH ? '' : 'none';
      ADJ.forEach(([k]) => { adjRows[k].inp.value = L.adj[k]; adjRows[k].val.textContent = L.adj[k]; });
    }
    if(paintOn && !(L && L.type === T_BRUSH)){ paintOn = false; $('lPaint').checked = false; }
    $('hOn').checked = healOn;
    $('lPaint').checked = paintOn;
    redraw();
  }

  new ResizeObserver(() => redraw()).observe(canvas);
  new MutationObserver(() => redraw()).observe(cropOverlay, { attributes: true, attributeFilter: ['style'] });
  window.addEventListener('resize', () => redraw());
  window.addEventListener('scroll', () => redraw(), true);
  $('hAutoRow').style.display = '';

  return { refresh, redraw, get tool(){ return paintOn ? 'paint' : healOn ? 'heal' : ''; }, setTool };
}

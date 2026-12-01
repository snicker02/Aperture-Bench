// Local adjustment layers: radial and graduated filters (procedural masks) and
// brush layers (painted masks), each carrying its own small adjustment stack.
// All geometry and masks are stored in source-image UV space.

export const T_RADIAL = 1, T_GRAD = 2, T_BRUSH = 3;

// [key, label, min, max] - every layer carries one value per key
export const ADJ = [
  ['exposure',    'Exposure',    -100, 100],
  ['contrast',    'Contrast',    -100, 100],
  ['highlights',  'Highlights',  -100, 100],
  ['shadows',     'Shadows',     -100, 100],
  ['saturation',  'Saturation',  -100, 100],
  ['temperature', 'Temperature', -100, 100],
  ['tint',        'Tint',        -100, 100],
  ['sharpen',     'Sharpen',        0, 100],
  ['clarity',     'Clarity',     -100, 100],
  ['denoise',     'Denoise',        0, 100],
  ['blur',        'Blur',           0, 100],
];

const MASK_MAX = 1024;          // longest side of the painted-mask textures (bilinear-upsampled)
const TYPE_NAMES = { 1: 'Radial', 2: 'Graduated', 3: 'Brush' };

export function defaultAdj(){
  const a = {};
  ADJ.forEach(([k]) => { a[k] = 0; });
  return a;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

export class LocalLayers {
  constructor(gl){
    this.gl = gl;
    const mv = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) || 16;
    this.maxLayers = mv >= 200 ? 8 : 4;       // shader array size; low-end GPUs get fewer layers
    this.d = null;                            // per-image "document" (layers, masks, versions)
    this.tex = [null, null];
    this.texW = 0; this.texH = 0;
    this.showMask = false;                    // tint the selected layer's mask red in the view
    this.suspended = false;                   // true while rendering the untouched original
    this._stroke = null;
    const n = this.maxLayers * 4;
    this._A = new Float32Array(n); this._G = new Float32Array(n); this._R = new Float32Array(n);
    this._S = new Float32Array(n); this._T = new Float32Array(n);
    this.initForImage(1, 1);
  }

  static get uniformNames(){
    return ['uMaskA', 'uMaskB', 'uLA', 'uLG', 'uLR', 'uLS', 'uLT', 'uAspect', 'uLocalOn', 'uLocalBlur', 'uShowMask'];
  }

  // ---------- document lifecycle ----------
  _newDoc(imgW, imgH){
    const scale = Math.min(1, MASK_MAX / Math.max(imgW, imgH));
    const w = Math.max(1, Math.round(imgW * scale)), h = Math.max(1, Math.round(imgH * scale));
    return {
      w, h,
      data: [new Uint8Array(w * h * 4), new Uint8Array(w * h * 4)],
      layers: [], nextId: 1, selId: null, counts: { 1: 0, 2: 0, 3: 0 },
      versions: new Map(), nextVer: 1,
      slotVer: new Array(this.maxLayers).fill(0),   // which version each slot's channel currently holds
      dirty: [null, null],
    };
  }

  initForImage(imgW, imgH){
    this.d = this._newDoc(imgW, imgH);
    this._stroke = null;
    this._syncTextures();
  }

  // hand the whole per-image state to the caller (batch export swaps documents)
  stash(){ const s = this.d; this.initForImage(1, 1); return s; }   // leaves an empty placeholder so late redraws stay safe
  unstash(s){ this.d = s; this._stroke = null; this._syncTextures(); }

  _syncTextures(){
    const gl = this.gl, d = this.d;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    for(let ti = 0; ti < 2; ti++){
      if(!this.tex[ti]){
        this.tex[ti] = gl.createTexture();
        gl.activeTexture(gl.TEXTURE2 + ti);
        gl.bindTexture(gl.TEXTURE_2D, this.tex[ti]);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      }
      gl.activeTexture(gl.TEXTURE2 + ti);
      gl.bindTexture(gl.TEXTURE_2D, this.tex[ti]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, d.w, d.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d.data[ti]);
    }
    this.texW = d.w; this.texH = d.h;
    gl.activeTexture(gl.TEXTURE0);
  }

  _uploadRect(ti, x0, y0, x1, y1){
    const gl = this.gl, d = this.d;
    const w = x1 - x0, h = y1 - y0;
    if(w <= 0 || h <= 0) return;
    const sub = new Uint8Array(w * h * 4), src = d.data[ti];
    for(let y = 0; y < h; y++){
      const o = ((y0 + y) * d.w + x0) * 4;
      sub.set(src.subarray(o, o + w * 4), y * w * 4);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.activeTexture(gl.TEXTURE2 + ti);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[ti]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, sub);
    gl.activeTexture(gl.TEXTURE0);
  }

  _uploadAll(ti){
    const gl = this.gl, d = this.d;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.activeTexture(gl.TEXTURE2 + ti);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[ti]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, d.w, d.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d.data[ti]);
    gl.activeTexture(gl.TEXTURE0);
  }

  // ---------- layers ----------
  get layers(){ return this.d.layers; }
  get(id){ return this.d.layers.find(L => L.id === id) || null; }
  selected(){ return this.get(this.d.selId); }
  select(id){ this.d.selId = this.get(id) ? id : null; }
  get isFull(){ return this.d.layers.length >= this.maxLayers; }

  _freeSlot(){
    const used = new Set(this.d.layers.filter(L => L.type === T_BRUSH).map(L => L.slot));
    for(let s = 0; s < this.maxLayers; s++) if(!used.has(s)) return s;
    return -1;
  }

  add(type){
    const d = this.d;
    if(this.isFull) return null;
    const L = {
      id: d.nextId++, type, name: '', visible: true, opacity: 100,
      feather: type === T_BRUSH ? 0 : 50, invert: false,
      geo: type === T_RADIAL ? { cx: 0.5, cy: 0.5, rx: 0.25, ry: 0.25, angle: 0 }
         : type === T_GRAD ? { x0: 0.5, y0: 0.2, x1: 0.5, y1: 0.5 } : {},
      adj: defaultAdj(), slot: -1, ver: 0,
    };
    if(type === T_BRUSH){
      L.slot = this._freeSlot();
      if(L.slot < 0) return null;
    }
    L.name = TYPE_NAMES[type] + ' ' + (++d.counts[type]);
    d.layers.push(L);
    d.selId = L.id;
    return L;
  }

  remove(id){
    const d = this.d, i = d.layers.findIndex(L => L.id === id);
    if(i < 0) return;
    const L = d.layers[i];
    if(L.type === T_BRUSH) this._clearSlot(L.slot);
    d.layers.splice(i, 1);
    if(d.selId === id) d.selId = d.layers.length ? d.layers[Math.min(i, d.layers.length - 1)].id : null;
  }

  clearAll(){
    const d = this.d;
    d.layers.filter(L => L.type === T_BRUSH).forEach(L => this._clearSlot(L.slot));
    d.layers = []; d.selId = null;
  }

  // ---------- brush masks ----------
  _clearSlot(slot){
    const d = this.d, ti = slot >> 2, ch = slot & 3, data = d.data[ti];
    for(let i = ch; i < data.length; i += 4) data[i] = 0;
    d.slotVer[slot] = 0;
    this._uploadAll(ti);
  }

  _loadVersion(slot, ver){
    const d = this.d, ti = slot >> 2, ch = slot & 3, data = d.data[ti];
    const src = ver ? d.versions.get(ver) : null;
    if(src) for(let i = 0, n = d.w * d.h; i < n; i++) data[i * 4 + ch] = src[i];
    else for(let i = ch; i < data.length; i += 4) data[i] = 0;
    d.slotVer[slot] = src ? ver : 0;
    this._uploadAll(ti);
  }

  beginStroke(L){ this._stroke = { id: L.id, last: null }; }

  // One brush position; interpolates from the previous position so fast strokes stay continuous.
  // u,v: source UV. rSrc: brush radius in source pixels. hard/flow: 0..1.
  paint(L, u, v, rSrc, hard, flow, erase, imgW){
    const d = this.d, s = this._stroke;
    if(!s || s.id !== L.id) this.beginStroke(L);
    const st = this._stroke;
    const R = Math.max(1, rSrc * d.w / imgW);
    const mx = u * d.w, my = v * d.h;
    const pts = [];
    if(st.last){
      const dx = mx - st.last[0], dy = my - st.last[1];
      const dist = Math.hypot(dx, dy), step = Math.max(1, R * 0.25);
      const n = Math.max(1, Math.ceil(dist / step));
      for(let i = 1; i <= n; i++) pts.push([st.last[0] + dx * i / n, st.last[1] + dy * i / n]);
    } else pts.push([mx, my]);
    st.last = [mx, my];
    pts.forEach(p => this._dab(L.slot, p[0], p[1], R, hard, flow, erase));
  }

  _dab(slot, cx, cy, R, hard, flow, erase){
    const d = this.d, ti = slot >> 2, ch = slot & 3, data = d.data[ti];
    const x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(d.w, Math.ceil(cx + R) + 1);
    const y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(d.h, Math.ceil(cy + R) + 1);
    if(x1 <= x0 || y1 <= y0) return;
    const hd = Math.min(hard, 0.999);
    for(let y = y0; y < y1; y++){
      for(let x = x0; x < x1; x++){
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / R;
        if(dist >= 1) continue;
        let a = 1;
        if(dist > hd){ const t = (dist - hd) / (1 - hd); a = 1 - t * t * (3 - 2 * t); }
        const k = a * flow, idx = (y * d.w + x) * 4 + ch, cur = data[idx];
        data[idx] = Math.round(erase ? cur * (1 - k) : cur + (255 - cur) * k);
      }
    }
    const r = d.dirty[ti];
    d.dirty[ti] = r ? [Math.min(r[0], x0), Math.min(r[1], y0), Math.max(r[2], x1), Math.max(r[3], y1)] : [x0, y0, x1, y1];
  }

  flush(){
    const d = this.d;
    for(let ti = 0; ti < 2; ti++){
      const r = d.dirty[ti];
      if(r){ this._uploadRect(ti, r[0], r[1], r[2], r[3]); d.dirty[ti] = null; }
    }
  }

  // Finish a stroke: store the channel as a new version so undo/redo can restore it.
  endStroke(L){
    this.flush();
    this._stroke = null;
    return this.commit(L);
  }

  commit(L){
    const d = this.d, ti = L.slot >> 2, ch = L.slot & 3, data = d.data[ti];
    const copy = new Uint8Array(d.w * d.h);
    for(let i = 0, n = d.w * d.h; i < n; i++) copy[i] = data[i * 4 + ch];
    const ver = d.nextVer++;
    d.versions.set(ver, copy);
    L.ver = ver; d.slotVer[L.slot] = ver;
    return ver;
  }

  clearMask(L){
    this._clearSlot(L.slot);
    L.ver = 0;
  }

  // ---------- snapshots (history + presets) ----------
  snapshot(){
    const d = this.d;
    if(!d) return { sel: null, layers: [] };
    return { sel: d.selId, layers: clone(d.layers) };
  }

  restore(s, opts){
    const d = this.d;
    let layers = clone(s.layers || []);
    if(opts && opts.dropBrush) layers = layers.filter(L => L.type !== T_BRUSH);
    layers = layers.slice(0, this.maxLayers);
    const keep = new Set(layers.filter(L => L.type === T_BRUSH).map(L => L.slot));
    for(let sl = 0; sl < this.maxLayers; sl++){
      if(!keep.has(sl) && d.slotVer[sl] !== 0) this._clearSlot(sl);
    }
    layers.forEach(L => {
      if(L.type === T_BRUSH && d.slotVer[L.slot] !== L.ver) this._loadVersion(L.slot, L.ver);
      d.nextId = Math.max(d.nextId, L.id + 1);
    });
    d.layers = layers;
    d.selId = layers.some(L => L.id === s.sel) ? s.sel : (layers.length ? layers[layers.length - 1].id : null);
  }

  // Presets carry radial/graduated layers only (brush masks belong to one picture).
  presetSnapshot(){
    const s = this.snapshot();
    return { sel: null, layers: s.layers.filter(L => L.type !== T_BRUSH) };
  }

  // Replace this image's shape layers with a preset's, keeping any painted layers.
  mergeShapes(shapeLayers){
    const d = this.d;
    d.layers = d.layers.filter(L => L.type === T_BRUSH);
    clone(shapeLayers).forEach(L => {
      if(d.layers.length >= this.maxLayers) return;
      L.id = d.nextId++;
      d.layers.push(L);
    });
    d.selId = d.layers.length ? d.layers[d.layers.length - 1].id : null;
  }

  // Drop stored mask versions no history entry (or live layer) refers to any more.
  gc(refs){
    const d = this.d, live = new Set(d.layers.map(L => L.ver));
    for(const id of [...d.versions.keys()]){
      if(!refs.has(id) && !live.has(id)) d.versions.delete(id);
    }
  }

  // ---------- GPU hand-off ----------
  maskVizActive(){
    const d = this.d;
    return this.showMask && !!this.selected() && !this.suspended && d.layers.some(L => L.id === d.selId && L.visible);
  }

  bind(gl, U, aspect, output){
    const d = this.d, max = this.maxLayers;
    const A = this._A, G = this._G, R = this._R, S = this._S, T = this._T;
    A.fill(0); G.fill(0); R.fill(0); S.fill(0); T.fill(0);
    let any = false, needBlur = false, show = -1;
    for(let i = 0; i < max; i++){
      const L = d.layers[i];
      if(!L || !L.visible || this.suspended) continue;
      const o = i * 4, a = L.adj;
      A[o] = L.type; A[o + 1] = L.opacity / 100; A[o + 2] = L.feather / 100; A[o + 3] = L.invert ? 1 : 0;
      if(L.type === T_RADIAL){
        G[o] = L.geo.cx; G[o + 1] = L.geo.cy; G[o + 2] = L.geo.rx; G[o + 3] = L.geo.ry; R[o] = L.geo.angle;
      } else if(L.type === T_GRAD){
        G[o] = L.geo.x0; G[o + 1] = L.geo.y0; G[o + 2] = L.geo.x1; G[o + 3] = L.geo.y1;
      } else {
        G[o] = L.slot;
      }
      R[o + 1] = a.exposure / 100 * 1.5; R[o + 2] = a.contrast / 100; R[o + 3] = a.highlights / 100;
      S[o] = a.shadows / 100; S[o + 1] = a.saturation / 100; S[o + 2] = a.temperature / 100; S[o + 3] = a.tint / 100;
      T[o] = a.sharpen / 100 * 2; T[o + 1] = a.clarity / 100 * 1.8; T[o + 2] = a.denoise / 100; T[o + 3] = a.blur / 100;
      any = true;
      if(T[o] > 0 || T[o + 1] !== 0 || T[o + 3] > 0) needBlur = true;
      if(!output && this.showMask && L.id === d.selId) show = i;
    }
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tex[0]); gl.uniform1i(U.uMaskA, 2);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.tex[1]); gl.uniform1i(U.uMaskB, 3);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform4fv(U.uLA, A); gl.uniform4fv(U.uLG, G); gl.uniform4fv(U.uLR, R);
    gl.uniform4fv(U.uLS, S); gl.uniform4fv(U.uLT, T);
    gl.uniform1f(U.uAspect, aspect);
    gl.uniform1f(U.uLocalOn, any ? 1 : 0);
    gl.uniform1f(U.uLocalBlur, needBlur ? 1 : 0);
    gl.uniform1f(U.uShowMask, show);
  }
}

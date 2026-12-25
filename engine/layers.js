import { drawSmart, isSmart, autoSettings } from './smart.js';
// layers.js — a simple layer stack: the picture on the bench is the bottom layer, other pictures sit on top.
// The stack is composited with a 2D canvas (which knows all the usual blend modes) into one picture, and that picture
// becomes the source of the whole adjustment pipeline. So every adjustment, crop, local filter and export works on
// the combined result, and a layer's position / size are stored relative to the picture (handy for batch watermarks).

export const BLENDS = [
  ['normal', 'Normal', 'source-over'], ['multiply', 'Multiply', 'multiply'], ['screen', 'Screen', 'screen'],
  ['overlay', 'Overlay', 'overlay'], ['softlight', 'Soft light', 'soft-light'], ['hardlight', 'Hard light', 'hard-light'],
  ['darken', 'Darken', 'darken'], ['lighten', 'Lighten', 'lighten'], ['dodge', 'Colour dodge', 'color-dodge'],
  ['burn', 'Colour burn', 'color-burn'], ['difference', 'Difference', 'difference'], ['exclusion', 'Exclusion', 'exclusion'],
  ['hue', 'Hue', 'hue'], ['saturation', 'Saturation', 'saturation'], ['color', 'Colour', 'color'], ['luminosity', 'Luminosity', 'luminosity'],
];
const OP = Object.fromEntries(BLENDS.map(b => [b[0], b[2]]));
const dim = (im) => [im.naturalWidth || im.videoWidth || im.width, im.naturalHeight || im.videoHeight || im.height];

export class LayerStack {
  constructor() { this.layers = []; this.selId = null; this.base = null; this.inBatch = false; this._id = 1; }
  setBase(base) { this.base = base; }
  clear() { this.layers = []; this.selId = null; }
  get sel() { return this.layers.find(l => l.id === this.selId) || null; }
  hasVisible() { return this.layers.some(l => l.visible && l.opacity > 0); }

  /** adds a picture on top. It is fitted inside the base picture (never enlarged past its own size) and centred. */
  add(img, name) {
    const [lw, lh] = dim(img), [bw, bh] = dim(this.base);
    const fit = Math.min(1, bw / lw, bh / lh);
    const L = { id: this._id++, name: name || 'Layer', img, lw, lh, visible: true, opacity: 1, blend: 'normal',
                cx: 0.5, cy: 0.5, scale: lw * fit / bw, rot: 0, flipH: false, flipV: false,
                matchColor: 0, matchTone: 0, feather: 0, seam: 0, soften: 0, shadow: 0 };
    this.layers.push(L); this.selId = L.id;
    return L;
  }
  duplicate(id) {
    const s = this.layers.find(l => l.id === id); if (!s) return null;
    const L = Object.assign({}, s, { id: this._id++, name: s.name + ' copy', cx: s.cx + 0.03, cy: s.cy + 0.03 });
    this.layers.splice(this.layers.indexOf(s) + 1, 0, L); this.selId = L.id;
    return L;
  }
  remove(id) {
    const i = this.layers.findIndex(l => l.id === id); if (i < 0) return;
    this.layers.splice(i, 1);
    this.selId = this.layers.length ? this.layers[Math.min(i, this.layers.length - 1)].id : null;
  }
  /** dir -1 = down one place (towards the picture), +1 = up */
  move(id, dir) {
    const i = this.layers.findIndex(l => l.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= this.layers.length) return false;
    const t = this.layers[i]; this.layers[i] = this.layers[j]; this.layers[j] = t; return true;
  }
  /** scale so the layer covers the picture (fill) or fits inside it (fit); also centres it */
  fit(id, cover) {
    const L = this.layers.find(l => l.id === id); if (!L) return;
    const [bw, bh] = dim(this.base);
    const k = cover ? Math.max(bw / L.lw, bh / L.lh) : Math.min(bw / L.lw, bh / L.lh);
    L.scale = L.lw * k / bw; L.cx = 0.5; L.cy = 0.5; L.rot = 0;
  }

  /** draws the visible layers below `upTo` (all when omitted). live = quick preview quality for the blend-in processing */
  _draw(ctx, W, H, live, upTo) {
    for (const L of this.layers) {
      if (L === upTo) break;
      if (!L.visible || L.opacity <= 0) continue;
      if (isSmart(L)) { drawSmart(ctx, L, W, H, live, OP[L.blend] || 'source-over'); continue; }
      const dw = L.scale * W, dh = dw * L.lh / L.lw;
      ctx.save();
      ctx.globalAlpha = Math.min(1, L.opacity);
      ctx.globalCompositeOperation = OP[L.blend] || 'source-over';
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.translate(L.cx * W, L.cy * H);
      ctx.rotate(L.rot * Math.PI / 180);
      ctx.scale(L.flipH ? -1 : 1, L.flipV ? -1 : 1);
      ctx.drawImage(L.img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
  }
  /** the bench picture with all visible layers on top, as a canvas of the same size */
  composite(live) { return this.compositeFor(this.base, live); }
  /** the same layers over another picture (used by batch, so layers act like a watermark / frame) */
  compositeFor(base, live) {
    const [W, H] = dim(base);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.drawImage(base, 0, 0, W, H);
    this._draw(ctx, W, H, !!live);
    return c;
  }
  /** suggested blend-in settings for a layer, from the picture and the layers below it */
  suggest(L) {
    const [W, H] = dim(this.base);
    const sa = Math.min(1, 700 / Math.max(W, H)), w = Math.round(W * sa), h = Math.round(H * sa);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'); ctx.drawImage(this.base, 0, 0, w, h);
    this._draw(ctx, w, h, true, L);
    return autoSettings(L, c, w, h);
  }
  thumb(L, size = 40) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d'), k = Math.min(size / L.lw, size / L.lh);
    const w = L.lw * k, h = L.lh * k; ctx.drawImage(L.img, (size - w) / 2, (size - h) / 2, w, h);
    return c;
  }
}

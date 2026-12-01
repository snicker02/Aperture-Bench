// Spot removal: heal (texture-matched, colour-corrected patch) and clone stamp.
// Operations edit a CPU copy of the source picture; the list of operations is the
// source of truth, so undo/redo just rebuilds the copy from the original.
// Spot: { dx, dy, sx, sy, r, feather, mode }  (centres in source UV, r in source pixels)

const clone = (o) => JSON.parse(JSON.stringify(o));

export class Healer {
  constructor(gl){
    this.gl = gl;
    this.list = [];
    this.work = null;      // 2D canvas, same size as the GL source texture
    this.w = 0; this.h = 0;
  }

  reset(){ this.list = []; this.work = null; }

  snapshot(){ return clone(this.list); }
  same(list){ return JSON.stringify(list) === JSON.stringify(this.list); }

  _ensure(img, w, h){
    if(!this.work || this.work.width !== w || this.work.height !== h){
      this.work = document.createElement('canvas');
      this.work.width = w; this.work.height = h;
      this.w = w; this.h = h;
    }
  }

  // Rebuild the working copy from the pristine image plus the whole spot list; re-upload everything.
  rebuild(img, w, h, texture, list){
    if(list) this.list = clone(list);
    if(!this.list.length){
      this._upload(img, texture);
      this.work = null;
      return;
    }
    this._ensure(img, w, h);
    const ctx = this.work.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    this.list.forEach(s => this._apply(ctx, s));
    this._upload(this.work, texture);
  }

  // Apply one new spot on top of the current state (fast path).
  add(img, w, h, texture, spot){
    this._ensure(img, w, h);
    const ctx = this.work.getContext('2d', { willReadFrequently: true });
    if(!this.list.length){ ctx.clearRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h); }
    this.list.push(spot);
    const box = this._apply(ctx, spot);
    if(box){
      const gl = this.gl;
      const id = ctx.getImageData(box.x, box.y, box.w, box.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, box.x, box.y, gl.RGBA, gl.UNSIGNED_BYTE, id);
    }
  }

  _upload(source, texture){
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  // Choose a good source for a heal spot: try rings of candidates around the spot and keep the one
  // whose surroundings best match the target's surroundings (lowest texture + colour difference).
  autoSource(img, w, h, ctxOrNull, dx, dy, r){
    let ctx = ctxOrNull;
    if(!ctx){
      this._ensure(img, w, h);
      ctx = this.work.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
      this.list.forEach(s => this._apply(ctx, s));
    }
    const px = dx * w, py = dy * h;
    const ring = Math.ceil(r * 1.6);
    const sample = (cx, cy) => {
      const x0 = Math.round(cx - ring), y0 = Math.round(cy - ring), n = ring * 2 + 1;
      if(x0 < 0 || y0 < 0 || x0 + n > w || y0 + n > h) return null;
      return ctx.getImageData(x0, y0, n, n).data;
    };
    const target = sample(px, py);
    if(!target) return [Math.min(0.999, dx + 3 * r / w), dy];
    const n = ring * 2 + 1;
    let best = null, bestScore = Infinity;
    for(const mult of [2.6, 3.8, 5.5]){
      for(let k = 0; k < 12; k++){
        const a = k * Math.PI / 6 + (mult * 0.37);
        const cx = px + Math.cos(a) * r * mult, cy = py + Math.sin(a) * r * mult;
        const cand = sample(cx, cy);
        if(!cand) continue;
        // compare only the ring around the spot (not the blemish itself)
        let score = 0, cnt = 0;
        for(let y = 0; y < n; y += 2){
          for(let x = 0; x < n; x += 2){
            const d = Math.hypot(x - ring, y - ring);
            if(d < r * 1.05 || d > ring) continue;
            const i = (y * n + x) * 4;
            for(let c = 0; c < 3; c++){ const e = cand[i + c] - target[i + c]; score += e * e; }
            cnt++;
          }
        }
        if(!cnt) continue;
        score /= cnt;
        // prefer smooth sources: penalise a candidate whose centre is much busier than its rim
        let cv = 0, cc = 0, mean = 0;
        for(let y = ring - 2; y <= ring + 2; y++) for(let x = ring - 2; x <= ring + 2; x++){
          const i = (y * n + x) * 4; mean += cand[i] + cand[i + 1] + cand[i + 2]; cc++;
        }
        mean /= cc * 3;
        for(let y = ring - 2; y <= ring + 2; y++) for(let x = ring - 2; x <= ring + 2; x++){
          const i = (y * n + x) * 4, v = (cand[i] + cand[i + 1] + cand[i + 2]) / 3 - mean; cv += v * v;
        }
        score += cv / cc * 0.5;
        if(score < bestScore){ bestScore = score; best = [cx / w, cy / h]; }
      }
    }
    return best || [Math.min(0.999, dx + 3 * r / w), dy];
  }

  // Applies one spot to ctx; returns the touched pixel box.
  _apply(ctx, s){
    const w = this.w, h = this.h;
    const R = Math.max(1, s.r);
    const dcx = s.dx * w, dcy = s.dy * h, scx = s.sx * w, scy = s.sy * h;
    const x0 = Math.max(0, Math.floor(dcx - R)), y0 = Math.max(0, Math.floor(dcy - R));
    const x1 = Math.min(w, Math.ceil(dcx + R) + 1), y1 = Math.min(h, Math.ceil(dcy + R) + 1);
    const bw = x1 - x0, bh = y1 - y0;
    if(bw <= 0 || bh <= 0) return null;
    if(s.mode === 'redeye'){
      // red-eye: pixels that are strongly red compared with green/blue lose their red; catchlights are kept
      const dst2 = ctx.getImageData(x0, y0, bw, bh), d2 = dst2.data;
      const f2 = Math.min(Math.max(s.feather, 0), 1), inner2 = R * (1 - f2);
      for(let y = 0; y < bh; y++) for(let x = 0; x < bw; x++){
        const dist = Math.hypot(x0 + x + 0.5 - dcx, y0 + y + 0.5 - dcy);
        if(dist >= R) continue;
        let a = 1;
        if(dist > inner2){ const t = (dist - inner2) / Math.max(1e-6, R - inner2); a = 1 - t * t * (3 - 2 * t); }
        const i = (y * bw + x) * 4, r = d2[i], g = d2[i + 1], b = d2[i + 2];
        const sat = r / (Math.max(g, b) + 10);
        let wgt = Math.min(1, Math.max(0, (sat - 1.5) / 1.0)) * Math.min(1, Math.max(0, (r - 60) / 40)) * a;
        d2[i] = r + ((g + b) / 2 * 0.85 - r) * wgt;
      }
      ctx.putImageData(dst2, x0, y0);
      return { x: x0, y: y0, w: bw, h: bh };
    }
    const ox = Math.round(scx - dcx), oy = Math.round(scy - dcy);
    // source box, clamped by shifting reads (edge pixels replicate)
    const sx0 = x0 + ox, sy0 = y0 + oy;
    const pad = Math.ceil(R * 0.6);
    const dst = ctx.getImageData(x0, y0, bw, bh);
    const srcBox = this._read(ctx, sx0, sy0, bw, bh);
    let off = [0, 0, 0];
    if(s.mode === 'heal'){
      // colour correction: match the mean colour of a ring just outside the patch
      const rIn = R * 0.8, rOut = R * 1.0;
      const dRing = this._ringMean(ctx, dcx, dcy, rIn, rOut + pad * 0.5);
      const sRing = this._ringMean(ctx, scx, scy, rIn, rOut + pad * 0.5);
      if(dRing && sRing) off = [dRing[0] - sRing[0], dRing[1] - sRing[1], dRing[2] - sRing[2]];
    }
    const f = Math.min(Math.max(s.feather, 0), 1), inner = R * (1 - f);
    const d = dst.data, sd = srcBox.data;
    for(let y = 0; y < bh; y++){
      for(let x = 0; x < bw; x++){
        const dist = Math.hypot(x0 + x + 0.5 - dcx, y0 + y + 0.5 - dcy);
        if(dist >= R) continue;
        let a = 1;
        if(dist > inner){ const t = (dist - inner) / Math.max(1e-6, R - inner); a = 1 - t * t * (3 - 2 * t); }
        const i = (y * bw + x) * 4;
        for(let c = 0; c < 3; c++){
          const v = Math.min(255, Math.max(0, sd[i + c] + off[c]));
          d[i + c] = d[i + c] + (v - d[i + c]) * a;
        }
      }
    }
    ctx.putImageData(dst, x0, y0);
    return { x: x0, y: y0, w: bw, h: bh };
  }

  // getImageData with edge replication when the box leaves the picture
  _read(ctx, x, y, w, h){
    if(x >= 0 && y >= 0 && x + w <= this.w && y + h <= this.h) return ctx.getImageData(x, y, w, h);
    const cx = Math.min(Math.max(x, 0), this.w - 1), cy = Math.min(Math.max(y, 0), this.h - 1);
    const cw = Math.max(1, Math.min(w, this.w - cx)), ch = Math.max(1, Math.min(h, this.h - cy));
    const base = ctx.getImageData(cx, cy, cw, ch);
    const out = new ImageData(w, h);
    for(let yy = 0; yy < h; yy++){
      const sy = Math.min(Math.max(y + yy, 0), this.h - 1) - cy;
      for(let xx = 0; xx < w; xx++){
        const sx = Math.min(Math.max(x + xx, 0), this.w - 1) - cx;
        const si = (Math.min(sy, ch - 1) * cw + Math.min(sx, cw - 1)) * 4, di = (yy * w + xx) * 4;
        out.data[di] = base.data[si]; out.data[di + 1] = base.data[si + 1];
        out.data[di + 2] = base.data[si + 2]; out.data[di + 3] = 255;
      }
    }
    return out;
  }

  _ringMean(ctx, cx, cy, r0, r1){
    const x0 = Math.floor(cx - r1), y0 = Math.floor(cy - r1), n = Math.ceil(r1 * 2) + 1;
    if(x0 < 0 || y0 < 0 || x0 + n > this.w || y0 + n > this.h) return null;
    const dat = ctx.getImageData(x0, y0, n, n).data;
    let sr = 0, sg = 0, sb = 0, cnt = 0;
    for(let y = 0; y < n; y++) for(let x = 0; x < n; x++){
      const dist = Math.hypot(x0 + x + 0.5 - cx, y0 + y + 0.5 - cy);
      if(dist < r0 || dist > r1) continue;
      const i = (y * n + x) * 4; sr += dat[i]; sg += dat[i + 1]; sb += dat[i + 2]; cnt++;
    }
    return cnt ? [sr / cnt, sg / cnt, sb / cnt] : null;
  }
}

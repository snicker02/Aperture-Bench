// resize.js — high quality image resizing (Lanczos-3), used by Export and Batch.
// Enlarging with the browser's own smoothing gives soft pictures; Lanczos keeps edges crisp. For shrinking the
// kernel is widened by the scale factor, so it averages properly instead of skipping pixels.
// Works on plain RGBA byte arrays so it can be tested without a canvas.

const A = 3; // Lanczos lobes

function sinc(x) { if (x === 0) return 1; const p = Math.PI * x; return Math.sin(p) / p; }
function lanczos(x) { return (x <= -A || x >= A) ? 0 : sinc(x) * sinc(x / A); }

/** for each destination index: first source index, tap count and normalised weights */
function makeWeights(srcN, dstN) {
  const scale = dstN / srcN, fscale = Math.min(1, scale);       // widen the kernel when shrinking
  const support = A / fscale, taps = Math.ceil(support * 2) + 1;
  const first = new Int32Array(dstN), count = new Int32Array(dstN), w = new Float32Array(dstN * taps);
  for (let d = 0; d < dstN; d++) {
    const centre = (d + 0.5) / scale - 0.5;
    const lo = Math.max(0, Math.floor(centre - support)), hi = Math.min(srcN - 1, Math.ceil(centre + support));
    let sum = 0, n = 0;
    for (let s = lo; s <= hi; s++) { const v = lanczos((s - centre) * fscale); w[d * taps + n++] = v; sum += v; }
    if (sum === 0) { w[d * taps] = 1; sum = 1; n = 1; }
    for (let i = 0; i < n; i++) w[d * taps + i] /= sum;
    first[d] = lo; count[d] = n;
  }
  return { first, count, w, taps };
}

/**
 * Resizes RGBA bytes sw x sh to dw x dh. detail 0..1 adds a gentle unsharp mask afterwards (useful on enlargements).
 * onProgress(0..1) is called now and then; the function yields to the page between row batches when async is true.
 */
export async function lanczosResize(src, sw, sh, dw, dh, detail = 0, onProgress = null) {
  const hx = makeWeights(sw, dw), vy = makeWeights(sh, dh);
  const tmp = new Uint8ClampedArray(dw * sh * 4);
  const total = sh + dh;
  let done = 0, lastYield = Date.now();
  const tick = async (n) => {
    done += n;
    if (Date.now() - lastYield > 40) { lastYield = Date.now(); if (onProgress) onProgress(done / total); await new Promise(r => setTimeout(r, 0)); }
  };
  // horizontal pass
  for (let y = 0; y < sh; y++) {
    const row = y * sw * 4, out = y * dw * 4;
    for (let x = 0; x < dw; x++) {
      const f = hx.first[x], n = hx.count[x], wb = x * hx.taps;
      let r = 0, g = 0, b = 0, a = 0;
      for (let i = 0; i < n; i++) { const k = row + (f + i) * 4, wt = hx.w[wb + i]; r += src[k] * wt; g += src[k + 1] * wt; b += src[k + 2] * wt; a += src[k + 3] * wt; }
      const o = out + x * 4; tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b; tmp[o + 3] = a;
    }
    if ((y & 15) === 15) await tick(16);
  }
  // vertical pass
  const dst = new Uint8ClampedArray(dw * dh * 4), stride = dw * 4;
  for (let y = 0; y < dh; y++) {
    const f = vy.first[y], n = vy.count[y], wb = y * vy.taps, out = y * stride;
    for (let x = 0; x < stride; x++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += tmp[(f + i) * stride + x] * vy.w[wb + i];
      dst[out + x] = s;
    }
    if ((y & 15) === 15) await tick(16);
  }
  if (detail > 0.001) unsharp(dst, dw, dh, detail);
  if (onProgress) onProgress(1);
  return dst;
}

/** unsharp mask against a 3x3 average, in place, colour channels only */
function unsharp(d, w, h, amount) {
  const k = amount * 1.2, stride = w * 4;
  let prev = new Uint8ClampedArray(stride), cur = new Uint8ClampedArray(stride);
  prev.set(d.subarray(0, stride));
  for (let y = 0; y < h; y++) {
    cur.set(d.subarray(y * stride, y * stride + stride));
    const nA = y + 1 < h ? d : cur, nxt = y + 1 < h ? (y + 1) * stride : 0; // next row, still unmodified
    for (let x = 0; x < w; x++) {
      const xl = (x > 0 ? x - 1 : x) * 4, xc = x * 4, xr = (x + 1 < w ? x + 1 : x) * 4;
      for (let c = 0; c < 3; c++) {
        const avg = (prev[xl + c] + prev[xc + c] + prev[xr + c] + cur[xl + c] + cur[xc + c] + cur[xr + c] +
                     nA[nxt + xl + c] + nA[nxt + xc + c] + nA[nxt + xr + c]) / 9;
        d[y * stride + xc + c] = cur[xc + c] + (cur[xc + c] - avg) * k;
      }
    }
    const t = prev; prev = cur; cur = t;
  }
}

/** Canvas in, canvas out. method 'lanczos' (default) or 'soft' (the browser's own resampling). */
export async function resizeCanvas(src, w, h, opts = {}) {
  const { method = 'lanczos', detail = 0, onProgress = null } = opts;
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const g = out.getContext('2d');
  if (method === 'soft') {
    let cur = src, cw = src.width, ch = src.height;
    while (cw / 2 >= w && ch / 2 >= h) {
      const t = document.createElement('canvas'); t.width = Math.round(cw / 2); t.height = Math.round(ch / 2);
      const tg = t.getContext('2d'); tg.imageSmoothingEnabled = true; tg.imageSmoothingQuality = 'high';
      tg.drawImage(cur, 0, 0, t.width, t.height); cur = t; cw = t.width; ch = t.height;
    }
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(cur, 0, 0, w, h);
    return out;
  }
  // read the source pixels (a WebGL canvas is copied to a 2D one first, so the read works everywhere)
  const flat = document.createElement('canvas'); flat.width = src.width; flat.height = src.height;
  const fg = flat.getContext('2d', { willReadFrequently: true }); fg.drawImage(src, 0, 0);
  const sd = fg.getImageData(0, 0, src.width, src.height).data;
  const data = await lanczosResize(sd, src.width, src.height, w, h, detail, onProgress);
  g.putImageData(new ImageData(data, w, h), 0, 0);
  return out;
}

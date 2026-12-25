// smart.js — "blend in" processing for a layer, so it looks like it belongs to the picture under it:
//   match colour / light : Reinhard colour transfer in the l-alpha-beta space (mean and spread of the layer are moved
//                          towards those of the picture around it)
//   seamless edges       : the colour difference along the layer's border is spread smoothly over the layer (a harmonic
//                          membrane, as in seamless cloning), so the border no longer shows a step
//   soften edges         : feathers the layer's alpha inwards
//   soften detail        : blurs the layer to the sharpness of the picture
//   shadow               : a soft contact shadow
// The analysis runs on a small copy (about 700 px) and is applied to the full-size layer.

const SQ2 = Math.sqrt(2), SQ3 = Math.sqrt(3), SQ6 = Math.sqrt(6);
const LOGN = 16384, LOGT = new Float32Array(LOGN + 1);
for (let i = 0; i <= LOGN; i++) LOGT[i] = Math.log10(Math.max(i / LOGN, 1e-4));
const EXP_MIN = -4, EXP_SCALE = 1024, EXP_N = Math.round(5 * EXP_SCALE) + 2, EXPT = new Float32Array(EXP_N + 1);
for (let i = 0; i <= EXP_N; i++) EXPT[i] = Math.pow(10, EXP_MIN + i / EXP_SCALE);
const lg = (x) => LOGT[(x <= 0 ? 0 : x >= 1 ? LOGN : (x * LOGN + 0.5) | 0)];
function ex(x) { let t = (x - EXP_MIN) * EXP_SCALE; if (t < 0) t = 0; else if (t > EXP_N - 1) t = EXP_N - 1; const i = t | 0, f = t - i; return EXPT[i] + (EXPT[i + 1] - EXPT[i]) * f; }
const clamp8 = (v) => v < 0 ? 0 : (v > 255 ? 255 : v);

/** r,g,b 0..255 -> [l, a, b] in Reinhard's decorrelated space */
function toLab(r, g, b, o) {
  r /= 255; g /= 255; b /= 255;
  const L = lg(0.3811 * r + 0.5783 * g + 0.0402 * b), M = lg(0.1967 * r + 0.7244 * g + 0.0782 * b), S = lg(0.0241 * r + 0.1288 * g + 0.8444 * b);
  o[0] = (L + M + S) / SQ3; o[1] = (L + M - 2 * S) / SQ6; o[2] = (L - M) / SQ2;
}
function fromLab(l, a, b, o) {
  const L = ex(l / SQ3 + a / SQ6 + b / SQ2), M = ex(l / SQ3 + a / SQ6 - b / SQ2), S = ex(l / SQ3 - 2 * a / SQ6);
  o[0] = clamp8(255 * (4.4679 * L - 3.5873 * M + 0.1193 * S));
  o[1] = clamp8(255 * (-1.2186 * L + 2.3809 * M - 0.1624 * S));
  o[2] = clamp8(255 * (0.0497 * L - 0.2439 * M + 1.2045 * S));
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** box blur with clamped edges, 3 passes, in place on a Float32Array */
function blurF(a, w, h, r) {
  r = Math.round(r); if (r < 1) return a;
  const t = new Float32Array(a.length);
  for (let p = 0; p < 3; p++) {
    for (let y = 0; y < h; y++) {
      const o = y * w; let s = 0;
      for (let i = -r; i <= r; i++) s += a[o + Math.min(w - 1, Math.max(0, i))];
      for (let x = 0; x < w; x++) {
        t[o + x] = s / (2 * r + 1);
        s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += t[Math.min(h - 1, Math.max(0, i)) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = s / (2 * r + 1);
        s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x];
      }
    }
  }
  return a;
}

function sampleF(f, aw, ah, x, y) {
  x = x < 0 ? 0 : (x > aw - 1 ? aw - 1 : x); y = y < 0 ? 0 : (y > ah - 1 ? ah - 1 : y);
  const x0 = x | 0, y0 = y | 0, x1 = Math.min(aw - 1, x0 + 1), y1 = Math.min(ah - 1, y0 + 1), fx = x - x0, fy = y - y0;
  return (f[y0 * aw + x0] * (1 - fx) + f[y0 * aw + x1] * fx) * (1 - fy) + (f[y1 * aw + x0] * (1 - fx) + f[y1 * aw + x1] * fx) * fy;
}

/** mean and standard deviation of l, a, b over the pixels chosen by pick(i) */
function stats(d, n, pick) {
  const o = [0, 0, 0], m = [0, 0, 0], q = [0, 0, 0]; let c = 0;
  for (let i = 0; i < n; i++) {
    if (!pick(i)) continue;
    toLab(d[i * 4], d[i * 4 + 1], d[i * 4 + 2], o);
    for (let k = 0; k < 3; k++) { m[k] += o[k]; q[k] += o[k] * o[k]; }
    c++;
  }
  if (!c) return null;
  const mean = m.map(v => v / c), sd = q.map((v, k) => Math.sqrt(Math.max(1e-8, v / c - mean[k] * mean[k])));
  return { mean, sd, n: c };
}

/** parameters of the colour transfer: layer stats -> picture stats, with amounts for light (l) and colour (a, b) */
function makeXf(ls, bs, tone, colour) {
  const amt = [tone, colour, colour], k = [1, 1, 1], off = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const ratio = Math.min(2, Math.max(0.5, bs.sd[c] / ls.sd[c]));
    k[c] = 1 + (ratio - 1) * amt[c];
    off[c] = (bs.mean[c] - ls.mean[c]) * amt[c];
  }
  return { k, off, mean: ls.mean };
}
function applyXf(d, n, xf) {
  const o = [0, 0, 0], q = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (d[i * 4 + 3] === 0) continue;
    toLab(d[i * 4], d[i * 4 + 1], d[i * 4 + 2], o);
    for (let c = 0; c < 3; c++) q[c] = (o[c] - xf.mean[c]) * xf.k[c] + xf.mean[c] + xf.off[c];
    fromLab(q[0], q[1], q[2], o);
    d[i * 4] = o[0]; d[i * 4 + 1] = o[1]; d[i * 4 + 2] = o[2];
  }
}

/** the seamless-edge field: layer border differences spread harmonically over the layer; returns a coarse RGB grid */
function membrane(base, lay, w, h) {
  const cs = Math.max(2, Math.round(Math.max(w, h) / 150)), gw = Math.ceil(w / cs), gh = Math.ceil(h / cs), gn = gw * gh;
  const sum = new Float32Array(gn * 3), cnt = new Float32Array(gn), inn = new Float32Array(gn), tot = new Float32Array(gn);
  const A = (x, y) => lay[(y * w + x) * 4 + 3] > 128;
  let anyB = false;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const g = ((y / cs) | 0) * gw + ((x / cs) | 0); tot[g]++;
    if (!A(x, y)) continue; inn[g]++;
    const edge = (x > 0 && !A(x - 1, y)) || (x < w - 1 && !A(x + 1, y)) || (y > 0 && !A(x, y - 1)) || (y < h - 1 && !A(x, y + 1));
    if (!edge) continue;
    const i = (y * w + x) * 4; anyB = true;
    for (let c = 0; c < 3; c++) sum[g * 3 + c] += base[i + c] - lay[i + c];
    cnt[g]++;
  }
  if (!anyB) return null;
  const val = new Float32Array(gn * 3), kind = new Uint8Array(gn); // 1 known (border), 2 unknown inside, 0 outside
  for (let g = 0; g < gn; g++) {
    if (cnt[g] > 0) { kind[g] = 1; for (let c = 0; c < 3; c++) val[g * 3 + c] = sum[g * 3 + c] / cnt[g]; }
    else if (inn[g] / Math.max(1, tot[g]) > 0.3) kind[g] = 2;
  }
  const nb = [-1, 1, -gw, gw];
  for (let it = 0; it < 600; it++) {
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const g = y * gw + x; if (kind[g] !== 2) continue;
      let s0 = 0, s1 = 0, s2 = 0, n = 0;
      for (let k = 0; k < 4; k++) {
        if ((k === 0 && x === 0) || (k === 1 && x === gw - 1) || (k === 2 && y === 0) || (k === 3 && y === gh - 1)) continue;
        const q = g + nb[k]; if (!kind[q]) continue;
        s0 += val[q * 3]; s1 += val[q * 3 + 1]; s2 += val[q * 3 + 2]; n++;
      }
      if (n) { val[g * 3] = s0 / n; val[g * 3 + 1] = s1 / n; val[g * 3 + 2] = s2 / n; }
    }
  }
  // push values outwards a few cells so bilinear sampling at the border has something sensible to blend with
  for (let p = 0; p < 3; p++) {
    const add = [];
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const g = y * gw + x; if (kind[g]) continue;
      let s0 = 0, s1 = 0, s2 = 0, n = 0;
      for (let k = 0; k < 4; k++) {
        if ((k === 0 && x === 0) || (k === 1 && x === gw - 1) || (k === 2 && y === 0) || (k === 3 && y === gh - 1)) continue;
        const q = g + nb[k]; if (!kind[q]) continue;
        s0 += val[q * 3]; s1 += val[q * 3 + 1]; s2 += val[q * 3 + 2]; n++;
      }
      if (n) add.push([g, s0 / n, s1 / n, s2 / n]);
    }
    for (const a of add) { val[a[0] * 3] = a[1]; val[a[0] * 3 + 1] = a[2]; val[a[0] * 3 + 2] = a[3]; kind[a[0]] = 3; }
  }
  return { val, gw, gh, cs };
}

const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

/** draws the layer, transformed, on a fresh w x h canvas (no blend mode, no opacity) */
export function layerCanvas(L, w, h, blurPx) {
  const c = mk(w, h), g = c.getContext('2d');
  if (blurPx > 0.3 && 'filter' in g) g.filter = 'blur(' + blurPx + 'px)';
  const dw = L.scale * w, dh = dw * L.lh / L.lw;
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.translate(L.cx * w, L.cy * h); g.rotate(L.rot * Math.PI / 180); g.scale(L.flipH ? -1 : 1, L.flipV ? -1 : 1);
  g.drawImage(L.img, -dw / 2, -dh / 2, dw, dh);
  return c;
}

export const isSmart = (L) => L.matchColor > 0 || L.matchTone > 0 || L.feather > 0 || L.seam > 0 || L.soften > 0 || L.shadow > 0;

/** analysis on the small copy: returns what is needed to process the layer at any size */
function analyse(L, baseCanvas, W, H) {
  const sa = Math.min(1, 700 / Math.max(W, H)), wa = Math.max(2, Math.round(W * sa)), ha = Math.max(2, Math.round(H * sa)), n = wa * ha;
  const bc = mk(wa, ha); bc.getContext('2d').drawImage(baseCanvas, 0, 0, wa, ha);
  const bd = bc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, wa, ha).data;
  const lc = layerCanvas(L, wa, ha, 0), lctx = lc.getContext('2d', { willReadFrequently: true });
  const li = lctx.getImageData(0, 0, wa, ha), ld = li.data;
  const out = { wa, ha, xf: null, mem: null, fm: null };
  let nIn = 0; for (let i = 0; i < n; i++) if (ld[i * 4 + 3] > 128) nIn++;
  if (nIn < 30) return out;
  if (L.matchColor > 0 || L.matchTone > 0) {
    const ls = stats(ld, n, (i) => ld[i * 4 + 3] > 128);
    let bs = stats(bd, n, (i) => ld[i * 4 + 3] < 26);
    if (!bs || bs.n < 0.08 * n) bs = stats(bd, n, () => true);
    if (ls && bs) out.xf = makeXf(ls, bs, L.matchTone / 100, L.matchColor / 100);
  }
  if (L.seam > 0) {
    const copy = new Uint8ClampedArray(ld); if (out.xf) applyXf(copy, n, out.xf);
    for (let i = 0; i < n; i++) copy[i * 4 + 3] = ld[i * 4 + 3];
    out.mem = membrane(bd, copy, wa, ha);
  }
  if (L.feather > 0) {
    const f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = ld[i * 4 + 3] / 255;
    blurF(f, wa, ha, L.feather / 100 * 0.07 * Math.max(wa, ha));
    for (let i = 0; i < n; i++) f[i] = smooth(0.5, 1.0, f[i]);
    out.fm = f;
  }
  return out;
}

/** draws the layer on ctx (whose canvas holds everything below it) with the blend-in processing */
export function drawSmart(ctx, L, W, H, live, opName) {
  const an = analyse(L, ctx.canvas, W, H);
  const s = live ? Math.min(1, 1100 / Math.max(W, H)) : 1, w = Math.max(2, Math.round(W * s)), h = Math.max(2, Math.round(H * s));
  const oc = layerCanvas(L, w, h, L.soften / 100 * 0.01 * Math.max(w, h));
  if (an.xf || an.mem || an.fm) {
    const g = oc.getContext('2d', { willReadFrequently: true }), img = g.getImageData(0, 0, w, h), d = img.data, n = w * h;
    if (an.xf) applyXf(d, n, an.xf);
    const seam = L.seam / 100, m = an.mem, mc = m ? [0, 1, 2].map(c => ch3(m, c)) : null;
    if (m || an.fm) {
      const kx = an.wa / w, ky = an.ha / h;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4; if (d[i + 3] === 0) continue;
        if (m) {
          const gx = (x + 0.5) * kx / m.cs - 0.5, gy = (y + 0.5) * ky / m.cs - 0.5;
          for (let c = 0; c < 3; c++) d[i + c] = clamp8(d[i + c] + seam * sampleF(mc[c], m.gw, m.gh, gx, gy));
        }
        if (an.fm) d[i + 3] = d[i + 3] * sampleF(an.fm, an.wa, an.ha, (x + 0.5) * kx - 0.5, (y + 0.5) * ky - 0.5);
      }
    }
    g.putImageData(img, 0, 0);
  }
  ctx.save();
  ctx.globalAlpha = Math.min(1, L.opacity);
  ctx.globalCompositeOperation = opName;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  if (L.shadow > 0) {
    ctx.shadowColor = 'rgba(0,0,0,' + (L.shadow / 100 * 0.85) + ')';
    ctx.shadowBlur = 0.012 * Math.max(W, H); ctx.shadowOffsetX = 0.004 * Math.max(W, H); ctx.shadowOffsetY = 0.006 * Math.max(W, H);
  }
  ctx.drawImage(oc, 0, 0, W, H);
  ctx.restore();
}
const _ch = new WeakMap();
function ch3(m, c) {   // one colour channel of the membrane grid, cached
  let a = _ch.get(m); if (!a) { a = [0, 1, 2].map(k => { const f = new Float32Array(m.gw * m.gh); for (let i = 0; i < f.length; i++) f[i] = m.val[i * 3 + k]; return f; }); _ch.set(m, a); }
  return a[c];
}

/** suggests settings for a layer from how it differs from the picture below it */
export function autoSettings(L, baseCanvas, W, H) {
  const sa = Math.min(1, 700 / Math.max(W, H)), wa = Math.max(2, Math.round(W * sa)), ha = Math.max(2, Math.round(H * sa)), n = wa * ha;
  const bc = mk(wa, ha); bc.getContext('2d').drawImage(baseCanvas, 0, 0, wa, ha);
  const bd = bc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, wa, ha).data;
  const ld = layerCanvas(L, wa, ha, 0).getContext('2d', { willReadFrequently: true }).getImageData(0, 0, wa, ha).data;
  // is the layer a cut-out (soft or empty edges) or a full rectangle?
  const t = mk(48, 48), tg = t.getContext('2d', { willReadFrequently: true }); tg.drawImage(L.img, 0, 0, 48, 48);
  const td = tg.getImageData(0, 0, 48, 48).data; let clear = 0; for (let i = 3; i < td.length; i += 4) if (td[i] < 200) clear++;
  const cutout = clear / (48 * 48) > 0.05;
  // detail: mean |luma - 3x3 mean| of the layer (inside) against the picture (outside)
  const energy = (d, pick) => {
    let s = 0, c = 0;
    for (let y = 1; y < ha - 1; y++) for (let x = 1; x < wa - 1; x++) {
      const i = y * wa + x; if (!pick(i)) continue;
      let m = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = (i + dy * wa + dx) * 4; m += 0.3 * d[j] + 0.59 * d[j + 1] + 0.11 * d[j + 2]; }
      s += Math.abs(0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2] - m / 9); c++;
    }
    return c ? s / c : 0;
  };
  const el = energy(ld, (i) => ld[i * 4 + 3] > 250), eb = energy(bd, (i) => ld[i * 4 + 3] < 10);
  const ratio = eb > 0.05 && el > 0 ? el / eb : 1;
  return { matchColor: 65, matchTone: 50, feather: cutout ? 6 : 22, seam: cutout ? 0 : 70, soften: ratio > 1.25 ? Math.min(60, Math.round((ratio - 1) * 30)) : 0, shadow: cutout ? 30 : 0 };
}

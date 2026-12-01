// Analysis helpers for the lens / geometry tools (run on small downscaled copies).

// Dominant near-horizontal / near-vertical edge direction. Returns the Straighten-slider value (degrees)
// that levels the picture, plus a confidence ratio. rgba = ImageData.data.
export function detectHorizon(rgba, w, h){
  const g = new Float32Array(w * h);
  for(let i = 0; i < w * h; i++) g[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  const px = [], py = [], pm = [], pv = [];
  const RANGE = 20, BIN = 0.25, nb = Math.round(RANGE * 2 / BIN) + 1, hist = new Float64Array(nb);
  for(let y = 1; y < h - 1; y++){
    for(let x = 1; x < w - 1; x++){
      const i = y * w + x;
      const gx = (g[i + 1 - w] + 2 * g[i + 1] + g[i + 1 + w]) - (g[i - 1 - w] + 2 * g[i - 1] + g[i - 1 + w]);
      const gy = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - w] + g[i - w + 1]);
      const mag = Math.hypot(gx, gy);
      if(mag < 40 || rgba[i * 4 + 3] < 250 || rgba[(i - 1) * 4 + 3] < 250 || rgba[(i + 1) * 4 + 3] < 250 || rgba[(i - w) * 4 + 3] < 250 || rgba[(i + w) * 4 + 3] < 250) continue;
      // edge direction is perpendicular to the gradient; fold into (-45, 45] so horizontals and verticals vote together
      let ang = Math.atan2(gx, -gy) * 180 / Math.PI;      // direction of the edge line, y down
      const mod = ((ang + 90) % 180 + 180) % 180 - 90;     // line direction in [-90, 90)
      const vertical = Math.abs(mod) >= 45;
      ang = vertical ? (mod > 0 ? mod - 90 : mod + 90) : mod;
      if(Math.abs(ang) > RANGE) continue;
      hist[Math.round((ang + RANGE) / BIN)] += mag;
      px.push(x); py.push(y); pm.push(mag); pv.push(vertical ? 1 : 0);
    }
  }
  // gaussian smooth (sigma ~0.7 deg)
  const sm = new Float64Array(nb), sig = 0.7 / BIN, rad = Math.ceil(sig * 3);
  for(let i = 0; i < nb; i++){
    let s = 0, ws = 0;
    for(let k = -rad; k <= rad; k++){
      const j = i + k; if(j < 0 || j >= nb) continue;
      const wgt = Math.exp(-0.5 * (k / sig) ** 2); s += hist[j] * wgt; ws += wgt;
    }
    sm[i] = s / ws;
  }
  let best = 0, mean = 0;
  for(let i = 0; i < nb; i++){ mean += sm[i]; if(sm[i] > sm[best]) best = i; }
  mean /= nb;
  if(!(sm[best] > 0)) return { angle: 0, confidence: 0 };
  let off = 0;                                            // parabolic sub-bin refinement
  if(best > 0 && best < nb - 1){
    const a = sm[best - 1], b = sm[best], c = sm[best + 1], d = a - 2 * b + c;
    if(d < 0) off = 0.5 * (a - c) / d;
  }
  let line = (best + off) * BIN - RANGE;                   // coarse edge tilt, degrees (y down)
  // Sobel directions are biased toward the axes for small tilts, so refine by maximising how sharply the
  // edge points pile up across the tilted line family (a projection-profile search).
  const nb2 = (w + h) * 2 + 8, prof = [new Float64Array(nb2), new Float64Array(nb2)], off2 = w + h + 4;
  const sharp = (deg) => {
    const t = deg * Math.PI / 180, c = Math.cos(t), sn = Math.sin(t);
    prof[0].fill(0); prof[1].fill(0);
    for(let i = 0; i < px.length; i++){
      const v = pv[i] ? px[i] * c + py[i] * sn : py[i] * c - px[i] * sn;
      prof[pv[i]][Math.round(v) + off2] += pm[i];
    }
    let sum = 0;
    for(let k = 0; k < nb2; k++) sum += prof[0][k] * prof[0][k] + prof[1][k] * prof[1][k];
    return sum;
  };
  let bestDeg = line, bestV = -1;
  for(let d = line - 2.5; d <= line + 2.5 + 1e-9; d += 0.05){ const v = sharp(d); if(v > bestV){ bestV = v; bestDeg = d; } }
  line = bestDeg;
  return { angle: line, confidence: sm[best] / Math.max(mean, 1e-9) };
}

// Lateral chromatic aberration: find the scale factors (about the picture centre) that line the red and
// blue channels up with green. Returns { r, b } as relative scale offsets (e.g. 0.002 = 0.2 %).
export function detectCA(rgba, w, h){
  const n = w * h, ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for(let i = 0; i < n; i++){ ch[0][i] = rgba[i * 4]; ch[1][i] = rgba[i * 4 + 1]; ch[2][i] = rgba[i * 4 + 2]; }
  const grad = (src) => {
    const o = new Float32Array(n);
    for(let y = 1; y < h - 1; y++) for(let x = 1; x < w - 1; x++){
      const i = y * w + x; o[i] = Math.hypot(src[i + 1] - src[i - 1], src[i + w] - src[i - w]);
    }
    return o;
  };
  const gm = [grad(ch[0]), grad(ch[1]), grad(ch[2])];
  const cx = (w - 1) / 2, cy = (h - 1) / 2, rmax = Math.hypot(cx, cy);
  const samp = (a, x, y) => {
    if(x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) return 0;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = y0 * w + x0;
    return (a[i] * (1 - fx) + a[i + 1] * fx) * (1 - fy) + (a[i + w] * (1 - fx) + a[i + w + 1] * fx) * fy;
  };
  // strongest green edges away from the centre (CA grows with radius)
  const pts = [];
  for(let y = 2; y < h - 2; y++) for(let x = 2; x < w - 2; x++){
    const r = Math.hypot(x - cx, y - cy) / rmax;
    if(r > 0.35 && gm[1][y * w + x] > 30) pts.push(x, y);
  }
  if(pts.length < 400) return { r: 0, b: 0, confidence: 0 };
  const score = (c, s) => {
    let sxy = 0, sxx = 0, syy = 0;
    for(let k = 0; k < pts.length; k += 2){
      const x = pts[k], y = pts[k + 1];
      const a = gm[1][y * w + x], b = samp(gm[c], cx + (x - cx) * (1 + s), cy + (y - cy) * (1 + s));
      sxy += a * b; sxx += a * a; syy += b * b;
    }
    return sxy / Math.sqrt(sxx * syy + 1e-9);
  };
  const search = (c) => {
    let best = 0, bs = -1; const sc = [];
    const STEP = 0.0004, MAXS = 0.006;
    for(let s = -MAXS; s <= MAXS + 1e-9; s += STEP){ const v = score(c, s); sc.push(v); if(v > bs){ bs = v; best = sc.length - 1; } }
    let off = 0;
    if(best > 0 && best < sc.length - 1){ const a = sc[best - 1], b = sc[best], d = a - 2 * b + sc[best + 1]; if(d < 0) off = 0.5 * (a - sc[best + 1]) / d; }
    return { s: (best + off) * STEP - MAXS, gain: bs - score(c, 0) };
  };
  const r = search(0), b = search(2);
  return { r: r.s, b: b.s, confidence: Math.max(r.gain, b.gain) };
}

// Converging lines -> keystone. For vertical lines the tilt of each line grows with its distance from the
// centre column (tilt_uv = kv * x_uv); horizontals likewise with kh. Fits that slope with per-band
// line angles. Returns slider-unit-free slopes { kv, kh } (uv units, null when not trustworthy).
export function detectKeystone(rgba, w, h){
  const g = new Float32Array(w * h);
  for(let i = 0; i < w * h; i++) g[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  const fam = [[], []];                        // 0 = vertical-ish lines, 1 = horizontal-ish
  const RANGE = 25;
  for(let y = 1; y < h - 1; y++) for(let x = 1; x < w - 1; x++){
    const i = y * w + x;
    if(rgba[i * 4 + 3] < 250 || rgba[(i - 1) * 4 + 3] < 250 || rgba[(i + 1) * 4 + 3] < 250 || rgba[(i - w) * 4 + 3] < 250 || rgba[(i + w) * 4 + 3] < 250) continue;
    const gx = (g[i + 1 - w] + 2 * g[i + 1] + g[i + 1 + w]) - (g[i - 1 - w] + 2 * g[i - 1] + g[i - 1 + w]);
    const gy = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - w] + g[i - w + 1]);
    const mag = Math.hypot(gx, gy);
    if(mag < 40) continue;
    const mod = ((Math.atan2(gx, -gy) * 180 / Math.PI + 90) % 180 + 180) % 180 - 90;
    const vertical = Math.abs(mod) >= 45, ang = vertical ? (mod > 0 ? mod - 90 : mod + 90) : mod;
    if(Math.abs(ang) > RANGE) continue;
    fam[vertical ? 0 : 1].push(x, y, mag);
  }
  const NB = 10, out = { kv: null, kh: null, confV: 0, confH: 0 };
  for(let f = 0; f < 2; f++){
    const pts = fam[f], n = pts.length / 3, span = f === 0 ? w : h;
    const bands = Array.from({ length: NB }, () => []);
    for(let i = 0; i < n; i++){ const pos = f === 0 ? pts[i * 3] : pts[i * 3 + 1]; bands[Math.min(NB - 1, Math.floor(pos / span * NB))].push(i); }
    const samples = [];                         // { a, b, wt }
    for(const idx of bands){
      if(idx.length < 150) continue;
      let bestDeg = 0, bestV = -1, sum = 0, cnt = 0;
      const nbin = (w + h) * 2 + 8, prof = new Float64Array(nbin), off = w + h + 4;
      for(let d = -RANGE; d <= RANGE + 1e-9; d += 0.2){
        const t = d * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
        prof.fill(0);
        for(const i of idx){ const x = pts[i * 3], y = pts[i * 3 + 1]; prof[Math.round(f === 0 ? x * c + y * s : y * c - x * s) + off] += pts[i * 3 + 2]; }
        let sh = 0; for(let k = 0; k < nbin; k++) sh += prof[k] * prof[k];
        sum += sh; cnt++;
        if(sh > bestV){ bestV = sh; bestDeg = d; }
      }
      if(bestV < (sum / cnt) * 1.4) continue;   // no clear line direction in this band
      let pm = 0, pw = 0; for(const i of idx){ pm += (f === 0 ? pts[i * 3] : pts[i * 3 + 1]) * pts[i * 3 + 2]; pw += pts[i * 3 + 2]; }
      const a = pm / pw / span - 0.5, tn = Math.tan(bestDeg * Math.PI / 180);
      samples.push({ a, b: f === 0 ? -tn * h / w : tn * w / h, wt: idx.length });
    }
    if(samples.length < 4) continue;
    let sw = 0, sa = 0, sb = 0; samples.forEach(q => { sw += q.wt; sa += q.wt * q.a; sb += q.wt * q.b; });
    const ma = sa / sw, mb = sb / sw;
    let saa = 0, sab = 0, sbb = 0; samples.forEach(q => { saa += q.wt * (q.a - ma) ** 2; sab += q.wt * (q.a - ma) * (q.b - mb); sbb += q.wt * (q.b - mb) ** 2; });
    if(saa / sw < 0.01 || sbb <= 0) continue;   // lines not spread across the picture, or no tilt variation
    const k = sab / saa, r2 = (sab * sab) / (saa * sbb);
    if(r2 < 0.6) continue;
    if(f === 0){ out.kv = k; out.confV = r2; } else { out.kh = k; out.confH = r2; }
  }
  return out;
}

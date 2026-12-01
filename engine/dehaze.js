// Dark-channel-prior dehazing support. Computes, on a small copy of the picture, the atmospheric light
// and a refined transmission map (guided filter); the shader then undoes the haze per pixel.

const MAXSIDE = 400;

function minFilter(src, w, h, r){
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for(let y = 0; y < h; y++) for(let x = 0; x < w; x++){
    let m = 1e9; const a = Math.max(0, x - r), b = Math.min(w - 1, x + r);
    for(let k = a; k <= b; k++){ const v = src[y * w + k]; if(v < m) m = v; }
    tmp[y * w + x] = m;
  }
  for(let y = 0; y < h; y++) for(let x = 0; x < w; x++){
    let m = 1e9; const a = Math.max(0, y - r), b = Math.min(h - 1, y + r);
    for(let k = a; k <= b; k++){ const v = tmp[k * w + x]; if(v < m) m = v; }
    out[y * w + x] = m;
  }
  return out;
}

function boxMean(src, w, h, r){
  const out = new Float32Array(w * h), tmp = new Float32Array(w * h);
  for(let y = 0; y < h; y++){
    let s = 0, n = 0;
    for(let x = -r; x < w; x++){
      const add = x + r, sub = x - r - 1;
      if(add < w){ s += src[y * w + add]; n++; }
      if(sub >= 0){ s -= src[y * w + sub]; n--; }
      if(x >= 0) tmp[y * w + x] = s / n;
    }
  }
  for(let x = 0; x < w; x++){
    let s = 0, n = 0;
    for(let y = -r; y < h; y++){
      const add = y + r, sub = y - r - 1;
      if(add < h){ s += tmp[add * w + x]; n++; }
      if(sub >= 0){ s -= tmp[sub * w + x]; n--; }
      if(y >= 0) out[y * w + x] = s / n;
    }
  }
  return out;
}

function guidedFilter(I, p, w, h, r, eps){
  const mI = boxMean(I, w, h, r), mp = boxMean(p, w, h, r);
  const Ip = new Float32Array(w * h), II = new Float32Array(w * h);
  for(let i = 0; i < Ip.length; i++){ Ip[i] = I[i] * p[i]; II[i] = I[i] * I[i]; }
  const mIp = boxMean(Ip, w, h, r), mII = boxMean(II, w, h, r);
  const a = new Float32Array(w * h), b = new Float32Array(w * h);
  for(let i = 0; i < a.length; i++){
    const vI = mII[i] - mI[i] * mI[i], cov = mIp[i] - mI[i] * mp[i];
    a[i] = cov / (vI + eps); b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxMean(a, w, h, r), mb = boxMean(b, w, h, r), q = new Float32Array(w * h);
  for(let i = 0; i < q.length; i++) q[i] = ma[i] * I[i] + mb[i];
  return q;
}

// source: image/canvas. Returns { A:[r,g,b], w, h, data:Uint8Array(RGBA, R = transmission) }
export function computeDehaze(source, srcW, srcH){
  const s = Math.min(1, MAXSIDE / Math.max(srcW, srcH));
  const w = Math.max(8, Math.round(srcW * s)), h = Math.max(8, Math.round(srcH * s));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(source, 0, 0, w, h);
  const px = x.getImageData(0, 0, w, h).data, n = w * h;
  const long = Math.max(w, h), r = Math.max(2, Math.round(long * 0.015));

  const mn = new Float32Array(n), gray = new Float32Array(n);
  for(let i = 0; i < n; i++){
    const R = px[i * 4] / 255, G = px[i * 4 + 1] / 255, B = px[i * 4 + 2] / 255;
    mn[i] = Math.min(R, G, B); gray[i] = 0.299 * R + 0.587 * G + 0.114 * B;
  }
  const dark = minFilter(mn, w, h, r);
  // atmospheric light: brightest pixel among the haziest 0.2 %
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => dark[b] - dark[a]).slice(0, Math.max(1, Math.round(n * 0.002)));
  let best = idx[0], bv = -1;
  idx.forEach(i => { const v = px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]; if(v > bv){ bv = v; best = i; } });
  const A = [0, 1, 2].map(k => Math.min(1, Math.max(0.45, px[best * 4 + k] / 255)));

  const norm = new Float32Array(n);
  for(let i = 0; i < n; i++) norm[i] = Math.min(px[i * 4] / 255 / A[0], px[i * 4 + 1] / 255 / A[1], px[i * 4 + 2] / 255 / A[2]);
  const dn = minFilter(norm, w, h, r), t0 = new Float32Array(n);
  for(let i = 0; i < n; i++) t0[i] = 1 - 0.95 * Math.min(1, dn[i]);
  const t = guidedFilter(gray, t0, w, h, Math.max(4, Math.round(long * 0.04)), 1e-3);
  const data = new Uint8Array(n * 4);
  for(let i = 0; i < n; i++){
    const v = Math.round(Math.min(1, Math.max(0.1, t[i])) * 255);
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  return { A, w, h, data };
}

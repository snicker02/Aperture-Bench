// Maps between the on-screen view ("out" space: 0..1 across the canvas, y down)
// and source-image UV space, mirroring the shaders step for step:
//   crop -> straighten (aspect-correct) -> lens warp (zoom, keystone, distortion) -> flip H/V -> rotate 90.
// Local-adjustment geometry and brush masks live in source space so they stay
// attached to the picture when you crop, rotate, flip or correct it afterwards.

const DEG = Math.PI / 180;

// Forward 90-degree step used by the shader (k = 0..3).
function rot90(x, y, k){
  if(k === 1) return [y, -x];
  if(k === 2) return [-x, -y];
  if(k === 3) return [-y, x];
  return [x, y];
}

// T = { cropOffset, cropScale, flipH, flipV, rotate90, straighten, frameAspect,
//       warp: { k (distortion), zoom (factor), kh, kv (keystone) } }
function warpFwd(T, x, y){
  const W = T.warp; if(!W) return [x, y];
  let px = (x - 0.5) / W.zoom, py = (y - 0.5) / W.zoom;
  const w = Math.max(1 - W.kv * py - W.kh * px, 0.05);
  px /= w; py /= w;
  if(W.k){
    const a = T.frameAspect || 1;
    let qx = px * a, qy = py;
    const f = 1 - W.k * (qx * qx + qy * qy) / (0.25 * (a * a + 1));
    px = qx * f / a; py = qy * f;
  }
  return [px + 0.5, py + 0.5];
}

function warpInv(T, x, y){
  const W = T.warp; if(!W) return [x, y];
  let px = x - 0.5, py = y - 0.5;
  if(W.k){
    const a = T.frameAspect || 1, norm = 0.25 * (a * a + 1);
    const sx = px * a, sy = py;
    let qx = sx, qy = sy;
    for(let i = 0; i < 40; i++){
      const f = Math.max(1 - W.k * (qx * qx + qy * qy) / norm, 0.05);
      qx = sx / f; qy = sy / f;
    }
    px = qx / a; py = qy;
  }
  const d = Math.max(1 + W.kh * px + W.kv * py, 0.05);
  return [px / d * W.zoom + 0.5, py / d * W.zoom + 0.5];
}

export function outToSrc(T, u, v){
  let x = u * T.cropScale[0] + T.cropOffset[0];
  let y = v * T.cropScale[1] + T.cropOffset[1];
  const A = T.frameAspect || 1;
  let cx = (x - 0.5) * A, cy = y - 0.5;
  const a = T.straighten * DEG, cs = Math.cos(a), sn = Math.sin(a);
  [cx, cy] = [cx * cs - cy * sn, cx * sn + cy * cs];
  x = cx / A + 0.5; y = cy + 0.5;
  [x, y] = warpFwd(T, x, y);
  if(T.flipH) x = 1 - x;
  if(T.flipV) y = 1 - y;
  [cx, cy] = rot90(x - 0.5, y - 0.5, T.rotate90 | 0);
  return [cx + 0.5, cy + 0.5];
}

export function srcToOut(T, u, v){
  let [cx, cy] = rot90(u - 0.5, v - 0.5, (4 - (T.rotate90 | 0)) % 4);
  let x = cx + 0.5, y = cy + 0.5;
  if(T.flipV) y = 1 - y;
  if(T.flipH) x = 1 - x;
  [x, y] = warpInv(T, x, y);
  const A = T.frameAspect || 1;
  cx = (x - 0.5) * A; cy = y - 0.5;
  const a = -T.straighten * DEG, cs = Math.cos(a), sn = Math.sin(a);
  [cx, cy] = [cx * cs - cy * sn, cx * sn + cy * cs];
  x = cx / A + 0.5; y = cy + 0.5;
  return [(x - T.cropOffset[0]) / T.cropScale[0], (y - T.cropOffset[1]) / T.cropScale[1]];
}

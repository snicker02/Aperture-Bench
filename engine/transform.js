// Maps between the on-screen view ("out" space: 0..1 across the canvas, y down)
// and source-image UV space, mirroring the vertex shader step for step:
//   crop -> straighten -> flip H/V -> rotate 90.
// Local-adjustment geometry and brush masks live in source space so they stay
// attached to the picture when you crop, rotate or flip afterwards.

const DEG = Math.PI / 180;

// Forward 90-degree step used by the vertex shader (k = 0..3).
function rot90(x, y, k){
  if(k === 1) return [y, -x];
  if(k === 2) return [-x, -y];
  if(k === 3) return [-y, x];
  return [x, y];
}

// T = { cropOffset:[x,y], cropScale:[x,y], flipH, flipV, rotate90, straighten }
export function outToSrc(T, u, v){
  let x = u * T.cropScale[0] + T.cropOffset[0];
  let y = v * T.cropScale[1] + T.cropOffset[1];
  let cx = x - 0.5, cy = y - 0.5;
  const a = T.straighten * DEG, cs = Math.cos(a), sn = Math.sin(a);
  [cx, cy] = [cx * cs - cy * sn, cx * sn + cy * cs];
  x = cx + 0.5; y = cy + 0.5;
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
  cx = x - 0.5; cy = y - 0.5;
  const a = -T.straighten * DEG, cs = Math.cos(a), sn = Math.sin(a);
  [cx, cy] = [cx * cs - cy * sn, cx * sn + cy * cs];
  x = cx + 0.5; y = cy + 0.5;
  return [(x - T.cropOffset[0]) / T.cropScale[0], (y - T.cropOffset[1]) / T.cropScale[1]];
}

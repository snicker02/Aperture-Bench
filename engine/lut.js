// .cube 3D LUT parsing. The table is laid out for WebGL1 as N slices side by side (width N*N, height N):
// x = blue*N + red, y = green, so the shader can interpolate blue between two slices and let the
// hardware bilinear filter handle red and green.

export function parseCube(text){
  let size = 0, title = '', is1D = false;
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  const vals = [];
  for(const raw of text.split(/\r?\n/)){
    const line = raw.trim();
    if(!line || line[0] === '#') continue;
    const p = line.split(/\s+/), k = p[0].toUpperCase();
    if(k === 'TITLE'){ title = line.replace(/^TITLE\s*/i, '').replace(/^"|"$/g, ''); continue; }
    if(k === 'LUT_3D_SIZE'){ size = parseInt(p[1], 10); continue; }
    if(k === 'LUT_1D_SIZE'){ is1D = true; continue; }
    if(k === 'DOMAIN_MIN'){ dmin = [+p[1], +p[2], +p[3]]; continue; }
    if(k === 'DOMAIN_MAX'){ dmax = [+p[1], +p[2], +p[3]]; continue; }
    if(/^[A-Z_]+$/.test(k)) continue;                         // other keywords
    if(p.length >= 3){
      const r = +p[0], g = +p[1], b = +p[2];
      if(!isFinite(r) || !isFinite(g) || !isFinite(b)) throw new Error('Unreadable number in the LUT file.');
      vals.push(r, g, b);
    }
  }
  if(is1D && !size) throw new Error('This is a 1D LUT. Only 3D .cube LUTs are supported.');
  if(!(size >= 2 && size <= 128)) throw new Error('No valid LUT_3D_SIZE found in this .cube file.');
  if(vals.length !== size * size * size * 3) throw new Error('The LUT has ' + (vals.length / 3) + ' entries but ' + size + '^3 = ' + size ** 3 + ' were expected.');
  for(let i = 0; i < 3; i++) if(!(dmax[i] > dmin[i])) throw new Error('Invalid DOMAIN_MIN / DOMAIN_MAX.');
  const W = size * size, H = size, data = new Uint8Array(W * H * 4);
  for(let b = 0; b < size; b++) for(let g = 0; g < size; g++) for(let r = 0; r < size; r++){
    const src = (r + size * g + size * size * b) * 3, dst = (g * W + b * size + r) * 4;
    for(let c = 0; c < 3; c++) data[dst + c] = Math.round(Math.min(1, Math.max(0, vals[src + c])) * 255);
    data[dst + 3] = 255;
  }
  return { size, title, dmin, dmax, width: W, height: H, data };
}

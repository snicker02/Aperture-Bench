import { resizeCanvas } from './engine/resize.js';
import { buildVertexShader, buildFragmentShader } from './engine/shaders.js';
import { LocalLayers } from './engine/local.js';
import { Healer } from './engine/heal.js';
import { initLocalUI } from './ui/local-ui.js';
import { computeDehaze } from './engine/dehaze.js';
import { detectHorizon, detectCA, detectKeystone } from './engine/lens.js';
import { parseCube } from './engine/lut.js';
import { LayerStack } from './engine/layers.js';
import { initLayersUI } from './ui/layers-ui.js';

(function(){
  const canvas = document.getElementById('view');
  const gl = canvas.getContext('webgl', {preserveDrawingBuffer:true}) || canvas.getContext('experimental-webgl', {preserveDrawingBuffer:true});
  const dropzone = document.getElementById('dropzone');
  const canvasInner = document.getElementById('canvasInner');
  const fileInput = document.getElementById('fileInput');
  const pickBtn = document.getElementById('pickBtn');
  const newFile = document.getElementById('newFile');
  const fname = document.getElementById('fname');
  const dims = document.getElementById('dims');
  const canvasWrap = document.getElementById('canvasWrap');
  const labelBefore = document.getElementById('labelBefore');
  const labelAfter = document.getElementById('labelAfter');

  if(!gl){
    dropzone.innerHTML = '<b>WebGL is not available</b>This tool needs WebGL support in your browser.';
    return;
  }

  // ============================================================
  // Shaders
  // ============================================================
  const local = new LocalLayers(gl);
  const healer = new Healer(gl);
  const vsSource = buildVertexShader();
  const fsSource = buildFragmentShader(local.maxLayers);

  function compile(type, src){
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if(!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(sh));
    return sh;
  }

  // ---- GL objects: built here, and rebuilt by the context-restore handler below ----
  const uniformNames = ['uImage','uCurveLUT','uTexel','uChromab','uDenoise','uBlur','uSharpen','uClarity',
    'uBlackPoint','uWhitePoint','uExposure','uBrightness','uContrast','uGamma','uHighlights','uShadows',
    'uShadowColor','uShadowStrength','uMidColor','uMidStrength','uHighlightColor','uHighlightStrength',
    'uSelHue0','uSelSat0','uSelLum0','uSelHue1','uSelSat1','uSelLum1','uSelHue2','uSelSat2','uSelLum2',
    'uSelHue3','uSelSat3','uSelLum3','uSelHue4','uSelSat4','uSelLum4','uSelHue5','uSelSat5','uSelLum5',
    'uSelHue6','uSelSat6','uSelLum6','uSelHue7','uSelSat7','uSelLum7',
    'uSaturation','uVibrance','uHue','uTemperature','uTint','uBwAmount','uMixR','uMixG','uMixB',
    'uDuoAmount','uDuoShadow','uDuoMid','uDuoHighlight','uVignette','uGrain','uSeed','uSplitX','uCompareOn',
    'uCropOffset','uCropScale','uFlipH','uFlipV','uRotate90','uStraighten', 'uDehaze','uAtmos','uTrans','uFrameAspect','uWarp','uCA','uDefringe','uToon','uToonSat','uLut','uLutSize','uLutAmt','uLutMin','uLutMax', ...LocalLayers.uniformNames];
  const U = {};
  let program, buf, aPos, transTexInit;
  let transTex = null, transReady = false, atmos = [1,1,1];   // dehaze transmission map
  // 3D LUT (TEXTURE5): a 1x1 placeholder until a .cube file is loaded
  let lutTex = null, lutInfo = null;
  function initGL(){
    program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vsSource));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsSource));
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program, gl.LINK_STATUS)) return gl.getProgramInfoLog(program) || 'unknown link error';
    gl.useProgram(program);

    const quad = new Float32Array([-1,-1, 1,-1, -1,1, 1,1]);
    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    uniformNames.forEach(n => U[n] = gl.getUniformLocation(program, n));
    transTexInit = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, transTexInit);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255,255,255,255]));
    [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],[gl.TEXTURE_MIN_FILTER, gl.LINEAR],[gl.TEXTURE_MAG_FILTER, gl.LINEAR]]
      .forEach(([k,v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
    gl.activeTexture(gl.TEXTURE0);
    transTex = transTexInit; transReady = false;

    lutTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255,255,255,255]));
    [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],[gl.TEXTURE_MIN_FILTER, gl.LINEAR],[gl.TEXTURE_MAG_FILTER, gl.LINEAR]]
      .forEach(([k,v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
    gl.activeTexture(gl.TEXTURE0);
    return null;
  }
  const linkErr = initGL();
  if(linkErr !== null){
    console.error(linkErr);
    dropzone.innerHTML = '<b>Your browser/GPU could not run this tool\'s graphics code</b>' +
      'This can happen on some older mobile GPUs or browsers with strict WebGL drivers. ' +
      'Try a different browser or device. Details: <span style="font-family:ui-monospace,monospace;font-size:.65rem;opacity:.7;">' +
      linkErr.replace(/</g,'&lt;') + '</span>';
    return;
  }
  function uploadLut(lut){
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, lut.width, lut.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.data);
    gl.activeTexture(gl.TEXTURE0);
  }

  // GPU context loss (phones reclaim it when the tab is backgrounded): stop drawing, then rebuild the
  // program and every texture from what is kept on the CPU (photo + healed spots, local masks, curves, LUT).
  let glLost = false;
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); glLost = true; });
  canvas.addEventListener('webglcontextrestored', () => {
    if(initGL() !== null) return;
    if(lutInfo) uploadLut(lutInfo);
    curveTex = null; buildCurveLUT();
    local.tex = [null, null]; local._syncTextures();
    if(texSource){
      texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      healer.rebuild(texSource, imgW, imgH, texture, null);
    }
    glLost = false;
    render();
  });

  function ensureTrans(){
    if(transReady || !texSource) return;
    const r = computeDehaze(texSource, imgW, imgH);
    atmos = r.A;
    if(transTex === transTexInit) transTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, transTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, r.w, r.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, r.data);
    [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],[gl.TEXTURE_MIN_FILTER, gl.LINEAR],[gl.TEXTURE_MAG_FILTER, gl.LINEAR]]
      .forEach(([k,v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
    gl.activeTexture(gl.TEXTURE0);
    transReady = true;
  }

  // ============================================================
  // State
  // ============================================================
  const sliderIds = ['exposure','brightness','contrast','gamma','highlights','shadows','blackpoint','whitepoint',
    'saturation','vibrance','hue','temperature','tint','dehaze',
    'shadowStrength','midStrength','highlightStrength',
    'bwAmount','mixR','mixG','mixB','duoAmount',
    'sharpen','clarity','blur','denoise','grain','chromab','vignette','straighten',
    'distortion','keystoneV','keystoneH','lensZoom','caR','caB','defringe','lutAmt','toon','toonBands','toonEdge','toonSat','toonSmooth'];
  const SLIDER_DEF = {gamma:100, whitepoint:255, toonBands:5, toonEdge:40, toonSat:40, toonSmooth:30};
  const colorIds = ['shadowColor','midColor','highlightColor','duoShadow','duoMid','duoHighlight'];
  const selBands = [
    {key:'r', name:'Reds'}, {key:'o', name:'Oranges'}, {key:'y', name:'Yellows'}, {key:'g', name:'Greens'},
    {key:'c', name:'Cyans'}, {key:'b', name:'Blues'}, {key:'p', name:'Purples'}, {key:'m', name:'Magentas'}
  ];

  // inject selective color rows
  const selBody = document.getElementById('selectiveBody');
  selBands.forEach((b,i) => {
    const row = document.createElement('div');
    row.className = 'selband';
    row.innerHTML = `<span class="swname">${b.name}</span>
      <input type="range" id="selH${i}" min="-30" max="30" value="0" data-label="Hue">
      <input type="range" id="selS${i}" min="-100" max="100" value="0" data-label="Sat">
      <input type="range" id="selL${i}" min="-100" max="100" value="0" data-label="Lum">`;
    selBody.appendChild(row);
  });

  let texture = null;
  let texSource = null;   // what was uploaded to the GL texture (image or downscaled canvas); heal rebuilds from it
  let ui = null;          // local-adjustment panel (created at the end)
  let imgW = 0, imgH = 0;
  let compareOn = false, splitX = 0.5;
  let flipH = false, flipV = false, rotate90 = 0, straighten = 0;
  let cropOffset = [0,0], cropScale = [1,1];
  let outW = 0, outH = 0;

  function hexToRgb01(hex){
    const r = parseInt(hex.substr(1,2),16)/255;
    const g = parseInt(hex.substr(3,2),16)/255;
    const b = parseInt(hex.substr(5,2),16)/255;
    return [r,g,b];
  }

  // display-frame aspect (the picture after 90-degree turns); straighten and the lens warp work in it
  function frameAspect(){ return (rotate90 & 1) ? imgH/imgW : imgW/imgH; }
  function warpParams(){
    return { k: getVal('distortion')/100*0.4, zoom: 1 + getVal('lensZoom')/100,
             kh: getVal('keystoneH')/100*0.5, kv: getVal('keystoneV')/100*0.5 };
  }

  function getVal(id){ return parseFloat(document.getElementById(id).value); }

  // ---------------- curve LUT ----------------
  let curves = { r: [[0,0],[255,255]], g: [[0,0],[255,255]], b: [[0,0],[255,255]] };
  let curveTex = null;

  function monotonicSpline(points, x){
    const pts = points.slice().sort((a,b)=>a[0]-b[0]);
    if(x <= pts[0][0]) return pts[0][1];
    if(x >= pts[pts.length-1][0]) return pts[pts.length-1][1];
    let i = 0;
    while(i < pts.length-2 && x > pts[i+1][0]) i++;
    const [x0,y0] = pts[i], [x1,y1] = pts[i+1];
    const t = (x - x0) / (x1 - x0 || 1);
    // simple smoothstep-based interpolation (monotonic, no overshoot)
    const s = t*t*(3-2*t);
    return y0 + (y1-y0)*s;
  }

  function buildCurveLUT(){
    const data = new Uint8Array(256*4);
    for(let x=0; x<256; x++){
      const r = Math.max(0, Math.min(255, Math.round(monotonicSpline(curves.r, x))));
      const g = Math.max(0, Math.min(255, Math.round(monotonicSpline(curves.g, x))));
      const b = Math.max(0, Math.min(255, Math.round(monotonicSpline(curves.b, x))));
      data[x*4+0]=r; data[x*4+1]=g; data[x*4+2]=b; data[x*4+3]=255;
    }
    if(!curveTex) curveTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, curveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  buildCurveLUT();

  // curve editor UI
  const curveCanvas = document.getElementById('curveCanvas');
  const cctx = curveCanvas.getContext('2d');
  let activeChannel = 'r';
  let dragPoint = null;

  function drawCurveEditor(){
    const w = curveCanvas.width, h = curveCanvas.height;
    cctx.clearRect(0,0,w,h);
    cctx.fillStyle = '#1c1c1f';
    cctx.fillRect(0,0,w,h);
    cctx.strokeStyle = '#2a2a2e';
    cctx.lineWidth = 1;
    for(let i=1;i<4;i++){
      cctx.beginPath(); cctx.moveTo(i*w/4,0); cctx.lineTo(i*w/4,h); cctx.stroke();
      cctx.beginPath(); cctx.moveTo(0,i*h/4); cctx.lineTo(w,i*h/4); cctx.stroke();
    }
    cctx.beginPath(); cctx.moveTo(0,h); cctx.lineTo(w,0); cctx.strokeStyle='#3a3a3e'; cctx.stroke();

    ['r','g','b'].forEach(ch => {
      if(ch !== activeChannel){
        cctx.beginPath();
        for(let x=0;x<=255;x++){
          const y = monotonicSpline(curves[ch], x);
          const px = x/255*w, py = h - y/255*h;
          if(x===0) cctx.moveTo(px,py); else cctx.lineTo(px,py);
        }
        cctx.strokeStyle = ch==='r'?'rgba(255,92,92,.35)':ch==='g'?'rgba(92,255,138,.35)':'rgba(92,159,255,.35)';
        cctx.lineWidth = 1.5;
        cctx.stroke();
      }
    });

    const activeColor = activeChannel==='r'?'#ff5c5c':activeChannel==='g'?'#5cff8a':'#5c9fff';
    cctx.beginPath();
    for(let x=0;x<=255;x++){
      const y = monotonicSpline(curves[activeChannel], x);
      const px = x/255*w, py = h - y/255*h;
      if(x===0) cctx.moveTo(px,py); else cctx.lineTo(px,py);
    }
    cctx.strokeStyle = activeColor;
    cctx.lineWidth = 2;
    cctx.stroke();

    curves[activeChannel].forEach(p => {
      const px = p[0]/255*w, py = h - p[1]/255*h;
      cctx.beginPath();
      cctx.arc(px,py,4,0,Math.PI*2);
      cctx.fillStyle = activeColor;
      cctx.fill();
    });
  }
  drawCurveEditor();

  function curveCanvasToPoint(e){
    const rect = curveCanvas.getBoundingClientRect();
    const cx = (e.clientX ?? (e.touches && e.touches[0].clientX)) - rect.left;
    const cy = (e.clientY ?? (e.touches && e.touches[0].clientY)) - rect.top;
    const x = Math.max(0, Math.min(255, (cx/rect.width)*255));
    const y = Math.max(0, Math.min(255, 255 - (cy/rect.height)*255));
    return [x,y];
  }
  function findNearPoint(px, py, tolPx){
    const rect = curveCanvas.getBoundingClientRect();
    const pts = curves[activeChannel];
    for(let i=0;i<pts.length;i++){
      const sx = pts[i][0]/255*rect.width, sy = rect.height - pts[i][1]/255*rect.height;
      const dx = sx - px, dy = sy - py;
      if(Math.sqrt(dx*dx+dy*dy) < tolPx) return i;
    }
    return -1;
  }

  // pointer events so mouse, pen and touch all work; touch gets a bigger hit radius and its own double-tap
  let lastCurveTap = 0, lastCurveTapXY = [0,0], curveTapRemovedAt = 0;
  function removeCurvePointNear(px, py, tol){
    const idx = findNearPoint(px, py, tol);
    const pts = curves[activeChannel];
    if(idx > 0 && idx < pts.length-1){
      pts.splice(idx,1);
      onCurveChange();
      pushHistory();
    }
  }
  curveCanvas.addEventListener('pointerdown', (e) => {
    if(e.button > 0) return;
    const rect = curveCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const tol = e.pointerType === 'mouse' ? 10 : 20;
    if(e.pointerType !== 'mouse'){
      const now = performance.now();
      const near = Math.hypot(px - lastCurveTapXY[0], py - lastCurveTapXY[1]) < 24;
      if(now - lastCurveTap < 350 && near){
        lastCurveTap = 0; curveTapRemovedAt = now; dragPoint = null;
        removeCurvePointNear(px, py, tol);
        return;
      }
      lastCurveTap = now; lastCurveTapXY = [px, py];
    }
    try{ curveCanvas.setPointerCapture(e.pointerId); }catch(err){}
    const idx = findNearPoint(px, py, tol);
    if(idx >= 0){ dragPoint = idx; }
    else {
      const [x,y] = curveCanvasToPoint(e);
      curves[activeChannel].push([x,y]);
      curves[activeChannel].sort((a,b)=>a[0]-b[0]);
      dragPoint = curves[activeChannel].findIndex(p => p[0]===x && p[1]===y);
    }
    onCurveChange();
  });
  curveCanvas.addEventListener('pointermove', (e) => {
    if(dragPoint === null) return;
    const [x,y] = curveCanvasToPoint(e);
    const pts = curves[activeChannel];
    const isEndpoint = dragPoint === 0 || dragPoint === pts.length-1;
    if(isEndpoint){
      pts[dragPoint][0] = dragPoint===0 ? 0 : 255;
      pts[dragPoint][1] = y;
    } else {
      pts[dragPoint][0] = x; pts[dragPoint][1] = y;
      pts.sort((a,b)=>a[0]-b[0]);
      dragPoint = pts.findIndex(p => p[0]===x && p[1]===y);
    }
    onCurveChange();
  });
  const endCurveDrag = () => { if(dragPoint!==null){ dragPoint=null; pushHistory(); } };
  window.addEventListener('pointerup', endCurveDrag);
  window.addEventListener('pointercancel', endCurveDrag);
  curveCanvas.addEventListener('dblclick', (e) => {
    if(performance.now() - curveTapRemovedAt < 600) return;   // already handled as a double-tap
    const rect = curveCanvas.getBoundingClientRect();
    removeCurvePointNear(e.clientX - rect.left, e.clientY - rect.top, 10);
  });
  document.querySelectorAll('.curve-wrap button').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.curve-wrap button').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      activeChannel = btn.dataset.ch;
      drawCurveEditor();
    });
  });
  document.getElementById('curveReset').addEventListener('click', () => {
    curves = { r: [[0,0],[255,255]], g: [[0,0],[255,255]], b: [[0,0],[255,255]] };
    onCurveChange();
    pushHistory();
  });
  function onCurveChange(){
    drawCurveEditor();
    buildCurveLUT();
    render();
    scheduleHistogram();
  }

  // ---------------- crop ----------------
  const cropOverlay = document.getElementById('cropOverlay');
  let cropping = false;
  let cropRect = {x:0.1,y:0.1,w:0.8,h:0.8}; // fraction of displayed canvas

  function positionCropOverlay(){
    const rect = canvas.getBoundingClientRect();
    const parentRect = canvasInner.getBoundingClientRect();
    cropOverlay.style.left = (rect.left - parentRect.left + cropRect.x*rect.width) + 'px';
    cropOverlay.style.top = (rect.top - parentRect.top + cropRect.y*rect.height) + 'px';
    cropOverlay.style.width = (cropRect.w*rect.width) + 'px';
    cropOverlay.style.height = (cropRect.h*rect.height) + 'px';
  }

  document.getElementById('cropStart').addEventListener('click', () => {
    if(!texture) return;
    cropping = true;
    cropRect = {x:0.1,y:0.1,w:0.8,h:0.8};
    cropOverlay.style.display = 'block';
    positionCropOverlay();
  });

  let cropDrag = null;
  cropOverlay.addEventListener('pointerdown', (e) => {
    if(e.button > 0) return;
    const handle = e.target.dataset.h;
    cropDrag = { handle: handle || 'move', startX:e.clientX, startY:e.clientY, orig: {...cropRect} };
    try{ cropOverlay.setPointerCapture(e.pointerId); }catch(err){}
    e.preventDefault();
    e.stopPropagation();
  });
  window.addEventListener('pointermove', (e) => {
    if(!cropDrag) return;
    const rect = canvas.getBoundingClientRect();
    const dx = (e.clientX - cropDrag.startX)/rect.width;
    const dy = (e.clientY - cropDrag.startY)/rect.height;
    const o = cropDrag.orig;
    if(cropDrag.handle === 'move'){
      cropRect.x = Math.max(0, Math.min(1-o.w, o.x+dx));
      cropRect.y = Math.max(0, Math.min(1-o.h, o.y+dy));
    } else {
      let {x,y,w,h} = o;
      if(cropDrag.handle.includes('l')){ x = Math.max(0, Math.min(o.x+o.w-0.05, o.x+dx)); w = o.x+o.w-x; }
      if(cropDrag.handle.includes('r')){ w = Math.max(0.05, Math.min(1-o.x, o.w+dx)); }
      if(cropDrag.handle.includes('t')){ y = Math.max(0, Math.min(o.y+o.h-0.05, o.y+dy)); h = o.y+o.h-y; }
      if(cropDrag.handle.includes('b')){ h = Math.max(0.05, Math.min(1-o.y, o.h+dy)); }
      cropRect = {x,y,w,h};
    }
    positionCropOverlay();
  });
  window.addEventListener('pointerup', () => { cropDrag = null; });
  window.addEventListener('pointercancel', () => { cropDrag = null; });

  document.getElementById('cropApply').addEventListener('click', () => {
    if(!cropping || !texture) return;
    cropOffset = [cropOffset[0] + cropRect.x*cropScale[0], cropOffset[1] + cropRect.y*cropScale[1]];
    cropScale = [cropScale[0]*cropRect.w, cropScale[1]*cropRect.h];
    outW = Math.max(1, Math.round(imgW*cropScale[0]));
    outH = Math.max(1, Math.round(imgH*cropScale[1]));
    canvas.width = outW; canvas.height = outH;
    gl.viewport(0,0,outW,outH);
    cropping = false;
    cropOverlay.style.display = 'none';
    dims.textContent = outW + ' × ' + outH + 'px';
    render();
    scheduleHistogram();
    pushHistory();
  });

  document.getElementById('cropReset').addEventListener('click', () => {
    cropOffset=[0,0]; cropScale=[1,1]; flipH=false; flipV=false; rotate90=0; straighten=0;
    document.getElementById('straighten').value = 0;
    document.getElementById('straightenV').textContent = '0°';
    if(texture){
      outW = imgW; outH = imgH;
      canvas.width = outW; canvas.height = outH;
      gl.viewport(0,0,outW,outH);
      dims.textContent = outW + ' × ' + outH + 'px';
    }
    cropping = false;
    cropOverlay.style.display = 'none';
    render();
    scheduleHistogram();
    pushHistory();
  });

  document.getElementById('flipH').addEventListener('click', () => { flipH=!flipH; render(); pushHistory(); });
  document.getElementById('flipV').addEventListener('click', () => { flipV=!flipV; render(); pushHistory(); });
  document.getElementById('rotL').addEventListener('click', () => { rotate90=(rotate90+3)%4; swapDimsIfNeeded(); render(); pushHistory(); });
  document.getElementById('rotR').addEventListener('click', () => { rotate90=(rotate90+1)%4; swapDimsIfNeeded(); render(); pushHistory(); });
  function swapDimsIfNeeded(){
    // visual canvas stays same pixel buffer orientation (square-agnostic render); no resize needed
    // since rotation is handled purely via UV mapping within the existing output box.
  }

  document.getElementById('straighten').addEventListener('input', (e) => {
    straighten = parseFloat(e.target.value);
    document.getElementById('straightenV').textContent = straighten + '°';
    render();
    scheduleHistogram();
  });

  // ---------------- load image ----------------
  function loadImageToTexture(img){
    let srcW = img.naturalWidth || img.width, srcH = img.naturalHeight || img.height;
    let source = img;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
    if(srcW > maxTex || srcH > maxTex){
      const scale = maxTex / Math.max(srcW, srcH);
      const scaledW = Math.max(1, Math.round(srcW * scale));
      const scaledH = Math.max(1, Math.round(srcH * scale));
      const off = document.createElement('canvas');
      off.width = scaledW; off.height = scaledH;
      off.getContext('2d').drawImage(img, 0, 0, scaledW, scaledH);
      source = off;
      srcW = scaledW; srcH = scaledH;
    }
    imgW = srcW; imgH = srcH;
    outW = imgW; outH = imgH;
    cropOffset=[0,0]; cropScale=[1,1]; flipH=false; flipV=false; rotate90=0; straighten=0;
    document.getElementById('straighten').value = 0;
    document.getElementById('straightenV').textContent = '0°';
    canvas.width = outW; canvas.height = outH;
    gl.viewport(0,0,outW,outH);
    if(texture) gl.deleteTexture(texture);
    texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const glErr = gl.getError();
    if(glErr !== gl.NO_ERROR){
      throw new Error('WebGL texture upload failed (error code ' + glErr + ')');
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    texSource = source;
    transReady = false;
    local.initForImage(imgW, imgH);
    healer.reset();
    dims.textContent = imgW + ' × ' + imgH + 'px';
    render();
    scheduleHistogram();
    historyStack = []; historyIdx = -1;
    pushHistory();
    if(ui) ui.refresh();
    if(!batchBusy){ layers.clear(); layers.setBase(source); if(layersUI) layersUI.refresh(); }
  }

  // ---------------- layers: the bench picture + pictures on top, composited into the source texture ----------------
  const layers = new LayerStack();
  let layersUI = null, batchBusy = false, layerRaf = 0;
  function doLayers(commit){
    if(!texture || !layers.base) return;
    const comp = layers.hasVisible() ? layers.composite(!commit) : layers.base;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, comp);
    texSource = comp;
    render();
    if(commit){
      transReady = false;
      if(healer.list.length) healer.rebuild(texSource, imgW, imgH, texture, healer.snapshot());
      render(); scheduleHistogram();
    }
  }
  function layersChanged(commit){
    if(commit){ if(layerRaf){ cancelAnimationFrame(layerRaf); layerRaf = 0; } doLayers(true); return; }
    if(!layerRaf) layerRaf = requestAnimationFrame(() => { layerRaf = 0; doLayers(false); });
  }

  // ---------------- render ----------------
  function render(output){
    if(!gl || !texture || glLost) return;
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(U.uImage, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, curveTex);
    gl.uniform1i(U.uCurveLUT, 1);

    gl.uniform2f(U.uTexel, 1/imgW, 1/imgH);
    gl.uniform1f(U.uChromab, getVal('chromab')/100);
    gl.uniform1f(U.uDenoise, getVal('denoise')/100);
    gl.uniform1f(U.uBlur, getVal('blur')/100);
    gl.uniform1f(U.uSharpen, getVal('sharpen')/100);
    gl.uniform1f(U.uClarity, getVal('clarity')/100);
    gl.uniform1f(U.uBlackPoint, getVal('blackpoint'));
    gl.uniform1f(U.uWhitePoint, getVal('whitepoint'));
    gl.uniform1f(U.uExposure, getVal('exposure')/100 * 1.5);
    gl.uniform1f(U.uBrightness, getVal('brightness')/100 * 0.5);
    gl.uniform1f(U.uContrast, getVal('contrast')/100);
    gl.uniform1f(U.uGamma, getVal('gamma')/100);
    gl.uniform1f(U.uHighlights, getVal('highlights')/100);
    gl.uniform1f(U.uShadows, getVal('shadows')/100);

    const sc = hexToRgb01(document.getElementById('shadowColor').value);
    const mc = hexToRgb01(document.getElementById('midColor').value);
    const hc = hexToRgb01(document.getElementById('highlightColor').value);
    gl.uniform3f(U.uShadowColor, sc[0],sc[1],sc[2]);
    gl.uniform1f(U.uShadowStrength, getVal('shadowStrength')/100);
    gl.uniform3f(U.uMidColor, mc[0],mc[1],mc[2]);
    gl.uniform1f(U.uMidStrength, getVal('midStrength')/100);
    gl.uniform3f(U.uHighlightColor, hc[0],hc[1],hc[2]);
    gl.uniform1f(U.uHighlightStrength, getVal('highlightStrength')/100);

    for(let i=0;i<8;i++){
      gl.uniform1f(U['uSelHue'+i], getVal('selH'+i));
      gl.uniform1f(U['uSelSat'+i], getVal('selS'+i));
      gl.uniform1f(U['uSelLum'+i], getVal('selL'+i));
    }

    gl.uniform1f(U.uSaturation, getVal('saturation')/100);
    gl.uniform1f(U.uVibrance, getVal('vibrance')/100);
    gl.uniform1f(U.uHue, getVal('hue'));
    gl.uniform1f(U.uTemperature, getVal('temperature')/100);
    gl.uniform1f(U.uTint, getVal('tint')/100);

    gl.uniform1f(U.uBwAmount, getVal('bwAmount')/100);
    gl.uniform1f(U.uMixR, getVal('mixR'));
    gl.uniform1f(U.uMixG, getVal('mixG'));
    gl.uniform1f(U.uMixB, getVal('mixB'));

    const ds = hexToRgb01(document.getElementById('duoShadow').value);
    const dm = hexToRgb01(document.getElementById('duoMid').value);
    const dh = hexToRgb01(document.getElementById('duoHighlight').value);
    gl.uniform1f(U.uDuoAmount, getVal('duoAmount')/100);
    gl.uniform3f(U.uDuoShadow, ds[0],ds[1],ds[2]);
    gl.uniform3f(U.uDuoMid, dm[0],dm[1],dm[2]);
    gl.uniform3f(U.uDuoHighlight, dh[0],dh[1],dh[2]);

    gl.uniform1f(U.uVignette, getVal('vignette')/100);
    gl.uniform1f(U.uGrain, getVal('grain')/100);
    gl.uniform1f(U.uSeed, grainSeed);

    gl.uniform1f(U.uSplitX, splitX);
    gl.uniform1f(U.uCompareOn, compareOn ? 1.0 : 0.0);

    gl.uniform2f(U.uCropOffset, cropOffset[0], cropOffset[1]);
    gl.uniform2f(U.uCropScale, cropScale[0], cropScale[1]);
    gl.uniform1f(U.uFlipH, flipH?1.0:0.0);
    gl.uniform1f(U.uFlipV, flipV?1.0:0.0);
    gl.uniform1f(U.uRotate90, rotate90);
    gl.uniform1f(U.uStraighten, straighten);
    const wp = warpParams();
    gl.uniform1f(U.uFrameAspect, frameAspect());
    gl.uniform4f(U.uWarp, wp.k, wp.zoom, wp.kh, wp.kv);
    gl.uniform2f(U.uCA, getVal('caR')/100*0.006, getVal('caB')/100*0.006);
    gl.uniform1f(U.uDefringe, getVal('defringe')/100);
    gl.uniform4f(U.uToon, getVal('toon')/100, getVal('toonBands'), getVal('toonEdge')/100*12, getVal('toonSmooth')/100*6);
    gl.uniform1f(U.uToonSat, getVal('toonSat')/100);

    const dehazeAmt = getVal('dehaze')/100;
    if(dehazeAmt !== 0) ensureTrans();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, transTex);
    gl.uniform1i(U.uTrans, 4);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(U.uDehaze, dehazeAmt);
    gl.uniform3f(U.uAtmos, atmos[0], atmos[1], atmos[2]);

    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.uniform1i(U.uLut, 5);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(U.uLutSize, lutInfo ? lutInfo.size : 2);
    gl.uniform1f(U.uLutAmt, lutInfo ? getVal('lutAmt')/100 : 0);
    gl.uniform3f(U.uLutMin, lutInfo ? lutInfo.dmin[0] : 0, lutInfo ? lutInfo.dmin[1] : 0, lutInfo ? lutInfo.dmin[2] : 0);
    gl.uniform3f(U.uLutMax, lutInfo ? lutInfo.dmax[0] : 1, lutInfo ? lutInfo.dmax[1] : 1, lutInfo ? lutInfo.dmax[2] : 1);

    local.bind(gl, U, imgW/imgH, !!output);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if(ui && !output) ui.redraw();
  }

  let grainSeed = Math.random()*1000;
  document.getElementById('regrain').addEventListener('click', () => { grainSeed = Math.random()*1000; render(); });

  // ---------------- slider wiring ----------------
  function fmt(id, v){
    if(id === 'gamma') return (v/100).toFixed(2);
    if(id === 'straighten') return v + '°';
    return v;
  }
  const allInputIds = sliderIds.concat(['quality']);
  for(let i=0;i<8;i++){ allInputIds.push('selH'+i,'selS'+i,'selL'+i); }

  allInputIds.forEach(id => {
    const el = document.getElementById(id);
    if(!el) return;
    const valEl = document.getElementById(id+'V');
    el.addEventListener('input', () => {
      if(valEl) valEl.textContent = fmt(id, el.value);
      render();
      scheduleHistogram();
    });
    el.addEventListener('change', () => pushHistory());
  });
  colorIds.forEach(id => {
    document.getElementById(id).addEventListener('input', () => { render(); scheduleHistogram(); });
    document.getElementById(id).addEventListener('change', () => pushHistory());
  });

  document.getElementById('resetAll').addEventListener('click', () => {
    sliderIds.forEach(id => {
      const el = document.getElementById(id);
      el.value = SLIDER_DEF[id] !== undefined ? SLIDER_DEF[id] : 0;
      const valEl = document.getElementById(id+'V');
      if(valEl) valEl.textContent = fmt(id, el.value);
    });
    for(let i=0;i<8;i++){
      ['selH','selS','selL'].forEach(p => {
        const el = document.getElementById(p+i);
        if(el) el.value = 0;
      });
    }
    document.getElementById('mixR').value = 30; document.getElementById('mixRV').textContent='30';
    document.getElementById('mixG').value = 59; document.getElementById('mixGV').textContent='59';
    document.getElementById('mixB').value = 11; document.getElementById('mixBV').textContent='11';
    curves = { r: [[0,0],[255,255]], g: [[0,0],[255,255]], b: [[0,0],[255,255]] };
    buildCurveLUT(); drawCurveEditor();
    render();
    scheduleHistogram();
    pushHistory();
  });

  // ---------------- presets (looks) ----------------
  const presets = {
    none: {},
    punch: {contrast:28, saturation:22, sharpen:20, exposure:4, shadows:-8},
    fade: {contrast:-22, saturation:-18, shadows:22, highlights:-14, temperature:8},
    bw: {saturation:-100, contrast:24, sharpen:15},
    warm: {temperature:30, tint:-4, contrast:6},
    cool: {temperature:-28, tint:6, contrast:6},
    tealorange: {shadowStrength:35, highlightStrength:30, contrast:14, saturation:8,
      _shadowColor:'#2a6b6b', _highlightColor:'#ff8a3c'},
    bleach: {saturation:-45, contrast:32, highlights:-10, blackpoint:15},
    crossproc: {contrast:18, saturation:14, temperature:-8, tint:10, duoAmount:20,
      _duoShadow:'#1a3350', _duoHighlight:'#f0d060'},
    noir: {saturation:-100, contrast:40, vignette:35, grain:18, blackpoint:10}
  };
  document.getElementById('presets').addEventListener('click', e => {
    const btn = e.target.closest('button');
    if(!btn) return;
    const p = presets[btn.dataset.preset] || {};
    sliderIds.forEach(id => {
      const el = document.getElementById(id);
      const def = SLIDER_DEF[id] !== undefined ? SLIDER_DEF[id] : 0;
      el.value = p[id] !== undefined ? p[id] : def;
      const valEl = document.getElementById(id+'V');
      if(valEl) valEl.textContent = fmt(id, el.value);
    });
    if(p._shadowColor) document.getElementById('shadowColor').value = p._shadowColor;
    if(p._highlightColor) document.getElementById('highlightColor').value = p._highlightColor;
    if(p._duoShadow) document.getElementById('duoShadow').value = p._duoShadow;
    if(p._duoHighlight) document.getElementById('duoHighlight').value = p._duoHighlight;
    render();
    scheduleHistogram();
    pushHistory();
  });

  // ---------------- histogram + diff ----------------
  const hist = document.getElementById('hist');
  const hctx = hist.getContext('2d');
  let histTimer = null;
  function scheduleHistogram(){ clearTimeout(histTimer); histTimer = setTimeout(drawHistogramAndDiff, 150); }

  function drawHistogramAndDiff(){
    if(!gl || !texture) return;
    const w = 160, h = 120;
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = w; tmpCanvas.height = h;
    const tctx = tmpCanvas.getContext('2d');
    tctx.drawImage(canvas, 0, 0, w, h);
    let data;
    try{ data = tctx.getImageData(0,0,w,h).data; } catch(e){ return; }

    const rH = new Uint32Array(256), gH = new Uint32Array(256), bH = new Uint32Array(256);
    for(let i=0;i<data.length;i+=4){ rH[data[i]]++; gH[data[i+1]]++; bH[data[i+2]]++; }
    let max = 1;
    for(let i=0;i<256;i++){ max = Math.max(max, rH[i], gH[i], bH[i]); }

    hctx.clearRect(0,0,hist.width,hist.height);
    hctx.fillStyle = '#0c0c0e';
    hctx.fillRect(0,0,hist.width,hist.height);
    function plot(arr, color){
      hctx.beginPath(); hctx.moveTo(0, hist.height);
      for(let i=0;i<256;i++){
        const x = (i/255)*hist.width;
        const y = hist.height - (arr[i]/max) * hist.height;
        hctx.lineTo(x,y);
      }
      hctx.lineTo(hist.width, hist.height); hctx.closePath();
      hctx.globalAlpha = 0.55; hctx.fillStyle = color; hctx.fill(); hctx.globalAlpha = 1;
    }
    hctx.globalCompositeOperation = 'lighter';
    plot(rH, '#ff5c5c'); plot(gH, '#5cff8a'); plot(bH, '#5c9fff');
    hctx.globalCompositeOperation = 'source-over';

    // diff vs original: render with identity params into a temp canvas at same small size
    const wasCompareOn = compareOn;
    const savedVals = {};
    sliderIds.forEach(id => savedVals[id] = document.getElementById(id).value);
    compareOn = false;
    // quick approximate diff using original texture direct draw (bypass shader): sample original image pixels
    const origCanvas = document.createElement('canvas');
    origCanvas.width = w; origCanvas.height = h;
    // draw the raw source texture by temporarily rendering with a neutral state is complex; instead
    // approximate diff by comparing current histogram canvas to a cached original-render snapshot.
    if(originalSnapshot){
      let diffSum = 0;
      for(let i=0;i<data.length;i+=4){
        diffSum += Math.abs(data[i]-originalSnapshot[i]) + Math.abs(data[i+1]-originalSnapshot[i+1]) + Math.abs(data[i+2]-originalSnapshot[i+2]);
      }
      const pct = Math.min(100, (diffSum / (w*h*3*255)) * 100);
      document.getElementById('diffReadout').textContent = 'Δ vs original: ' + pct.toFixed(1) + '%';
    }
  }

  let originalSnapshot = null;
  function captureOriginalSnapshot(){
    if(!texture) return;
    const w=160,h=120;
    const savedCrop = [cropOffset.slice(), cropScale.slice()];
    const savedState = {};
    allInputIds.forEach(id => { const el=document.getElementById(id); if(el) savedState[id]=el.value; });
    // temporarily zero everything for a "neutral" render
    sliderIds.forEach(id => { const el=document.getElementById(id); el.value = id==='gamma'?100:(id==='whitepoint'?255:0); });
    for(let i=0;i<8;i++){ ['selH','selS','selL'].forEach(p=>{document.getElementById(p+i).value=0;}); }
    local.suspended = true;
    render(true);
    local.suspended = false;
    const tmp = document.createElement('canvas'); tmp.width=w; tmp.height=h;
    tmp.getContext('2d').drawImage(canvas,0,0,w,h);
    try{ originalSnapshot = tmp.getContext('2d').getImageData(0,0,w,h).data; }catch(e){}
    // restore
    allInputIds.forEach(id => { const el=document.getElementById(id); if(el && savedState[id]!==undefined) el.value = savedState[id]; });
    render();
  }

  // ---------------- compare split ----------------
  function compareOff(){
    compareOn = false;
    labelBefore.style.display = 'none';
    labelAfter.style.display = 'none';
    render();
  }
  let lastViewTap = 0, viewTapOffAt = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if(cropping || e.button > 0) return;
    if(e.pointerType !== 'mouse'){
      const now = performance.now();
      if(now - lastViewTap < 350){ lastViewTap = 0; viewTapOffAt = now; compareOff(); return; }
      lastViewTap = now;
    }
    e.preventDefault();
    compareOn = true;
    labelBefore.style.display = 'block';
    labelAfter.style.display = 'block';
    updateSplit(e);
    render();
    const move = (ev) => { updateSplit(ev); render(); };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  canvas.addEventListener('dblclick', () => {
    if(performance.now() - viewTapOffAt < 600) return;   // already handled as a double-tap
    compareOff();
  });
  function updateSplit(e){
    const rect = canvas.getBoundingClientRect();
    splitX = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  }

  // ---------------- EXIF orientation ----------------
  function getExifOrientation(arrayBuffer){
    const view = new DataView(arrayBuffer);
    if(view.getUint16(0,false) !== 0xFFD8) return 1;
    const length = view.byteLength;
    let offset = 2;
    while(offset < length){
      const marker = view.getUint16(offset, false);
      offset += 2;
      if(marker === 0xFFE1){
        if(view.getUint32(offset+2, false) !== 0x45786966) return 1;
        const little = view.getUint16(offset+8, false) === 0x4949;
        const tiffOffset = offset+8;
        const firstIFD = view.getUint32(tiffOffset+4, little);
        const dirStart = tiffOffset + firstIFD;
        const entries = view.getUint16(dirStart, little);
        for(let i=0;i<entries;i++){
          const entryOffset = dirStart + 2 + i*12;
          const tag = view.getUint16(entryOffset, little);
          if(tag === 0x0112){
            return view.getUint16(entryOffset+8, little);
          }
        }
        return 1;
      } else if((marker & 0xFF00) !== 0xFF00){
        break;
      } else {
        offset += view.getUint16(offset, false);
      }
    }
    return 1;
  }
  function applyExifOrientation(orientation){
    flipH=false; flipV=false; rotate90=0;
    switch(orientation){
      case 2: flipH=true; break;
      case 3: rotate90=2; break;
      case 4: flipV=true; break;
      case 5: flipH=true; rotate90=1; break;
      case 6: rotate90=1; break;
      case 7: flipH=true; rotate90=3; break;
      case 8: rotate90=3; break;
      default: break;
    }
  }

  // ---------------- file loading ----------------
  function showLoadError(msg){
    const el = document.getElementById('loadError');
    el.textContent = msg;
    el.style.display = 'block';
  }
  function clearLoadError(){
    const el = document.getElementById('loadError');
    el.style.display = 'none';
    el.textContent = '';
  }

  let sourceImg = null;   // the image being edited, so batch processing can hand it back afterwards
  function handleFile(file){
    if(!file){ return; }
    if(!file.type.startsWith('image/')){
      showLoadError('That file doesn\'t look like an image (got "' + (file.type || 'unknown type') + '"). Try a JPEG, PNG, or WebP.');
      return;
    }
    clearLoadError();
    const reader = new FileReader();
    reader.onerror = () => {
      showLoadError('Could not read that file from disk. It may be corrupted, or the browser blocked access to it — try a different file.');
    };
    reader.onload = (e) => {
      let orientation = 1;
      try{ orientation = getExifOrientation(e.target.result); }catch(err){}
      let blob, url;
      try{
        blob = new Blob([e.target.result], {type:file.type});
        url = URL.createObjectURL(blob);
      }catch(err){
        showLoadError('Failed to prepare the image for loading: ' + err.message);
        return;
      }
      const img = new Image();
      img.onerror = () => {
        showLoadError('Your browser could not decode this image. It may be an unsupported format (e.g. HEIC) or a corrupted file — try converting it to JPEG or PNG first.');
        URL.revokeObjectURL(url);
      };
      img.onload = () => {
        try{
          dropzone.style.display = 'none';
          canvasInner.style.display = 'block';
          fname.textContent = file.name;
          loadImageToTexture(img);
          sourceImg = img;
          applyExifOrientation(orientation);
          render();
          captureOriginalSnapshot();
          scheduleHistogram();
        }catch(err){
          console.error(err);
          dropzone.style.display = 'flex';
          canvasInner.style.display = 'none';
          showLoadError('Something went wrong while loading this image into the editor: ' + err.message + '. Your browser/GPU combination may not support a required WebGL feature.');
        }
        URL.revokeObjectURL(url);
      };
      img.src = url;
    };
    reader.readAsArrayBuffer(file);
  }

  pickBtn.addEventListener('click', () => fileInput.click());
  newFile.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', (e) => handleFile(e.target.files[0]));

  ['dragenter','dragover'].forEach(evt => canvasWrap.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.add('drag'); }));
  ['dragleave','drop'].forEach(evt => canvasWrap.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.remove('drag'); }));
  canvasWrap.addEventListener('drop', (e) => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); });
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData.items;
    for(let i=0;i<items.length;i++){ if(items[i].type.startsWith('image/')) handleFile(items[i].getAsFile()); }
  });

  // ---------------- export ----------------
  const formatSel = document.getElementById('format');
  const qualityRow = document.getElementById('qualityRow');
  const qualitySlider = document.getElementById('quality');
  const qualityV = document.getElementById('qualityV');
  function updateQualityVisibility(){ qualityRow.style.display = formatSel.value === 'image/png' ? 'none' : 'grid'; }
  formatSel.addEventListener('change', updateQualityVisibility);
  updateQualityVisibility();
  qualitySlider.addEventListener('input', () => { qualityV.textContent = qualitySlider.value; });

  const upOpts = (onProgress) => ({ method: document.getElementById('upMethod').value, detail: parseInt(document.getElementById('upDetail').value, 10) / 100, onProgress });
  document.getElementById('upDetail').addEventListener('input', (e) => { const v = document.getElementById('upDetailV'); if(v) v.textContent = e.target.value; });

  document.getElementById('downloadBtn').addEventListener('click', async () => {
    if(!texture) return;
    const wasCompare = compareOn;
    compareOn = false;
    render(true);
    const mime = formatSel.value;
    const q = parseInt(qualitySlider.value,10)/100;
    // a size from the kit's Export panel: resize the full-resolution render (Lanczos by default, see Resize & upscale)
    const want = window.__abExportSize; window.__abExportSize = null;
    let out = canvas;
    if(want && (want[0] !== canvas.width || want[1] !== canvas.height)){
      const hint = document.getElementById('resizeHint');
      try{
        out = await resizeCanvas(canvas, want[0], want[1], upOpts((p) => { if(hint) hint.textContent = 'Resizing… ' + Math.round(p*100) + '%'; }));
      }catch(err){
        console.error(err);
        out = canvas;
        if(hint) hint.textContent = 'Could not resize that large; exported at the original size.';
      }
      if(hint && out !== canvas) hint.textContent = 'Batch size enlarges every picture in Batch process by this factor (limit 12000 px on the long side).';
    }
    out.toBlob((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg');
      const base = (fname.textContent || 'image').replace(/\.[^.]+$/, '');
      a.href = url; a.download = base + '-adjusted.' + ext;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      compareOn = wasCompare; render();
    }, mime, mime === 'image/png' ? undefined : q);
  });

  // ---------------- history (undo/redo) ----------------
  let historyStack = [];
  let historyIdx = -1;
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');

  function snapshotState(opts){
    const preset = !!(opts && opts.preset);
    const s = {};
    allInputIds.forEach(id => { const el = document.getElementById(id); if(el) s[id]=el.value; });
    colorIds.forEach(id => s[id] = document.getElementById(id).value);
    s.curves = JSON.parse(JSON.stringify(curves));
    s.flipH=flipH; s.flipV=flipV; s.rotate90=rotate90; s.straighten=straighten;
    s.cropOffset=cropOffset.slice(); s.cropScale=cropScale.slice(); s.outW=outW; s.outH=outH;
    s.local = preset ? local.presetSnapshot() : local.snapshot();
    if(!preset) s.heals = healer.snapshot();
    return s;
  }
  function applyState(s, opts){
    opts = opts || {};
    allInputIds.forEach(id => { const el = document.getElementById(id); if(el && s[id]!==undefined){ el.value=s[id]; const v=document.getElementById(id+'V'); if(v) v.textContent = fmt(id, el.value); } });
    colorIds.forEach(id => { if(s[id]!==undefined) document.getElementById(id).value = s[id]; });
    curves = JSON.parse(JSON.stringify(s.curves));
    flipH=s.flipH; flipV=s.flipV; rotate90=s.rotate90; straighten=s.straighten;
    document.getElementById('straighten').value = straighten;
    document.getElementById('straightenV').textContent = straighten + '°';
    cropOffset=s.cropOffset.slice(); cropScale=s.cropScale.slice();
    if(texture){ outW=s.outW; outH=s.outH; canvas.width=outW; canvas.height=outH; gl.viewport(0,0,outW,outH); dims.textContent = outW+' × '+outH+'px'; }
    if(texture){
      if(s.local){
        if(opts.preset) local.mergeShapes(s.local.layers);
        else local.restore(s.local, { dropBrush: !!opts.dropBrush });
      }
      if(s.heals && !opts.noHeals && !opts.preset && !healer.same(s.heals)){
        healer.rebuild(texSource, imgW, imgH, texture, s.heals);
      }
    }
    buildCurveLUT(); drawCurveEditor();
    render();
    scheduleHistogram();
    if(ui) ui.refresh();
  }
  function pushHistory(){
    if(!texture) return;
    historyStack = historyStack.slice(0, historyIdx+1);
    historyStack.push(snapshotState());
    if(historyStack.length > 60) historyStack.shift();
    historyIdx = historyStack.length-1;
    const refs = new Set();
    historyStack.forEach(h => { if(h.local) h.local.layers.forEach(L => { if(L.ver) refs.add(L.ver); }); });
    local.gc(refs);
    updateHistoryBtns();
  }
  function updateHistoryBtns(){
    undoBtn.disabled = historyIdx <= 0;
    redoBtn.disabled = historyIdx >= historyStack.length-1;
  }
  undoBtn.addEventListener('click', () => { if(historyIdx>0){ historyIdx--; applyState(historyStack[historyIdx]); updateHistoryBtns(); } });
  redoBtn.addEventListener('click', () => { if(historyIdx<historyStack.length-1){ historyIdx++; applyState(historyStack[historyIdx]); updateHistoryBtns(); } });
  window.addEventListener('keydown', (e) => {
    if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='z' && !e.shiftKey){ e.preventDefault(); undoBtn.click(); }
    if((e.ctrlKey||e.metaKey) && (e.key.toLowerCase()==='y' || (e.key.toLowerCase()==='z' && e.shiftKey))){ e.preventDefault(); redoBtn.click(); }
  });

  // ---------------- my presets (save/load/export/import) ----------------
  const STORAGE_KEY = 'aperturebench_presets_v1';
  function loadPresetLib(){ try{ return JSON.parse(localStorage.getItem(STORAGE_KEY)||'{}'); }catch(e){ return {}; } }
  function savePresetLib(lib){ localStorage.setItem(STORAGE_KEY, JSON.stringify(lib)); }
  function refreshPresetList(){
    const lib = loadPresetLib();
    const el = document.getElementById('presetList');
    el.innerHTML = '';
    const names = Object.keys(lib);
    if(names.length === 0){ el.innerHTML = '<div class="preset-item"><span style="color:var(--text-dim);">no saved presets yet</span></div>'; return; }
    names.forEach(name => {
      const row = document.createElement('div');
      row.className = 'preset-item';
      row.innerHTML = `<span>${name}</span><button data-a="load">Load</button><button data-a="del">✕</button>`;
      row.querySelector('[data-a=load]').addEventListener('click', () => { applyState(lib[name], { preset: true }); pushHistory(); });
      row.querySelector('[data-a=del]').addEventListener('click', () => { const l=loadPresetLib(); delete l[name]; savePresetLib(l); refreshPresetList(); });
      el.appendChild(row);
    });
  }
  refreshPresetList();
  document.getElementById('presetSave').addEventListener('click', () => {
    const name = document.getElementById('presetName').value.trim();
    if(!name || !texture) return;
    const lib = loadPresetLib();
    lib[name] = snapshotState({ preset: true });
    savePresetLib(lib);
    document.getElementById('presetName').value = '';
    refreshPresetList();
  });
  document.getElementById('presetExport').addEventListener('click', () => {
    const lib = loadPresetLib();
    const blob = new Blob([JSON.stringify(lib, null, 2)], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'aperturebench-presets.json';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(url), 2000);
  });
  document.getElementById('presetImportBtn').addEventListener('click', () => document.getElementById('presetImportFile').click());
  document.getElementById('presetImportFile').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try{
        const imported = JSON.parse(ev.target.result);
        const lib = loadPresetLib();
        Object.assign(lib, imported);
        savePresetLib(lib);
        refreshPresetList();
      }catch(err){ console.error('Invalid preset file', err); }
    };
    reader.readAsText(file);
  });

  // ---------------- batch processing ----------------
  let batchFiles = [];
  document.getElementById('batchPick').addEventListener('click', () => document.getElementById('batchInput').click());
  document.getElementById('batchInput').addEventListener('change', (e) => {
    batchFiles = Array.from(e.target.files);
    const listEl = document.getElementById('batchList');
    listEl.innerHTML = batchFiles.map(f => `<div>${f.name}</div>`).join('');
  });

  // Minimal ZIP writer (store method). Images are already compressed, so deflate would gain almost nothing.
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8){
    let c = 0xFFFFFFFF;
    for(let i=0;i<u8.length;i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function makeZip(entries){   // entries: [{name, data: Uint8Array}]
    const enc = new TextEncoder();
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const local = [], central = [];
    let offset = 0, centralSize = 0;
    for(const e of entries){
      const name = enc.encode(e.name), crc = crc32(e.data), size = e.data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      local.push(lh, name, e.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true);
      ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
      ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
      central.push(ch, name);
      offset += 30 + name.length + size;
      centralSize += 46 + name.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true);
    end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
    return new Blob([...local, ...central, end], {type:'application/zip'});
  }

  document.getElementById('batchRun').addEventListener('click', async () => {
    if(!batchFiles.length){
      document.getElementById('batchProgress').textContent = 'Choose images first.';
      return;
    }
    const progress = document.getElementById('batchProgress');
    const zipEntries = [], usedNames = new Set();
    const mime = formatSel.value;
    const q = parseInt(qualitySlider.value,10)/100;
    const ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg');
    const currentState = snapshotState();
    const stashedLocal = local.stash();            // painted masks + spots belong to the picture on the bench
    const savedHeals = healer.snapshot();
    const savedHist = { stack: historyStack, idx: historyIdx };
    batchBusy = true;                              // loading the batch pictures must not reset the layers
    const batchLayers = layers.inBatch && layers.hasVisible();

    for(let i=0;i<batchFiles.length;i++){
      progress.textContent = `Processing ${i+1} / ${batchFiles.length}…`;
      const file = batchFiles[i];
      await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          const blob = new Blob([e.target.result], {type:file.type});
          const url = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = async () => {
            let orientation = 1;
            try{ orientation = getExifOrientation(e.target.result); }catch(err){}
            loadImageToTexture(batchLayers ? layers.compositeFor(img) : img);
            applyState(currentState, { dropBrush: true, noHeals: true });
            // output size comes from this image and the crop fraction, not the editing image's pixel size
            outW = Math.max(1, Math.round(imgW*cropScale[0]));
            outH = Math.max(1, Math.round(imgH*cropScale[1]));
            canvas.width = outW; canvas.height = outH;
            gl.viewport(0,0,outW,outH);
            applyExifOrientation(orientation);
            render(true);
            let outCanvas = canvas;
            const bs = parseFloat(document.getElementById('batchScale').value) || 1;
            if(bs !== 1){
              let tw = Math.round(canvas.width*bs), th = Math.round(canvas.height*bs);
              const big = Math.max(tw, th); if(big > 12000){ tw = Math.round(tw*12000/big); th = Math.round(th*12000/big); }
              try{ outCanvas = await resizeCanvas(canvas, tw, th, upOpts(null)); }catch(err){ console.error(err); }
            }
            outCanvas.toBlob(async (outBlob) => {
              const base = file.name.replace(/\.[^.]+$/, '');
              let name = base + '-adjusted.' + ext, n = 2;
              while(usedNames.has(name)) name = base + '-adjusted-' + (n++) + '.' + ext;
              usedNames.add(name);
              if(outBlob) zipEntries.push({ name, data: new Uint8Array(await outBlob.arrayBuffer()) });
              URL.revokeObjectURL(url);
              resolve();
            }, mime, mime === 'image/png' ? undefined : q);
          };
          img.src = url;
        };
        reader.readAsArrayBuffer(file);
      });
    }
    // put the image you were editing back on the bench
    if(sourceImg){
      loadImageToTexture(sourceImg);
      layers.setBase(texSource); batchBusy = false; doLayers(false);
      local.unstash(stashedLocal);
      if(savedHeals.length) healer.rebuild(texSource, imgW, imgH, texture, savedHeals);
      applyState(currentState, { noHeals: true });
      historyStack = savedHist.stack; historyIdx = savedHist.idx; updateHistoryBtns();
      render();
      scheduleHistogram();
      if(ui) ui.refresh();
    }
    progress.textContent = 'Zipping…';
    const content = makeZip(zipEntries);
    const zurl = URL.createObjectURL(content);
    const a = document.createElement('a');
    a.href = zurl; a.download = 'aperturebench-batch.zip';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(zurl), 4000);
    progress.textContent = `Done — ${batchFiles.length} image(s) exported.`;
  });

  window.addEventListener('resize', () => { if(cropping) positionCropOverlay(); });

  // ---------------- the view sizes itself from its own box (snicker-kit docks it; phones get the kit's tabs) ----------------
  (function fitLayout(){
    function fitView(){
      const cs = getComputedStyle(canvasWrap);
      const w = canvasWrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
      const h = canvasWrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 2;
      canvas.style.maxWidth = Math.max(40, w) + 'px';
      canvas.style.maxHeight = Math.max(40, h) + 'px';
      if(cropping) positionCropOverlay();
    }
    if(window.ResizeObserver) new ResizeObserver(fitView).observe(canvasWrap);
    else window.addEventListener('resize', fitView);
    fitView();
  })();

  // ---------------- color correction: white balance picker, auto levels / color ----------------
  function setSlider(id, v){
    const el = document.getElementById(id);
    el.value = Math.round(v);
    const ve = document.getElementById(id + 'V'); if(ve) ve.textContent = fmt(id, el.value);
  }
  // Render the global pipeline with temperature/tint neutral, hand control to fn, then put everything back.
  function neutralRead(fn, keep){
    const tEl = document.getElementById('temperature'), nEl = document.getElementById('tint');
    const t0 = tEl.value, n0 = nEl.value, wasCmp = compareOn;
    compareOn = false; if(!keep){ tEl.value = 0; nEl.value = 0; } local.suspended = true;
    render(true);
    let out;
    try{ out = fn(); } finally { tEl.value = t0; nEl.value = n0; local.suspended = false; compareOn = wasCmp; render(); }
    return out;
  }
  // temperature/tint are added after gamma: r += .25T - .1N, g += .2N, b -= .25T + .1N. Solve r'=g'=b'.
  function solveWB(r, g, b){
    const T = 2 * (b - r), N = (r - g + 0.25 * T) / 0.3;
    const cl = (v) => Math.max(-100, Math.min(100, v * 100));
    return { t: cl(T), n: cl(N), clamped: Math.abs(T) > 1 || Math.abs(N) > 1 };
  }
  function meanColor(){
    const w = 200, h = Math.max(1, Math.round(200 * canvas.height / canvas.width));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(canvas, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data;
    let sr = 0, sg = 0, sb = 0, sw = 0, ar = 0, ag = 0, ab = 0;
    for(let i = 0; i < d.length; i += 4){
      const l = (d[i] * 0.299 + d[i+1] * 0.587 + d[i+2] * 0.114) / 255;
      ar += d[i]; ag += d[i+1]; ab += d[i+2];
      if(l > 0.08 && l < 0.92){ sr += d[i]; sg += d[i+1]; sb += d[i+2]; sw++; }
    }
    const n = d.length / 4;
    return sw > n * 0.05 ? [sr/sw/255, sg/sw/255, sb/sw/255] : [ar/n/255, ag/n/255, ab/n/255];
  }
  function autoLevels(){
    const long = Math.max(imgW, imgH), sc = Math.min(1, 400 / long);
    const w = Math.max(1, Math.round(imgW * sc)), h = Math.max(1, Math.round(imgH * sc));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(texSource, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data, hist = new Uint32Array(256);
    for(let i = 0; i < d.length; i += 4) hist[Math.round(d[i] * 0.299 + d[i+1] * 0.587 + d[i+2] * 0.114)]++;
    const n = w * h, lo = n * 0.003, hi = n * 0.997;
    let acc = 0, bp = 0, wp = 255;
    for(let i = 0; i < 256; i++){ acc += hist[i]; if(acc >= lo){ bp = i; break; } }
    acc = 0;
    for(let i = 0; i < 256; i++){ acc += hist[i]; if(acc >= hi){ wp = i; break; } }
    bp = Math.max(0, Math.min(80, bp)); wp = Math.max(120, Math.min(255, wp));
    if(wp - bp < 40){ bp = 0; wp = 255; }
    setSlider('blackpoint', bp); setSlider('whitepoint', wp);
    return { bp, wp };
  }
  function autoColor(){
    setSlider('temperature', 0); setSlider('tint', 0);
    const m = neutralRead(meanColor), r = solveWB(m[0], m[1], m[2]);
    setSlider('temperature', r.t); setSlider('tint', r.n);
    // clipping makes the first solve slightly off: refine against the corrected render
    for(let i = 0; i < 3; i++){
      const m2 = neutralRead(meanColor, true), d = solveWB(m2[0], m2[1], m2[2]);
      if(Math.abs(d.t) < 0.5 && Math.abs(d.n) < 0.5) break;
      r.t = Math.max(-100, Math.min(100, r.t + d.t)); r.n = Math.max(-100, Math.min(100, r.n + d.n));
      setSlider('temperature', r.t); setSlider('tint', r.n);
    }
    r.clamped = r.clamped || Math.abs(r.t) >= 99.5 || Math.abs(r.n) >= 99.5;
    return r;
  }
  function afterColorChange(){ render(); scheduleHistogram(); pushHistory(); }
  const hintEl = document.getElementById('wbHint');
  const WB_HINT = hintEl.textContent;
  document.getElementById('autoLevels').addEventListener('click', () => {
    if(!texture) return;
    const r = autoLevels(); hintEl.textContent = 'Auto levels: black point ' + r.bp + ', white point ' + r.wp + '.'; afterColorChange();
  });
  document.getElementById('autoColor').addEventListener('click', () => {
    if(!texture) return;
    const r = autoColor(); hintEl.textContent = 'Auto color: temperature ' + Math.round(r.t) + ', tint ' + Math.round(r.n) + (r.clamped ? ' (strong cast, limited by the slider range).' : '.'); afterColorChange();
  });
  document.getElementById('autoBoth').addEventListener('click', () => {
    if(!texture) return;
    const l = autoLevels(); render(); const r = autoColor();
    hintEl.textContent = 'Levels ' + l.bp + '–' + l.wp + ', temperature ' + Math.round(r.t) + ', tint ' + Math.round(r.n) + (r.clamped ? ' (strong cast, limited by the slider range).' : '.'); afterColorChange();
  });

  let picking = false;
  const pickBtn2 = document.getElementById('wbPick');
  function setPicking(on){
    picking = on && !!texture;
    document.body.classList.toggle('picking', picking);
    pickBtn2.classList.toggle('active', picking);
    pickBtn2.textContent = picking ? 'Click the picture… (Esc cancels)' : 'White balance: pick a neutral point';
    if(picking && ui) ui.setTool('');
  }
  pickBtn2.addEventListener('click', () => setPicking(!picking));
  window.addEventListener('keydown', (e) => { if(e.key === 'Escape' && picking) setPicking(false); });
  canvasInner.addEventListener('pointerdown', (e) => {
    if(!picking) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const rc = canvas.getBoundingClientRect();
    const u = (e.clientX - rc.left) / rc.width, v = (e.clientY - rc.top) / rc.height;
    if(u < 0 || u > 1 || v < 0 || v > 1) return;
    const px = Math.min(canvas.width - 1, Math.floor(u * canvas.width)), py = Math.min(canvas.height - 1, Math.floor(v * canvas.height));
    const rad = Math.max(1, Math.round(Math.max(canvas.width, canvas.height) / 300)) + 2;
    const x0 = Math.max(0, px - rad), y0 = Math.max(0, canvas.height - 1 - py - rad);
    const x1 = Math.min(canvas.width - 1, px + rad), y1 = Math.min(canvas.height - 1, canvas.height - 1 - py + rad);
    const m = neutralRead(() => {
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1, buf = new Uint8Array(bw * bh * 4);
      gl.readPixels(x0, y0, bw, bh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let r = 0, g = 0, b = 0; const n = bw * bh;
      for(let i = 0; i < buf.length; i += 4){ r += buf[i]; g += buf[i+1]; b += buf[i+2]; }
      return [r/n/255, g/n/255, b/n/255];
    });
    const r = solveWB(m[0], m[1], m[2]);
    setSlider('temperature', r.t); setSlider('tint', r.n);
    hintEl.textContent = 'Picked: temperature ' + Math.round(r.t) + ', tint ' + Math.round(r.n) + (r.clamped ? ' (that point is far from neutral, the sliders hit their limit).' : '.');
    setPicking(false); afterColorChange();
  }, true);

  // ---------------- 3D LUT import ----------------
  const lutHint = document.getElementById('lutHint'), lutClearBtn = document.getElementById('lutClear');
  document.getElementById('lutLoad').addEventListener('click', () => document.getElementById('lutFile').click());
  document.getElementById('lutFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if(!f) return;
    try{
      const lut = parseCube(await f.text());
      if(lut.width > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('This LUT (size ' + lut.size + ') is too large for this device\'s GPU.');
      uploadLut(lut);
      lutInfo = lut;
      lutInfo.name = lut.title || f.name;
      lutHint.textContent = 'Loaded ' + lutInfo.name + ' (' + lut.size + '³).';
      lutClearBtn.style.display = '';
      if(+document.getElementById('lutAmt').value === 0) setSlider('lutAmt', 100);
      render(); scheduleHistogram(); pushHistory();
    }catch(err){
      lutHint.textContent = 'Could not load that file: ' + err.message;
    }
  });
  lutClearBtn.addEventListener('click', () => {
    lutInfo = null; lutClearBtn.style.display = 'none';
    lutHint.textContent = 'Load a .cube file to apply a color look. It stays loaded when you open another picture.';
    setSlider('lutAmt', 0); render(); scheduleHistogram(); pushHistory();
  });

  // ---------------- lens: auto perspective (converging lines) ----------------
  function autoPerspective(which){
    if(!texture) return;
    const hint = document.getElementById('persHint');
    const kv0 = document.getElementById('keystoneV').value, kh0 = document.getElementById('keystoneH').value;
    document.getElementById('keystoneV').value = 0; document.getElementById('keystoneH').value = 0;
    const wasCmp = compareOn; compareOn = false; local.suspended = true;
    render(true);
    let a;
    try{ a = grabAnalysis(900, true); } finally {
      document.getElementById('keystoneV').value = kv0; document.getElementById('keystoneH').value = kh0;
      local.suspended = false; compareOn = wasCmp;
    }
    const r = detectKeystone(a.data, a.w, a.h);
    const k = which === 'v' ? r.kv : r.kh;
    if(k === null){
      hint.textContent = 'No ' + (which === 'v' ? 'vertical' : 'horizontal') + ' lines with a consistent convergence were found, so nothing was changed.';
      render(); return;
    }
    const slider = Math.max(-100, Math.min(100, Math.round(k / 0.5 * 100)));
    setSlider(which === 'v' ? 'keystoneV' : 'keystoneH', slider);
    hint.textContent = (which === 'v' ? 'Vertical' : 'Horizontal') + ' keystone set to ' + slider + (Math.abs(k / 0.5 * 100) > 100 ? ' (limited by the slider range)' : '') + '. Zoom out or crop to hide the corners.';
    render(); scheduleHistogram(); pushHistory();
  }
  document.getElementById('autoVert').addEventListener('click', () => autoPerspective('v'));
  document.getElementById('autoHoriz').addEventListener('click', () => autoPerspective('h'));

  // ---------------- lens: auto horizon, auto chromatic aberration ----------------
  function grabAnalysis(maxSide, fromCanvas){
    const src = fromCanvas ? canvas : texSource;
    const sw = fromCanvas ? canvas.width : imgW, sh = fromCanvas ? canvas.height : imgH;
    const sc = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(8, Math.round(sw * sc)), h = Math.max(8, Math.round(sh * sc));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0, w, h);
    return { w, h, data: x.getImageData(0, 0, w, h).data };
  }
  document.getElementById('autoHorizon').addEventListener('click', () => {
    if(!texture) return;
    const hint = document.getElementById('horizonHint');
    const keep = straighten, wasCmp = compareOn;
    straighten = 0; compareOn = false; local.suspended = true;
    render(true);
    let a;
    try{ a = grabAnalysis(700, true); } finally { straighten = keep; local.suspended = false; compareOn = wasCmp; }
    const r = detectHorizon(a.data, a.w, a.h);
    if(r.confidence < 2.5){ hint.textContent = 'No clear horizon or vertical lines found, so nothing was changed.'; render(); return; }
    const v = Math.max(-45, Math.min(45, Math.round(r.angle * 10) / 10));
    straighten = v;
    const el = document.getElementById('straighten'); el.value = v;
    document.getElementById('straightenV').textContent = v + '°';
    hint.textContent = Math.abs(v) < 0.1 ? 'Already level.' : 'Straightened by ' + v + '°. Zoom or crop to hide the corners.';
    render(); scheduleHistogram(); pushHistory();
  });
  document.getElementById('autoCA').addEventListener('click', () => {
    if(!texture) return;
    const hint = document.getElementById('caHint');
    const a = grabAnalysis(1000, false), r = detectCA(a.data, a.w, a.h);
    if(r.confidence < 0.01){ hint.textContent = 'No clear color fringing found.'; return; }
    const cl = (v) => Math.max(-100, Math.min(100, Math.round(v / 0.006 * 100)));
    setSlider('caR', cl(r.r)); setSlider('caB', cl(r.b));
    hint.textContent = 'Set red ' + document.getElementById('caR').value + ', blue ' + document.getElementById('caB').value + '. Use Defringe for any halos left over.';
    render(); scheduleHistogram(); pushHistory();
  });

  // ---------------- local adjustments + spot removal ----------------
  ui = initLocalUI({
    canvas, canvasInner, local, healer,
    coarse: window.matchMedia('(pointer:coarse)').matches,
    hasImage: () => !!texture,
    getImg: () => ({ w: imgW, h: imgH }),
    getT: () => ({ cropOffset, cropScale, flipH, flipV, rotate90, straighten, frameAspect: frameAspect(), warp: warpParams() }),
    render: () => render(),
    scheduleHistogram: () => scheduleHistogram(),
    pushHistory: () => pushHistory(),
    applySpot: (spot) => { healer.add(texSource, imgW, imgH, texture, spot); render(); scheduleHistogram(); },
    autoSource: (dx, dy, r) => healer.autoSource(texSource, imgW, imgH, healer.list.length && healer.work ? healer.work.getContext('2d', { willReadFrequently: true }) : null, dx, dy, r),
    clearSpots: () => {
      if(!healer.list.length) return false;
      healer.rebuild(texSource, imgW, imgH, texture, []);
      render(); scheduleHistogram(); return true;
    },
  });
  layersUI = initLayersUI({
    stack: layers, canvas, canvasInner, ui,
    hasImage: () => !!texture,
    getT: () => ({ cropOffset, cropScale, flipH, flipV, rotate90, straighten, frameAspect: frameAspect(), warp: warpParams() }),
    live: () => layersChanged(false), commit: () => layersChanged(true),
  });
  window.__ab = { layers, layersUI, local, healer, render, getTrans: () => ({ atmos, transReady }), get state(){ return { imgW, imgH, outW, outH }; }, snapshotState, applyState, pushHistory };

  // ---------------- shared image shelf (snicker02.github.io/shared/bridge.js) ----------------
  const shelfBtn = document.getElementById('shelfBtn');
  if(window.SnickerShelf){
    window.SnickerShelf.mount({
      app: 'Aperture-Bench',
      button: shelfBtn,
      onImage: (file) => handleFile(file),
      getImage: () => {
        if(!texture) throw new Error('load an image first');
        const wasCompare = compareOn;
        compareOn = false;
        render(true);
        return new Promise((res, rej) => canvas.toBlob((b) => {
          compareOn = wasCompare; render();
          b ? res(b) : rej(new Error('encode failed'));
        }, 'image/png'));
      },
      getMeta: () => ({ name: (fname.textContent || 'image').replace(/\.[^.]+$/, '') + '-adjusted.png' }),
    });
  } else {
    shelfBtn.hidden = true;
  }

})();

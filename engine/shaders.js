// Shader sources for Aperture Bench (WebGL1 / GLSL ES 1.00).
// The fragment shader is generated so the local-layer array size can match the GPU's uniform budget.

export function buildVertexShader(){
  return `
    attribute vec2 aPos;
    varying vec2 vUv;
    uniform vec2 uCropOffset;
    uniform vec2 uCropScale;
    uniform float uFlipH;
    uniform float uFlipV;
    uniform float uRotate90;
    uniform float uStraighten;
    uniform float uFrameAspect;

    void main(){
      vec2 uv = aPos*0.5+0.5;
      uv.y = 1.0 - uv.y;
      uv = uv*uCropScale + uCropOffset;

      vec2 c = uv - 0.5;
      c.x *= uFrameAspect;
      float rad = uStraighten * 0.017453292519943295;
      float cs = cos(rad); float sn = sin(rad);
      c = vec2(c.x*cs - c.y*sn, c.x*sn + c.y*cs);
      c.x /= uFrameAspect;
      uv = c + 0.5;

      vUv = uv;   // display-frame coordinates; the fragment shader warps, flips and rotates
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;
}

export function buildFragmentShader(maxLayers){
  return `
    precision highp float;
    #define MAX_LAYERS __MAXL__
    varying vec2 vUv;
    uniform sampler2D uImage;
    uniform sampler2D uCurveLUT;
    uniform vec2 uTexel;

    uniform float uChromab;
    uniform float uDenoise;
    uniform float uBlur;
    uniform float uSharpen;
    uniform float uClarity;

    uniform float uBlackPoint;
    uniform float uWhitePoint;

    uniform float uExposure;
    uniform float uBrightness;
    uniform float uContrast;
    uniform float uGamma;
    uniform float uHighlights;
    uniform float uShadows;

    uniform vec3 uShadowColor; uniform float uShadowStrength;
    uniform vec3 uMidColor; uniform float uMidStrength;
    uniform vec3 uHighlightColor; uniform float uHighlightStrength;

    uniform float uSelHue0; uniform float uSelSat0; uniform float uSelLum0;
    uniform float uSelHue1; uniform float uSelSat1; uniform float uSelLum1;
    uniform float uSelHue2; uniform float uSelSat2; uniform float uSelLum2;
    uniform float uSelHue3; uniform float uSelSat3; uniform float uSelLum3;
    uniform float uSelHue4; uniform float uSelSat4; uniform float uSelLum4;
    uniform float uSelHue5; uniform float uSelSat5; uniform float uSelLum5;
    uniform float uSelHue6; uniform float uSelSat6; uniform float uSelLum6;
    uniform float uSelHue7; uniform float uSelSat7; uniform float uSelLum7;

    uniform float uSaturation;
    uniform float uVibrance;
    uniform float uHue;
    uniform float uTemperature;
    uniform float uTint;

    uniform float uBwAmount;
    uniform float uMixR; uniform float uMixG; uniform float uMixB;

    uniform float uDuoAmount;
    uniform vec3 uDuoShadow; uniform vec3 uDuoMid; uniform vec3 uDuoHighlight;

    uniform float uVignette;
    uniform float uGrain;
    uniform float uSeed;

    uniform float uSplitX;
    uniform float uCompareOn;
    uniform float uDehaze;
    uniform float uFlipH;
    uniform float uFlipV;
    uniform float uRotate90;
    uniform float uFrameAspect;
    uniform vec4 uWarp;        // distortion k, zoom factor, keystone kh, kv
    uniform vec2 uCA;          // lateral CA scale correction for red, blue
    uniform float uDefringe;
    uniform vec4 uToon;        // amount, bands, outline width (units of 1/800 image height), smoothing
    uniform float uToonSat;
    uniform sampler2D uLut;
    uniform float uLutSize;
    uniform float uLutAmt;
    uniform vec3 uLutMin;
    uniform vec3 uLutMax;
    uniform vec3 uAtmos;
    uniform sampler2D uTrans;   // transmission map (R), source space

    // ---- local adjustment layers (radial / graduated / brush) ----
    uniform sampler2D uMaskA;       // brush masks, slots 0-3 in R,G,B,A
    uniform sampler2D uMaskB;       // brush masks, slots 4-7
    uniform vec4 uLA[MAX_LAYERS];   // type(0 off,1 radial,2 graduated,3 brush), opacity, feather, invert
    uniform vec4 uLG[MAX_LAYERS];   // geometry: radial cx,cy,rx,ry | graduated x0,y0,x1,y1 | brush slot
    uniform vec4 uLR[MAX_LAYERS];   // radial angle, exposure(stops), contrast, highlights
    uniform vec4 uLS[MAX_LAYERS];   // shadows, saturation, temperature, tint
    uniform vec4 uLT[MAX_LAYERS];   // sharpen, clarity, denoise, blur
    uniform float uAspect;          // source width / height
    uniform float uLocalOn;
    uniform float uLocalBlur;       // 1 when any layer needs the 3x3 blur tap
    uniform float uShowMask;        // layer index to tint red (-1 = none)

    vec3 rgb2hsv(vec3 c){
      vec4 K = vec4(0.0,-1.0/3.0,2.0/3.0,-1.0);
      vec4 p = mix(vec4(c.bg,K.wz), vec4(c.gb,K.xy), step(c.b,c.g));
      vec4 q = mix(vec4(p.xyw,c.r), vec4(c.r,p.yzx), step(p.x,c.r));
      float d = q.x - min(q.w,q.y);
      float e = 1.0e-10;
      return vec3(abs(q.z + (q.w - q.y)/(6.0*d+e)), d/(q.x+e), q.x);
    }
    vec3 hsv2rgb(vec3 c){
      vec4 K = vec4(1.0,2.0/3.0,1.0/3.0,3.0);
      vec3 p = abs(fract(c.xxx + K.xyz)*6.0 - K.www);
      return c.z * mix(K.xxx, clamp(p-K.xxx,0.0,1.0), c.y);
    }
    float rand(vec2 co){
      return fract(sin(dot(co.xy, vec2(12.9898,78.233))) * 43758.5453 + uSeed);
    }
    float hueDist(float h1, float h2){
      float d = abs(h1-h2);
      return min(d, 1.0-d);
    }
    float bandWeight(float h, float center){
      float w = 40.0/360.0;
      return clamp(1.0 - hueDist(h,center)/w, 0.0, 1.0);
    }

    // Edge-aware bilateral denoise: 5x5 spatial+range-weighted average.
    // Not OIDN (that's a trained neural net run as a compiled library) — this
    // is the same family of non-ML edge-aware filter, done in-shader.
    vec3 bilateralDenoise(vec2 uv, vec3 centerCol, float amount){
      if(amount <= 0.001) return centerCol;
      float sigmaRange = 0.015 + amount * 0.3;
      vec3 sum = vec3(0.0);
      float wSum = 0.0;
      for(int dx=-2; dx<=2; dx++){
        for(int dy=-2; dy<=2; dy++){
          vec2 offs = vec2(float(dx), float(dy));
          vec3 sampleCol = texture2D(uImage, uv + offs*uTexel).rgb;
          float spatialW = exp(-dot(offs,offs) / 8.0);
          vec3 diff = sampleCol - centerCol;
          float rangeW = exp(-dot(diff,diff) / (2.0*sigmaRange*sigmaRange));
          float w = spatialW * rangeW;
          sum += sampleCol * w;
          wSum += w;
        }
      }
      vec3 result = sum / max(wSum, 0.0001);
      return mix(centerCol, result, amount);
    }

    float pickChan(vec4 v, int c){
      if(c == 0) return v.r;
      if(c == 1) return v.g;
      if(c == 2) return v.b;
      return v.a;
    }

    // mask value (0..1) of one local layer at source-space position uv
    float layerMask(vec4 A, vec4 G, float ang, vec2 uv, vec4 mkA, vec4 mkB){
      float m = 0.0;
      vec2 asp = vec2(uAspect, 1.0);
      float f = clamp(A.z, 0.0, 1.0);
      if(A.x < 1.5){
        // radial: ellipse in aspect-corrected space, radii in image-height units
        vec2 d = (uv - G.xy) * asp;
        float c = cos(ang); float s = sin(ang);
        d = vec2(c*d.x + s*d.y, -s*d.x + c*d.y);
        float r = length(d / max(G.zw, vec2(0.002)));
        m = 1.0 - smoothstep(min(1.0 - f, 0.995), 1.0, r);
      } else if(A.x < 2.5){
        // graduated: full effect at p0, none at p1
        vec2 p0 = G.xy * asp;
        vec2 dir = G.zw * asp - p0;
        float len2 = max(dot(dir, dir), 1e-6);
        float t = dot(uv * asp - p0, dir) / len2;
        float lin = 1.0 - clamp(t, 0.0, 1.0);
        m = mix(lin, lin * lin * (3.0 - 2.0 * lin), f);
      } else {
        int slot = int(G.x + 0.5);
        vec4 mk = slot < 4 ? mkA : mkB;
        int ch = slot < 4 ? slot : slot - 4;
        m = pickChan(mk, ch);
      }
      if(A.w > 0.5) m = 1.0 - m;
      return m;
    }

    vec2 toSource(vec2 u){
      if(uFlipH > 0.5) u.x = 1.0 - u.x;
      if(uFlipV > 0.5) u.y = 1.0 - u.y;
      vec2 c2 = u - 0.5;
      if(uRotate90 > 0.5 && uRotate90 < 1.5){ c2 = vec2(c2.y, -c2.x); }
      else if(uRotate90 > 1.5 && uRotate90 < 2.5){ c2 = vec2(-c2.x, -c2.y); }
      else if(uRotate90 > 2.5){ c2 = vec2(-c2.y, c2.x); }
      return c2 + 0.5;
    }

    // lens distortion, keystone and zoom, in the (straightened) display frame
    vec2 warpUV(vec2 u){
      vec2 p = (u - 0.5) / uWarp.y;
      float w = max(1.0 - uWarp.w * p.y - uWarp.z * p.x, 0.05);
      p /= w;
      if(uWarp.x != 0.0){
        vec2 q = p * vec2(uFrameAspect, 1.0);
        q *= 1.0 - uWarp.x * dot(q, q) / (0.25 * (uFrameAspect * uFrameAspect + 1.0));
        p = q / vec2(uFrameAspect, 1.0);
      }
      return p + 0.5;
    }

    // ---- toon: smoothed luminance of the source and its colour band ----
    float toonLum(vec2 p, float s){
      vec2 o = vec2(s) * uTexel;
      float l = dot(texture2D(uImage, p).rgb, vec3(0.299,0.587,0.114));
      l += dot(texture2D(uImage, p + vec2(o.x, 0.0)).rgb, vec3(0.299,0.587,0.114));
      l += dot(texture2D(uImage, p - vec2(o.x, 0.0)).rgb, vec3(0.299,0.587,0.114));
      l += dot(texture2D(uImage, p + vec2(0.0, o.y)).rgb, vec3(0.299,0.587,0.114));
      l += dot(texture2D(uImage, p - vec2(0.0, o.y)).rgb, vec3(0.299,0.587,0.114));
      return l * 0.2;
    }
    float toonBand(float l, float n){ return floor(clamp(l, 0.0, 0.9999) * n); }

    vec3 applyLut(vec3 c){
      c = clamp((c - uLutMin) / (uLutMax - uLutMin), 0.0, 1.0);
      float n = uLutSize;
      float b = c.b * (n - 1.0);
      float b0 = floor(b);
      float b1 = min(b0 + 1.0, n - 1.0);
      float f = b - b0;
      vec2 xy = vec2(c.r * (n - 1.0) + 0.5, c.g * (n - 1.0) + 0.5);
      vec3 l0 = texture2D(uLut, vec2((b0 * n + xy.x) / (n * n), xy.y / n)).rgb;
      vec3 l1 = texture2D(uLut, vec2((b1 * n + xy.x) / (n * n), xy.y / n)).rgb;
      return mix(l0, l1, f);
    }

    void main(){
      vec2 uvPlain = toSource(vUv);
      vec2 uv = toSource(warpUV(vUv));
      float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
      vec3 orig;
      vec2 uvR = 0.5 + (uv - 0.5) * (1.0 + uCA.x);
      vec2 uvB = 0.5 + (uv - 0.5) * (1.0 + uCA.y);
      if(uChromab > 0.001){
        vec2 dir = uv - 0.5;
        float amt = uChromab * 0.012;
        orig.r = texture2D(uImage, uvR + dir*amt).r;
        orig.g = texture2D(uImage, uv).g;
        orig.b = texture2D(uImage, uvB - dir*amt).b;
      } else if(uCA.x != 0.0 || uCA.y != 0.0){
        orig.r = texture2D(uImage, uvR).r;
        orig.g = texture2D(uImage, uv).g;
        orig.b = texture2D(uImage, uvB).b;
      } else {
        orig = texture2D(uImage, uv).rgb;
      }
      float origA = texture2D(uImage, uv).a;

      // 3x3 blur tap (shared by denoise / blur / sharpen / clarity)
      vec3 blur3 = orig;
      if(uDenoise > 0.001 || uBlur > 0.001 || uSharpen > 0.001 || uClarity != 0.0 || uLocalBlur > 0.5){
        vec3 sum = vec3(0.0);
        for(int dx=-1; dx<=1; dx++){
          for(int dy=-1; dy<=1; dy++){
            sum += texture2D(uImage, uv + vec2(float(dx),float(dy))*uTexel).rgb;
          }
        }
        blur3 = sum / 9.0;
      }

      vec3 col = orig;
      // defringe: pull purple / green fringes next to high-contrast edges back toward gray
      if(uDefringe > 0.001){
        float yl = dot(orig, vec3(0.299,0.587,0.114));
        float e1 = abs(dot(texture2D(uImage, uv + vec2(3.0,0.0)*uTexel).rgb, vec3(0.299,0.587,0.114)) - yl);
        float e2 = abs(dot(texture2D(uImage, uv - vec2(3.0,0.0)*uTexel).rgb, vec3(0.299,0.587,0.114)) - yl);
        float e3 = abs(dot(texture2D(uImage, uv + vec2(0.0,3.0)*uTexel).rgb, vec3(0.299,0.587,0.114)) - yl);
        float e4 = abs(dot(texture2D(uImage, uv - vec2(0.0,3.0)*uTexel).rgb, vec3(0.299,0.587,0.114)) - yl);
        float edge = smoothstep(0.08, 0.3, max(max(e1, e2), max(e3, e4)));
        float purple = min(orig.r, orig.b) - orig.g;
        float green = orig.g - max(orig.r, orig.b);
        float fr = smoothstep(0.02, 0.12, max(purple, green));
        col = mix(col, vec3(yl), clamp(edge * fr * uDefringe * 1.5, 0.0, 1.0));
      }
      if(uDenoise > 0.001) col = bilateralDenoise(uv, orig, uDenoise);
      if(uSharpen > 0.001) col = col + (col - blur3) * uSharpen * 2.0;
      if(uClarity != 0.0){
        float lum = dot(col, vec3(0.299,0.587,0.114));
        float lumBlur = dot(blur3, vec3(0.299,0.587,0.114));
        float localContrast = (lum - lumBlur);
        col += localContrast * uClarity * 1.8;
      }
      if(uBlur > 0.001) col = mix(col, blur3, uBlur);

      // dehaze: invert the haze model  I = J*t + A*(1-t)
      if(uDehaze > 0.001){
        float tr = mix(1.0, texture2D(uTrans, uv).r, uDehaze);
        col = (col - uAtmos) / max(tr, 0.1) + uAtmos;
      } else if(uDehaze < -0.001){
        col = mix(col, uAtmos, -uDehaze * 0.5);
      }

      // levels
      float bp = uBlackPoint/255.0; float wp = uWhitePoint/255.0;
      col = clamp((col - bp) / max(wp-bp, 0.01), 0.0, 1.0);

      // curves (per channel LUT)
      col.r = texture2D(uCurveLUT, vec2(col.r, 0.5)).r;
      col.g = texture2D(uCurveLUT, vec2(col.g, 0.5)).g;
      col.b = texture2D(uCurveLUT, vec2(col.b, 0.5)).b;

      // exposure / brightness
      col *= pow(2.0, uExposure);
      col += uBrightness;

      // shadows / highlights + color balance (lift/gamma/gain style)
      float lum2 = dot(col, vec3(0.2126,0.7152,0.0722));
      float shadowMask = 1.0 - smoothstep(0.0, 0.55, lum2);
      float highlightMask = smoothstep(0.45, 1.0, lum2);
      float midMask = 1.0 - shadowMask - highlightMask;
      midMask = clamp(midMask, 0.0, 1.0);

      col += uShadows * 0.6 * shadowMask;
      col += uHighlights * 0.6 * highlightMask;

      col += (uShadowColor - 0.5) * 2.0 * uShadowStrength * shadowMask;
      col += (uMidColor - 0.5) * 2.0 * uMidStrength * midMask;
      col += (uHighlightColor - 0.5) * 2.0 * uHighlightStrength * highlightMask;

      // contrast
      col = (col - 0.5) * (1.0 + uContrast) + 0.5;

      // gamma
      col = pow(clamp(col,0.0001,1.0), vec3(1.0/uGamma));

      // temperature / tint
      col.r += uTemperature * 0.25;
      col.b -= uTemperature * 0.25;
      col.g += uTint * 0.2;
      col.r -= uTint * 0.1;
      col.b -= uTint * 0.1;

      // selective color (hue-band shifts) + hue + saturation + vibrance
      vec3 hsv = rgb2hsv(clamp(col,0.0,1.0));
      float hNorm = hsv.x;
      float hShift = 0.0; float sShift = 0.0; float lShift = 0.0;
      hShift += bandWeight(hNorm,0.0/360.0)*uSelHue0;   sShift += bandWeight(hNorm,0.0/360.0)*uSelSat0;   lShift += bandWeight(hNorm,0.0/360.0)*uSelLum0;
      hShift += bandWeight(hNorm,30.0/360.0)*uSelHue1;  sShift += bandWeight(hNorm,30.0/360.0)*uSelSat1;  lShift += bandWeight(hNorm,30.0/360.0)*uSelLum1;
      hShift += bandWeight(hNorm,60.0/360.0)*uSelHue2;  sShift += bandWeight(hNorm,60.0/360.0)*uSelSat2;  lShift += bandWeight(hNorm,60.0/360.0)*uSelLum2;
      hShift += bandWeight(hNorm,120.0/360.0)*uSelHue3; sShift += bandWeight(hNorm,120.0/360.0)*uSelSat3; lShift += bandWeight(hNorm,120.0/360.0)*uSelLum3;
      hShift += bandWeight(hNorm,180.0/360.0)*uSelHue4; sShift += bandWeight(hNorm,180.0/360.0)*uSelSat4; lShift += bandWeight(hNorm,180.0/360.0)*uSelLum4;
      hShift += bandWeight(hNorm,210.0/360.0)*uSelHue5; sShift += bandWeight(hNorm,210.0/360.0)*uSelSat5; lShift += bandWeight(hNorm,210.0/360.0)*uSelLum5;
      hShift += bandWeight(hNorm,270.0/360.0)*uSelHue6; sShift += bandWeight(hNorm,270.0/360.0)*uSelSat6; lShift += bandWeight(hNorm,270.0/360.0)*uSelLum6;
      hShift += bandWeight(hNorm,300.0/360.0)*uSelHue7; sShift += bandWeight(hNorm,300.0/360.0)*uSelSat7; lShift += bandWeight(hNorm,300.0/360.0)*uSelLum7;

      hsv.x = fract(hsv.x + hShift/360.0 + uHue/360.0);
      float satBoost = uSaturation + uVibrance * (1.0 - hsv.y) + sShift/100.0;
      hsv.y = clamp(hsv.y * (1.0 + satBoost), 0.0, 1.0);
      hsv.z = clamp(hsv.z * (1.0 + lShift/100.0), 0.0, 1.0);
      col = hsv2rgb(hsv);

      // black & white mixer
      if(uBwAmount > 0.001){
        float bw = col.r*uMixR/100.0 + col.g*uMixG/100.0 + col.b*uMixB/100.0;
        col = mix(col, vec3(bw), uBwAmount);
      }

      // duotone / tritone
      if(uDuoAmount > 0.001){
        float l = dot(col, vec3(0.299,0.587,0.114));
        vec3 duo = l < 0.5 ? mix(uDuoShadow, uDuoMid, l*2.0) : mix(uDuoMid, uDuoHighlight, (l-0.5)*2.0);
        col = mix(col, duo, uDuoAmount);
      }

      // ---- 3D LUT look ----
      if(uLutAmt > 0.001){
        col = mix(col, applyLut(clamp(col, 0.0, 1.0)), uLutAmt);
      }

      // ---- toon: flat colour bands with outlines (cartoon / cel look) ----
      if(uToon.x > 0.001){
        float unit = 1.0 / (800.0 * max(uTexel.x, uTexel.y));   // pixels per 1/800 of the shorter side
        float sm = max(1.0, uToon.w * unit);
        float nB = uToon.y;
        float lo = toonLum(uv, sm);
        float bandC = toonBand(lo, nB);
        // fill: the band's brightness (a little brighter toward its top edge), keeping the colour of the pixel
        float t = clamp(lo * nB - bandC, 0.0, 1.0);
        float qL = (bandC + 0.5) / nB + 0.18 / nB * (t - 0.5);
        float colL = dot(col, vec3(0.299,0.587,0.114));
        float origL = dot(orig, vec3(0.299,0.587,0.114));
        qL += colL - origL;                       // exposure / tone changes still shift the whole look
        vec3 chroma = col / max(colL, 0.03);
        vec3 toon = chroma * max(qL, 0.0);
        float gl2 = dot(toon, vec3(0.299,0.587,0.114));
        toon = mix(vec3(gl2), toon, 1.0 + uToonSat);
        // outlines where the band changes (and strong edges)
        float wd = uToon.z * unit * 0.5;
        float outline = 0.0;
        if(wd > 0.1){
          float d = max(wd, 1.0);
          float b1 = toonBand(toonLum(uv + vec2(d, 0.0) * uTexel, sm), nB);
          float b2 = toonBand(toonLum(uv - vec2(d, 0.0) * uTexel, sm), nB);
          float b3 = toonBand(toonLum(uv + vec2(0.0, d) * uTexel, sm), nB);
          float b4 = toonBand(toonLum(uv - vec2(0.0, d) * uTexel, sm), nB);
          outline = (b1 != bandC || b2 != bandC || b3 != bandC || b4 != bandC) ? 1.0 : 0.0;
        }
        toon = mix(toon, vec3(0.0), outline);
        col = mix(col, clamp(toon, 0.0, 1.0), uToon.x);
      }

      // ---- local adjustments, applied on top of the global result ----
      float showM = 0.0;
      if(uLocalOn > 0.5){
        vec4 mkA = texture2D(uMaskA, uv);
        vec4 mkB = texture2D(uMaskB, uv);
        for(int i = 0; i < MAX_LAYERS; i++){
          vec4 A = uLA[i];
          if(A.x < 0.5) continue;
          vec4 R = uLR[i];
          float m = layerMask(A, uLG[i], R.x, uv, mkA, mkB);
          if(float(i) == uShowMask) showM = m * A.y;
          m *= A.y;
          if(m > 0.001){
            vec4 S = uLS[i];
            vec4 Tt = uLT[i];
            vec3 lc = col;
            lc *= exp2(R.y);
            float lumL = dot(lc, vec3(0.2126,0.7152,0.0722));
            lc += R.w * 0.6 * smoothstep(0.45, 1.0, lumL) + S.x * 0.6 * (1.0 - smoothstep(0.0, 0.55, lumL));
            lc = (lc - 0.5) * (1.0 + R.z) + 0.5;
            lc.r += S.z * 0.25; lc.b -= S.z * 0.25;
            lc.g += S.w * 0.2;  lc.r -= S.w * 0.1; lc.b -= S.w * 0.1;
            float grayL = dot(lc, vec3(0.299,0.587,0.114));
            lc = mix(vec3(grayL), lc, 1.0 + S.y);
            if(Tt.x > 0.001) lc += (orig - blur3) * Tt.x;
            if(Tt.y != 0.0) lc += (dot(orig, vec3(0.299,0.587,0.114)) - dot(blur3, vec3(0.299,0.587,0.114))) * Tt.y;
            if(Tt.z > 0.001) lc += bilateralDenoise(uv, orig, Tt.z) - orig;
            if(Tt.w > 0.001) lc += (blur3 - orig) * Tt.w;
            col = mix(col, lc, m);
          }
        }
      }

      // grain
      if(uGrain > 0.001){
        float n = rand(uv * vec2(1024.0,1024.0)) - 0.5;
        col += n * uGrain * 0.35;
      }

      // vignette
      if(uVignette > 0.001){
        vec2 d = uv - 0.5;
        float dist = length(d) * 1.4;
        float v = smoothstep(0.4, 1.1, dist) * uVignette;
        col *= (1.0 - v);
      }

      col = clamp(col, 0.0, 1.0);
      if(uShowMask > -0.5) col = mix(col, vec3(1.0, 0.1, 0.1), showM * 0.55);

      if(uCompareOn > 0.5){
        if(uvPlain.x < uSplitX){
          gl_FragColor = vec4(orig * inside, origA * inside);
          return;
        } else if(uvPlain.x < uSplitX + 0.0016){
          gl_FragColor = vec4(0.91,0.58,0.29,1.0);
          return;
        }
      }
      gl_FragColor = vec4(col * inside, origA * inside);
    }
  `.replace('__MAXL__', String(maxLayers));
}

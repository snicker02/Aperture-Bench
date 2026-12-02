# Aperture Bench

Browser image adjustment studio (WebGL1, no dependencies). Live: https://snicker02.github.io/Aperture-Bench/

## Features
Global light / curves / colour / selective colour / B&W / duotone / detail (bilateral denoise, sharpen, clarity) / effects, crop & straighten, presets, batch export, undo/redo, before/after compare.

**Local adjustments** (up to 8 filters per picture; 4 on low-end GPUs): radial, graduated and brush filters, each with its own exposure, contrast, highlights, shadows, saturation, temperature, tint, sharpen, clarity, denoise and blur. Filters stay attached to the picture through crop, rotate, flip and straighten, take part in undo/redo, and render at full resolution on export. Radial and graduated filters are saved in presets and applied in batch; painted (brush) masks and spot fixes belong to one picture and are left out of presets and batch.

**Color correction**: white balance picker, auto levels / color, dehaze.

**Look**: import `.cube` 3D LUTs with an amount slider.
**Toon**: cartoon / cel look. The picture is cut into flat colour bands (2-12) with black outlines where they meet, with vividness and smoothing controls. Sizes follow the image height, so the preview and the export match.

**Lens & perspective**: distortion, vertical / horizontal keystone (with auto-detect from converging lines), zoom, red / blue chromatic aberration (with auto detect), defringe, and auto horizon next to Straighten.

**Spot removal**: heal (auto-picks a matching source and colour-matches the patch) clone stamp and red-eye removal.

## Running locally
The app uses ES modules, which browsers block on `file://`. Serve the folder:

    python -m http.server 8000     # then open http://localhost:8000

## Layout
    index.html            page + panels
    css/style.css         styles
    main.js               app wiring, global pipeline, history, presets, export, batch
    engine/shaders.js     GLSL (global pipeline + local layer stack)
    engine/local.js       local layers, brush mask textures, GPU hand-off
    engine/transform.js   view <-> source coordinate mapping (crop/straighten/flip/rotate)
    engine/heal.js        heal / clone spots
    engine/dehaze.js      dark-channel transmission map
    engine/lens.js        horizon, keystone and chromatic-aberration detection
    engine/lut.js         .cube 3D LUT parser
    ui/local-ui.js        Local adjustments + Spot removal panels, on-picture handles
    snicker-ui.js         shared themes + export naming

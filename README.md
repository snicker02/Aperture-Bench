# Aperture Bench

Browser image adjustment studio (WebGL1, no dependencies). Live: https://snicker02.github.io/Aperture-Bench/

Version 2.3.0

## Features
Global light / curves / colour / selective colour / B&W / duotone / detail (bilateral denoise, sharpen, clarity) / effects, crop & straighten, presets, batch export, undo/redo, before/after compare.

**Local adjustments** (up to 8 filters per picture; 4 on low-end GPUs): radial, graduated and brush filters, each with its own exposure, contrast, highlights, shadows, saturation, temperature, tint, sharpen, clarity, denoise and blur. Filters stay attached to the picture through crop, rotate, flip and straighten, take part in undo/redo, and render at full resolution on export. Radial and graduated filters are saved in presets and applied in batch; painted (brush) masks and spot fixes belong to one picture and are left out of presets and batch.

**Color correction**: white balance picker, auto levels / color, dehaze.
**Layers**: mix and combine pictures without another program. The bench picture is the base; added pictures sit on top with blend mode, opacity, position, size and rotation. Adjustments, crop and export work on the combined picture.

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
    ui/kit-glue.js        hands the panels to snicker-kit (the shared snicker02 controls) and wires its top bar
    engine/resize.js      Lanczos-3 resize (Export size, Batch size)
    engine/layers.js      layer stack + canvas compositing (blend modes)
    engine/smart.js       layer blend-in: colour match, seamless edge, feather, detail match, shadow
    ui/layers-ui.js       Layers panel and on-picture move / resize
    snicker-ui.js         shared themes + export naming

## Controls

Desktop uses snicker-kit, the shared snicker02 controls loaded from the site root. Every panel section is listed on the left and opens as a floating palette over the picture. Drag any value left or right to change it (Shift fine, Ctrl coarse), click to type, double-click to reset. Palettes fade while you drag so you can see the picture. The top bar has Open, Presets, Export (PNG / JPG / WebP, width × height with shape-keeping presets), Undo / Redo, Reset, search, Shelf, theme and Help. Phones keep the docked picture with tabs under it.

## Changelog

- 2.3.0: **Blend in** for layers, so an added picture looks like it belongs: Auto blend, Match colour and Match light (Reinhard colour transfer towards the picture around the layer), Seamless edge (the colour step along the border is spread smoothly over the layer), Soften edge, Soften detail (blur to the picture's sharpness) and a soft Shadow.
- 2.2.0: **Layers**: add pictures on top of the one on the bench, with 16 blend modes, opacity, position, size, rotation, flips, reorder, duplicate and show/hide. Move and resize a layer by dragging and using the wheel on the picture. All adjustments, crop, local filters and export then work on the combined picture. Optionally apply the layers to every picture in Batch process (a watermark or frame).
- 2.1.1: Survives GPU context loss: the program and every texture (photo with healed spots, local-adjustment masks, curves, LUT) are rebuilt from what is kept in memory when the browser restores the context (common on phones after switching apps).
- 2.1.0: **Resize & upscale**: enlarging (Export width × height, or the new Batch size option, 1.5-4×) now uses Lanczos resampling with an optional Detail sharpen, so bigger pictures keep crisp edges instead of going soft. A Soft (browser smoothing) method is still there. Shrinking uses the same filter.
- 2.0.1: Export panel has width × height and presets that keep the picture's shape (full resolution, 2×, 50%, 25%, long edge); the render is resized to that size.
- 2.0.0: Desktop now uses snicker-kit. Floating palettes in place of the long side panel, compact drag fields, search across every setting, Presets / Export / Undo / Reset in the standard top bar. All the image processing is unchanged.
- 1.2.0: Toon, lens & perspective, spot removal, local adjustments, LUTs, dehaze.

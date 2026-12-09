/* Aperture Bench: hands the page's panels to snicker-kit (the shared snicker02 desktop controls).
   Each panel section becomes a kit section (a floating palette on desktop, a tab on phones). The kit turns every
   slider, checkbox, select and color input into a compact field that drives the original input, so main.js and
   ui/local-ui.js keep working as they are. Undo / Redo, presets, Reset, Shelf and Export are main.js's own; the kit's
   top bar drives them.
   MIT License, Copyright (c) 2026 Brad Stefanov (snicker02) */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  if (!window.SnickerKit) {
    document.body.insertAdjacentHTML('afterbegin', '<p style="padding:30px;font:15px system-ui;color:#ddd;background:#111;margin:0">The shared controls (snicker-kit.js) did not load from snicker02.github.io.</p>');
    return;
  }
  var sections = [].map.call(document.querySelectorAll('aside .ab-sec'), function (el, i) {
    return { id: el.id || ('ab' + i), title: el.getAttribute('data-title'), icon: el.getAttribute('data-icon'), el: el };
  });
  var presets = [].map.call(document.querySelectorAll('#presets button'), function (b) {
    return { name: b.textContent.trim(), run: function () { b.click(); } };
  });
  var loaded = function () { var s = window.__ab && window.__ab.state; return !!(s && s.outW); };
  var kit = window.SnickerKit.create({
    app: 'Aperture Bench', version: '2.0.1',
    viewer: $('abStage'),
    sections: sections,
    presets: presets, presetFiles: false,
    history: {
      undo: function () { $('undoBtn').click(); },
      redo: function () { $('redoBtn').click(); },
      state: function () { return { undo: !$('undoBtn').disabled, redo: !$('redoBtn').disabled }; },
      keys: false   // main.js handles Ctrl+Z / Ctrl+Y itself
    },
    actions: {
      open: function () { $('fileInput').click(); },
      reset: function () { $('resetAll').click(); },
      shelf: window.SnickerShelf ? function () { $('shelfBtn').click(); } : null
    },
    export: {
      formats: ['png', 'jpg', 'webp'], defaults: { fmt: 'jpg', q: 0.9 }, maxSize: 12000,
      source: function () { var s = window.__ab && window.__ab.state; return s && s.outW ? [s.outW, s.outH] : null; },
      run: function (o) {
        if (!loaded()) { kit.toast('Load an image first'); return; }
        var f = $('format'), q = $('quality');
        window.__abExportSize = [o.w, o.h];
        f.value = o.mime; f.dispatchEvent(new Event('change'));
        q.value = Math.round(o.quality * 100); q.dispatchEvent(new Event('input'));
        $('downloadBtn').click();
        kit.toast('Exported ' + o.w + ' × ' + o.h + ' ' + o.ext.toUpperCase());
      }
    },
    about: 'Client-side image adjustment: nothing leaves your browser. Drop or open a picture, then open any section from the list on the left. Drag values left or right; the palette fades so you can see the picture. Export renders at the picture\'s full resolution and resizes to the size you pick, keeping its shape.'
  });
  ['undoBtn', 'redoBtn'].forEach(function (id) {
    new MutationObserver(function () { kit.syncHistory(); }).observe($(id), { attributes: true, attributeFilter: ['disabled'] });
  });
  kit.syncHistory();
  // main.js opens Local adjustments when a filter is added
  var loc = $('localSec');
  if (loc) Object.defineProperty(loc, 'open', { configurable: true, get: function () { return true; }, set: function (v) { if (v) kit.openSection('localSec', true); } });
  window.__abKit = kit;
})();

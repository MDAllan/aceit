# Vendored code

`supabase.js` is @supabase/supabase-js 2.45.4 (MIT licence) bundled into one file with esbuild 0.25.0.
Rebuild it with `node tools/vendor.mjs` (needs npm and network). Review the diff of this file when you update the pinned version in that script.

`pdfjs/pdf.min.mjs` and `pdfjs/pdf.worker.min.mjs` are Mozilla pdf.js (pdfjs-dist 4.10.38, Apache License 2.0, see `pdfjs/LICENSE`), copied unchanged from the package's `build` folder by the same script.
They are loaded only by the instructor page "Make a lecture from slides (PDF)" (js/slidesimport.js), never by students, and are not in the service worker's list of files kept for offline use.

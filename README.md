# Full PDF Editor

An in-browser PDF editor that edits the page content itself, not an annotation layer on top.

- Retype text (keeps the original font where it has the letters), change font, size, colour; move or delete text
- Move, resize, replace and delete images; move, resize, recolour and delete vector shapes
- Unpack grouped content (form XObjects) to edit inside it
- Add text, images, rectangles, ellipses, lines and white-out boxes
- Reorder, rotate, duplicate, delete, insert blank or imported pages; undo/redo; download

PDFs never leave the browser. Rendering uses pdf.js, writing uses pdf-lib.

## Layout
- `src/engine.js` – content-stream parser and rewriter
- `src/app.html` – the editor UI (`/*ENGINE*/` is replaced at build time)
- `build.py` – builds `site/index.html`; run it after editing `src/` and commit the result; Netlify serves `site/` as is (see `netlify.toml`)

## Known limits
Text doesn't reflow (each line is edited on its own). Embedded subset fonts only contain letters already used, so missing letters come from a matching standard font or a font you upload. No form-field or annotation editing, no encrypted PDFs, no OCR.

## Design

The interface follows the Core design system: its colour, spacing, radius and shadow tokens are copied into `src/app.html`, and the Geist and Geist Mono variable fonts in `src/fonts/` (SIL Open Font License, see `src/fonts/LICENSE.txt`) are inlined into `site/index.html` by `build.py`.

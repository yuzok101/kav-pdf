# Kav PDF | קו PDF

A Hebrew-first browser PDF editor. Open the sample or a local file, describe an edit in Hebrew or choose an action, review the exact output, then download a separate copy. PDF processing happens in the browser. The app has no backend, accounts, analytics, or file uploads. The experimental 1.1 device draft is opt-in and stays in the current browser profile.

This is a preview, not a production release. Replacement is limited to an isolated and uniquely verifiable text run. Scans are not OCR'ed; protected, signed, malformed, and other unsafe inputs are refused. A hand-drawn mark or dated office stamp is not a digital signature. The editor does not remove hidden document information. Preview builds are not a certification of device support or accessibility.

## Build and run

Requires Node.js 22.12 or later on the 22.x line, or a newer Node.js version supported by Vite 8.

```sh
npm ci
npm run build:core       # 1.0 core, dist-core/
npm run build:preview    # 1.1 preview, dist/
```

Serve either output directory with a static HTTP server. Keep the assets beside the HTML files. Serve `.mjs` as JavaScript and `.wasm` as `application/wasm`. Open `index.html` over HTTP(S), not as a local `file:` URL. `npm run dev` starts the 1.0 development version. For the local core browser test, install Chromium with `npx playwright install chromium`, build core, and run `npm run test:core`.

## Corresponding source and notices

Kav PDF is licensed under [GNU AGPL v3 or later](LICENSE), without warranty. The source tree contains the preferred editable application source, checked-in assets, exact dependency lock and the commands used for both static builds. The deployed editor links to its source and third-party notices. Anyone may download the corresponding source without charge or an account.

- **MuPDF.js 1.28.6** (Artifex Software, AGPL-3.0-or-later): [source archive included here](upstream/mupdf-1.28.6-source.tar.gz), also [available from Artifex](https://github.com/ArtifexSoftware/mupdf-downloads/releases/download/1.28.6/mupdf-1.28.6-source.tar.gz). SHA-256 `dc85000640a45d90ca9b77b061f6ca67cce0c4d4fbecf8819647baf573eef101`. The archive includes `platform/wasm/BUILDING.md`, the native and JavaScript bindings, the WASM build scripts and third-party source. The registry build used without source modifications matches [revision `da5f5eb`](https://github.com/ArtifexSoftware/mupdf/commit/da5f5eb890d7b3fb76903160b5f7f48ba1301492). MuPDF performs rendering and PDF changes; PDF.js provides separate text extraction and validation.
- **PDF.js 6.5.438**: [exact upstream source](https://github.com/mozilla/pdf.js/commit/0a4153349dc473ba950fc17941c5ca7eda43c1de), [Apache 2.0 notice](public/licenses/PDF.js.txt).
- **bidi-js 1.1.0**: [exact upstream source](https://github.com/lojjic/bidi-js/commit/f7826ac23bf365552bf2ac3dd51296e5f3e72970), [MIT notice](public/licenses/bidi-js.txt).
- **Fonts**: `src/ui-he.ttf` is unmodified Noto Sans Hebrew Regular, distributed with the [OFL 1.1 notice](src/ui-font-notice.txt). The synthetic sample embeds this font. `src/edit-font.ttf` is a compact DejaVu Sans subset, with its [notice](src/edit-font-notice.txt) and [full editing source](upstream/fonts/DejaVuSans.ttf) included. The subset covers U+0020–007E, U+05D0–05EA, U+05F3–05F4, U+2013 and U+20AA. Third-party files retain their own licenses.
- **Font library** (`src/fonts/`, loaded only when picked): Noto Sans Hebrew (Light/Regular/Medium/SemiBold/Bold/ExtraBold/Condensed/Condensed Bold), Noto Serif Hebrew (Regular/Medium/Bold), Noto Rashi Hebrew (Regular/Bold), and Latin companions Noto Sans/Noto Serif (Regular/Bold, subset to basic Latin/digits/punctuation). All SIL OFL 1.1, notice in [public/licenses/Noto-Hebrew-OFL.txt](public/licenses/Noto-Hebrew-OFL.txt). Commercial fonts are not redistributed; replacements keep the document's original embedded font, size, weight and colour by default.

import { buildSync } from 'esbuild'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'

// The pinned rich-text library builds its whole schema again for every text it turns into
// HTML, and tldraw asks for that once to measure each text shape and once to draw it. The
// schema depends only on the list of extensions, which tldraw keeps as one constant, so keep
// one schema for each list. The build fails if the pinned source no longer reads as expected.
const schema_built_each_time = `function generateHTML(doc, extensions) {
\tconst schema = getSchema(extensions);`
const schema_kept = `const schemas_kept = /* @__PURE__ */ new WeakMap();
function generateHTML(doc, extensions) {
\tlet schema = schemas_kept.get(extensions);
\tif (schema === void 0) schemas_kept.set(extensions, schema = getSchema(extensions));`

// The pinned editor rewrites one hidden element before every measurement. On a sheet of
// repeated labels this makes the browser lay out the same words hundreds of times in a row.
// Mount a short label for one synchronous batch. A view measured in slices
// can also reuse eight detached labels, always keyed by markup and styles.
// Read each rectangle and scroll width live for changes to font or layout.
const label_rewritten = `  measureHtml(html, opts) {
    const { elm } = this;
    const restoreStyles = this.setElementStyles(elm, this.getMeasureStyles(opts));
    try {
      elm.innerHTML = html;`
const label_kept = `  measurementLabels = new Map();
  prepareText(html, opts) {
    if (html.length <= 1024) this.prepareLabel(html, this.getMeasureStyles(opts), 1200);
  }
  prepareLabel(html, styles, batch) {
    const labels = this.measurementLabels;
    const key = JSON.stringify([html, styles]);
    if (labels.has(key)) return labels.get(key);
    const limit = batch ?? 8;
    if (labels.size >= limit) return;
    const pass = batch === undefined ? view_labels(this.editor) : undefined;
    let label = pass?.get(key);
    if (!label) {
      label = this.createMeasurementEl();
      this.setElementStyles(label, styles);
      label.innerHTML = html;
      if (pass && pass.size < limit) pass.set(key, label);
    }
    this.editor.getContainer().appendChild(label);
    if (!labels.size) {
      queueMicrotask(() => {
        for (const label of labels.values()) label.remove();
        labels.clear();
      });
    }
    labels.set(key, label);
    return label;
  }
  measureHtml(html, opts) {
    const styles = this.getMeasureStyles(opts);
    const kept = html.length <= 1024 && !opts.otherStyles && this.prepareLabel(html, styles);
    const elm = kept || this.elm;
    const restoreStyles = kept ? () => {} : this.setElementStyles(elm, styles);
    try {
      if (!kept) elm.innerHTML = html;`

// The pinned sync client sends a page's changes, and takes in the board's, once a second
// while no other page shows a cursor in the room, and thirty times a second otherwise. Nobody
// shows a cursor on this board, and a pen stroke is watched on the Mac as it is drawn, so
// both go at the screen's pace, as they did before the library drew that distinction.
const sync_paced = `const SOLO_MODE_FPS = 1;
const COLLABORATIVE_MODE_FPS = 30;`
const sync_prompt = `const SOLO_MODE_FPS = 60;
const COLLABORATIVE_MODE_FPS = 60;`

// The pinned canvas draws a pattern fill from small pictures, one for each doubling of zoom
// up to its furthest zoom in divided by its furthest zoom out. This board zooms far out to
// hold a large drawing whole, which asks for pictures tens of thousands of pixels wide; the
// browser refuses, and every pattern is left a flat tint. A pattern is never drawn larger
// than the furthest zoom in, so that is as far as the pictures need to go.
const patterns_by_range = 'return last(steps) / steps[0];'
const patterns_by_zoom_in = 'return last(steps);'

// The pinned export copies the computed style of every element of each label into its picture.
// It reads them through the typed object model, which makes an object for each of several
// hundred properties: a page of 720 labels held the stage's main thread for a second, most of
// it there. The plain strings the same library reads where that model is missing come in a
// quarter of the time in Chromium and half in WebKit, and the picture is the same to the
// pixel. Defaults are read the same way, as each value is compared with its default.
const styles_typed = `function styleFromElement(element, { defaultStyles, parentStyles }) {
  if (element.computedStyleMap) {
    return styleFromComputedStyleMap(element.computedStyleMap(), { defaultStyles, parentStyles });
  }
  return styleFromComputedStyle(getComputedStyle(element), { defaultStyles, parentStyles });`
const styles_plain = `function styleFromElement(element, { defaultStyles, parentStyles }) {
  return styleFromComputedStyle(getComputedStyle(element), { defaultStyles, parentStyles });`
const defaults_typed =
  'existing = element.computedStyleMap ? ' +
  'styleFromComputedStyleMap(element.computedStyleMap(), defaultStyleReadOptions) : ' +
  'styleFromComputedStyle(getComputedStyle(element), defaultStyleReadOptions);'
const defaults_plain =
  'existing = styleFromComputedStyle(getComputedStyle(element), defaultStyleReadOptions);'

// Every key of a style object is also every method and spelling of each property. Its list
// holds just the properties.
const style_keys = `  for (const property in style) {`
const style_listed = `  for (let index = 0; index < style.length; index++) {
    const property = style.item(index);`

// It also reads every label in one task, and goes straight on to fetch what their styles name,
// with no turn for the page between. Reading now gives the page its turn about every 8 ms, and
// fetching has a turn of its own, so a picture drawn while the board is in use holds a frame, a
// stroke or a tap only briefly.
const reads_at_once = `    for (const el of foreignObjectChildren) {
      styleEmbedder.readRootElementStyles(el);
    }
    await styleEmbedder.fetchResources();`
const reads_taking_turns = `    const labels = detach ? new PreviewLabels() : null;
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
    let turned_ms = performance.now();
    for (const el of foreignObjectChildren) {
      if (!labels?.repeated(el)) styleEmbedder.readRootElementStyles(el);
      if (performance.now() - turned_ms < 8) continue;
      await background_turn();
      signal?.throwIfAborted();
      turned_ms = performance.now();
    }
    await turn();
    signal?.throwIfAborted();
    await styleEmbedder.fetchResources();
    await turn();
    signal?.throwIfAborted();`

// Keep a thumbnail's cancellation signal all the way to the last draw. In WebKit
// the image waits before painting. Dismissing Pages during that wait used to
// leave a two-second layout of a page of long notes on the drawing thread.
const image_file = '/@tldraw/editor/dist-esm/lib/exports/getSvgAsImage.mjs'
// The SDK preloads a PNG a second time for transparent hit testing. An
// anonymous CORS request cannot reuse the same-origin image the canvas
// just decoded in WebKit. The URL of a board picture always starts here.
const alpha_file = '/tldraw/dist-esm/lib/shapes/image/ImageAlphaCache.mjs'
const alpha_same_image = () =>
  source_changed('alpha-same-image', alpha_file,
    [
      '  img.crossOrigin = "anonymous";',
      '  if (!url.startsWith("/api/picture?")) img.crossOrigin = "anonymous";',
    ],
    [
      'const MAX_SIZE = 256;',
      'import { picture_alpha } from "/src/client/canvas_blob_worker.ts";\nconst MAX_SIZE = 256;',
    ],
    // Keep the SDK's cache key, resampling, alpha threshold and crop logic.
    // Reading pixels from a canvas can stall WebKit even for a 256 px mask.
    [
      '    const canvas = getOffscreenCanvas(w, h);',
      `    if (bitmap) {
      const alphas = await picture_alpha(bitmap, w, h);
      if (alphas) {
        alphaCache.set(key, { width: w, height: h, alphas });
        return;
      }
      bitmap = null;
    }
    const canvas = getOffscreenCanvas(w, h);`,
    ],
  )
// The SDK caches image exports by asset. A null result must not make
// every later export omit a picture or let a partial preview reach the board.
const export_picture = () =>
  source_changed(
    'export-picture',
    '/tldraw/dist-esm/lib/shapes/image/ImageShapeUtil.mjs',
    [
      '  const blob = await response.blob();',
      `  const blob = await response.blob();
  if (url.startsWith("/api/picture?") &&
    (!response.ok || !blob.size || blob.type !== "image/png")) return null;`,
    ],
    [
      '    if (!src) return null;\n    return /* @__PURE__ */ jsx(SvgImage,',
      `    if (!src) {
      if (typeof asset.props.src !== "string" || !asset.props.src.startsWith("/api/picture?")) {
        return null;
      }
      if (imageSvgExportCache.items.get(asset) === promise) imageSvgExportCache.items.delete(asset);
      throw new Error("Missing board picture");
    }
    return /* @__PURE__ */ jsx(SvgImage,`,
    ],
  )

const editor_file = '/@tldraw/editor/dist-esm/lib/editor/Editor.mjs'
// Let each shape stop its own native media work when its export is
// cancelled. An editor can still be showing the same video on screen.
const shape_signal = () =>
  source_changed(
    'shape-signal',
    '/@tldraw/editor/dist-esm/lib/exports/getSvgJsx.mjs',
    ['waitUntil: exportDelay.waitUntil', 'waitUntil: exportDelay.waitUntil, signal: opts.signal'],
    ['function SvgExport({', 'function SvgExport({ signal,'],
    ['async resolveAssetUrl(assetId, width)', 'signal, async resolveAssetUrl(assetId, width)'],
    ['scale, pixelRatio, editor]', 'scale, pixelRatio, editor, signal]'],
  )
// An export can be cancelled at any yield. Check at the point of resumption,
// before building the next tree or serializing it for the browser.
function resumed(wait: string, signal = 'opts.signal'): Passage {
  return [wait, wait + '\n    ' + signal + '?.throwIfAborted();']
}

const image_signal = () =>
  source_changed(
    'image-signal',
    editor_file,
    resumed('async getSvgElement(shapes, opts = {}) {'),
    [
      'return exportToSvg(this, ids, opts);',
      'opts.signal?.throwIfAborted(); return opts.atRest ? opts.atRest(() => exportToSvg(this, ids, opts)) : exportToSvg(this, ids, opts);',
    ],
    resumed('const result = await this.getSvgElement(shapes, opts);'),
    resumed('const result = await this.getSvgString(shapes, withDefaults);'),
    ['type: withDefaults.format,', 'type: withDefaults.format, signal: withDefaults.signal,'],
  )
const image_cancel = () =>
  source_changed('image-cancel', image_file,
    [
      'renderSvgToCanvas(svgString, clampedWidth, clampedHeight);',
      'renderSvgToCanvas(svgString, clampedWidth, clampedHeight, options.signal);',
    ],
    [
      'function renderSvgToCanvas(svgString, width, height) {',
      'function renderSvgToCanvas(svgString, width, height, signal) {',
    ],
    ['    image.src = svgUrl;', '    if (signal?.aborted) resolve(null); else image.src = svgUrl;'],
    [
      '      const canvas = getGlobalDocument().createElement("canvas");',
      `      if (signal?.aborted) return resolve(null);
      const canvas = getGlobalDocument().createElement("canvas");`,
    ],
  )

type Passage = readonly [from: string, to: string]

// Replaces passages of one pinned library file. The build fails if the file is not seen, or
// no longer reads as expected.
function source_changed(name: string, file: string, ...passages: Passage[]): Plugin {
  let applied = false
  return {
    name,
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes(file)) return null

      for (const [from, to] of passages) {
        if (code.split(from).length !== 2)
          this.error(`${name}: ${file} no longer reads as expected.`)

        code = code.replace(from, () => to)
      }

      applied = true
      return { code, map: null }
    },
    buildEnd() {
      if (!applied) this.error(`${name}: ${file} was not seen.`)
    },
  }
}

const tiptap_file = '/@tiptap/core/dist/index.js'
const text_file = '/@tldraw/editor/dist-esm/lib/editor/managers/TextManager/TextManager.mjs'
const sync_file = '/@tldraw/sync-core/dist-esm/lib/TLSyncClient.mjs'
// StageCanvas mounts the editor and its event layer right away. Let it defer
// just the list of shapes to a transition, using the canvas's existing switch.
const canvas_file = '/@tldraw/editor/dist-esm/lib/components/default-components/DefaultCanvas.mjs'
const stage_shapes = () =>
  source_changed('stage-shapes', canvas_file,
    ['function DefaultCanvas({ className }) {', 'function DefaultCanvas({ className, hold }) {'],
    ['hideShapes ? null :', 'hideShapes || hold ? null :'],
  )
const patterns_file = '/tldraw/dist-esm/lib/shapes/shared/defaultStyleDefs.mjs'
const embedder_file = '/@tldraw/editor/dist-esm/lib/exports/StyleEmbedder.mjs'
const export_file = '/@tldraw/editor/dist-esm/lib/exports/exportToSvg.mjs'
const rich_text_schema_kept = () =>
  source_changed('rich-text-schema-kept', tiptap_file, [schema_built_each_time, schema_kept])
const view_import = 'import { view_labels } from "/src/client/views_measure.ts";'
const labels_kept = () =>
  source_changed(
    'labels-kept',
    text_file,
    ['class TextManager extends', view_import + '\nclass TextManager extends'],
    [label_rewritten, label_kept],
  )
const sync_at_screen_pace = () =>
  source_changed('sync-at-screen-pace', sync_file, [sync_paced, sync_prompt])
// The first WebKit canvas readback can take over a second even on a
// completely empty board. Mount the SDK's own tiles at the first fill
// that needs them. An SVG export already has its own vector definition.
const pattern_signal = 'import { pattern_needed } from "/src/client/canvas_patterns.ts";'
const patterns_drawn = () =>
  source_changed(
    'patterns-drawn',
    patterns_file,
    [patterns_by_range, patterns_by_zoom_in],
    [
      'function PatternFillDefForCanvas() {',
      `${pattern_signal}
function PatternFillDefForCanvas() {
  const editor = useEditor();
  const used = useValue("pattern", () => pattern_needed(editor).get(), [editor]);
  return used ? jsx(PatternTiles, {}) : null;
}
function PatternTiles() {`,
    ],
  )
const patterns_requested = () =>
  source_changed(
    'patterns-requested',
    '/tldraw/dist-esm/lib/shapes/shared/PatternFill.mjs',
    ['function PatternFill({', `${pattern_signal}
import { useLayoutEffect } from "react";
function PatternFill({`],
    [
      '  const svgExport = useSvgExportContext();',
      `  const svgExport = useSvgExportContext();
  useLayoutEffect(() => {
    if (!svgExport) pattern_needed(editor).set(true);
  }, [editor, svgExport]);`,
    ],
  )
const turn_import = 'import { background_turn } from "/src/client/after_paint.ts";'

// Writing the collected styles in one turn ran straight into serialization.
// On a slower CPU those two tasks paused a dense desktop for over 700 ms.
// Use the same budget as the reads, including the final long write.
const writes_in_turns = `  async embedStyles(signal) {
    let turned_ms = performance.now();`
const yield_after_write = `        style.fontKerning = "normal";
      }
      if (performance.now() - turned_ms < 8) continue;
      await background_turn();
      signal?.throwIfAborted();
      turned_ms = performance.now();`

const styles_read_plain = () =>
  source_changed(
    'styles-read-plain',
    embedder_file,
    [styles_typed, styles_plain],
    [defaults_typed, defaults_plain],
    [style_keys, style_listed],
    ['const NO_STYLES = {};', turn_import + '\nconst NO_STYLES = {};'],
    ['  embedStyles() {', writes_in_turns],
    ['        style.fontKerning = "normal";\n      }', yield_after_write],
    // The pinned URL matcher begins with a case-insensitive literal "url".
    // Avoid allocating its iterator and arrays for every other property.
    [
      'const urlMatches = parseCssValueUrls(value);',
      'if (!/url/i.test(value)) continue;\n          const urlMatches = parseCssValueUrls(value);',
    ],
  )
// The SDK's export deadline resolves even if the pictures are still in
// line. Until every shape mounts its SVG is empty. Optional styles may be
// late, but an empty drawing must never be published under a current hash.
const mounted_shapes = () =>
  source_changed(
    'mounted-shapes',
    '/@tldraw/editor/dist-esm/lib/exports/getSvgJsx.mjs',
    [
      'const initialEffectPromise = promiseWithResolve();',
      'let mounted = false;\n  const initialEffectPromise = promiseWithResolve();',
    ],
    [
      'onMount: initialEffectPromise.resolve,',
      'onMount: () => { mounted = true; initialEffectPromise.resolve(); },',
    ],
    ['return { jsx: svg,', 'return { mounted: () => mounted, jsx: svg,'],
  )

// The canvas and its pinned exporter yield through the same scheduler.
const labels_import = 'import { PreviewLabels } from "/src/client/preview_labels.ts";'
const style_import = 'import { StyleEmbedder } from "./StyleEmbedder.mjs";'
const styles_read_in_turns = () =>
  source_changed(
    'styles-read-in-turns',
    export_file,
    [style_import, [turn_import, labels_import, style_import].join('\n')],
    // A dismissed list must stop before reading styles, fetching fonts
    // or serializing a detached SVG, even if a shape was awaiting a frame.
    resumed('await Promise.resolve();'),
    [
      'await result.exportDelay.resolve();',
      `await result.exportDelay.resolve();
    opts.signal?.throwIfAborted();
    if (!result.mounted()) throw new Error("The drawing has not mounted.");`,
    ],
    // Measure against the real board first. Once the styles have been read,
    // a preview can finish detached. A sheet appended to a live SVG would
    // force another style pass and repaint on the entire stage.
    ['container.removeChild(renderTarget);', 'renderTarget.remove();'],
    [
      'await applyChangesToForeignObjects(svg);',
      `const detach = opts.preview ? () => renderTarget.remove() : undefined;
    await applyChangesToForeignObjects(svg, opts.signal, detach);`,
    ],
    resumed('await Promise.all(foreignObjectChildren.map((el) => embedMedia(el)));', 'signal'),
    resumed('const fontCss = await styleEmbedder.getFontFaceCss();', 'signal'),
    [
      'function applyChangesToForeignObjects(svg)',
      'function applyChangesToForeignObjects(svg, signal, detach)',
    ],
    [reads_at_once, reads_taking_turns],
    [
      'const pseudoCss = styleEmbedder.embedStyles();',
      `detach?.();
    const pseudoCss = await styleEmbedder.embedStyles(signal);
    signal?.throwIfAborted();
    await labels?.apply(svg, signal);`,
    ],
  )

// Text is most of the app, and the iPad fetches it over the tailnet the first time it opens a
// build. Each script, stylesheet and page is written again beside itself, compressed as small
// as it goes, for the board to serve to any browser that says it can read it.
const compressible = /\.(js|css|html|svg|json)$/
const compress_bytes_min = 1024
const brotli = promisify(zlib.brotliCompress)
const gzip = promisify(zlib.gzip)

// Compress at most two files at a time, largest first. Keep both production
// encodings and their full quality. A failed write must fail the build.
async function compress(files: { file: string; size: number }[]) {
  const quality = { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 }
  while (files.length > 0) {
    const { file } = files.pop()!
    const bytes = fs.readFileSync(file)
    const [br, gz] = await Promise.all([
      brotli(bytes, { params: quality }), gzip(bytes, { level: 9 }),
    ])
    fs.writeFileSync(`${file}.br`, br)
    fs.writeFileSync(`${file}.gz`, gz)
  }
}

function precompressed(): Plugin {
  let directory = ''
  return {
    name: 'precompressed',
    apply: 'build',
    configResolved(config) {
      directory = path.resolve(config.root, config.build.outDir)
    },
    async closeBundle() {
      const pending = [directory]
      const files: { file: string; size: number }[] = []

      while (pending.length > 0) {
        const current = pending.pop() as string

        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          const file = path.join(current, entry.name)

          if (entry.isDirectory()) pending.push(file)

          if (!entry.isFile() || !compressible.test(entry.name)) continue

          const { size } = fs.statSync(file)
          if (size >= compress_bytes_min) files.push({ file, size })
        }
      }
      files.sort((a, b) => a.size - b.size)
      await Promise.all([compress(files), compress(files)])
    },
  }
}

// The page's first script only waits for the first picture and then fetches the app (main.ts), so
// the page itself names the app's scripts, for a first visit to fetch them all in one round. It
// also names every file of the build the app may ask for, which a device keeps together with
// the page (public/sw.js): a page kept without one could not open a board once the computer runs
// a newer build.
const app_module = 'src/client/main_app.tsx'
function app_named(): Plugin {
  return {
    name: 'app-named',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle, filename }) {
        if (!filename.endsWith('/index.html')) return html
        if (bundle === undefined) throw new Error('app-named: the page is built with its bundle')

        const chunks = Object.values(bundle).filter((file) => file.type === 'chunk')
        const app = chunks.find((one) => one.moduleIds.some((id) => id.endsWith(app_module)))
        if (app === undefined) throw new Error('app-named: ' + app_module + ' has no chunk')

        const first = new Set<string>()
        const later = new Set<string>()
        const styles = new Set<string>()
        const walk = (name: string, into: Set<string>, all: boolean) => {
          const chunk = chunks.find((one) => one.fileName === name)
          if (chunk === undefined || into.has(name)) return

          into.add(name)
          const css = chunk.viteMetadata?.importedCss ?? []
          if (!all) for (const file of css) styles.add(file)
          const next = all ? [...chunk.imports, ...chunk.dynamicImports] : chunk.imports
          for (const file of next) walk(file, into, all)
        }
        walk(app.fileName, first, false)
        walk(app.fileName, later, true)
        const assets = Object.keys(bundle).filter((name) => kept_assets.test(name))
        const kept = [...new Set([...later, ...styles, ...assets])].sort()
        const link = (name: string) => `<link rel="modulepreload" crossorigin href="/${name}">`
        const style = (name: string) =>
          `<link rel="stylesheet" crossorigin data-app href="/${name}">`
        const names = kept.map((name) => '/' + name).join(' ')
        const bare = html.replace(/\s*<link rel="(?:stylesheet|modulepreload)"[^>]*>/g, '')
        return bare.replace(
          '</head>',
          () =>
            [...[...first].map(link), ...[...styles].map(style)].map((l) => `  ${l}\n  `).join('') +
            `  <meta name="yink-files" content="${names}">\n  </head>`,
        )
      },
    },
  }
}
// The canvas's stylesheet and the faces of the app's own words, in the letters of English.
const kept_assets = /^assets\/(?:tldraw-[^/]+\.css|(?:figtree|newsreader|atkinson)[^/]*-latin-[^/]+\.woff2)$/

// A preview gets its own React and the same type and color tokens. Put these
// only into the compiler worker, fetched on Play. The sandbox imports nothing.
function live_assets() {
  const runtime = buildSync({
    entryPoints: ['src/client/live_runtime.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'YinkLive',
    define: { 'process.env.NODE_ENV': '"production"' },
    minify: true,
    write: false,
  }).outputFiles[0]!.text
  const tokens = ['styles', 'type'].map((name) => {
    const text = fs.readFileSync('src/client/' + name + '.css', 'utf8')
    return text.match(/:root\s*\{[^}]+\}/)![0]
  }).join('\n')
  // The Paper file splits each app font into size, leading and weight.
  const role = /--text-([a-z-]+): (\d+) ([\d.]+rem) \/ ([\d.]+rem)/g
  const paper = Array.from(tokens.matchAll(role), ([, name, weight, size, line]) =>
    `--text-${name}:${size};--weight-${name}:${weight};--leading-${name}:${line};`,
  ).join('')
  const fonts = 'node_modules/@fontsource-variable/figtree/files/'
  const font = fs.readFileSync(fonts + 'figtree-latin-wght-normal.woff2').toString('base64')
  const style = tokens + '#root{' + paper + '}' +
    '@font-face{font-family:"Figtree Variable";font-weight:300 900;' +
    'src:url(data:font/woff2;base64,' + font + ') format("woff2")}' +
    'body{margin:0;color:var(--ink);font:var(--text-body);background:var(--sheet)}' +
    'html,body,#root{height:100%}button,input,textarea,select{font:inherit}'
  return { __LIVE_RUNTIME__: JSON.stringify(runtime), __LIVE_STYLE__: JSON.stringify(style) }
}

// The client is always served as a production build by the board server.
// There is no dev server: one process, one port.
export default defineConfig({
  define: live_assets(),
  plugins: [
    react(),
    rich_text_schema_kept(),
    labels_kept(),
    stage_shapes(),
    alpha_same_image(),
    export_picture(),
    image_signal(),
    shape_signal(),
    image_cancel(),
    sync_at_screen_pace(),
    patterns_drawn(),
    patterns_requested(),
    styles_read_plain(),
    mounted_shapes(),
    styles_read_in_turns(),
    app_named(),
    precompressed(),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4096,

    // The board's page, and the page of a board kept as a file, which needs no board server.
    rollupOptions: {
      input: { index: 'index.html', demo: 'demo.html' },
      output: {
        // React apart from the canvas, which the demo would otherwise bind it to.
        manualChunks: (id) =>
          /node_modules\/(?:react|react-dom|scheduler)\//.test(id) ? 'react' : undefined,
      },
    },
  },
})

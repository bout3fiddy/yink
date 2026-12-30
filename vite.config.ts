import { buildSync } from 'esbuild'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'

const schema_built_each_time = `function generateHTML(doc, extensions) {
\tconst schema = getSchema(extensions);`
const schema_kept = `const schemas_kept = /* @__PURE__ */ new WeakMap();
function generateHTML(doc, extensions) {
\tlet schema = schemas_kept.get(extensions);
\tif (schema === void 0) schemas_kept.set(extensions, schema = getSchema(extensions));`

const label_rewritten = `  measureHtml(html, opts) {
    const { elm } = this;
    const restoreStyles = this.setElementStyles(elm, this.getMeasureStyles(opts));
    try {
      elm.innerHTML = html;`
const label_kept = `  measurementLabels = new Map();
  prepareText(html, opts) {
    if (html.length <= 1024) this.prepareLabel(html, this.getMeasureStyles(opts), 4096);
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

const sync_paced = `const SOLO_MODE_FPS = 1;
const COLLABORATIVE_MODE_FPS = 30;`
const sync_prompt = `const SOLO_MODE_FPS = 60;
const COLLABORATIVE_MODE_FPS = 60;`

const patterns_by_range = 'return last(steps) / steps[0];'
const patterns_by_zoom_in = 'return last(steps);'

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

const style_keys = `  for (const property in style) {`
const style_listed = `  for (let index = 0; index < style.length; index++) {
    const property = style.item(index);`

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

const image_file = '/@tldraw/editor/dist-esm/lib/exports/getSvgAsImage.mjs'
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
const shape_signal = () =>
  source_changed(
    'shape-signal',
    '/@tldraw/editor/dist-esm/lib/exports/getSvgJsx.mjs',
    ['waitUntil: exportDelay.waitUntil', 'waitUntil: exportDelay.waitUntil, signal: opts.signal'],
    ['function SvgExport({', 'function SvgExport({ signal,'],
    ['async resolveAssetUrl(assetId, width)', 'signal, async resolveAssetUrl(assetId, width)'],
    ['scale, pixelRatio, editor]', 'scale, pixelRatio, editor, signal]'],
  )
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
    [
      'const urlMatches = parseCssValueUrls(value);',
      'if (!/url/i.test(value)) continue;\n          const urlMatches = parseCssValueUrls(value);',
    ],
  )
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

const labels_import = 'import { PreviewLabels } from "/src/client/preview_labels.ts";'
const style_import = 'import { StyleEmbedder } from "./StyleEmbedder.mjs";'
const styles_read_in_turns = () =>
  source_changed(
    'styles-read-in-turns',
    export_file,
    [style_import, [turn_import, labels_import, style_import].join('\n')],
    resumed('await Promise.resolve();'),
    [
      'await result.exportDelay.resolve();',
      `await result.exportDelay.resolve();
    opts.signal?.throwIfAborted();
    if (!result.mounted()) throw new Error("The drawing has not mounted.");`,
    ],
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

const compressible = /\.(js|css|html|svg|json)$/
const compress_bytes_min = 1024
const brotli = promisify(zlib.brotliCompress)
const gzip = promisify(zlib.gzip)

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
const kept_assets = /^assets\/(?:tldraw-[^/]+\.css|(?:figtree|newsreader|atkinson)[^/]*-latin-[^/]+\.woff2)$/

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

    rollupOptions: {
      input: { index: 'index.html', demo: 'demo.html' },
      output: {
        manualChunks: (id) =>
          /node_modules\/(?:react|react-dom|scheduler)\//.test(id) ? 'react' : undefined,
      },
    },
  },
})

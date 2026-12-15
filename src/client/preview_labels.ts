// The SDK inlines hundreds of computed properties on every label. For the
// pinned RichTextSVG's plain paragraph, only three elements carry style.
// Match their inputs and measured layout within a single SVG. Keep every
// other subtree, including marked text, lists and blocks, on the full path.
import { assert } from '../shared/assert'
import { background_turn } from './after_paint'

const styles_max = 128
const copies_max = 4096
type Label = [Element, Element, Element]

function paragraph(root: Element): Label | null {
  const parent = root.parentElement
  const body = root.firstElementChild
  const text = body?.firstElementChild
  if (parent?.getAttribute('class') !== 'tl-export-embed-styles tl-rich-text tl-rich-text-svg') {
    return null
  }
  if (root.localName !== 'div' || body?.localName !== 'div' || text?.localName !== 'p') return null
  if (root.childNodes.length !== 1 || body.childNodes.length !== 1) return null
  if (text.childNodes.length !== 1 || text.firstChild?.nodeType !== Node.TEXT_NODE) return null
  if (text.attributes.length !== 1 || text.getAttribute('dir') !== 'auto') return null
  if (root.attributes.length !== 1 || !root.hasAttribute('style')) return null
  if (body.attributes.length !== 1 || !body.hasAttribute('style')) return null
  return [root, body, text]
}

function geometry(element: Element) {
  const style = getComputedStyle(element)
  return [element.getAttribute('style'), style.width, style.height, style.direction, style.color]
}

export class PreviewLabels {
  private readonly samples = new Map<string, Label>()
  private readonly copies: [Label, Label][] = []

  repeated(root: Element): boolean {
    if (this.copies.length >= copies_max) return false
    const label = paragraph(root)
    if (!label) return false
    const key = JSON.stringify(label.map(geometry))
    const sample = this.samples.get(key)
    if (sample) {
      this.copies.push([sample, label])
      return true
    }
    if (this.samples.size < styles_max) this.samples.set(key, label)
    return false
  }

  // Wait until the SDK has resolved fonts and written the original.
  // Leave the words and their order exactly where the SDK put them.
  async apply(svg: SVGSVGElement, signal?: AbortSignal) {
    signal?.throwIfAborted()
    assert(!svg.isConnected, 'shared preview rules belong only to a detached SVG')
    if (!this.copies.length) return
    const names = new Map<Element, string>()
    const css: string[] = []
    let at = performance.now()
    for (const [sample, label] of this.copies) {
      for (const [index, original] of sample.entries()) {
        const style = original.getAttribute('style')
        if (!style) continue
        const copy = label[index]!
        let name = names.get(original)
        if (!name) {
          if (!safe_declarations(style)) {
            copy.setAttribute('style', style)
            continue
          }
          name = 'yink-export-' + names.size
          names.set(original, name)
          css.push('.' + name + '{' + style + '}')
        }
        copy.removeAttribute('style')
        copy.classList.add(name)
      }
      if (performance.now() - at < 8) continue
      await background_turn()
      signal?.throwIfAborted()
      at = performance.now()
    }
    signal?.throwIfAborted()
    if (css.length) {
      const sheet = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'style')
      sheet.textContent = css.join('\n')
      svg.prepend(sheet)
    }
  }
}

export function safe_declarations(style: string) {
  if (/url|var\(|\/\*/i.test(style)) return false
  return /^[a-z0-9 ,.#%:;()_+/-]+$/i.test(style)
}

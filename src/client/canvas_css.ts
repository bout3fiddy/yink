// The canvas's stylesheet, which only a board needs. The app's rules are written over it, so it
// goes before them in the page whenever it comes.

import { assert } from '../shared/assert'
import href from 'tldraw/tldraw.css?url'

let asked: Promise<void> | null = null

// Resolves once its rules apply, or it could not be had: the board is then shown without it,
// as it would be with any stylesheet the network lost.
export function canvas_css(): Promise<void> {
  asked ??= new Promise((done) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.onload = () => done()
    link.onerror = () => {
      link.remove()
      asked = null
      done()
    }
    document.head.prepend(link)
    assert(document.head.firstElementChild === link, "the app's own rules follow the canvas's")
  })
  return asked
}

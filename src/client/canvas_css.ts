import { assert } from '../shared/assert'
import href from 'tldraw/tldraw.css?url'

let asked: Promise<void> | null = null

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

// What a page is told of how a thing is drawn. The stylesheets are not in the page, so what no
// style of its own says is answered as a browser would for a thing without any: never with nothing,
// which Safari does not do.

import type { PageWindow } from './dom'
import type { Look } from './styles'

const plain: Record<string, string> = {
  'line-height': 'normal', 'letter-spacing': 'normal', 'font-size': '16px', 'font-style': 'normal',
  'font-weight': '400', 'font-family': 'sans-serif', opacity: '1', transform: 'none',
  'transform-origin': '0px 0px', 'max-width': 'none', 'max-height': 'none', position: 'static',
  'overflow-x': 'visible', 'overflow-y': 'visible', overflow: 'visible', display: 'block',
  visibility: 'visible', 'text-align': 'start', direction: 'ltr', color: 'rgb(0, 0, 0)',
  'background-color': 'rgba(0, 0, 0, 0)', 'scroll-behavior': 'auto', 'z-index': 'auto',
}
const lengths = /^(padding|margin|border|gap|row-gap|column-gap|inset|top|right|bottom|left)/

const css_name = (name: string) => name.replace(/[A-Z]/g, (one) => `-${one.toLowerCase()}`)

export function computed_make(window: PageWindow, look: () => Look) {
  const own_get = window.getComputedStyle.bind(window)
  return (element: never) => {
    const own = own_get(element)
    const value = (name: string): string => {
      const said = own.getPropertyValue(name)
      if (name === 'display' || name === 'visibility') {
        if (!look().drawn(element)) return name === 'display' ? 'none' : 'hidden'
      }
      if (name.startsWith('--') && said === '') return look().named(name)
      return said !== '' ? said : plain[name] ?? (lengths.test(name) ? '0px' : '')
    }
    return new Proxy(own, {
      get: (target, name) => {
        if (name === 'getPropertyValue') return value
        const found = Reflect.get(target, name, target) as unknown
        if (typeof found === 'function') return found.bind(target)
        return typeof name === 'string' && (found === '' || name === 'display' ||
          name === 'visibility') ? value(css_name(name)) : found
      },
    })
  }
}

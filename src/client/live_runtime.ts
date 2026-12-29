// Vite bundles this entry and React for the preview document. The parent
// never imports it. No provider, network access or board actions are exposed.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import {
  live_message, live_event_budget, still_edge_max, still_chars_max,
  live_clip, live_error_code_points_max,
} from './live_frame_messages'

type Program = (
  react: typeof React,
  load: (name: string) => typeof React,
  exports: { default?: React.ElementType },
  tick: (line: number) => void,
) => void

const per_turn_max = 100_000
let steps = 0

function tick(line: number) {
  if (steps === 0) setTimeout(() => { steps = 0 }, 0)
  if (++steps > per_turn_max) throw Error('Line ' + line + '. Loop limit reached.')
}

function load(name: string) {
  if (name !== 'react') throw Error('Only react can be imported.')
  return React
}

export function start(code: string, data: unknown, key: string) {
  const report = (message: object) => parent.parent.postMessage({ ...message, key }, '*')
  const fail = (message: string) =>
    report({ kind: 'error', message: live_clip(message, live_error_code_points_max) })
  window.addEventListener('error', (event) => {
    event.preventDefault()
    const stack = String(event.error?.stack ?? '').slice(0, 4096)
    const line = /Component\.tsx:(\d+)/.exec(stack)?.[1]
    fail((line ? 'Line ' + line + '. ' : '') + event.message)
  })
  window.addEventListener('unhandledrejection', (event) => {
    event.preventDefault()
    fail(String(event.reason?.message ?? event.reason))
  })
  // Do not turn normal links, drag navigation or a form submission into a page load.
  for (const type of ['click', 'auxclick', 'dragover', 'drop', 'submit']) {
    addEventListener(type, (event) => {
      if (!type.endsWith('click') || event.composedPath().some((el) => {
        return el instanceof Element && el.matches('a,area')
      })) event.preventDefault()
    }, true)
  }
  const take = live_event_budget()
  const onEvent = (name: string, value: unknown = null) => {
    if (!take()) throw Error('Too many component events.')
    const event = live_message({ kind: 'event', name, value, key }, key)
    if (event) report(event)
  }
  function run(program: Program) {
    const exports: { default?: React.ElementType } = {}
    program(React, load, exports, tick)
    if (!exports.default) throw Error('Export a default React component.')
    const root = createRoot(document.getElementById('root')!)
    const app = React.createElement(exports.default, { data, onEvent })
    flushSync(() => root.render(app))
    report({ kind: 'ready' })
    void first_frame(report).catch(() => { /* A missing poster leaves the file visible. */ })
  }
  Object.assign(window, { __live: run })
  const script = document.createElement('script')
  script.nonce = key
  script.textContent = code
  document.body.append(script)
}

// Clone only the first render, synchronously before the preview can take input.
// A browser that cannot rasterize this document still runs the component.
async function first_frame(report: (message: object) => void) {
  const w = innerWidth
  const h = innerHeight
  if (!w || !h || Math.max(w, h) > 4096) return
  const copy = document.getElementById('root')!.cloneNode(true) as HTMLElement
  const style = document.querySelector('style')!.cloneNode(true) as HTMLStyleElement
  const body = document.createElement('body')
  body.append(style, copy)
  const markup = new XMLSerializer().serializeToString(body)
  if (markup.length > 512 * 1024) return
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h +
    '"><foreignObject width="100%" height="100%">' + markup + '</foreignObject></svg>'
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await image.decode()
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, still_edge_max / Math.max(w, h))
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  const png = canvas.toDataURL('image/png').split(',')[1]!
  if (png.length <= still_chars_max) report({ kind: 'still', png })
}

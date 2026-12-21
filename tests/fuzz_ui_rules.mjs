// Property-based UI specification for Yink under Bombadil (Antithesis).
// Checks browser health, layout bounds, temporal settlement and canvas drags.

import { always, eventually, now } from '@antithesishq/bombadil'
import { actions, extract, weighted } from '@antithesishq/bombadil/browser'
import {
  clicks,
  inputs,
  reload,
  scroll,
  viewports,
  waitOnce,
} from '@antithesishq/bombadil/browser/defaults/actions'

export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from '@antithesishq/bombadil/browser/defaults/properties'

const page_state = extract((state) => {
  const doc = state.document
  const win = state.window
  const root = doc.getElementById('root')
  const scroller = doc.scrollingElement
  const pan_sideways =
    scroller !== null && scroller.scrollWidth > scroller.clientWidth + 2
  const text = (doc.body?.innerText ?? '').slice(0, 8000)
  const junk = /\[object Object\]|\bundefined\b|\bNaN\b/.test(text)
  const chat_btn = doc.querySelector('button[aria-label^="Chat"]')
  const chat_expanded = chat_btn?.getAttribute('aria-expanded') === 'true'
  const drawer = doc.querySelector('[role="complementary"][aria-label="Chat"]')
  const leaving_count = doc.querySelectorAll('[data-leaving]').length
  const canvas = doc.querySelector('.tl-canvas')
  const canvas_box = canvas ? canvas.getBoundingClientRect() : null

  const overflows = []
  const regions = [...doc.querySelectorAll('main, .bottom-sheet, .chat, .rail')]
  for (const region of regions) {
    const style = win.getComputedStyle(region)
    const rect = region.getBoundingClientRect()
    if (
      rect.width <= 1 ||
      rect.height <= 1 ||
      style.visibility === 'hidden' ||
      Number(style.opacity) === 0
    ) {
      continue
    }
    if (style.overflowX !== 'visible' && region.scrollWidth > region.clientWidth + 2) {
      overflows.push(region.className || region.tagName)
    }
  }

  return {
    has_root: root !== null && root.childElementCount > 0,
    pan_sideways,
    junk,
    chat_expanded,
    has_drawer: drawer !== null,
    leaving_count,
    overflows,
    dom_nodes: state.resources.dom_nodes,
    listeners: state.resources.js_event_listeners,
    canvas_rect: canvas_box
      ? {
          x: Math.round(canvas_box.x),
          y: Math.round(canvas_box.y),
          w: Math.round(canvas_box.width),
          h: Math.round(canvas_box.height),
        }
      : null,
  }
})

// Safety invariants across every explored state.
export const neverPansSideways = always(() => !page_state.current.pan_sideways)
export const neverLeaksJunkText = always(() => !page_state.current.junk)
export const noRegionOverflow = always(() => page_state.current.overflows.length === 0)
export const boundedDomNodes = always(() => page_state.current.dom_nodes < 12000)
export const boundedListeners = always(() => page_state.current.listeners < 8000)

// Temporal invariants: transient states must settle promptly.
export const rootAlwaysMounts = always(
  now(() => !page_state.current.has_root).implies(
    eventually(() => page_state.current.has_root).within(3, 'seconds'),
  ),
)

export const leavingElementsAlwaysSettle = always(
  now(() => page_state.current.leaving_count > 0).implies(
    eventually(() => page_state.current.leaving_count === 0).within(3, 'seconds'),
  ),
)

export const chatToggleMatchesDrawer = always(
  now(() => page_state.current.chat_expanded).implies(
    eventually(
      () => page_state.current.has_drawer || !page_state.current.chat_expanded,
    ).within(2, 'seconds'),
  ),
)

// Exercise pen/pan dragging whenever a board canvas is visible.
const canvas_drags = actions(() => {
  const rect = page_state.current.canvas_rect
  if (!rect || rect.w < 120 || rect.h < 120) return []
  return [
    {
      MouseDrag: {
        from: { x: rect.x + Math.round(rect.w * 0.35), y: rect.y + Math.round(rect.h * 0.35) },
        to: { x: rect.x + Math.round(rect.w * 0.65), y: rect.y + Math.round(rect.h * 0.55) },
        steps: 6,
        delayMillis: 8,
      },
    },
  ]
})

export const yinkActions = weighted([
  [12, clicks],
  [5, inputs],
  [3, scroll],
  [3, canvas_drags],
  [2, viewports],
  [1, waitOnce],
  [1, reload],
])

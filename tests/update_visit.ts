import type { Page } from '@playwright/test'

// Hold the first Settings dot after the headers. The drawer turns into a docked
// list on the project page without ever going away. A new read can finish.
export async function hold_update(page: Page) {
  return page.evaluateHandle(() => {
    const original = window.fetch
    let cancelled = false
    let reads = 0
    const board = location.pathname
    const create = document.createElement
    let before_render: boolean | null = null
    document.createElement = function (name: string, options?: ElementCreationOptions) {
      if (location.pathname !== board) {
        before_render = cancelled
        document.createElement = create
      }
      return create.call(document, name, options)
    }
    window.fetch = async (input, init) => {
      if (String(input) !== '/api/update') return original.call(window, input, init)
      reads++
      if (reads > 1) return original.call(window, input, init)
      return new Response(new ReadableStream({
        cancel() { cancelled = true },
      }))
    }
    return () => ({ cancelled, reads, before_render })
  })
}

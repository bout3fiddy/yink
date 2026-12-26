// A browser makes only a few connections to one address. An answer that goes on for as long as its
// page is open keeps one of them. Once all are kept so, nothing else that its pages ask gets
// through: no page opens, nothing is sent, and nobody is told why.

import type { World } from './world'

export function crowded_watch(world: World): void {
  world.network.on_crowded = (waits, kept) => {
    const kinds = new Set(kept.map(({ request: { method, url } }) =>
      `${method} ${new URL(url).pathname.replace(/^(\/api\/feeds\/)[^/]+/, '$1…')}`))
    world.finding('every request is answered', `no connection is left: ${
      [...kinds].sort().join(', ')}`,
    `A browser has no connection left for what its pages ask: ${kept.length} are kept by ${
      [...kinds].join(' and ')}, for as long as the pages are open.`,
    [`waiting: ${waits.request.method} ${waits.url}`, ...kept.map(({ url, since_ms }) =>
      `kept: ${url} since ${(since_ms / 1000).toFixed(3)} s`)].join('\n'))
    // Where nothing loads any more, people close the browser and open it again.
    const crowded = world.browsers.filter(({ computer }) => computer.host === waits.from.host)
    for (const browser of crowded) if (!browser.program.gone) browser.restart()
  }
}

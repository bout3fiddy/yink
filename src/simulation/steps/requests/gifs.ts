// Someone looks for a GIF: the key once, some words, and the GIF pressed. And Giphy, which mostly
// answers, and now and then refuses the key, has had enough for the hour, or is not well.

import { gif_made } from '../../../shared/gif_fixture'
import { pick, pick_weighted, prng_named } from '../../outside/chance'
import { site_add } from '../../outside/internet'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'

const path_gifs = '/api/gifs'
const path_key = '/api/gifs/key'
const path_file = '/api/gifs/file'
const words_known = ['wave', 'bounce', 'yes', 'slow down', 'like this', '']

const one = (id: string) => ({
  id, title: `${id} GIF`, images: { fixed_width: { width: '200', height: '150' } },
})

export function giphy_install(world: World): void {
  const prng = prng_named(world.seed, 'giphy')
  const status = () => world.calm ? 200
    : pick_weighted(prng, [[200, 85], [401, 5], [429, 5], [500, 5]] as const)
  site_add(world.network, 'api.giphy.com', 43, () => {
    const now = status()
    const data = Array.from({ length: prng.below(30) }, (_, at) => one(`gif${at}`))
    return Response.json(now === 200 ? { data } : { meta: {} }, { status: now })
  })
  site_add(world.network, 'i.giphy.com', 44, ({ url }) => {
    const now = status()
    if (now !== 200) return new Response('', { status: now })
    if (url.endsWith('.webp')) return new Response('RIFF\x04\0\0\0WEBPVP8 ')
    const frames = [1, 2, 3].map((fill) => ({ ms: 200, fill }))
    return new Response(new Uint8Array(gif_made(8, 6, frames)))
  })
}

const gif_found: Step = {
  name: 'a GIF is looked for and taken', weight: 1, calm: true,
  run: async (world, prng) => {
    const there = [...world.paired].filter(({ program }) => !program.gone)
    if (there.length === 0) return
    const browser = pick(prng, there)
    const first = await browser.ask(path_gifs)
    // Switched off, there is nothing to look with.
    if (first.json?.code === 'feature_off') return
    if (first.json?.code === 'no_key') {
      const key = `giphy${prng.below(2 ** 32).toString(36).padStart(20, '0')}`
      world.secret(key, 'key for Giphy', world.you)
      const kept = await browser.ask(path_key, { json: { key } })
      world.note(`a key for Giphy: ${kept.status} ${kept.json?.code ?? ''}`)
      if (kept.json?.code === 'key_in_clear') return
      world.works('keep a key for Giphy', kept)
      if (!kept.ok) return
    }
    const words = encodeURIComponent(pick(prng, words_known))
    const answer = await browser.ask(`${path_gifs}?q=${words}`)
    world.note(`GIFs looked for: ${answer.status} ${answer.json?.code ?? ''}`)
    world.works('look for a GIF', answer)
    const found = (answer.json?.found ?? []) as { id: string }[]
    if (found.length === 0) return
    const { id } = pick(prng, found)
    world.works('show a GIF found', await browser.ask(`${path_file}?id=${id}&look=tile`))
    world.works('take a GIF found', await browser.ask(`${path_file}?id=${id}&look=whole`))
  },
}

export const gif_steps: readonly Step[] = [gif_found]

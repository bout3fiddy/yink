// An agent started from the panel of a workflow, to change it or to look into one of its runs with
// the person: the panel then keeps the chat with it.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { World } from '../../world/world'
import type { Chat } from './life'

type About = { workflow: string; run?: string }
type Kept = {
  workflows?: { id: string; board: string; chats?: string[] }[]
  runs?: { id: string; workflow: string }[]
}

const read = async (browser: Browser) => (await browser.ask('/api/workflows')).json as Kept | null

// One of the board's, when there is any.
export async function about_some(
  prng: Prng, browser: Browser, board: string,
): Promise<About | null> {
  const kept = await read(browser)
  const here = (kept?.workflows ?? []).filter((one) => one.board === board)
  if (here.length === 0) return null
  const { id } = pick(prng, here)
  const runs = (kept?.runs ?? []).filter(({ workflow }) => workflow === id)
  return { workflow: id, ...(runs.length > 0 && prng.chance(0.5) && { run: pick(prng, runs).id }) }
}

// Whether the panel holds a chat with one of those who are there now.
export async function panel_check(
  world: World, browser: Browser, about: About, chat: Chat | null,
): Promise<void> {
  const kept = await read(browser)
  const flow = kept?.workflows?.find(({ id }) => id === about.workflow)
  if (flow === undefined || chat === null) return
  const here = (chat.members ?? []).map((one) => one.chat ?? one.id)
  if (flow.chats?.some((one) => here.includes(one))) return
  world.finding('the rest keeps working', 'a panel does not keep its chat',
    'An agent was started from the panel of a workflow, and the panel does not hold the chat.',
    `${JSON.stringify(flow).slice(0, 600)}\nthere are ${here.join(' ')}`)
}

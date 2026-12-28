// An agent found work that belongs on another board, and offered to start an agent there. The
// person presses Start, now and then twice or on two devices at once: one agent comes, and is
// given the task once.

import type { StartAsk, StartsShown } from '../../../shared/starts'
import { pick } from '../../outside/chance'
import { untroubled } from '../../agents/untroubled'
import type { Browser } from '../../world/browser'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { hears_gone } from './causes'
import { board_rests, chat_read } from './life'

const path_starts = '/api/starts'
const calm_ms_max = 600_000

async function start_read(browser: Browser, ask: StartAsk) {
  const { ok, json } = await browser.ask(path_starts)
  if (!ok) return null
  const { starts } = json as unknown as StartsShown
  return starts.find((one) => one.key === ask.key && one.from === ask.from) ?? null
}

async function handed_check(world: World, browser: Browser, ask: StartAsk, word: string) {
  const chat = await chat_read(browser, ask.board)
  const count = (chat?.items ?? []).filter(({ text }) => text?.includes(word)).length
  if (count <= 1) return
  world.finding('every request is done once', 'an offered task is handed over twice',
    'One press of Start gave the task to an agent more than once.', `${ask.board} ${word}`)
}

const offer_started: Step = {
  name: 'an agent offered on another board is started', weight: 2, calm: true, makes: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { sessions } = await boards_list(browser)
    const all = sessions.map(({ id }) => id).filter((id) => id !== 'default')
    if (all.length === 0) return
    const board = pick(prng, all)
    // Where no agent is set up, there is none to offer.
    const startable = (await chat_read(browser, board))?.startable ?? []
    if (startable.length === 0) return
    const mark = world.mark('request', browser.person, board)
    const ask: StartAsk = {
      key: `event:${mark.word} s`, from: pick(prng, all), board,
      title: 'Look at this', task: `Find why, and fix it: ${mark.word}`,
      ...(prng.chance(0.5) && { agent: pick(prng, startable) }),
    }
    const well = untroubled(world)
    const press = () => browser.ask(path_starts, { json: { ...ask } })
    const twice = prng.chance(0.3)
    const [answer] = await Promise.all([press(), ...(twice ? [press()] : [])])
    world.note(`an offer is started on ${board}: ${answer!.status} ${answer!.json?.code ?? ''}`)
    // A release from before offers knows no such address.
    if (answer!.status === 404) return
    const refused = ['feature_off', 'busy', 'full']
    if (refused.includes(String(answer!.json?.code))) return
    world.works('start an agent that is offered', answer!)
    if (!world.calm || !answer!.ok) return
    let phase = 'starting'
    for (let wait_ms = 100; wait_ms < calm_ms_max && phase === 'starting'; wait_ms *= 1.5) {
      await settled(world, wait_ms)
      phase = (await start_read(browser, ask))?.phase ?? phase
    }
    if (well() && !hears_gone(world)) {
      world.works('have the agent offered come',
        { ok: !['starting', 'failed'].includes(phase), status: answer!.status, text: phase })
    }
    await board_rests(world, prng, browser, board, 'answer the task of an offer')
    await handed_check(world, browser, ask, mark.word)
  },
}

export const offered_steps: readonly Step[] = [offer_started]

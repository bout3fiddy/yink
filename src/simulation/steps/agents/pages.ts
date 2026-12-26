// Work on more than one page of a board: something is written on each, the agent has a quiet time,
// in which it makes a note of every page, and then it is asked about one after another.

import { pick } from '../../outside/chance'
import { Canvas, deeds } from '../../pen/drawing'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import { yours } from '../boards'
import { board_drawn, pen_draws, pens_of, words_of } from '../requests/drawing'
import { agent_start, board_some, chat_read, free, staffed, words_sent } from './life'

const pages_wanted = 2

const pages_asked: Step = {
  name: 'an agent is asked about one page after another', weight: 2, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const board = await board_some(world, prng, browser)
    if (board === null) return
    await board_drawn(world, prng, board)
    const pen = pens_of(world).there().find((one) => one.board === board && one.guest === null)
    if (pen === undefined) return
    const draws = async (what: string) => {
      if (!pen.there || pen.store === null) return
      const canvas = new Canvas(pen, prng, words_of(world, prng, pen), true)
      if (canvas.pages().length > 0) await pen_draws(world, pen, what, deeds[what]![1](canvas))
    }
    while (pen.there && pen.store !== null &&
      new Canvas(pen, prng, words_of(world, prng, pen)).pages().length < pages_wanted) {
      await draws('a page more')
      await draws('many at once')
    }
    if (free(world, await chat_read(browser, board)).length === 0) {
      await agent_start(world, prng, browser, board)
      await staffed(world, browser, board)
    }
    const quiet_ms = prng.between(1, 6) * 60_000
    if (!world.calm) return void (world.skip_ms = quiet_ms)
    world.much_went_on = true
    await settled(world, quiet_ms)
    for (let count = 0; count < pages_wanted; count += 1) {
      if (!pen.there || pen.store === null || !world.serving()) return
      const pages = [...pen.records().values()].filter(({ typeName }) => typeName === 'page')
      if (pages.length === 0) return
      pen.shown = pick(prng, pages).id
      if (free(world, await chat_read(browser, board)).length === 0) return
      await words_sent(world, prng, browser, board)
    }
  },
}

export const page_steps: readonly Step[] = [pages_asked]

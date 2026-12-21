// The chat's edge drawn slowly over a long thread read from its middle, with a drawing behind
// it: the line read stays where it was on every frame (thread_resize.ts). Given FINCH_OUT, the
// drag is filmed there too.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from './journey'
import { answer_given, chat_open, chat_send } from './whiteboard_board'

test.use({ trace: 'off' })

const out = process.env.FINCH_OUT

const answer = (n: number) =>
  [
    `The design is close to the state of the art, but how we measure it is not. Round ${n} compares it with six papers from this year, and the measures they used.`,
    '## Where we match the best published work',
    '- **Proof by running a test:** the swarm does this too. It rejects about ten times more false bug reports than coding agents working alone, which is the main reason the queue stays short.',
    '- **Judges from other model families who try to refute the find:** this is the method of the refute-or-promote paper. In one of its cases, over eighty agents agreed on a bug that did not exist, and a single test disproved it.',
    '- **No human in the loop:** a November survey says agents can now find, prove and patch real bugs alone. It also says patching by open-weight models is still unproven on real software.',
    '## Where we are behind',
    'We do not know what we miss. We count the bugs we find, but have never tested the swarm on bugs we already know about, so the share it finds is a guess. Self-heal is checked too lightly: it replays the failure it is trying to fix, and keeps the change if nothing gets worse.',
    'When nothing is waiting, a worker makes up a new hunt in the part of the code that has been searched least, and it looks again when a worker finishes, or after five seconds.',
  ].join('\n\n')

test('the line read holds still while the chat edge is drawn', async ({
  browser,
  shared_board,
}) => {
  if (out) fs.mkdirSync(out, { recursive: true })
  await shared_board.pad(browser, async ({ ipad, bound, root, file }) => {
    const size = { width: 1180, height: 820 }
    await ipad.setViewportSize(size)

    // A drawing that fills the canvas, so what the edge uncovers can be seen being drawn.
    const scene = bound('scene')
    const adds = []
    for (let row = 0; row < 6; row += 1) {
      for (let col = 0; col < 9; col += 1) {
        adds.push({
          id: `shape:new-c${row}-${col}`,
          type: 'geo',
          x: col * 150,
          y: row * 130,
          props: { geo: 'card', w: 130, h: 100, text: `Step ${row * 9 + col + 1}`, size: 's' },
        })
      }
    }
    const edit = path.join(root, 'demo-edit.json')
    fs.writeFileSync(edit, JSON.stringify({ base_sequence: scene.base_sequence, adds }))
    expect(bound('edit', '--file', edit).status).toBe('success')

    for (const n of [1, 2, 3]) {
      await chat_send(ipad, `Are we using the state of the art here? (${n})`)
      const [event] = bound('poll').events
      bound('ack', '--event', event.id, '--state', 'received')
      await answer_given(root, file, event.id, answer(n))
    }

    const filmed = await browser.newContext({
      viewport: size,
      hasTouch: true,
      ...(out ? { recordVideo: { dir: out, size } } : {}),
    })
    const page = await filmed.newPage()
    await page.goto(ipad.url())
    await chat_open(page)
    if (out) await page.waitForTimeout(1500)

    // Read from the middle: the second answer's list at the top of the thread.
    const thread = page.locator('.chat__scroll')
    await thread.evaluate((element) => {
      const target = [...element.querySelectorAll('.chat-text li')].find((li) =>
        li.textContent?.includes('Judges from other model'),
      )!
      const top = element.getBoundingClientRect().top
      element.scrollTop += target.getBoundingClientRect().top - top - 8
    })
    if (out) await page.waitForTimeout(1200)

    // Where the line read is, each frame, from the top of the thread.
    await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>('.chat__scroll')!
      const target = [...element.querySelectorAll('.chat-text li')].find((li) =>
        li.textContent?.includes('Judges from other model'),
      )!
      const seen: number[] = []
      ;(window as any).finch_seen = seen
      const look = () => {
        seen.push(target.getBoundingClientRect().top - element.getBoundingClientRect().top)
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })

    const grip = (await page.getByRole('separator', { name: 'Chat width' }).boundingBox())!
    let x = grip.x + grip.width / 2
    const step = out ? 5 : 10
    await page.mouse.move(x, 400)
    await page.mouse.down()
    for (const to of [x - 280, x + 110, x - 120]) {
      while (Math.abs(to - x) > 0.5) {
        x += Math.sign(to - x) * Math.min(step, Math.abs(to - x))
        await page.mouse.move(x, 400)
        await page.waitForTimeout(16)
      }
      if (out) await page.waitForTimeout(300)
    }
    await page.mouse.up()
    if (out) await page.waitForTimeout(1500)

    const seen: number[] = await page.evaluate(() => (window as any).finch_seen)
    const drift = Math.max(...seen.map((top) => Math.abs(top - seen[0])))
    await filmed.close()
    expect(seen.length).toBeGreaterThan(60)
    expect(drift).toBeLessThanOrEqual(1)
  })
})

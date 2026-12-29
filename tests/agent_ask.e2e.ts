// One agent asks another, and the person sees it in the asker's conversation as one line on
// moss: waiting with the question, then folded to who asked whom, opening in place into the
// question and the answer. The asked agent's conversation shows none of it. An agent of another
// board of the project is asked on its own board, where its conversation shows the question.

import { expect, test } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import {
  board_pad,
  chat_choose,
  chat_open,
  chats_open,
  messages,
  room_names,
} from './whiteboard_board'

test.use({ trace: 'off', contextOptions: { reducedMotion: 'no-preference' } })

test('what one agent asked another shows in the asker’s conversation and opens', async ({
  browser,
}, info) => {
  await board_pad(browser, async ({ root, cli, session, ipad, file }) => {
    const second = path.join(root, 'second.json')
    const join = ['whiteboard-join', '--session', session, '--label', 'Second', '--out', second]
    expect(cli(...join).code).toBe('joined')
    // Asked as agents write, in markdown: a heading and bold.
    const question = '## Hero gap\nIs the **hero gap** 48 or 64 on a phone?'
    const plain = 'Is the hero gap 48 or 64 on a phone?'
    const key = '018f1f2e-7b3c-7a11-8a22-0123456789ab'
    const ask = ['--to', 'Second', '--message', question, '--idempotency-key', key]
    const asked = cli('whiteboard-ask', '--binding', file, ...ask)
    expect(asked.code).toBe('asked_waiting')
    const line = messages(ipad).locator('.chat__asked')

    await ipad.reload()
    await chat_open(ipad)
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Agent', 'Second'])
    await chat_choose(ipad, 'Agent')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('Agent asked Second')
    await expect(line).toContainText('waiting')
    await expect(line).toContainText(plain)
    // The question is set as answers are: no marks of its markdown are left in the words.
    const waiting = line.getByRole('region', { name: 'Agent’s question' })
    await expect(waiting.locator('strong')).toHaveText('hero gap')
    await expect(waiting.locator('.chat-text__heading')).toHaveText('Hero gap')
    await expect(waiting).not.toContainText('**')
    await expect(waiting).not.toContainText('##')
    await ipad.screenshot({ path: info.outputPath('asked-waiting.png') })

    // Handed to Second, naming who asked, and answered with Second's own binding.
    const polled = cli('whiteboard-poll', '--binding', second, '--protocol', '4')
    expect(JSON.stringify(polled)).toContain('"asked_by":"Agent"')
    const ack = (state: string, ...rest: string[]) =>
      cli('whiteboard-ack', '--binding', second, '--event', asked.event, '--state', state, ...rest)
    expect(ack('received').code).toBe('acknowledged')

    // While Second works, what it is doing is read as working, and the read's status stays
    // success: Sprocket waited forever on a status an answer had overwritten.
    expect(ack('working', '--message', 'Measuring the hero gap').code).toBe('acknowledged')
    expect(cli('whiteboard-ask', '--binding', file, '--event', asked.event)).toMatchObject({
      status: 'success',
      code: 'asked_waiting',
      working: 'Measuring the hero gap',
    })

    // A long answer, written as agents write: bold, code and a numbered list.
    const findings = Array.from({ length: 12 }, (_, i) => `${i + 1}. Finding ${i + 1} of the page.`)
    const answer = [
      '**48** on a phone. At `64` the name runs into the lede.',
      ...findings,
    ].join('\n')
    const said = path.join(root, 'answer.md')
    fs.writeFileSync(said, answer)
    expect(ack('updated', '--message-file', said).code).toBe('acknowledged')
    const read = cli('whiteboard-ask', '--binding', file, '--event', asked.event)
    expect(read).toMatchObject({ status: 'success', code: 'asked_answered', answer })

    // Folded to who asked whom; touched, it opens into the question and the answer.
    const head = line.getByRole('button', { name: /Agent asked Second/ })
    await expect(head).toHaveAttribute('aria-expanded', 'false')
    await expect(head).toContainText('answered')
    await expect(line).not.toContainText(plain)
    await ipad.screenshot({ path: info.outputPath('asked-folded.png') })
    await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'true')
    await expect(line.locator('.chat__asked-said > li')).toHaveCount(2)
    await expect(line).toContainText(plain)
    const opened = line.getByRole('region', { name: 'Agent’s question' })
    await expect(opened.locator('strong')).toHaveText('hero gap')

    // The answer is set as answers are: no marks of its markdown are left in the words.
    const window = line.getByRole('region', { name: 'Second’s answer' })
    await expect(window.locator('strong')).toHaveText('48')
    await expect(window.locator('code')).toHaveText('64')
    await expect(window.locator('ol > li')).toHaveCount(12)
    await expect(window).not.toContainText('**')

    // A few lines tall, it scrolls on its own to the rest, and fades while there is more.
    const sizes = () =>
      window.evaluate((e) => ({ shown: e.clientHeight, whole: e.scrollHeight, top: e.scrollTop }))
    const before = await sizes()
    expect(before.shown).toBeLessThanOrEqual(180)
    expect(before.whole).toBeGreaterThan(before.shown * 1.5)
    await expect(window).toHaveAttribute('data-more', 'true')
    await ipad.screenshot({ path: info.outputPath('asked-open.png') })
    await window.evaluate((e) => e.scrollTo({ top: e.scrollHeight }))
    await expect.poll(async () => (await sizes()).top).toBeGreaterThan(0)
    await expect(window).toHaveAttribute('data-more', 'false')
    await ipad.screenshot({ path: info.outputPath('asked-scrolled.png') })

    // A touch anywhere on the open line closes it: on the answer as on the question.
    await window.locator('ol > li').nth(3).click()
    await expect(head).toHaveAttribute('aria-expanded', 'false')
    await head.click()
    await line.locator('.chat__asked-said > li').first().click()
    await expect(head).toHaveAttribute('aria-expanded', 'false')

    // Closing, it keeps its corners until the fold has gone, then it is a pill again: a pill's
    // round ends on the box while it is still tall drew it as a circle.
    await head.click()
    await expect(line.locator('.chat__asked-said > li')).toHaveCount(2)
    const closing = await line.evaluate(async (li) => {
      li.querySelector<HTMLElement>('.chat__asked-head')!.click()
      await new Promise((frame) => requestAnimationFrame(frame))
      const folding = li.querySelector('.fold[data-open="false"]') !== null
      return { folding, round: getComputedStyle(li).borderTopLeftRadius }
    })
    // The corner turns as every corner does: longer where the engine draws squircles.
    const squircle = await ipad.evaluate(() => CSS.supports('corner-shape', 'squircle'))
    expect(closing).toEqual({ folding: true, round: squircle ? '36px' : '20px' })
    await expect(line.locator('.fold')).toHaveCount(0)
    await expect(line).toHaveCSS('border-top-left-radius', '999px')

    // Second's conversation shows the same line, and none of it is an answer to the person.
    await chat_choose(ipad, 'Second')
    await expect(line).toHaveCount(1)
    await expect(messages(ipad).locator('.chat__answer')).toHaveCount(0)
  })
})

// A long address stays on one line, cut in its middle. It widened the line it was in, whose words
// then ran past its edge and off a phone's screen.
test('a long address in a question or an answer stays inside the line', async ({
  browser,
}, info) => {
  await board_pad(browser, async ({ root, cli, session, ipad, file }) => {
    await ipad.setViewportSize({ width: 393, height: 852 })
    const second = path.join(root, 'second.json')
    const join = ['whiteboard-join', '--session', session, '--label', 'Second', '--out', second]
    expect(cli(...join).code).toBe('joined')
    const address = `https://www.example.com/blog/${'studying-swarm-architectures-'.repeat(4)}end`
    const words = `Opinion only: please build and change nothing.\n\nSource: ${address} (they cost more).`
    const key = '018f1f2e-7b3c-7a11-8a22-0123456789ac'
    const ask = ['--to', 'Second', '--message', words, '--idempotency-key', key]
    const asked = cli('whiteboard-ask', '--binding', file, ...ask)
    expect(asked.code).toBe('asked_waiting')

    const line = messages(ipad).locator('.chat__asked')
    const past = () =>
      line.evaluate((li) => {
        const edge = li.getBoundingClientRect().right
        const parts = [...li.querySelectorAll('.chat__asked-answer, .chat-text, .chat-text *')]
        return parts.filter((part) => part.getBoundingClientRect().right > edge + 0.5).length
      })
    await ipad.reload()
    await chat_open(ipad)
    await chats_open(ipad)
    await chat_choose(ipad, 'Agent')
    await expect(line.locator('.chat-text__link')).toHaveCount(1)
    await ipad.screenshot({ path: info.outputPath('address-waiting.png') })
    expect(await past()).toBe(0)

    cli('whiteboard-poll', '--binding', second, '--protocol', '4')
    for (const [state, ...rest] of [['received'], ['updated', '--message', words]]) {
      const ack = ['whiteboard-ack', '--binding', second, '--event', asked.event]
      expect(cli(...ack, '--state', state!, ...rest).code).toBe('acknowledged')
    }
    await line.getByRole('button', { name: /Agent asked Second/ }).click()
    await expect(line.locator('.chat-text__link')).toHaveCount(2)
    await ipad.screenshot({ path: info.outputPath('address-open.png') })
    expect(await past()).toBe(0)
  })
})

test('an agent of another board is asked there, from any project or none', async ({
  browser,
}, info) => {
  await board_pad(browser, async ({ root, cli, session, ipad, file, origin }) => {
    const project = String(cli('project-create', '--name', 'Work').project.id)
    expect(cli('session-move', '--session', session, '--project', project).status).toBe('success')
    const renamed = cli('session-rename', '--session', session, '--name', 'Mechanics')
    expect(renamed.status).toBe('success')
    const made = cli('session-create', '--name', 'Board UX', '--project', project)
    const other = String(made.session.id)
    const sorrel = path.join(root, 'sorrel.json')
    const join = ['whiteboard-join', '--session', other, '--label', 'Sorrel', '--out', sorrel]
    expect(cli(...join).code).toBe('joined')
    const loose = String(cli('session-create', '--name', 'Loose').session.id)
    const loner = path.join(root, 'loner.json')
    const alone = ['whiteboard-join', '--session', loose, '--label', 'Loner', '--out', loner]
    expect(cli(...alone).code).toBe('joined')

    // Named by its board, by name or id, from its own project and from a board in none.
    const question = 'Which gap did the phone layout settle on?'
    const key = '018f1f2e-7b3c-7a11-8a22-0123456789ac'
    const next_key = '018f1f2e-7b3c-7a11-8a22-0123456789ad'
    const words = ['--message', question, '--idempotency-key', key]
    const ask = (binding: string, board: string, to = 'Sorrel') =>
      cli('whiteboard-ask', '--binding', binding, '--to', to, '--board', board, ...words)
    const asked = ask(file, 'Board UX')
    expect(asked).toMatchObject({ code: 'asked_waiting' })
    expect(ask(file, loose, 'Loner')).toMatchObject({ code: 'asked_waiting' })
    expect(ask(loner, 'Nowhere')).toMatchObject({ code: 'unknown_board' })

    // Handed to Sorrel, naming who asked and from which board; answered with its own binding.
    const polled = cli('whiteboard-poll', '--binding', sorrel, '--protocol', '4')
    expect(JSON.stringify(polled)).toContain(`"asked_by":"Agent","asked_from":"${session}"`)
    const ack = (state: string, ...rest: string[]) =>
      cli('whiteboard-ack', '--binding', sorrel, '--event', asked.event, '--state', state, ...rest)
    expect(ack('received').code).toBe('acknowledged')

    // The person on Sorrel's board sees it in Sorrel's conversation, naming the asker's board.
    await ipad.goto(`${origin}/s/${other}`)
    await chat_open(ipad)
    const line = messages(ipad).locator('.chat__asked')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('Agent of Mechanics asked Sorrel')
    await expect(line).toContainText('waiting')
    await ipad.screenshot({ path: info.outputPath('asked-across-waiting.png') })

    expect(ack('updated', '--message', '48 on a phone.').code).toBe('acknowledged')
    const read = cli('whiteboard-ask', '--binding', file, '--event', asked.event, '--board', other)
    expect(read).toMatchObject({ code: 'asked_answered', answer: '48 on a phone.', board: other })
    await expect(line).toContainText('answered')
    await ipad.screenshot({ path: info.outputPath('asked-across-answered.png') })

    // The asker's own board shows it too, naming the board asked; the next shows as it comes.
    await ipad.goto(`${origin}/s/${session}`)
    await chat_open(ipad)
    const away = messages(ipad).locator('.chat__asked')
    await expect(away.filter({ hasText: 'Agent asked Sorrel of Board UX' })).toContainText(
      'answered',
    )
    await expect(away.filter({ hasText: 'Agent asked Loner of Loose' })).toContainText('waiting')
    const more = ['--message', 'And on a tablet?', '--idempotency-key', next_key]
    const again = ['--binding', file, '--to', 'Sorrel', '--board', other]
    expect(cli('whiteboard-ask', ...again, ...more).code).toBe('asked_waiting')
    await expect(away.filter({ hasText: 'And on a tablet?' })).toContainText('waiting')
    await ipad.screenshot({ path: info.outputPath('asked-across-home.png') })
  })
})

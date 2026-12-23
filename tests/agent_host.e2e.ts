// The whole life of an agent started from the iPad: a board with no agent offers to start the
// one set up on the Mac; an iPad not yet paired is told to pair, and pairs from the address
// `yink pair` prints; the agent joins under the name it chose; a message is worked in
// steps and answered; a long step is stopped from its line; a command is allowed from the
// question it asks first, its parts coloured; the agent is ended by holding its name, after
// asking, and its chat stays; an agent added to that chat reads it first and carries it on.
// Claude here is a stand-in that speaks its stream-json (fake_claude.ts), so the journey is the
// same every time.
//
// Run: bun run build && npx playwright test tests/agent_host.e2e.ts

import { expect, test, type Page } from './journey'
import { host_pids, hosts_started, hosts_stop } from './agent_processes'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { port_free } from './board_child'
import {
  action_ms,
  answers,
  chat_choose,
  chat_open,
  chat_pill,
  chats_list,
  chats_open,
  command,
  field,
  ipad_portrait,
  messages,
  mine,
  navigation_ms,
  pill_name,
  room_names,
  send_button,
  start_disposable,
} from './whiteboard_board'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

// An address of this Mac that is not loopback, as the iPad reaches it over the network.
function lan_address(): string | null {
  const all = Object.values(os.networkInterfaces()).flat()
  return all.find((item) => item?.family === 'IPv4' && !item.internal)?.address ?? null
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

type FoldFrame = {
  height: number
  foot: number
  clip: string
  overflow: string
  opacity: string
  moving: boolean
}

// Every frame of the fold that holds `card` after `button` is pressed, until it rests or goes:
// its height, where the card's foot stands against the fold's, what the fold cuts off and how
// faded the card is. Pressed from the page, so no frame is missed waiting on the test.
function fold_frames(page: Page, button: string, card: string): Promise<FoldFrame[]> {
  return page.evaluate(
    async ({ button, card }) => {
      const frames: FoldFrame[] = []
      document.querySelector<HTMLElement>(button)!.click()

      for (let n = 0; n < 120; n++) {
        await new Promise((frame) => requestAnimationFrame(frame))
        const held = document.querySelector(card)
        const fold = held?.closest<HTMLElement>('.fold')

        if (held === null || held === undefined || fold === null || fold === undefined) break

        const [box, inner] = [fold.getBoundingClientRect(), held.getBoundingClientRect()]
        const moving = fold
          .getAnimations({ subtree: true })
          .some((motion) => motion.playState === 'running')
        const { clipPath: clip, overflow } = getComputedStyle(fold)
        const opacity = getComputedStyle(fold.firstElementChild!).opacity
        const foot = inner.bottom - box.bottom
        frames.push({ height: box.height, foot, clip, overflow, opacity, moving })

        if (!moving && n > 2) break
      }

      return frames
    },
    { button, card },
  )
}

// A fold moves as a drawer: the card in it slides out from under the edge above it, whole and
// unfaded, its foot riding the fold's, cut off only along that edge. On 2026-12-09 the fold cut
// the card's foot, corners and shadow while it moved, faded it, and its edge and shadow came back
// with a jump a moment after it had stopped.
function drawer_moves(frames: readonly FoldFrame[]) {
  const tallest = Math.max(...frames.map((frame) => frame.height))
  const moving = frames.filter((frame) => frame.moving && frame.height < tallest - 1)
  expect(moving.length).toBeGreaterThanOrEqual(2)

  for (const frame of moving) {
    expect(Math.abs(frame.foot)).toBeLessThanOrEqual(1)
    expect(frame.overflow).toBe('visible')
    expect(frame.clip).toMatch(/^inset\(0px -/)
    expect(frame.opacity).toBe('1')
  }
}

function agent_board() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-host-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = path.resolve('tests/fake_claude.ts')
  const agents = [
    '[Claude]',
    `start = "${process.env.BUN ?? 'bun'} ${fake}"`,
    'permissions = "ask"',
    `folder = "${root}"`,
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const cleanup = () => {
    // A listener left reconnecting to this board, once stopped, is ended with it; its host
    // goes with it.
    hosts_stop(root)
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { root, config, cleanup }
}

test('an agent is started, worked, stopped, asked, allowed and ended from the iPad', async ({
  browser,
}) => {
  const address = lan_address()
  test.skip(address === null, 'the iPad needs a network address of this Mac')
  const { root, config, cleanup } = agent_board()
  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const ipad = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Agents')
    const session = String(created.session.id)
    // An older board linked to the configured directory must start here too.
    const folder = path.join(root, 'home', 'boards', `Agents (${session})`)
    fs.mkdirSync(folder, { recursive: true })
    fs.symlinkSync(root, path.join(folder, 'code'))
    const port = new URL(String(created.stage_url)).port
    const origin = `http://${address}:${port}`
    // An iPad not paired with the Mac is told how to pair, even at home, and sees no board.
    await ipad.goto(`${origin}/s/${session}`)
    await expect(ipad.getByRole('heading', { name: 'Pair this device first' })).toBeVisible()
    await expect(ipad.locator('.tl-canvas')).toHaveCount(0)
    await shot(ipad, '1-pair-first')
    const paired = spawnSync(process.env.BUN ?? 'bun', ['src/cli/main.ts', 'pair'], {
      env: { ...process.env, BOARD_DATA_DIR: root },
      encoding: 'utf8',
    })
    expect(paired.status).toBe(0)
    // The address it prints opens Home, on no board: the person asked for that on 2026-12-09,
    // when it led to whichever board came first.
    const code = /\/\?device=([0-9a-f]{32})/.exec(paired.stdout)?.[1]
    expect(code).toBeDefined()
    expect(paired.stdout).not.toMatch(/\/s\/[^/]+\?device=/)
    await ipad.goto(`${origin}/s/${session}?device=${code}`)
    await expect(ipad.locator('html')).toHaveAttribute('data-device', 'paired')
    // Paired, the board says nothing of it: the person pairs once, and on 2026-12-10 found the
    // notice under the board's buttons on the phone weird and unneeded.
    // Counted once, not waited on: a notice goes by itself after 4 s.
    await expect(ipad.locator('.tl-canvas')).toBeVisible()
    expect(await ipad.getByRole('status').filter({ hasText: /pair/i }).count()).toBe(0)

    // The code stays in the address, in its query, so an icon saved to the home screen from
    // here, with its own storage, pairs itself when it opens. On 2026-12-08 the person's icons
    // never did, first with no code at all, then with one after the #.
    expect(new URL(ipad.url()).searchParams.get('device')).toBe(code)
    expect(new URL(ipad.url()).hash).toBe('')
    const icon = await ipad.context().browser()!.newPage()
    await icon.goto(ipad.url())
    await expect(icon.locator('html')).toHaveAttribute('data-device', 'paired')
    await icon.close()

    // A code not good says so, and lets nothing in.
    const stranger = await ipad.context().browser()!.newPage()
    await stranger.goto(`${origin}/s/${session}?device=${'f'.repeat(32)}`)
    await expect(stranger.getByText('That code was used up or is too old.')).toBeVisible()
    await expect(stranger.locator('.tl-canvas')).toHaveCount(0)
    await stranger.close()

    // Opened where it is already paired, nothing is said and the code stays for an icon: the
    // person's browser was paired before their icon was saved.
    await ipad.reload()
    await expect(ipad.locator('.tl-canvas')).toBeVisible()
    expect(new URL(ipad.url()).searchParams.get('device')).toBe(code)
    await expect(ipad.locator('html')).not.toHaveAttribute('data-device')
    await chat_open(ipad)

    // No agent yet: the chat offers the one set up on the Mac.
    await expect(ipad.getByText('No agent here yet.')).toBeVisible()
    await expect(ipad.getByRole('button', { name: 'Start Claude' })).toBeVisible()
    await shot(ipad, '2-no-agent')

    // The model it thinks with is the person's to choose, from those its program lists; the one
    // set up on the Mac is chosen until then.
    const model = ipad.getByRole('button', { name: /^Model: / })
    await expect(model).toHaveAccessibleName('Model: Opus', { timeout: joined_ms })
    await model.click()
    const thinkers = ipad.getByRole('radiogroup', { name: "Claude's model" }).getByRole('radio')
    await expect(thinkers).toHaveText(['OpusFor most', 'FableFor hard', 'SonnetQuick'])
    await expect(thinkers.first()).toHaveAttribute('aria-checked', 'true')
    await shot(ipad, '2b-models')
    await thinkers.nth(1).click()
    await expect(model).toHaveAccessibleName('Model: Fable')
    await expect(model).toHaveAttribute('aria-expanded', 'false')

    // Paired, Start starts it: it joins under the name it chose, named by the pill at the head.
    await ipad.getByRole('button', { name: 'Start Claude' }).click()
    const agent = chat_pill(ipad)
    await expect(agent).toHaveAccessibleName('Pip. Chats', { timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^End/ })).toHaveCount(0)
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await shot(ipad, '3-joined')

    // A message is worked in steps and answered.
    await field(ipad).fill('hello there')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: hello there/)).toBeVisible({ timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^Show 1 step/ })).toBeVisible()
    await shot(ipad, '4-answered')

    // It was told the board with its first message, from the board's folder, which the host
    // keeps written, and knows the commands without reading any help.
    await field(ipad).fill('What were you told?')
    await send_button(ipad).click()
    await expect(answers(ipad, /Told the board: yes\. Primed: yes\. Here: yes\./)).toBeVisible({
      timeout: joined_ms,
    })
    expect(fs.readFileSync(path.join(folder, 'folders.txt'), 'utf8')).toBe(`? ${root}\n`)
    expect(fs.readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
    expect(fs.existsSync(path.join(folder, 'AGENTS.md'))).toBe(true)
    const brief = () => fs.readFileSync(path.join(folder, 'brief.md'), 'utf8')
    await expect.poll(brief, { timeout: joined_ms }).toContain('Pip: You said: hello there')
    expect(brief()).toContain('# Agents: the board now')

    // It works with the model chosen, which the Mac keeps for its next start.
    await field(ipad).fill('Which model?')
    await send_button(ipad).click()
    await expect(answers(ipad, /I work with fable\./)).toBeVisible({ timeout: joined_ms })
    const kept = fs.readFileSync(path.join(config, 'agents.toml'), 'utf8')
    expect(kept).toContain('model = "fable"')

    // Its listener runs inside its host, so an agent is one runtime, not two, and no signal sent
    // by name can stop its listener alone, as SIGTERM once stopped eleven agents' listeners. How
    // the host answers a listener that ends is relisten_after's, tested on its own.
    const listeners = spawnSync('pgrep', ['-f', `whiteboard-listen --binding ${root}`], {
      encoding: 'utf8',
    })
    expect(listeners.stdout.trim()).toBe('')
    await field(ipad).fill('still there')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: still there/)).toBeVisible({ timeout: joined_ms })

    // A long step is stopped from its line, at once, and the request says so.
    await field(ipad).fill('slow: take your time')
    await send_button(ipad).click()
    const stop = ipad.getByRole('button', { name: 'Stop', exact: true })
    await expect(ipad.locator('.chat__task')).toContainText('Wait for the slow thing')
    await shot(ipad, '5-working')
    await stop.click()
    await expect(stop).toHaveCount(0)
    await expect(answers(ipad, 'Stopped.')).toBeVisible()
    await shot(ipad, '6-stopped')

    // Before it runs a command it asks, the command set as code in its parts.
    // Let the question arrive before the work tray finishes growing. In a long
    // conversation the last buttons could end up behind the tray as it rose.
    const tray = ipad.locator('.chat > .grow--from-foot')
    const held = await tray.evaluateHandle((node) => {
      for (const motion of node.getAnimations()) motion.finish()
      const animate = node.animate
      const pending: Animation[] = []
      node.animate = function (...args) {
        const motion = animate.apply(this, args)
        motion.pause()
        motion.currentTime = 0
        pending.push(motion)
        return motion
      }
      return () => {
        node.animate = animate
        for (const motion of pending) if (motion.playState === 'paused') motion.play()
        return pending.length
      }
    })
    await field(ipad).fill('ask: run the lane tests')
    await send_button(ipad).click()
    const card = ipad.getByRole('group', { name: 'Pip wants to run' })
    await expect(card).toBeVisible({ timeout: joined_ms })
    await expect(card.locator('.chat__shell-program')).toHaveText('bun')
    await expect(card.locator('.chat__shell-name')).toHaveText('test:browser')
    await expect(card.locator('.chat__shell-flag')).toHaveText('--grep')
    await expect(card.locator('.chat__shell-string')).toHaveText('"lanes"')
    expect(await held.evaluate((play) => play())).toBeGreaterThan(0)
    await held.dispose()
    await tray.evaluate((node) => Promise.allSettled(node.getAnimations().map((a) => a.finished)))
    const allow = card.getByRole('button', { name: 'Allow' })
    const choices = card.getByRole('button')
    await expect.poll(() => choices.evaluateAll((buttons) => {
      const bottom = document.querySelector('.chat__scroll')!.getBoundingClientRect().bottom
      return buttons.map((button) => {
        const box = button.getBoundingClientRect()
        const x = box.left + box.width / 2
        const y = box.top + box.height / 2
        return box.bottom <= bottom && document.elementFromPoint(x, y)?.closest('button') === button
      })
    }), { timeout: action_ms }).toEqual([true, true])
    await shot(ipad, '7-asks')
    await allow.click()
    await expect(answers(ipad, /Allowed, and the lane tests pass/)).toBeVisible({
      timeout: joined_ms,
    })
    await shot(ipad, '8-allowed')

    // The plus offers another: each agent set up on the Mac in a place of its own, with one
    // Start. Open, the plus is a cross on pale moss that puts the offer away, as Escape does.
    const plus = ipad.getByRole('button', { name: 'Start an agent' })
    const offer = ipad.getByRole('group', { name: 'Start an agent' })
    const plus_at = 'button[aria-label="Start an agent"]'
    const offer_at = '[role="group"][aria-label="Start an agent"]'
    drawer_moves(await fold_frames(ipad, plus_at, offer_at))
    await expect(offer.getByRole('listitem')).toHaveText(['ClaudeFableThinking Auto'])
    await expect(plus).toHaveCSS('background-color', 'rgb(226, 233, 221)')
    const turned = 'matrix(0.707107, 0.707107, -0.707107, 0.707107, 0, 0)'
    await expect(plus.locator('svg')).toHaveCSS('transform', turned)
    const wide = async (locator: typeof offer) => (await locator.boundingBox())!.width
    const offered = offer.getByRole('button', { name: 'Start Claude' })
    expect(await wide(offered)).toBeLessThan((await wide(offer)) / 3)
    await shot(ipad, '8b-start-offers')
    drawer_moves(await fold_frames(ipad, plus_at, offer_at))
    await expect(offer).toHaveCount(0)
    await expect(plus).toHaveAttribute('aria-expanded', 'false')
    await expect(plus.locator('svg')).toHaveCSS('transform', 'none')
    await plus.click()
    await offered.focus()
    await ipad.keyboard.press('Escape')
    await expect(offer).toHaveCount(0)
    await expect(plus).toBeVisible()

    // With two agents, the pill held brings up End for the agent of the chat open, which asks
    // first. Second's chat is opened from the list.
    const second = path.join(root, 'second.json')
    const join = ['--session', session, '--label', 'Second', '--out', second]
    expect(command(root, 'whiteboard-join', ...join).code).toBe('joined')
    await expect(agent.locator('.chat__switch-others .chat__disc')).toHaveCount(1, {
      timeout: joined_ms,
    })
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Pip', 'Second'])
    await shot(ipad, '9-chats')
    await chat_choose(ipad, 'Second')
    await agent.hover()
    await ipad.mouse.down()
    // Held, its sheet comes up, and End there asks before it ends.
    const second_sheet = ipad.getByRole('dialog', { name: 'Second', exact: true })
    await expect(second_sheet).toBeVisible()
    await ipad.mouse.up()
    await second_sheet.getByRole('button', { name: 'End Second' }).click()
    const second_end = ipad.getByRole('dialog', { name: 'End Second?' })
    await expect(second_end.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await shot(ipad, '9b-end-asks')
    await second_end.getByRole('button', { name: 'End Second' }).click()
    await expect(pill_name(ipad)).toHaveText('Pip')
    await expect(agent.locator('.chat__switch-others')).toHaveCount(0)

    // Alone again, the pill is held the same way; a tap opens the list of chats instead, Done
    // puts the sheet away with Pip still here, and from the keyboard it comes up at once.
    const sheet = ipad.getByRole('dialog', { name: 'Pip', exact: true })
    await agent.click()
    await expect(sheet).toHaveCount(0)
    await expect(chats_list(ipad)).toBeVisible()
    await agent.click()
    await expect(chats_list(ipad)).toHaveCount(0)
    await agent.hover()
    await ipad.mouse.down()
    await expect(sheet).toBeVisible()
    await ipad.mouse.up()
    await sheet.getByRole('button', { name: 'Done' }).click()
    await expect(sheet).toHaveCount(0)
    await expect(agent).toHaveAttribute('data-present', 'true')
    expect(command(root, 'whiteboard-members', '--session', session).members).toHaveLength(1)
    await agent.focus()
    await ipad.keyboard.press('Shift+F10')
    await sheet.getByRole('button', { name: 'End Pip' }).click()
    const end_pip = ipad.getByRole('dialog', { name: 'End Pip?' })
    await end_pip.getByRole('button', { name: 'End Pip' }).click()

    // Pip's chat stays, and where the field was, it offers to add an agent to carry it on.
    const carry = ipad.getByRole('group', { name: 'Carry this chat on' })
    await expect(carry).toContainText('Pip has left this chat', { timeout: joined_ms })
    await expect(field(ipad)).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toBeVisible()
    await expect(agent).toHaveAccessibleName('Pip, not connected. Chats')
    await shot(ipad, '10-ended')
    const tint = (el: Element) => getComputedStyle(el).getPropertyValue('--agent').trim()
    const pip = await answers(ipad, /You said: hello there/).evaluate(tint)
    expect(command(root, 'whiteboard-members', '--session', session).members).toEqual([])

    // Added, an agent reads the chat before it names itself, and goes on in it: the earlier
    // words stay in sight, and the next are answered there.
    await carry.getByRole('button', { name: 'Add Claude' }).click()
    await expect(pill_name(ipad)).toHaveText('Ash', { timeout: joined_ms })
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await expect(carry).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toBeVisible()
    await field(ipad).fill('carry on')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: carry on/)).toBeVisible({ timeout: joined_ms })
    await expect(answers(ipad, /You said: hello there/)).toBeVisible()

    // Pip's lines keep their colour, and Ash has one of its own.
    expect(await answers(ipad, /You said: hello there/).evaluate(tint)).toBe(pip)
    expect(await answers(ipad, /You said: carry on/).evaluate(tint)).not.toBe(pip)
    await shot(ipad, '11-carried')
    type Member = { id: string; label: string; chat?: string }
    const members = (): Member[] =>
      command(root, 'whiteboard-members', '--session', session).members
    const [ash] = members()
    expect(ash).toMatchObject({ label: 'Ash', chat: expect.stringMatching(/^m-[0-9a-f]{16}-/) })

    // Started from the plus, an agent begins a chat of its own, even by the name of one that has
    // left: here Pip, whose chat Ash carried on. That chat stays in the list beside it.
    await agent.focus()
    await ipad.keyboard.press('Shift+F10')
    const ash_sheet = ipad.getByRole('dialog', { name: 'Ash', exact: true })
    await ash_sheet.getByRole('button', { name: 'End Ash' }).click()
    const end_ash = ipad.getByRole('dialog', { name: 'End Ash?' })
    await end_ash.getByRole('button', { name: 'End Ash' }).click()
    await expect(carry).toContainText('Ash has left this chat', { timeout: joined_ms })
    await plus.click()
    await offered.click()
    await expect(pill_name(ipad)).toHaveText('Pip', { timeout: joined_ms })
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await expect(carry).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toHaveCount(0)
    await expect(answers(ipad, /You said: carry on/)).toHaveCount(0)
    await field(ipad).fill('fresh start')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: fresh start/)).toBeVisible({ timeout: joined_ms })
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Pip', 'Pip and Ash'])
    await shot(ipad, '12-own-chat')
    const [fresh, ...more] = members()
    expect(more).toEqual([])
    expect(fresh).toEqual({ id: fresh!.id, label: 'Pip' })
    expect(fresh!.id).not.toBe(ash!.chat)
  } finally {
    await context.close()
    cleanup()
  }
})

test('a running agent still replies when the board restarts on a new port', async ({ browser }) => {
  const { root, cleanup } = agent_board()
  const page = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  const grace = process.env.TLDRAW_SYNC_DAEMON_GONE_MS
  const send = async (words: string) => {
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await field(page).fill(words)
    await send_button(page).click()
    await expect(answers(page, 'You said: ' + words)).toBeVisible({ timeout: joined_ms })
  }
  try {
    process.env.TLDRAW_SYNC_DAEMON_GONE_MS = '300'
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Restart')
    const session = String(created.session.id)
    const open = async (port: number) => {
      await page.goto(`http://127.0.0.1:${port}/s/${session}`)
      await chat_open(page)
    }
    const original = Number(new URL(String(created.stage_url)).port)
    await open(original)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await send('before restart')
    // Choose the next port while the first is still occupied. The listener used to follow
    // this move and show the agent as present while the host kept replying to the old port.
    const port = await port_free()
    const [pid] = hosts_started(root, session)
    const log = () => fs.readFileSync(path.join(root, 'agents', `${session}-${pid}.log`), 'utf8')
    await field(page).fill('offline: finish once')
    await send_button(page).click()
    await expect(page.getByText('Wait for outage').first()).toBeVisible({ timeout: joined_ms })
    await page.goto('about:blank')
    command(root, 'stop')
    fs.writeFileSync(path.join(root, 'offline'), '', { flag: 'wx' })
    // Wait through both the listener's grace period and the answer's last delivery attempt.
    await expect.poll(log, { timeout: joined_ms }).toContain('updated unreachable')
    await expect.poll(log, { timeout: joined_ms }).toContain('daemon_gone: listening again')
    expect(command(root, 'start', '--no-open', '--port', String(port)).status).toBe('success')
    await open(port)
    await expect(answers(page, 'Finished offline.')).toHaveCount(1, { timeout: joined_ms })
    await send('new port')
    expect(hosts_started(root, session)).toEqual([pid])
    expect(fs.readFileSync(path.join(root, 'executions'), 'utf8')).toBe('1')

    // The host reads decisions over a separate connection. It must follow the same restart.
    await field(page).fill('ask: after restart')
    await send_button(page).click()
    const question = page.getByRole('group', { name: 'Pip wants to run' })
    await question.getByRole('button', { name: 'Allow' }).click()
    await expect(answers(page, /Allowed, and the lane tests pass/)).toBeVisible()
  } finally {
    if (grace === undefined) delete process.env.TLDRAW_SYNC_DAEMON_GONE_MS
    else process.env.TLDRAW_SYNC_DAEMON_GONE_MS = grace
    await page.close()
    cleanup()
  }
})

// On 2026-12-23 one agent's pkill, meant for a test run of its own, ended five others on five
// boards: each left its board, its request failed, and the work stood still until it was noticed.
// Stopped from outside, an agent keeps its place, its conversation and its request, and goes on.
test('an agent stopped from outside goes on with its work by itself', async ({ browser }) => {
  const { root, cleanup } = agent_board()
  const page = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  const sessions = () => fs.readFileSync(path.join(root, 'cut-runs'), 'utf8').trim().split('\n')
  // The program a host runs, by its place under that host.
  const program = (host: number) => {
    const listed = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout
    const rows = listed.trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number))
    return rows.find(([, parent]) => parent === host)?.[0]
  }
  const work = async (words: string, count: number) => {
    await field(page).fill(`cut: ${words}`)
    await send_button(page).click()
    await expect.poll(() => fs.existsSync(path.join(root, 'cut-runs')) && sessions().length, {
      timeout: joined_ms,
    }).toBe(count)
    await expect(page.getByText('Run the gate').first()).toBeVisible({ timeout: joined_ms })
  }

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Kept')
    const session = String(created.session.id)
    const members = () => command(root, 'whiteboard-members', '--session', session).members
    await page.goto(String(created.stage_url))
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    const joined = members()
    const [host] = host_pids(root, session)

    // Its program alone is killed: the same host opens the same conversation.
    await work('the first fix', 1)
    const first = program(host!)
    process.kill(first!, 'SIGTERM')
    const [conversation] = sessions()
    await expect(answers(page, `Went on with the first fix in ${conversation}.`)).toBeVisible({
      timeout: joined_ms,
    })
    expect(host_pids(root, session)).toEqual([host])
    expect(program(host!)).not.toBe(first)

    // The host is killed: the board starts another in its place, with nobody asked.
    await work('the second fix', 2)
    process.kill(host!, 'SIGTERM')
    await expect(answers(page, `Went on with the second fix in ${conversation}.`)).toBeVisible({
      timeout: joined_ms,
    })
    await expect.poll(() => host_pids(root, session)).toHaveLength(1)
    const [next] = host_pids(root, session)
    expect(next).not.toBe(host)
    expect(sessions()).toEqual([conversation, conversation])
    expect(members()).toEqual(joined)
    await expect(page.getByText('stopped working')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Run again' })).toHaveCount(0)
    await shot(page, 'went-on')

    // Killed with no request in hand while a helper of its own works, it sees to that too.
    await field(page).fill('helper: Compare the brakes')
    await send_button(page).click()
    await expect(answers(page, 'Started a helper.')).toBeVisible({ timeout: joined_ms })
    process.kill(program(next!)!, 'SIGTERM')
    await expect(messages(page).getByText('Checked on my helper.')).toBeVisible({ timeout: joined_ms })

    // A program that dies each time it starts cannot work: tried a few times, it is let go.
    await field(page).fill('dies: at once')
    await send_button(page).click()
    await expect(page.getByText('Claude stopped working.')).toBeVisible({ timeout: joined_ms })
    await expect.poll(members, { timeout: joined_ms }).toEqual([])
    await expect.poll(() => host_pids(root, session), { timeout: joined_ms }).toEqual([])
  } finally {
    await page.close()
    cleanup()
  }
})

// A helper the agent left at work after answering keeps it at work on Home, as its program
// says, until the helper has ended and the agent has gone on from its work.
test('an agent stays at work on Home while a helper it started works', async ({ browser }) => {
  const { root, cleanup } = agent_board()
  const page = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Vision')
    const session = String(created.session.id)
    const port = Number(new URL(String(created.stage_url)).port)
    await page.goto(`http://127.0.0.1:${port}/s/${session}`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    const at_work = async () => {
      const latest = await page.evaluate(async () => (await fetch('/api/latest')).json())
      const agents = (latest as { agents: { board: string; state: string; text: string }[] })
        .agents
      const agent = agents.find((one) => one.board === session)
      return agent === undefined ? null : `${agent.state}: ${agent.text}`
    }
    await field(page).fill('helper: Draft the vision')
    await send_button(page).click()
    await expect(answers(page, 'Started a helper.')).toBeVisible({ timeout: joined_ms })
    await expect.poll(at_work).toBe('working: My helper is at work: Draft the vision')
    fs.writeFileSync(path.join(root, 'helper-working'), '', { flag: 'wx' })
    await expect.poll(at_work).toBe("working: Going on from my helper's work")
    fs.writeFileSync(path.join(root, 'agent-resumed'), '', { flag: 'wx' })
    await expect.poll(at_work, { timeout: 10_000 }).toBe('idle: ')
    expect(fs.existsSync(path.join(root, 'helper-working'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'agent-resumed'))).toBe(false)
  } finally {
    await page.close()
    cleanup()
  }
})

const fold_rest = (card: ReturnType<Page['locator']>) =>
  card.evaluate((element) =>
    Promise.all(
      element.closest('.fold')!.getAnimations({ subtree: true }).map((one) => one.finished),
    ),
  )

// The chat of one board open beside another, a new agent starts on the board on screen: on
// 2026-12-23 one started from Issues joined the board of the chat, and was asked there instead.
test.describe('beside another board', () => {
  test.use({
    except: { check: 'lifetime', reason: 'An open chat stays beside the board turned to.' },
  })

  test('an agent started beside another board\'s chat joins the board on screen', async ({ browser }) => {
    const { root, cleanup } = agent_board()
    const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
    const ipad = await context.newPage()

    try {
      await start_disposable(root)
      const talked = String(command(root, 'session-create', '--name', 'Branding').session.id)
      const created = command(root, 'session-create', '--name', 'Issues')
      const seen = String(created.session.id)
      const names = (session: string): string[] =>
        command(root, 'whiteboard-members', '--session', session).members
          .map((one: { label: string }) => one.label)
      const join = ['--session', talked, '--label', 'Marlow', '--out', path.join(root, 'm.json')]
      expect(command(root, 'whiteboard-join', ...join).code).toBe('joined')
      const beside = ['--session', seen, '--label', 'Rook', '--out', path.join(root, 'r.json')]
      expect(command(root, 'whiteboard-join', ...beside).code).toBe('joined')

      await ipad.goto(`${new URL(String(created.stage_url)).origin}/s/${talked}`)
      await chat_open(ipad)
      await ipad.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
      const jump = ipad.getByRole('textbox', { name: 'Jump to a board or chat' })
      await jump.fill('iss')
      await jump.press('Enter')
      await expect(ipad).toHaveURL(new RegExp(`/s/${seen}`))
      const origin = ipad.locator('.chat__origin-link')
      await expect(origin).toContainText('Branding')

      await ipad.getByRole('button', { name: 'Start an agent' }).click()
      const offer = ipad.getByRole('group', { name: 'Start an agent' })
      await expect(offer).toContainText('Starts on Issues, in a new chat.')
      await expect(jump).toHaveCount(0)
      await fold_rest(offer)
      await shot(ipad, 'starts-on-screen')
      await offer.getByRole('button', { name: 'Start Claude' }).click()
      await expect(origin).toHaveCount(0)
      await expect.poll(() => names(seen).length, { timeout: joined_ms }).toBe(2)
      expect(names(talked)).toEqual(['Marlow'])

      // The chat that opens turns to the agent started, not to the one already there.
      const added = names(seen).find((name) => name !== 'Rook')!
      await expect(pill_name(ipad)).toHaveText(added, { timeout: joined_ms })
    } finally {
      await context.close()
      cleanup()
    }
  })
})

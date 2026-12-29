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
    const folder = path.join(root, 'home', 'boards', `Agents (${session})`)
    fs.mkdirSync(folder, { recursive: true })
    fs.symlinkSync(root, path.join(folder, 'code'))
    const port = new URL(String(created.stage_url)).port
    const origin = `http://${address}:${port}`
    await ipad.goto(`${origin}/s/${session}`)
    await expect(ipad.getByRole('heading', { name: 'Pair this device first' })).toBeVisible()
    await expect(ipad.locator('.tl-canvas')).toHaveCount(0)
    await shot(ipad, '1-pair-first')
    const paired = spawnSync(process.env.BUN ?? 'bun', ['src/cli/main.ts', 'pair'], {
      env: { ...process.env, BOARD_DATA_DIR: root },
      encoding: 'utf8',
    })
    expect(paired.status).toBe(0)
    const code = /\/\?device=([0-9a-f]{32})/.exec(paired.stdout)?.[1]
    expect(code).toBeDefined()
    expect(paired.stdout).not.toMatch(/\/s\/[^/]+\?device=/)
    await ipad.goto(`${origin}/s/${session}?device=${code}`)
    await expect(ipad.locator('html')).toHaveAttribute('data-device', 'paired')
    await expect(ipad.locator('.tl-canvas')).toBeVisible()
    expect(await ipad.getByRole('status').filter({ hasText: /pair/i }).count()).toBe(0)

    expect(new URL(ipad.url()).searchParams.get('device')).toBe(code)
    expect(new URL(ipad.url()).hash).toBe('')
    const icon = await ipad.context().browser()!.newPage()
    await icon.goto(ipad.url())
    await expect(icon.locator('html')).toHaveAttribute('data-device', 'paired')
    await icon.close()

    const stranger = await ipad.context().browser()!.newPage()
    await stranger.goto(`${origin}/s/${session}?device=${'f'.repeat(32)}`)
    await expect(stranger.getByText('That code was used up or is too old.')).toBeVisible()
    await expect(stranger.locator('.tl-canvas')).toHaveCount(0)
    await stranger.close()

    await ipad.reload()
    await expect(ipad.locator('.tl-canvas')).toBeVisible()
    expect(new URL(ipad.url()).searchParams.get('device')).toBe(code)
    await expect(ipad.locator('html')).not.toHaveAttribute('data-device')
    await chat_open(ipad)

    await expect(ipad.getByText('No agent here yet.')).toBeVisible()
    await expect(ipad.getByRole('button', { name: 'Start Claude' })).toBeVisible()
    await shot(ipad, '2-no-agent')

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

    await ipad.getByRole('button', { name: 'Start Claude' }).click()
    const agent = chat_pill(ipad)
    await expect(agent).toHaveAccessibleName('Pip. Chats', { timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^End/ })).toHaveCount(0)
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await shot(ipad, '3-joined')

    await field(ipad).fill('hello there')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: hello there/)).toBeVisible({ timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^Show 1 step/ })).toBeVisible()
    await shot(ipad, '4-answered')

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

    await field(ipad).fill('Which model?')
    await send_button(ipad).click()
    await expect(answers(ipad, /I work with fable\./)).toBeVisible({ timeout: joined_ms })
    const kept = fs.readFileSync(path.join(config, 'agents.toml'), 'utf8')
    expect(kept).toContain('model = "fable"')

    const listeners = spawnSync('pgrep', ['-f', `whiteboard-listen --binding ${root}`], {
      encoding: 'utf8',
    })
    expect(listeners.stdout.trim()).toBe('')
    await field(ipad).fill('still there')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: still there/)).toBeVisible({ timeout: joined_ms })

    await field(ipad).fill('slow: take your time')
    await send_button(ipad).click()
    const stop = ipad.getByRole('button', { name: 'Stop', exact: true })
    await expect(ipad.locator('.chat__task')).toContainText('Wait for the slow thing')
    await shot(ipad, '5-working')
    await stop.click()
    await expect(stop).toHaveCount(0)
    await expect(answers(ipad, 'Stopped.')).toBeVisible()
    await shot(ipad, '6-stopped')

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

    const carry = ipad.getByRole('group', { name: 'Carry this chat on' })
    await expect(carry).toContainText('Pip has left this chat', { timeout: joined_ms })
    await expect(field(ipad)).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toBeVisible()
    await expect(agent).toHaveAccessibleName('Pip, not connected. Chats')
    await shot(ipad, '10-ended')
    const tint = (el: Element) => getComputedStyle(el).getPropertyValue('--agent').trim()
    const pip = await answers(ipad, /You said: hello there/).evaluate(tint)
    expect(command(root, 'whiteboard-members', '--session', session).members).toEqual([])

    await carry.getByRole('button', { name: 'Add Claude' }).click()
    await expect(pill_name(ipad)).toHaveText('Ash', { timeout: joined_ms })
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await expect(carry).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toBeVisible()
    await field(ipad).fill('carry on')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: carry on/)).toBeVisible({ timeout: joined_ms })
    await expect(answers(ipad, /You said: hello there/)).toBeVisible()

    expect(await answers(ipad, /You said: hello there/).evaluate(tint)).toBe(pip)
    expect(await answers(ipad, /You said: carry on/).evaluate(tint)).not.toBe(pip)
    await shot(ipad, '11-carried')
    type Member = { id: string; label: string; chat?: string }
    const members = (): Member[] =>
      command(root, 'whiteboard-members', '--session', session).members
    const [ash] = members()
    expect(ash).toMatchObject({ label: 'Ash', chat: expect.stringMatching(/^m-[0-9a-f]{16}-/) })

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
    const port = await port_free()
    const [pid] = hosts_started(root, session)
    const log = () => fs.readFileSync(path.join(root, 'agents', `${session}-${pid}.log`), 'utf8')
    await field(page).fill('offline: finish once')
    await send_button(page).click()
    await expect(page.getByText('Wait for outage').first()).toBeVisible({ timeout: joined_ms })
    await page.goto('about:blank')
    command(root, 'stop')
    fs.writeFileSync(path.join(root, 'offline'), '', { flag: 'wx' })
    await expect.poll(log, { timeout: joined_ms }).toContain('updated unreachable')
    await expect.poll(log, { timeout: joined_ms }).toContain('daemon_gone: listening again')
    expect(command(root, 'start', '--no-open', '--port', String(port)).status).toBe('success')
    await open(port)
    await expect(answers(page, 'Finished offline.')).toHaveCount(1, { timeout: joined_ms })
    await send('new port')
    expect(hosts_started(root, session)).toEqual([pid])
    expect(fs.readFileSync(path.join(root, 'executions'), 'utf8')).toBe('1')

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

test('an agent stopped from outside goes on with its work by itself', async ({ browser }) => {
  const { root, cleanup } = agent_board()
  const page = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  const sessions = () => fs.readFileSync(path.join(root, 'cut-runs'), 'utf8').trim().split('\n')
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

    await work('the first fix', 1)
    const first = program(host!)
    process.kill(first!, 'SIGTERM')
    const [conversation] = sessions()
    await expect(answers(page, `Went on with the first fix in ${conversation}.`)).toBeVisible({
      timeout: joined_ms,
    })
    expect(host_pids(root, session)).toEqual([host])
    expect(program(host!)).not.toBe(first)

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

    await field(page).fill('helper: Compare the brakes')
    await send_button(page).click()
    await expect(answers(page, 'Started a helper.')).toBeVisible({ timeout: joined_ms })
    process.kill(program(next!)!, 'SIGTERM')
    await expect(messages(page).getByText('Checked on my helper.')).toBeVisible({ timeout: joined_ms })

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

      const added = names(seen).find((name) => name !== 'Rook')!
      await expect(pill_name(ipad)).toHaveText(added, { timeout: joined_ms })
    } finally {
      await context.close()
      cleanup()
    }
  })
})

// Even an older installation with both desk and drawer configured must deliver every request
// to the chosen agent. Only the agent may hand work to a drawer. A spare can draw in parallel.
//
// Run: bun run build && npx playwright test tests/agent_drawer.e2e.ts

import { expect, test } from './journey'
import { hosts_stop } from './agent_processes'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  action_ms,
  answers,
  chat_open,
  chat_pill,
  command,
  field,
  ipad_portrait,
  messages,
  navigation_ms,
  send_button,
  start_disposable,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

test('the agent gets every message and can delegate drawings', async ({ browser }) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-drawer-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "ask"',
    `folder = "${root}"`,
    'desk = "haiku"',
    'drawer = "sonnet"',
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Drawer')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    await page.goto(`http://127.0.0.1:${port}/s/${session}/draw`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })

    for (const words of ['draw: a card saying hello', 'merge it']) {
      await field(page).fill(words)
      await send_button(page).click()
      await expect(answers(page, 'You said: ' + words)).toBeVisible({ timeout: joined_ms })
    }

    // A follow-up steers the same turn while the agent is busy.
    await field(page).fill('busy: build it')
    await send_button(page).click()
    await expect(page.getByText('Build it').first()).toBeVisible({ timeout: joined_ms })
    await field(page).fill('also update docs')
    await send_button(page).click()
    await expect(answers(page, 'Built: busy: build it / also update docs')).toBeVisible({
      timeout: joined_ms,
    })

    // The agent hands its drawer a drawing of its own through the port beside its binding.
    const held = fs.readdirSync(path.join(root, 'agents'))
    const binding = held.find((name) => name.endsWith('.binding'))
    expect(binding).toBeDefined()
    expect(held).toContain(`${binding}.drawer`)
    const file = path.join(root, 'agents', binding!)
    // Not waited on, the drawing is handed over at once and said on the board when done.
    const handed = command(root, 'whiteboard-draw', '--binding', file, '--message', 'a big map')
    expect(handed).toMatchObject({ status: 'success', code: 'handed' })
    await expect(messages(page).getByText('Drew: a big map')).toBeVisible({ timeout: joined_ms })

    // Waited on, the command answers with what the drawer drew, or why it gave the job back.
    const wait = ['--wait', '30']
    const draw = ['whiteboard-draw', '--binding', file, ...wait, '--message']
    const drawn = command(root, ...draw, 'three cards')
    expect(drawn).toMatchObject({ status: 'success', code: 'drawn', answer: 'Drew: three cards' })
    const up = ['--binding', file, ...wait, '--message', 'handup: the plan']
    expect(command(root, 'whiteboard-draw', ...up)).toMatchObject({
      code: 'handed_up',
      answer: 'it needs thought.',
    })
    // Not waited on and given back, the agent is told so in a turn of the host's own, and its
    // answer is said on the board: the host once dropped it, as no request on the board was in
    // that turn.
    const back = ['--binding', file, '--message', 'handup: the route']
    expect(command(root, 'whiteboard-draw', ...back)).toMatchObject({ code: 'handed' })
    await expect(messages(page).getByText('Drew it myself.')).toBeVisible({ timeout: joined_ms })
    // The drawer's one step: an edit of adds alone, written on the command's input.
    const scene = command(root, 'whiteboard-scene', '--binding', file)
    const card = { id: 'shape:new-a', type: 'geo', x: 0, y: 0, props: { w: 200, h: 80 } }
    const edit = JSON.stringify({ base_sequence: scene.base_sequence, adds: [card] })
    const argv = ['src/cli/main.ts', 'whiteboard-edit', '--binding', file, '--file', '-', '--json']
    const env = { ...process.env, BOARD_DATA_DIR: root }
    const run = spawnSync(process.env.BUN ?? 'bun', argv, { input: edit, env, encoding: 'utf8' })
    expect(JSON.parse(run.stdout)).toMatchObject({ status: 'success', code: 'edit_written' })

    // While the drawer is on a long drawing, another job gets a spare drawer
    // of its own, is answered first, and the spare is gone once it has drawn.
    // Every program of this board's agent names the root in its arguments: the spare is one
    // more of them while it draws, and none stays behind.
    const programs = () => {
      const listed = spawnSync('pgrep', ['-f', root], { encoding: 'utf8' })
      return listed.stdout.split('\n').filter((line) => line.trim() !== '').length
    }
    const before = programs()
    const long = ['--binding', file, '--message', 'long: a big map']
    expect(command(root, 'whiteboard-draw', ...long)).toMatchObject({ code: 'handed' })
    const quick = ['--binding', file, '--message', 'a quick card']
    expect(command(root, 'whiteboard-draw', ...quick)).toMatchObject({ code: 'handed' })
    await expect.poll(programs, { timeout: joined_ms }).toBe(before + 1)
    await expect(messages(page).getByText('Drew: a quick card')).toBeVisible({ timeout: joined_ms })
    await expect(messages(page).getByText('Drew: long: a big map')).toHaveCount(0)
    fs.writeFileSync(path.join(root, 'spare-finished'), '', { flag: 'wx' })
    await expect(messages(page).getByText('Drew: long: a big map')).toBeVisible({
      timeout: joined_ms,
    })
    expect(fs.existsSync(path.join(root, 'spare-finished'))).toBe(false)
    await expect.poll(programs, { timeout: joined_ms }).toBe(before)

    const none = path.join(root, 'none.binding')
    fs.copyFileSync(file, none)
    const refused = command(root, 'whiteboard-draw', '--binding', none, '--message', 'a card')
    expect(refused).toMatchObject({ status: 'failure', code: 'no_drawer' })
  } finally {
    await context.close()
    // The agent's host and listener go with the board.
    hosts_stop(root)
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
})

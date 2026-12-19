// Idle-agent lifecycle end-to-end: helpers start lazily and shed when idle; an idle
// agent stays awake while its board is open or while it owns a background child job; once quiet
// and closed it sleeps with no process at all, and the board starts it again with --resume on
// the next message; a long-dormant agent outside the keep floor retires cleanly; and a host
// whose daemon stops exits cleanly instead of lingering forever.
//
// Run: bun run build && bunx playwright test tests/agent_idle.e2e.ts

import { expect, test, type Page } from './journey'
import { host_pids, hosts_started, hosts_stop } from './agent_processes'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  action_ms,
  answers,
  chat_open,
  chat_pill,
  command,
  field,
  home_opened_show,
  ipad_portrait,
  messages,
  navigation_ms,
  send_button,
  start_disposable,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

async function wake(page: Page) {
  const badge = chat_pill(page).locator('.chat__disc')
  const bubble = page.getByTestId('chat-presence')
  await expect(chat_pill(page)).toHaveAccessibleName(/sleeping/)
  await expect(bubble).toHaveAttribute('data-sleeping', 'true')
  await expect(badge).toHaveAttribute('data-agent-status', 'sleeping')
  await field(page).fill('resume?')
  await send_button(page).click()
  await expect(badge).toHaveAttribute('data-agent-status', 'awake')
  await expect(bubble).not.toHaveAttribute('data-sleeping')
}

function count_procs(pattern: string): number {
  const out = spawnSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8' }).stdout
  return out
    .split('\n')
    .filter((line) => line.includes(pattern) && !line.includes('ps -A')).length
}

test('helpers shed, thinker shows sleep and resumes, and guards protect live work', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-idle-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "never-ask"',
    `folder = "${root}"`,
    'desk = "haiku"',
    'drawer = "sonnet"',
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)

  const env_keys = [
    'XDG_CONFIG_HOME',
    'TLDRAW_SYNC_WARM_AGENTS',
    'TLDRAW_SYNC_KEPT_AGENTS',
    'TLDRAW_SYNC_IDLE_HELPER_MS',
    'TLDRAW_SYNC_IDLE_HIBERNATE_MS',
    'TLDRAW_SYNC_IDLE_RETIRE_MS',
    'TLDRAW_SYNC_IDLE_TICK_MS',
    'TLDRAW_SYNC_JOB_GRACE_MS',
    'TLDRAW_SYNC_DAEMON_GONE_MS',
  ] as const
  const saved = Object.fromEntries(env_keys.map((k) => [k, process.env[k]]))

  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '1'
  process.env.TLDRAW_SYNC_IDLE_HELPER_MS = '1200'
  process.env.TLDRAW_SYNC_IDLE_HIBERNATE_MS = '2200'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '60000'
  process.env.TLDRAW_SYNC_IDLE_TICK_MS = '300'
  process.env.TLDRAW_SYNC_JOB_GRACE_MS = '0'
  process.env.TLDRAW_SYNC_DAEMON_GONE_MS = '1200'

  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const page = await context.newPage()
  // Every fake_claude process for this board carries the board's temp root in --add-dir / prompt.
  const fake_procs = () =>
    spawnSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.includes('fake_claude.ts') && line.includes(root)).length
  const host_procs = () => count_procs(root) + host_pids(root).length

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'IdleLife')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    const board_url = `http://127.0.0.1:${port}/s/${session}/draw`

    await page.goto(board_url)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })

    const badge = chat_pill(page).locator('.chat__disc')
    await expect(badge).toHaveAttribute('data-agent-status', 'awake')
    // 1. Lazy helpers: only the thinker is running after join (no desk or drawer spawned yet).
    expect(fake_procs()).toBe(1)

    // Ask initial session id before hibernation.
    await field(page).fill('resume?')
    await send_button(page).click()
    const fresh = answers(page, /Resumed: fresh \(session fake-session-[a-f0-9]+\)\./)
    await expect(fresh).toBeVisible({ timeout: joined_ms })
    const initial_text = (await fresh.textContent()) ?? ''
    const session_id = /fake-session-[a-f0-9]+/.exec(initial_text)![0]

    // No desk started. An explicit drawing starts a drawer, which sheds when idle.
    expect(fake_procs()).toBe(1)
    const agents_dir = path.join(root, 'agents')
    const binding = fs.readdirSync(agents_dir).find((name) => name.endsWith('.binding'))!
    const file = path.join(agents_dir, binding)
    command(root, 'whiteboard-draw', '--binding', file, '--message', 'a quick card')
    await expect(messages(page).getByText('Drew: a quick card')).toBeVisible({ timeout: joined_ms })
    await expect.poll(fake_procs, { timeout: joined_ms }).toBe(1)

    // 2. Board-open guard: while the page is open, thinker stays awake past hibernate_idle_ms.
    await page.waitForTimeout(2800)
    expect(fake_procs()).toBe(1)

    // 3. Close the board tab -> it sleeps with no process, thinker or host, and stays on board.
    const project = command(root, 'project-create', '--name', 'Coast').project.id
    command(root, 'session-move', '--session', session, '--project', project)
    await page.goto(`http://127.0.0.1:${port}/draw`)
    await expect.poll(fake_procs, { timeout: joined_ms }).toBe(0)
    await expect.poll(() => host_pids(root, session).length, { timeout: joined_ms }).toBe(0)
    // Its answers, read in the chat, wait on Home in the fold of those opened, each with its
    // disc asleep.
    await home_opened_show(page)
    const discs = page.locator('.home__disc[data-agent-status="sleeping"]')
    await expect(discs.first()).toHaveAccessibleName('Pip, sleeping')
    await page.getByRole('button', { name: 'Fold Coast' }).click()
    await expect(page.getByTestId('rail-listening')).toHaveAttribute('data-sleeping', 'true')
    await page.goto(`http://127.0.0.1:${port}/draw?at=project-${project}`)
    const row = page.locator('a.work__line')
    await expect(row.locator(discs)).toBeVisible()
    await expect(row).toHaveAccessibleName(/Pip, sleeping/)

    // 4. Reopen board: sleeping, and on it. Sending starts a host, which wakes it with --resume.
    await page.goto(board_url)
    await chat_open(page)
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await wake(page)
    await expect(
      answers(page, `Resumed: ${session_id} (session ${session_id}).`),
    ).toBeVisible({ timeout: joined_ms })
    expect(fake_procs()).toBeGreaterThanOrEqual(1)
    expect(host_pids(root, session)).toHaveLength(1)

    // 5. Live child-job guard: a background job vetoes hibernation even after closing the board.
    await field(page).fill('bg: run watcher')
    await send_button(page).click()
    await expect(answers(page, 'Started background job.')).toBeVisible({ timeout: joined_ms })
    await page.goto('about:blank')
    await page.waitForTimeout(3000)
    expect(fake_procs()).toBe(1)

    // 6. Even after a long clean stop, the same conversation wakes on the next message.
    command(root, 'stop')
    await expect.poll(host_procs, { timeout: joined_ms }).toBe(0)
    expect(fs.existsSync(file)).toBe(true)
    await start_disposable(root)
    const restarted = command(root, 'status')
    await page.goto(`http://127.0.0.1:${restarted.port}/s/${session}/draw`)
    await chat_open(page)
    await wake(page)
    await expect(answers(page, `Resumed: ${session_id} (session ${session_id}).`)).toHaveCount(2, {
      timeout: joined_ms,
    })
  } finally {
    await context.close()
    hosts_stop(root)
    command(root, 'stop')
    for (const k of env_keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a long-dormant agent outside the keep floor retires cleanly while a kept agent stays', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-retire-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "never-ask"',
    `folder = "${root}"`,
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)

  const env_keys = [
    'XDG_CONFIG_HOME',
    'TLDRAW_SYNC_WARM_AGENTS',
    'TLDRAW_SYNC_KEPT_AGENTS',
    'TLDRAW_SYNC_IDLE_HIBERNATE_MS',
    'TLDRAW_SYNC_IDLE_RETIRE_MS',
    'TLDRAW_SYNC_IDLE_TICK_MS',
    'TLDRAW_SYNC_JOB_GRACE_MS',
  ] as const
  const saved = Object.fromEntries(env_keys.map((k) => [k, process.env[k]]))

  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '1'
  process.env.TLDRAW_SYNC_IDLE_HIBERNATE_MS = '900'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '1800'
  process.env.TLDRAW_SYNC_IDLE_TICK_MS = '300'
  process.env.TLDRAW_SYNC_JOB_GRACE_MS = '0'

  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const first = command(root, 'session-create', '--name', 'Older')
    const second = command(root, 'session-create', '--name', 'Newer')
    const s1 = String(first.session.id)
    const s2 = String(second.session.id)
    const port = new URL(String(first.stage_url)).port

    await page.goto(`http://127.0.0.1:${port}/s/${s1}/draw`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })

    // Give the newer board a strictly later join timestamp, then close the browser tab.
    await page.waitForTimeout(300)
    await page.goto(`http://127.0.0.1:${port}/s/${s2}/draw`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await page.goto('about:blank')

    const members_of = (session: string) =>
      (command(root, 'whiteboard-members', '--session', session).members as unknown[]).length

    // Older agent (rank 2 > kept_min 1) retires cleanly; newer agent (rank 1 <= kept_min 1) stays.
    await expect.poll(() => members_of(s1), { timeout: joined_ms }).toBe(0)
    await page.waitForTimeout(1000)
    expect(members_of(s2)).toBe(1)
  } finally {
    await context.close()
    hosts_stop(root)
    command(root, 'stop')
    for (const k of env_keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a sleeping agent has no process, and wakes on a new host with its name and session', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-asleep-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "never-ask"',
    `folder = "${root}"`,
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)

  const env_keys = [
    'XDG_CONFIG_HOME',
    'TLDRAW_SYNC_WARM_AGENTS',
    'TLDRAW_SYNC_KEPT_AGENTS',
    'TLDRAW_SYNC_IDLE_HIBERNATE_MS',
    'TLDRAW_SYNC_IDLE_RETIRE_MS',
    'TLDRAW_SYNC_IDLE_TICK_MS',
    'TLDRAW_SYNC_JOB_GRACE_MS',
    'TLDRAW_SYNC_DAEMON_GONE_MS',
  ] as const
  const saved = Object.fromEntries(env_keys.map((k) => [k, process.env[k]]))

  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '1'
  process.env.TLDRAW_SYNC_IDLE_HIBERNATE_MS = '900'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '600000'
  process.env.TLDRAW_SYNC_IDLE_TICK_MS = '300'
  process.env.TLDRAW_SYNC_JOB_GRACE_MS = '0'
  process.env.TLDRAW_SYNC_DAEMON_GONE_MS = '1200'

  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const page = await context.newPage()
  const fake_procs = () =>
    spawnSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.includes('fake_claude.ts') && line.includes(root)).length

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Asleep')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    const board_url = `http://127.0.0.1:${port}/s/${session}/draw`

    await page.goto(board_url)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    const named = (await chat_pill(page).textContent()) ?? ''
    const first = host_pids(root, session)
    expect(first).toHaveLength(1)
    expect(hosts_started(root, session)).toEqual(first)

    await field(page).fill('resume?')
    await send_button(page).click()
    const fresh = answers(page, /Resumed: fresh \(session fake-session-[a-f0-9]+\)\./)
    await expect(fresh).toBeVisible({ timeout: joined_ms })
    const session_id = /fake-session-[a-f0-9]+/.exec((await fresh.textContent()) ?? '')![0]

    // Quiet and closed: it sleeps, and nothing of it runs, neither thinker nor host. Its record
    // is beside its binding, and it is still a member of the board.
    await page.goto('about:blank')
    await expect.poll(() => host_pids(root, session).length, { timeout: joined_ms }).toBe(0)
    expect(fake_procs()).toBe(0)
    const asleep = fs.readdirSync(path.join(root, 'agents')).filter((n) => n.endsWith('.sleep'))
    expect(asleep).toHaveLength(1)
    const members = command(root, 'whiteboard-members', '--session', session).members as unknown[]
    expect(members).toHaveLength(1)

    // The agent is still there by its name, asleep; the next message starts a host on the newest
    // code, which takes the record and wakes the same session.
    await page.goto(board_url)
    await chat_open(page)
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    expect((await chat_pill(page).textContent()) ?? '').toBe(named)
    await wake(page)
    await expect(
      answers(page, `Resumed: ${session_id} (session ${session_id}).`),
    ).toBeVisible({ timeout: joined_ms })
    const woken = host_pids(root, session)
    expect(woken).toHaveLength(1)
    expect(woken[0]).not.toBe(first[0])
    expect(hosts_started(root, session).sort()).toEqual([...first, ...woken].sort())
    expect(fs.readdirSync(path.join(root, 'agents')).filter((n) => n.endsWith('.sleep'))).toEqual(
      [],
    )
  } finally {
    await context.close()
    hosts_stop(root)
    command(root, 'stop')
    for (const k of env_keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

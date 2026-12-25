// Agents on a phone held upright. The plus offers the agents set up on the Mac in a sheet that
// rises from the foot of the chat, as wide as the screen, each agent one row with its words on
// one line, over a flat tint; the tint, Escape or a pull down puts it away, and the plus stays
// a plus. On 2026-12-08 the iPad's floating card was squeezed onto the phone instead: Claude's
// row hung off its right edge and its line stood a word to a line. An agent that has left
// leaves its chat a bar in the field's own place and height, with two agents to add one press
// away; the card that stood there before was 170pt tall and hid the last words of the thread.
// Claude and Codex here are both the stand-in that speaks Claude's stream-json
// (fake_claude.ts), and the page is opened over loopback, from the Mac itself, so no pairing
// is asked.
//
// Run: bun run build && npx playwright test tests/phone_agents.e2e.ts

import { expect, test, type Locator, type Page } from './journey'
import { hosts_stop } from './agent_processes'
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
  ipad_portrait,
  navigation_ms,
  pill_name,
  send_button,
  start_disposable,
} from './whiteboard_board'
import { chat_reflow } from './chat_reflow'
import { settled, shot_checked } from './layout_faults'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

// An iPhone 15 Pro's page, in its browser, upright.
const upright = { width: 393, height: 659 }

const box = async (locator: Locator) => (await locator.boundingBox())!

async function shot(page: Page, name: string) {
  await shot_checked(page, `${name}.png`)
}

// Once whatever moves in the chat has come to rest.
async function rested(page: Page) {
  const chat = page.getByRole('complementary', { name: 'Chat' })
  await expect
    .poll(() =>
      chat.evaluate((one) =>
        one.getAnimations({ subtree: true }).every((motion) => motion.playState !== 'running'),
      ),
    )
    .toBe(true)
}

// The offer lies along the foot of the screen, as wide as it, and every row and its words fit
// inside it: the name and what it is on a line each, none cut short.
async function offer_fits(offer: Locator, viewport = upright) {
  const sheet = await box(offer)
  expect(sheet.x).toBe(0)
  expect(sheet.width).toBe(viewport.width)
  expect(Math.abs(sheet.y + sheet.height - viewport.height)).toBeLessThan(1)
  const rows = await offer.getByRole('listitem').all()
  expect(rows.length).toBeGreaterThan(0)

  for (const row of rows) {
    const place = await box(row)
    expect(place.x).toBeGreaterThanOrEqual(sheet.x)
    expect(place.x + place.width).toBeLessThanOrEqual(sheet.x + sheet.width)
    const press = await box(row.getByRole('button', { name: /^(Start|Add) / }))
    expect(press.x + press.width).toBeLessThanOrEqual(place.x + place.width)

    for (const words of await row.locator('.chat__start-name, .chat__start-model > span').all()) {
      const [height, line, cut] = await words.evaluate((one) => [
        one.getBoundingClientRect().height,
        parseFloat(getComputedStyle(one).lineHeight),
        one.scrollWidth > one.clientWidth ? 1 : 0,
      ])
      expect(height).toBeLessThanOrEqual(line + 1)
      expect(cut).toBe(0)
    }
  }
}

// Nothing of the chat behind shows through the offer. On 2026-12-25 the composer's microphone
// stood over the last agent's press: here each point over the field is the sheet's own.
async function offer_covers(page: Page, offer: Locator) {
  const voice = page.locator('.chat__composer .chat__voice[data-holdable]')
  await expect(voice).toHaveCount(1)
  const under = await box(voice)
  const sheet = await box(offer)
  const [x, y] = [under.x + under.width / 2, under.y + under.height / 2]
  expect(y).toBeGreaterThan(sheet.y)
  const covered = await offer.evaluate(
    (one, [x, y]) => one.contains(document.elementFromPoint(x, y)),
    [x, y] as const,
  )
  expect(covered).toBe(true)
}

// The last words of the thread are wholly in sight, above the bar in the field's place.
async function last_in_sight(page: Page, last: Locator, bar: Locator) {
  await rested(page)
  const words = await box(last)
  const thread = await box(page.locator('.chat__scroll'))
  const foot = await box(bar)
  expect(words.y).toBeGreaterThanOrEqual(thread.y)
  expect(words.y + words.height).toBeLessThanOrEqual(thread.y + thread.height)
  expect(words.y + words.height).toBeLessThanOrEqual(foot.y)
}

test('agents are started and carried on from a phone held upright', async ({ browser }) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-agents-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agent = (name: string) =>
    [`[${name}]`, `start = "${fake}"`, 'permissions = "ask"', `folder = "${root}"`, ''].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), [agent('Claude'), agent('Codex')].join('\n'))
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: upright, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    // The microphone that can be flicked stands above what is beside it.
    command(root, 'feature-on', '--name', 'hold_record')
    const created = command(root, 'session-create', '--name', 'Agents')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    await page.goto(`http://127.0.0.1:${port}/s/${session}`)
    await chat_open(page)
    await page.getByRole('separator', { name: 'Chat height' }).press('ArrowDown')
    const first = page.locator('.chat__start-place').first()
    await expect(first.getByRole('button', { name: 'Thinking: Medium' })).toBeVisible()
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await field(page).fill('hello there. Which level?')
    await send_button(page).click()
    const last = answers(page, 'Started opus with medium.')
    await expect(last).toBeVisible({ timeout: joined_ms })
    expect(fs.readFileSync(path.join(config, 'agents.toml'), 'utf8')).not.toContain('model =')

    // The plus offers the agents in a sheet from the foot of the chat, and stays a plus.
    const plus = page.getByRole('button', { name: 'Start an agent' })
    const offer = page.getByRole('group', { name: 'Start an agent' })
    const closed = await plus.evaluate((one) => getComputedStyle(one).backgroundColor)
    await plus.click()
    await expect(offer.getByRole('listitem')).toHaveText([
      'ClaudeOpusThinking Medium',
      'CodexOpusThinking Medium',
    ])
    await rested(page)
    await offer_fits(offer)
    await offer_covers(page, offer)
    await expect(plus).toHaveAttribute('aria-expanded', 'true')
    await expect(plus).toHaveCSS('background-color', closed)
    await expect(plus.locator('svg')).toHaveCSS('transform', 'none')
    await expect(offer.getByRole('button', { name: 'Start Codex' })).toBeInViewport({ ratio: 1 })
    await shot(page, 'start-offer-half')

    // A tap on the tint over the chat puts it away, and so does Escape; the chat stays.
    const sheet = await box(offer)
    await page.touchscreen.tap(upright.width / 2, sheet.y - 24)
    await expect(offer).toHaveCount(0)
    await expect(plus).toHaveAttribute('aria-expanded', 'false')
    await plus.click()
    await expect(offer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(offer).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Chat' })).toBeVisible()

    // Pulled down a little by its head it goes back; pulled far, it is put away.
    await plus.click()
    await rested(page)
    const head = await box(offer.locator('.bottom-sheet__head'))
    const x = head.x + head.width / 2
    const y = head.y + 12
    await page.mouse.move(x, y)
    await page.mouse.down()

    for (let i = 1; i <= 4; i++) await page.mouse.move(x, y + i * 10, { steps: 2 })

    await page.waitForTimeout(150)
    await page.mouse.up()
    await rested(page)
    expect(Math.abs((await box(offer)).y - sheet.y)).toBeLessThan(1)
    await page.mouse.move(x, y)
    await page.mouse.down()

    for (let i = 1; i <= 8; i++) await page.mouse.move(x, y + i * 20, { steps: 2 })

    await page.mouse.up()
    await expect(offer).toHaveCount(0)

    // Pip ends. Its chat stays, and the bar in the field's place is no taller than the field,
    // with the last words in sight above it, halfway up and pulled up.
    const well = await box(page.locator('.chat__composer'))
    // An earlier footer reflow must not silently switch to reading older messages.
    expect(await chat_reflow(page)).toBeLessThan(1)
    await chat_pill(page).focus()
    await page.keyboard.press('Shift+F10')
    const pip = page.getByRole('dialog', { name: 'Pip', exact: true })
    // The sheet rises from the foot: End is pressed once it stands.
    await settled(page)
    await pip.getByRole('button', { name: 'End Pip' }).click()
    const ending = page.getByRole('dialog', { name: 'End Pip?' })
    // WebKit can lay out the thread after removing the field but before
    // inserting the bar. Both are the same height, so a resize observer
    // need not fire. Read the actual intervening layout without scrolling.
    await page.locator('.chat__composer').evaluate((field) => {
      const foot = field.closest('.chat__foot')!
      const parent = foot.parentElement!
      const thread = parent.querySelector('.chat__scroll')!
      const remove = parent.removeChild
      parent.removeChild = function <T extends Node>(child: T) {
        const result = remove.call(this, child) as T
        if (foot.isSameNode(child)) {
          Reflect.deleteProperty(parent, 'removeChild')
          void thread.getBoundingClientRect()
        }
        return result
      }
    })
    await ending.getByRole('button', { name: 'End Pip' }).click()
    const carry = page.getByRole('group', { name: 'Carry this chat on' })
    await expect(carry).toHaveText('Pip has left this chatAdd an agent', { timeout: joined_ms })
    await expect(field(page)).toHaveCount(0)
    // The bar rises into the field's place: measured where it comes to stand.
    await settled(page)
    const bar = await box(carry)
    expect(bar.height).toBeLessThanOrEqual(well.height + 0.5)
    expect(Math.abs(bar.y + bar.height - (well.y + well.height))).toBeLessThan(1)
    await last_in_sight(page, last, carry)
    await expect(page.getByRole('button', { name: /newest message$/ })).toHaveCount(0)
    await shot(page, 'left-half')
    await page.getByRole('separator', { name: 'Chat height' }).click()
    await last_in_sight(page, last, carry)
    await shot(page, 'left-full')

    // The bar is the same on the iPad, in the chat beside the drawing.
    await page.setViewportSize(ipad_portrait)
    await last_in_sight(page, last, carry)
    expect((await box(carry)).height).toBeLessThanOrEqual(well.height + 0.5)
    await shot(page, 'left-ipad')
    await page.setViewportSize(upright)

    // Two agents could carry it on: one press offers both, each saying it reads the chat first.
    const add = carry.getByRole('button', { name: 'Add an agent' })
    await expect(add).toHaveAccessibleDescription('It reads what is here first.')
    await add.click()
    const adding = page.getByRole('group', { name: 'Add an agent' })
    await expect(adding.getByRole('listitem')).toHaveCount(2)
    await rested(page)
    await offer_fits(adding)
    const claude = adding.getByRole('button', { name: 'Add Claude' })
    await expect(claude).toHaveAccessibleDescription('It reads what is here first.')
    await shot(page, 'left-add')
    await claude.click()
    await expect(pill_name(page)).toHaveText('Ash', { timeout: joined_ms })
    await expect(carry).toHaveCount(0)
    await expect(field(page)).toBeVisible()
    await expect(last).toBeVisible()
  } finally {
    await context.close()
    // A listener left reconnecting to this board, once stopped, is ended with it; its host
    // goes with it.
    hosts_stop(root)
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// A stand-in for Antigravity. It lists multiple families and reports the actual launch arguments.
function antigravity(root: string) {
  const file = path.join(root, 'agy')
  const variants = [
    ...['High', 'XHigh', 'Medium', 'Low'].map(
      (level) => `gemini-4-neon-${level.toLowerCase()}\tGemini Neon (${level})`,
    ),
    ...['Medium', 'High', 'Low'].map(
      (level) => `gemini-4-carbon-${level.toLowerCase()}\tGemini Carbon (${level})`,
    ),
    ...['High', 'XHigh', 'Medium', 'Low'].map(
      (level) => `gemini-helium-${level.toLowerCase()}\tGemini Helium (${level})`,
    ),
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  ]
  const program = [
    '#!/bin/sh',
    'if [ "$1" = models ]; then',
    "cat <<'EOF'",
    'Fetching available models...',
    ...variants,
    'EOF',
    'exit 0',
    'fi',
    'echo "$@" > launched',
    'echo \'{"event":"init","conversation_id":"testing"}\'',
    'while read -r line; do',
    '  echo \'{"event":"result","result":{"status":"SUCCESS","response":"Fern"}}\'',
    'done',
  ]
  fs.writeFileSync(file, program.join('\n') + '\n', { mode: 0o700 })
  return ['[Antigravity]', `start = "${file}"`, 'permissions = "ask"', `folder = "${root}"`]
}

test('thinking is optional, follows the model and reaches the agent', async ({ browser }) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-agents-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agent = (name: string) =>
    [`[${name}]`, `start = "${fake}"`, 'permissions = "ask"', `folder = "${root}"`, ''].join('\n')
  const agents = [agent('Claude'), agent('ChatGPT'), ...antigravity(root)]
  fs.writeFileSync(path.join(config, 'agents.toml'), agents.join('\n'))
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: upright, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Agents')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    await page.goto(`http://127.0.0.1:${port}/s/${session}`)
    await chat_open(page)
    const rows = page.locator('.chat__start-place')
    const row = rows.first()
    const model = row.getByRole('button', { name: /^Model:/ })
    const thinking = row.getByRole('button', { name: /^Thinking:/ })
    const pick = (name: RegExp) => row.getByRole('radio', { name }).click()

    await expect(model).toHaveAccessibleName('Model: Opus')
    await expect(thinking).toHaveAccessibleName('Thinking: Medium')
    // The inline "No agent here yet." rows and their Start buttons must fit inside the scroller
    // on narrow screens without clipping the right edge.
    const scroller = await box(page.locator('.chat__scroll'))
    for (const item of await rows.all()) {
      const start = await box(item.getByRole('button', { name: /^Start / }))
      expect(start.x + start.width).toBeLessThanOrEqual(scroller.x + scroller.width)
    }
    await thinking.click()
    await expect(row.getByRole('radio')).toHaveCount(6)
    const medium = row.getByRole('radio', { name: /^Medium/ })
    await expect(medium).toHaveAttribute('aria-checked', 'true')
    await rested(page)
    await shot(page, 'thinking-open')
    await pick(/^Auto/)
    await expect(thinking).toHaveAccessibleName('Thinking: Auto')
    await thinking.click()
    await pick(/^Extra high/)
    await expect(thinking).toHaveAccessibleName('Thinking: Extra high')
    await model.click()
    await pick(/^Sonnet/)
    await expect(thinking).toHaveCount(0)
    await model.click()
    await pick(/^Fable/)
    await expect(thinking).toHaveAccessibleName('Thinking: Auto')
    await thinking.click()
    await expect(row.getByRole('radio')).toHaveCount(3)
    await expect(row.getByRole('radio').first()).toHaveAttribute('aria-checked', 'true')
    await pick(/^Low/)
    await expect(thinking).toHaveAccessibleName('Thinking: Low')
    await rested(page)
    await shot(page, 'fable-low')

    await page.getByRole('separator', { name: 'Chat height' }).press('ArrowDown')
    await row.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await field(page).fill('Which level?')
    await send_button(page).click()
    await expect(answers(page, 'Started fable with low.')).toBeVisible({ timeout: joined_ms })
    await page.getByRole('separator', { name: 'Chat height' }).click()
    await rested(page)

    await page.getByRole('button', { name: 'Start an agent' }).click()
    const offer = page.getByRole('group', { name: 'Start an agent' })
    const claude = offer.getByRole('listitem').first()
    await expect(claude.getByRole('button', { name: 'Model: Fable' })).toBeVisible()
    await claude.getByRole('button', { name: 'Thinking: Auto' }).click()
    await rested(page)
    await offer_fits(offer)
    await shot(page, 'fable-levels')
    await claude.getByRole('button', { name: 'Model: Fable' }).tap()
    await claude.getByRole('radio', { name: /^Opus/ }).tap()
    await expect(claude.getByRole('button', { name: 'Thinking: Medium' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(offer).toHaveCount(0)
    await full_names(page, offer)
    const board = path.join(root, 'home', 'boards', `Agents (${session})`)
    await neon_start(page, offer, board)
    expect(fs.existsSync(path.join(board, 'code'))).toBe(false)
    expect(fs.readFileSync(path.join(board, 'folders.txt'), 'utf8')).toBe('')
  } finally {
    await context.close()
    // A listener left reconnecting to this board, once stopped, is ended with it; its host
    // goes with it.
    hosts_stop(root)
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// A real model name pushed Thinking below it, making only the ChatGPT row taller.
async function full_names(page: Page, offer: Locator) {
  const efforts = ['low', 'medium', 'xhigh', 'persistent']
  const model = (id: string, name: string, levels?: string[]) => ({
    chosen: id,
    models: [{ id, name, about: '', efforts: levels }],
  })
  const thinkers = {
    Claude: model('sonnet', 'Sonnet 5.5', efforts),
    ChatGPT: model('gpt-6.3-astra', 'GPT-6.3-Astra', efforts),
  }
  await page.route('**/api/whiteboard/agent/models?*', async (route) => {
    const json = await (await route.fetch()).json()
    await route.fulfill({ json: { ...json, thinkers: { ...json.thinkers, ...thinkers } } })
  })
  await page.getByRole('button', { name: 'Start an agent' }).tap()
  const gpt = offer.getByRole('button', { name: 'Model: GPT-6.3-Astra' })
  await expect(gpt).toBeVisible()
  await expect(offer.getByRole('button', { name: 'Model: Gemini Neon' })).toBeVisible()
  for (const width of [393, 375, 320]) {
    const viewport = { width, height: 852 }
    await page.setViewportSize(viewport)
    await rested(page)
    await shot(page, 'models-' + width)
    await rows_aligned(offer)
    await offer_fits(offer, viewport)
  }
  const chatgpt = offer.getByRole('listitem').filter({ has: page.getByText('ChatGPT') })
  const thinking = chatgpt.getByRole('button', { name: /^Thinking:/ })
  await thinking.tap()
  await chatgpt.getByRole('radio', { name: /^Persistent/ }).tap()
  await expect(thinking).toHaveAccessibleName('Thinking: Persistent')
  await rested(page)
  await rows_aligned(offer)
  await offer_fits(offer, { width: 320, height: 852 })
  await gpt.tap()
  await chatgpt.getByRole('radio', { name: 'GPT-6.3-Astra' }).tap()
  const gemini = offer.getByRole('listitem').last()
  await gemini.getByRole('button', { name: 'Model: Gemini Neon' }).tap()
  await expect(gemini.getByRole('radio')).toHaveText([
    'Gemini Neon',
    'Gemini Carbon',
    'Gemini Helium',
    'Orchestrator (Neon)',
  ])
  await gemini.getByRole('radio', { name: 'Gemini Helium' }).tap()
  await gemini.getByRole('button', { name: 'Thinking: Medium' }).tap()
  const levels = gemini.getByRole('radio')
  await expect(levels.locator('.chat__model-name')).toHaveText([
    'Low',
    'Medium',
    'High',
    'Extra high',
  ])
  await expect(levels.nth(1)).toHaveAttribute('aria-checked', 'true')
  await rested(page)
  await shot(page, 'neon-levels')
  await levels.last().tap()
  await expect(gemini.getByRole('button', { name: 'Thinking: Extra high' })).toBeVisible()
  await page.setViewportSize(ipad_portrait)
  await expect(gpt).toBeVisible()
  await rested(page)
  await shot(page, 'models-ipad')
  await rows_aligned(offer)
}

async function neon_start(page: Page, offer: Locator, board: string) {
  const gemini = offer.getByRole('listitem').last()
  await gemini.getByRole('button', { name: 'Model: Gemini Neon' }).tap()
  await gemini.getByRole('radio', { name: 'Gemini Helium' }).tap()
  await gemini.getByRole('button', { name: /^Thinking:/ }).tap()
  await gemini.getByRole('radio', { name: /^Extra high/ }).tap()
  await gemini.getByRole('button', { name: 'Start Antigravity' }).tap()
  await expect(pill_name(page)).toHaveText('Fern', { timeout: joined_ms })
  const argv = fs.readFileSync(path.join(board, 'launched'), 'utf8')
  expect(argv).toContain('--model gemini-helium-xhigh')
  expect(argv).not.toContain('--effort')
}

async function rows_aligned(offer: Locator) {
  const rows = offer.locator('.chat__start-row')
  await expect(rows).toHaveCount(3)
  const height = (await box(rows.first())).height
  for (const row of await rows.all()) {
    expect((await box(row)).height).toBe(height)
    const model = await box(row.getByRole('button', { name: /^Model:/ }))
    const start = await box(row.getByRole('button', { name: /^Start / }))
    let right = model.x + model.width
    for (const level of await row.getByRole('button', { name: /^Thinking:/ }).all()) {
      const target = await box(level)
      expect(target.y).toBe(model.y)
      expect(target.x).toBeGreaterThanOrEqual(right)
      right = target.x + target.width
    }
    expect(right).toBeLessThanOrEqual(start.x)
    for (const button of await row.getByRole('button').all()) {
      const target = await box(button)
      expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44)
    }
  }
}

import { expect, test } from './journey'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import {
  answers,
  chat_button,
  chat_open,
  field,
  messages,
  mine,
  read_event,
  send_button,
} from './whiteboard_board'
import { finger_drift, finger_hold } from './finger'
import {
  late_microphones_closed,
  microphone_dead,
  microphone_fake,
  microphone_muted,
  microphone_slow,
  microphone_state,
  microphone_wake,
  press_to_shown,
  say,
} from './microphone_fake'
import { screen_quarters } from './picture_file'
import { shot_checked } from './layout_faults'

test.describe.configure({ mode: 'parallel' })
test.use({ trace: 'off', permissions: ['microphone'] })

test('what is said is recorded, sent, and saved by the agent that answers', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ root, cli, file, ipad }) => {
    await chat_open(ipad)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const pause = ipad.getByRole('button', { name: 'Pause recording' })
    const go_on = ipad.getByRole('button', { name: 'Continue recording' })
    const status = ipad.locator('.chat__caption')
    await expect(record).toBeVisible()
    await expect(send_button(ipad)).toHaveCount(0)
    await record.click()
    await expect(pause).toBeVisible()

    const row = ipad.locator('.chat__take:not(.chat__take--picture)')
    await expect(row).toHaveAccessibleName('Recording')
    await expect(field(ipad)).toBeVisible()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    await expect(row).toHaveText('')

    await ipad.getByRole('button', { name: 'Discard recording' }).click()
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    await expect(status).toHaveCount(0)
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)

    await field(ipad).evaluate((element, base64) => {
      const data = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'Screenshot.png', { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }, screen_quarters(400, 300).toString('base64'))
    const picture = ipad.getByRole('group', { name: 'Picture, 400 × 300' })
    await expect(picture).toBeVisible()
    await expect(pause).toBeVisible()
    await shot_checked(ipad, 'recording.png')

    await ipad.waitForTimeout(1200)
    await pause.click()
    await expect(row).toHaveAccessibleName('Recording paused')
    await expect(row).toHaveText('')
    const bars = ipad.locator('.chat__wave[data-live="true"] i')
    const drawn = await loud.count()
    await field(ipad).fill('and one typed line')
    await ipad.waitForTimeout(1500)
    expect(await loud.count()).toBe(drawn)
    await expect(bars).not.toHaveCount(0)
    await shot_checked(ipad, 'paused.png')
    await go_on.click()
    await expect(pause).toBeVisible()
    await expect(ipad.locator('.chat__wave[data-live="true"] b')).toHaveCount(1)
    await ipad.waitForTimeout(1200)
    await shot_checked(ipad, 'continued.png')

    await ipad.getByRole('button', { name: 'Remove picture' }).click()
    await expect(picture).toHaveCount(0)
    await expect(pause).toBeVisible()
    await field(ipad).evaluate((element, base64) => {
      const data = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'Screenshot.png', { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }, screen_quarters(400, 300).toString('base64'))
    await expect(picture).toBeVisible()

    await ipad.getByRole('button', { name: 'Send recording' }).click()
    const sent = mine(ipad, 'and one typed line')
    await expect(sent.getByRole('button', { name: 'Open picture' })).toBeVisible()
    await expect(sent.locator('.chat__wave i')).not.toHaveCount(0)
    await expect(sent.locator('.chat__said')).toHaveText('Voice')
    await expect(sent.locator('.chat__said .visually-hidden')).toHaveText('Voice')
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    await expect(record).toBeVisible()
    await shot_checked(ipad, 'sent.png')

    const wide = ipad.viewportSize()!
    await ipad.setViewportSize({ width: 320, height: wide.height })
    const edges = await sent.evaluate((bubble) => {
      const slip = bubble.querySelector('.chat__slip')!.getBoundingClientRect()
      const wave = bubble.querySelector('.chat__said .chat__wave')!.getBoundingClientRect()
      return { slip: slip.right, wave: wave.right, tall: wave.height }
    })
    expect(edges.wave).toBeLessThanOrEqual(edges.slip - 8)
    expect(edges.tall).toBeLessThan(30)
    await shot_checked(ipad, 'sent-narrow.png')
    await ipad.setViewportSize(wide)

    const event = await read_event(root, file)
    expect(event.text).toBe('and one typed line')
    expect(event.crop).toMatchObject({ width: 400, height: 300 })
    const shown = path.join(path.dirname(file), 'shown.png')
    const fetched = cli('whiteboard-crop', '--binding', file, '--event', event.id, '--out', shown)
    expect(fetched.code).toBe('crop_saved')
    expect(createHash('sha256').update(fs.readFileSync(shown)).digest('hex')).toBe(
      event.crop.sha256,
    )
    expect(event.voice.type).toBe('audio/webm')
    expect(event.voice.seconds).toBeGreaterThan(2)
    expect(event.voice.seconds).toBeLessThan(6)
    expect(event.voice.peaks.length).toBeGreaterThan(8)
    const saved = path.join(path.dirname(file), 'said.webm')
    const bound = ['--binding', file, '--event', event.id]
    const result = cli('whiteboard-voice', ...bound, '--out', saved)
    expect(result.code).toBe('voice_saved')
    const bytes = fs.readFileSync(saved)
    expect(bytes.length).toBe(event.voice.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(event.voice.sha256)
    expect(bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3')
    expect(cli('whiteboard-ack', ...bound, '--state', 'received').code).toBe('acknowledged')
    const heard = ['--state', 'updated', '--message', 'Heard you.']
    expect(cli('whiteboard-ack', ...bound, ...heard).code).toBe('acknowledged')
    await expect(answers(ipad, 'Heard you.')).toBeVisible()
    expect(cli('whiteboard-voice', ...bound, '--out', `${saved}.again`).code).toBe(
      'voice_unavailable',
    )

    type Said = { audioSession: { type: string } }
    const said = () => ipad.evaluate(() => (navigator as unknown as Said).audioSession.type)
    await chat_button(ipad).click()
    await expect(field(ipad)).toHaveCount(0)
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'audioSession', { value: { type: 'playback' } })
    })
    await chat_open(ipad)
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    expect(await said()).toBe('play-and-record')
    await ipad.waitForTimeout(1200)
    await shot_checked(ipad, 'recording-send.png')
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    await expect(messages(ipad).locator('.chat__mine .chat__said')).toHaveCount(2)
    await expect.poll(said).toBe('auto')
    await chat_button(ipad).click()
    await expect.poll(said).toBe('auto')
    await chat_open(ipad)
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    await expect(record).toBeVisible()
    const quick = await read_event(root, file)
    expect(quick.id).not.toBe(event.id)
    expect(quick.voice.seconds).toBeGreaterThan(1)
    expect(quick.text).toBeUndefined()

    const quickly = ['--binding', file, '--event', quick.id]
    const told = (...rest: string[]) => cli('whiteboard-ack', ...quickly, ...rest).code
    expect(told('--state', 'received')).toBe('acknowledged')
    const recording = ipad.locator('.chat__mine').last()
    await expect(recording.locator('.chat__heard')).toHaveAttribute('data-hearing', 'true')
    expect(told('--state', 'received', '--heard', 'move the gate left')).toBe('acknowledged')
    await expect(recording.locator('.chat__heard')).toHaveText('move the gate left')
    await expect(recording.locator('.chat__heard')).toHaveAttribute('data-hearing', 'false')
    await shot_checked(ipad, 'heard.png')
    expect(told('--state', 'working', '--draft', 'Moving the')).toBe('acknowledged')
    const writing = ipad.locator('.chat__answer[data-writing="true"]')
    await expect(writing).toContainText('Moving the')
    await expect(writing).toHaveAttribute('aria-busy', 'true')
    expect(told('--state', 'working', '--draft', 'Moving the gate left')).toBe('acknowledged')
    await expect(writing).toContainText('Moving the gate left')
    await shot_checked(ipad, 'writing.png')
    expect(told('--state', 'updated', '--message', 'Moved the gate left.')).toBe('acknowledged')
    await expect(writing).toHaveCount(0)
    await expect(answers(ipad, 'Moved the gate left.')).toBeVisible()
    await expect(answers(ipad, 'Moving the gate left')).toHaveCount(0)
    await expect(recording.locator('.chat__heard')).toHaveText('move the gate left')
  })
})

test('where the page may not use the microphone, the button says what would let it', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await ipad.addInitScript(() =>
      Object.defineProperty(window, 'isSecureContext', { get: () => false }),
    )
    await ipad.reload()
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    await expect(ipad.locator('.chat__caption')).toHaveText(/^Voice needs a secure link/)
    await expect(ipad.getByRole('button', { name: 'Pause recording' })).toHaveCount(0)
  })
})

test('the microphone stays beside words typed first, long ones too', async ({
  browser,
  shared_board,
}) => {
  await shared_board.linked(browser, async ({ stage: ipad }) => {
    await chat_open(ipad)
    await microphone_fake(ipad)
    const field = ipad.getByRole('textbox')
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    await field.click()
    await ipad.keyboard.type('hello')
    await expect(record).toBeVisible()
    await ipad.keyboard.type(' this is a long message that goes on and on'.repeat(8))
    await expect(ipad.locator('.chat__plate[data-grown="true"]')).toHaveCount(1)
    await expect(record).toBeVisible()
  })
})

test('the recording row opens with the press, before a slow microphone has', async ({
  browser,
  shared_board,
}) => {
  await shared_board.linked(browser, async ({ stage: ipad }) => {
    await chat_open(ipad)
    await microphone_fake(ipad)
    await microphone_slow(ipad, 'held')
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const row = ipad.locator('.chat__take:not(.chat__take--picture)')
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')

    const shown_ms = await press_to_shown(ipad, '.chat__take', () => record.click())
    console.log(`recording row ${Math.round(shown_ms)} ms after the press`)
    expect(shown_ms).toBeLessThan(100)
    await microphone_wake(ipad)
    await say(ipad, true)
    await expect(row).toHaveAccessibleName('Starting to record')
    await expect(loud).toHaveCount(0)
    expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })

    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect(row).toHaveCount(0)
    await late_microphones_closed(ipad)
    expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })
    await expect(ipad.getByRole('button', { name: 'Pause recording' })).toHaveCount(0)

    await record.hover()
    await ipad.mouse.down()
    await ipad.mouse.move(40, 40)
    await ipad.mouse.up()
    await late_microphones_closed(ipad)
    expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 2 })
    await expect(row).toHaveCount(0)

    await microphone_slow(ipad, 1500)
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' } })
    })
    const session = () =>
      ipad.evaluate(
        () => (navigator as unknown as { audioSession: { type: string } }).audioSession.type,
      )
    await record.hover()
    await ipad.mouse.down()
    await ipad.mouse.move(40, 40)
    await ipad.mouse.up()
    await ipad.waitForTimeout(700)
    await record.click()
    await expect(row).toHaveAccessibleName('Starting to record')
    await expect(row).toHaveAccessibleName('Recording')
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 4 })
    expect(await session()).toBe('play-and-record')

    const told = ipad.locator('.chat__caption')
    await say(ipad, false)
    await ipad.waitForTimeout(2600)
    await expect(told).toHaveCount(0)
    await microphone_dead(ipad, true)
    await expect(told).toHaveText(/^The microphone gives no sound/, { timeout: 25_000 })
    await ipad.waitForTimeout(1500)
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 7 })
    await shot_checked(ipad, 'dead.png')
    await microphone_dead(ipad, false)
    await expect(told).toHaveCount(0)
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
    expect(await session()).toBe('auto')

    await finger_hold(ipad, record, 60)
    await expect(row).toHaveAccessibleName('Recording')
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 8 })
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)

    const box = (await record.boundingBox())!
    const [y, right] = [box.y + box.height / 2, box.x + box.width]
    await finger_drift(ipad, { x: right - 4, y }, { x: right + 4, y })
    await expect(row).toHaveAccessibleName('Recording')
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 9 })
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
  })
})

test('discard while a silent microphone is being checked', async ({
  browser,
  shared_board,
}) => {
  await shared_board.linked(browser, async ({ stage }) => {
    await chat_open(stage)
    await microphone_fake(stage)
    await microphone_dead(stage, true)
    await stage.getByRole('button', { name: 'Record a voice message' }).click()
    await microphone_wake(stage)
    const state = () => microphone_state(stage)
    await expect.poll(state).toEqual({ live: 1, asked: 1 })
    await expect.poll(async () => (await state()).asked).toBe(2)
    await stage.getByRole('button', { name: 'Discard recording' }).click()
    await stage.waitForTimeout(2500)
    expect(await state()).toEqual({ live: 0, asked: 2 })
    await expect(stage.locator('.chat__take')).toHaveCount(0)
    await expect(stage.getByText(/^The microphone gives no sound/)).toHaveCount(0)
  })
})

test('on a touch screen the microphone is open only while it records', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await ipad.addInitScript(() => {
      const query = navigator.permissions.query.bind(navigator.permissions)
      navigator.permissions.query = (descriptor) =>
        descriptor.name === ('microphone' as PermissionName)
          ? Promise.resolve({ state: 'prompt' } as PermissionStatus)
          : query(descriptor)
    })
    const loaded = async () => {
      await ipad.reload()
      await microphone_fake(ipad)
      await microphone_slow(ipad, 1500)
      await chat_open(ipad)
    }
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const row = ipad.locator('.chat__take:not(.chat__take--picture)')
    const state = () => microphone_state(ipad)
    const discard = () => row.getByRole('button', { name: 'Discard recording' }).click()
    const shown = (visible: boolean) =>
      ipad.evaluate((on) => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (on ? 'visible' : 'hidden'),
        })
        document.dispatchEvent(new Event('visibilitychange'))
      }, visible)

    await loaded()
    await ipad.waitForTimeout(300)
    expect(await state()).toEqual({ live: 0, asked: 0 })
    await finger_hold(ipad, record, 60)
    await expect(row).toHaveAccessibleName('Starting to record')
    await expect(row).toHaveAccessibleName('Recording')
    expect(await state()).toEqual({ live: 1, asked: 1 })

    const closed = async (asked: number) => {
      await expect.poll(state).toEqual({ live: 0, asked })
      await ipad.waitForTimeout(400)
      expect(await state()).toEqual({ live: 0, asked })
    }
    await discard()
    await closed(1)

    const shown_ms = await press_to_shown(ipad, '.chat__take', () => record.click())
    console.log(`recording row ${Math.round(shown_ms)} ms after the press`)
    expect(shown_ms).toBeLessThan(100)
    await expect(row).toHaveAccessibleName('Recording')
    expect(await state()).toEqual({ live: 1, asked: 2 })
    await ipad.waitForTimeout(300)
    await ipad.getByRole('button', { name: 'Pause recording' }).click()
    await expect(row).toHaveAccessibleName('Recording paused')
    await closed(2)
    await discard()

    await shown(false)
    await shown(true)
    await closed(2)
    await microphone_slow(ipad, 'held')
    await record.click()
    await expect(row).toHaveAccessibleName('Starting to record')
    await expect(row).toHaveCount(0, { timeout: 8000 })
    await microphone_slow(ipad, 100)
    await record.click()
    await expect(row).toHaveAccessibleName('Recording')
    await late_microphones_closed(ipad)
    expect(await state()).toEqual({ live: 1, asked: 5 })
    await discard()
    await closed(5)

    const box = (await record.boundingBox())!
    await ipad.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await ipad.mouse.down()
    await expect.poll(state).toEqual({ live: 1, asked: 6 })
    await microphone_muted(ipad)
    await ipad.mouse.up()
    await expect(row).toHaveAccessibleName('Recording')
    expect(await state()).toEqual({ live: 1, asked: 7 })

    await ipad.waitForTimeout(300)
    await chat_button(ipad).click()
    await closed(7)

    await loaded()
    await ipad.waitForTimeout(300)
    expect(await state()).toEqual({ live: 0, asked: 0 })
  })
})

test('the next message is recorded while the last is still on its way', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await microphone_fake(ipad)
    await chat_open(ipad)
    await microphone_wake(ipad)
    const going: (() => void)[] = []
    await ipad.route(/whiteboard\/event\/voice/, async (route) => {
      await new Promise<void>((go) => going.push(go))
      await route.continue()
    })
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const row = ipad.locator('.chat__take:not(.chat__take--picture)')
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    const send = ipad.locator('.chat__send')
    const sent = messages(ipad).locator('.chat__mine .chat__wave')
    const said = async () => {
      await expect(row).toHaveAccessibleName('Recording')
      await say(ipad, true)
      await expect.poll(() => loud.count()).toBeGreaterThan(8)
      await say(ipad, false)
    }
    await record.click()
    await said()
    await send.click()
    await expect.poll(() => going.length).toBe(1)
    await expect(record).toBeEnabled()
    const at = await ipad.locator('.chat__voice').boundingBox()
    await record.click()
    await said()
    await expect(send).toBeDisabled()

    await ipad.getByRole('button', { name: 'Pause recording' }).click()
    await expect(row).toHaveAccessibleName('Recording paused')
    going[0]!()
    await expect(send).toBeEnabled()
    await expect(row).toHaveAccessibleName('Recording paused')
    await send.click()
    await expect.poll(() => going.length).toBe(2)
    going[1]!()
    await expect(sent).toHaveCount(2)
    await expect(row).toHaveCount(0)
    expect(await ipad.locator('.chat__voice').boundingBox()).toEqual(at)
    expect((await microphone_state(ipad)).live).toBe(0)
  })
})

const ear_stand_in = (given: string) => `#!/bin/sh
while read -r file; do
  name=$(basename "$file")
  if command -v ffmpeg >/dev/null 2>&1; then
    ffmpeg -v error -i "$file" -f null - >/dev/null 2>&1 || name="$name undecodable"
  fi
  cp "$file" '${given}'."$name"
  echo "$name" >> '${given}'
  echo "heard \${name%%.*}"
done
`

function ear_start(root: string, file: string) {
  const work = path.dirname(file)
  const given = path.join(work, 'given')
  const program = path.join(work, 'stand-in-ear')
  fs.writeFileSync(program, ear_stand_in(given), { mode: 0o755 })
  const hearing = ['--transcriber', program, '--transcriber-stays']
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', file, '--jsonl', ...hearing]
  const ear = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const lines = createInterface({ input: ear.stdout })[Symbol.asyncIterator]()
  const files = () => (fs.existsSync(given) ? fs.readFileSync(given, 'utf8').trim() : '')
  const bytes = (name: string) => fs.readFileSync(`${given}.${name}`)
  return { ear, lines, files, bytes }
}

test('a voice message reaches the ear while it is said, and names it when sent', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ root, file, ipad }) => {
    const { ear, lines, files } = ear_start(root, file)

    try {
      await chat_open(ipad)
      await ipad.getByRole('button', { name: 'Record a voice message' }).click()
      const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
      await expect.poll(() => loud.count()).toBeGreaterThan(8)

      const so_far = /^voice-([0-9a-f-]{36})-so-far\.webm$/m
      await expect.poll(files, { timeout: 15_000 }).toMatch(so_far)
      await ipad.waitForTimeout(1500)
      const draft = files().match(so_far)![1]!
      expect(files().split('\n').length).toBeGreaterThan(1)
      expect(files()).not.toContain('undecodable')

      await ipad.getByRole('button', { name: 'Send recording' }).click()
      const line = JSON.parse(String((await lines.next()).value))
      expect(line.voice.early).toBe(draft)
      expect(line.transcript).toBe(`heard voice-${draft}`)
      expect(files().split('\n').at(-1)).toBe(`voice-${draft}.webm`)
      await expect(mine(ipad, 'Voice')).toHaveCount(1)
    } finally {
      ear.kill('SIGTERM')
      await once(ear, 'close')
    }
  })
})

test('a recording gone on with reaches the ear from its beginning', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ root, file, ipad }) => {
    const { ear, lines, files, bytes } = ear_start(root, file)
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    const starts = (sound: Buffer) => sound.toString('latin1').split('\x1a\x45\xdf\xa3').length - 1
    const drafts = () =>
      [...new Set(files().match(/[0-9a-f-]{36}(?=-so-far)/g) ?? [])]

    try {
      await chat_open(ipad)
      await ipad.getByRole('button', { name: 'Record a voice message' }).click()
      await expect.poll(() => loud.count()).toBeGreaterThan(20)
      await expect.poll(() => drafts().length, { timeout: 15_000 }).toBe(1)
      await ipad.getByRole('button', { name: 'Pause recording' }).click()
      const before = await loud.count()
      await ipad.getByRole('button', { name: 'Continue recording' }).click()
      await expect.poll(() => loud.count()).toBeGreaterThan(before + 20)
      await expect.poll(() => drafts().length, { timeout: 15_000 }).toBe(2)
      await ipad.getByRole('button', { name: 'Send recording' }).click()

      const line = JSON.parse(String((await lines.next()).value))
      const [first, second] = drafts()
      expect(line.voice.early).toBe(second)
      expect(line.transcript).toBe(`heard voice-${second}`)

      const so_far = bytes(`voice-${second}-so-far.webm`)
      const said = bytes(`voice-${first}-so-far.webm`)
      expect(starts(so_far)).toBe(2)
      expect(so_far.subarray(0, said.length).equals(said)).toBe(true)
      expect(starts(bytes(`voice-${second}.webm`))).toBe(1)
    } finally {
      ear.kill('SIGTERM')
      await once(ear, 'close')
    }
  })
})

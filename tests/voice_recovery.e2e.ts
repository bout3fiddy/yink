import { expect, test } from './journey'
import type { Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  microphone_fake,
  microphone_state,
  microphone_wake,
  microphones_asked,
  microphones_deafen,
  microphones_silent,
  say,
} from './microphone_fake'
import { chat_open, messages, read_event } from './whiteboard_board'

test.use({ trace: 'off' })

const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg'

async function voice_to_bar() {
  const { loud } = window as unknown as { loud: (on: boolean) => void }
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const bars = () => [...document.querySelectorAll('.chat__wave[data-live="true"] i')]
  const newest = (quiet: string) => (bars().at(-1) as HTMLElement).dataset.quiet === quiet
  const took: number[] = []

  for (let round = 0; round < 10; round++) {
    loud(false)
    while (!newest('true')) await frame()
    await new Promise((resolve) => setTimeout(resolve, 150 + round * 17))
    const begun = performance.now()
    loud(true)
    while (!newest('false')) await frame()
    took.push(Math.round(performance.now() - begun))
  }
  return took
}

test('a sound context deaf to the microphone loses nothing of the message', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, root, file, bound }) => {
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
      AudioContext.prototype.createMediaStreamSource = function deaf(this: AudioContext) {
        return this.createGain() as unknown as MediaStreamAudioSourceNode
      }
      const speaking = new AudioContext()
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          getUserMedia: async () => {
            const out = speaking.createMediaStreamDestination()
            const tone = speaking.createOscillator()
            const gain = speaking.createGain()
            gain.gain.value = 0.3
            tone.connect(gain).connect(out)
            tone.start()
            void speaking.resume()
            Object.assign(window, { loud: (on: boolean) => (gain.gain.value = on ? 0.3 : 0) })
            return out.stream
          },
        },
      })
    })
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()

    const bars = '.chat__wave[data-live="true"] i[data-quiet="false"]'
    const begun = Date.now()
    await ipad.waitForSelector(bars, { timeout: 10_000 })
    const late_ms = Date.now() - begun
    console.log(`bars ${late_ms} ms after the press`)
    expect(late_ms).toBeLessThan(1500)

    const voice_ms = await ipad.evaluate(voice_to_bar)
    console.log(`voice to bar ${voice_ms.join(' ')} ms`)
    expect(voice_ms.sort((a, b) => a - b)[5]).toBeLessThan(250)
    const loud = ipad.locator(bars)
    await expect.poll(() => loud.count(), { timeout: 10_000 }).toBeGreaterThan(60)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toHaveCount(0)
    await ipad.getByRole('button', { name: 'Send recording' }).click()

    const event = await read_event(root, file)
    const saved = path.join(path.dirname(file), 'message')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    const audio = execFileSync(ffmpeg, [
      '-v', 'error', '-xerror', '-i', saved, '-ac', '1', '-ar', '8000', '-f', 'u8', '-',
    ])
    const loudest = (part: Buffer) => part.reduce((n, b) => Math.max(n, Math.abs(b - 128)), 0)
    expect(audio.length).toBeGreaterThan(3 * 8000)
    expect(loudest(audio.subarray(0, 4000))).toBeGreaterThan(10)
    expect(loudest(audio.subarray(-4000))).toBeGreaterThan(10)
  })
})

test('a deaf sound context whose first clips hear nothing shows the voice once one does', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await ipad.evaluate(() => {
      Object.assign(window, { RTCPeerConnection: undefined })
      AudioContext.prototype.createMediaStreamSource = function deaf(this: AudioContext) {
        return this.createGain() as unknown as MediaStreamAudioSourceNode
      }
      const decode = OfflineAudioContext.prototype.decodeAudioData
      const woken = window as unknown as { woken?: boolean }
      OfflineAudioContext.prototype.decodeAudioData = async function waking(
        this: OfflineAudioContext,
        data: ArrayBuffer,
      ) {
        const sound = await decode.call(this, data)

        if (woken.woken) return sound

        return new AudioBuffer({ length: sound.length, sampleRate: sound.sampleRate })
      } as typeof decode
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          enumerateDevices: async () => [],
          getUserMedia: async () => {
            const context = new AudioContext()
            const out = context.createMediaStreamDestination()
            const tone = context.createOscillator()
            const gain = context.createGain()
            gain.gain.value = 0.3
            tone.connect(gain).connect(out)
            tone.start()
            void context.resume()
            return out.stream
          },
        },
      })
    })
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    const silent = ipad.getByText(/^The microphone gives no sound/)
    await expect(silent).toBeVisible({ timeout: 25_000 })
    await ipad.evaluate(() => Object.assign(window, { woken: true }))
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count(), { timeout: 10_000 }).toBeGreaterThan(15)
    await expect(silent).toHaveCount(0)
  })
})

test('back on screen, the next press opens a new microphone', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
      let state: DocumentVisibilityState = 'visible'
      Object.defineProperty(document, 'visibilityState', { get: () => state })
      Object.defineProperty(document, 'hidden', { get: () => state === 'hidden' })
      const opened: MediaStreamTrack[] = []
      const shown = (to: DocumentVisibilityState) => {
        state = to
        document.dispatchEvent(new Event('visibilitychange'))
      }
      Object.assign(window, { opened, shown })
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          getUserMedia: async () => {
            const context = new AudioContext()
            const out = context.createMediaStreamDestination()
            const tone = context.createOscillator()
            const gain = context.createGain()
            gain.gain.value = 0.3
            tone.connect(gain).connect(out)
            tone.start()
            void context.resume()
            opened.push(out.stream.getAudioTracks()[0]!)
            return out.stream
          },
        },
      })
    })
    type Device = { opened: MediaStreamTrack[]; shown: (to: DocumentVisibilityState) => void }
    const states = () =>
      ipad.evaluate(() => (window as unknown as Device).opened.map((t) => t.readyState))
    const show = (to: DocumentVisibilityState) =>
      ipad.evaluate((to) => (window as unknown as Device).shown(to), to)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')

    await chat_open(ipad)
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(5)
    await ipad.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(states).toEqual(['ended'])

    await show('hidden')
    await show('visible')
    await ipad.waitForTimeout(300)
    expect(await states()).toEqual(['ended'])
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(5)
    expect(await states()).toEqual(['ended', 'live'])
  })
})

const loud_of = (page: Page) =>
  page.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
const row_of = (page: Page) => page.locator('.chat__take:not(.chat__take--picture)')

test('a microphone that gives nothing makes way for one that is heard', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, root, file, bound }) => {
    await microphone_fake(ipad)
    await chat_open(ipad)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const told = ipad.waitForRequest(/\/api\/voice\/report$/, { timeout: 20_000 })
    await microphones_silent(ipad, 1)
    const pressed = Date.now()
    await record.click()
    await microphone_wake(ipad)
    await say(ipad, true)
    await expect.poll(() => loud_of(ipad).count(), { intervals: [50] }).toBeGreaterThan(2)
    console.log(`heard ${Date.now() - pressed} ms after the press on a silent microphone`)
    await expect(row_of(ipad)).toHaveAccessibleName('Recording')
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 2 })
    expect((await told).postDataJSON()).toMatchObject({ tries: 1, healed: { plain: false } })

    await expect.poll(() => loud_of(ipad).count()).toBeGreaterThan(20)
    await microphones_deafen(ipad)
    await expect(row_of(ipad)).toHaveAccessibleName('Starting to record')
    await expect(row_of(ipad)).toHaveAccessibleName('Recording')
    const before = await loud_of(ipad).count()
    await expect.poll(() => loud_of(ipad).count()).toBeGreaterThan(before + 20)
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 3 })
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    await expect(messages(ipad).locator('.chat__mine .chat__wave')).toHaveCount(1)
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)

    const event = await read_event(root, file)
    const saved = path.join(path.dirname(file), 'mended')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    const audio = execFileSync(ffmpeg, [
      '-v', 'error', '-i', saved, '-ac', '1', '-ar', '8000', '-f', 'u8', '-',
    ])
    const loudest = (part: Buffer) => part.reduce((n, b) => Math.max(n, Math.abs(b - 128)), 0)
    expect(loudest(audio.subarray(0, 4000))).toBeGreaterThan(10)
    expect(loudest(audio.subarray(-4000))).toBeGreaterThan(10)
  })
})

test('with no microphone heard, Reload stands by the words and keeps what was said', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await microphone_fake(ipad)
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    await microphone_wake(ipad)
    await say(ipad, true)
    await expect.poll(() => loud_of(ipad).count()).toBeGreaterThan(20)
    await microphones_silent(ipad, 9)
    await microphones_deafen(ipad)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toBeVisible({ timeout: 25_000 })
    expect(await microphones_asked(ipad)).toEqual([true, true, true, { echoCancellation: false }])
    expect((await microphone_state(ipad)).live).toBe(1)
    await ipad.waitForTimeout(3000)
    expect((await microphone_state(ipad)).asked).toBe(4)

    const loaded = ipad.waitForEvent('load')
    await ipad.getByRole('button', { name: 'Reload' }).click()
    await loaded
    await chat_open(ipad)
    await expect(row_of(ipad)).toHaveAccessibleName('Recording paused')
    await expect(ipad.getByRole('button', { name: 'Continue recording' })).toBeVisible()
  })
})

test('a microphone that stays silent is reported to the Mac', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          enumerateDevices: async () => [],
          getUserMedia: async () => {
            const context = new AudioContext()
            const out = context.createMediaStreamDestination()
            const tone = context.createOscillator()
            const gain = context.createGain()
            gain.gain.value = 0
            tone.connect(gain).connect(out)
            tone.start()
            void context.resume()
            return out.stream
          },
        },
      })
    })
    const sent = ipad.waitForRequest(/\/api\/voice\/report$/, { timeout: 20_000 })
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    const request = await sent
    expect(request.method()).toBe('POST')
    const report = request.postDataJSON() as Record<string, Record<string, unknown>>
    expect(report.track).toMatchObject({ state: 'live', muted: false })
    expect(report.page).toMatchObject({ visible: 'visible', hidden_times: 0 })
    expect(report.new_context).toMatchObject({ peak: 0 })
    expect(report.recorder_alone).toBeDefined()
    expect((await request.response())?.status()).toBe(204)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toBeVisible()
  })
})

// The iPad can give a live, unmuted track with no signal. Check the recording the agent
// actually gets: a moving wave alone cannot tell us whether the words survived the switch.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { board_linked, chat_open, read_event } from './whiteboard_board'

test.use({ trace: 'off' })

const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg'

test('a live microphone goes silent and its replacement continues the same message', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, root, file, bound }) => {
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
      const microphones: GainNode[] = []
      const tracks: MediaStreamTrack[] = []
      Object.assign(window, { microphones, tracks })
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
            microphones.push(gain)
            tracks.push(out.stream.getAudioTracks()[0]!)
            return out.stream
          },
        },
      })
    })
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count()).toBeGreaterThan(15)

    type Device = { microphones: GainNode[]; tracks: MediaStreamTrack[] }
    const states = () =>
      ipad.evaluate(() => (window as unknown as Device).tracks.map((t) => t.readyState))
    await ipad.evaluate(() => {
      const first = (window as unknown as Device).microphones[0]!
      first.gain.value = 0
    })
    await expect.poll(states).toEqual(['ended', 'live'])
    await expect(ipad.locator('.chat__wave i:last-of-type')).toHaveAttribute('data-quiet', 'false')
    await ipad.waitForTimeout(1000)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toHaveCount(0)
    await ipad.getByRole('button', { name: 'Send recording' }).click()

    const event = await read_event(root, file)
    const saved = path.join(root, 'message')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    const audio = execFileSync(ffmpeg, [
      '-v', 'error', '-xerror', '-i', saved, '-ac', '1', '-ar', '8000', '-f', 'u8', '-',
    ])
    // At 8 kHz the half seconds at either end have a tone. The middle has the dropout.
    const loudest = (part: Buffer) => part.reduce((n, b) => Math.max(n, Math.abs(b - 128)), 0)
    expect(audio.length).toBeGreaterThan(3 * 8000)
    expect(loudest(audio.subarray(0, 4000))).toBeGreaterThan(10)
    expect(loudest(audio.subarray(-4000))).toBeGreaterThan(10)
    const quiet = Array.from(audio, (sample) => Math.abs(sample - 128) < 3 ? 1 : 0)
    expect(Buffer.from(quiet).indexOf(Buffer.alloc(4000, 1))).toBeGreaterThan(0)
  })
})

// Back from another app, a phone gives a microphone opened before the person touches the page
// that is live and silent, and the next ones too until a reload; one opened in a press hears
// (2026-12-13). Once the page has been hidden the chat keeps none open, and the press opens one.
test('back on screen, the microphone opens only when pressed', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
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
    const count = () => ipad.evaluate(() => (window as unknown as Device).opened.length)
    const show = (to: DocumentVisibilityState) =>
      ipad.evaluate((to) => (window as unknown as Device).shown(to), to)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')

    // A first recording, then the chat keeps a microphone open for the next press.
    await chat_open(ipad)
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(5)
    await ipad.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(count).toBe(2)

    // Away and back: nothing is opened until the press, which opens one that hears.
    await show('hidden')
    await show('visible')
    await ipad.waitForTimeout(1000)
    expect(await count()).toBe(2)
    await record.click()
    await expect.poll(count).toBe(3)
    await expect.poll(() => loud.count()).toBeGreaterThan(5)
  })
})

// A microphone that gives nothing, and another opened in its place that gives nothing either:
// the page tells the Mac what it saw, and what two other ways of hearing that microphone heard,
// so a phone that goes silent can say which part went quiet (2026-12-13).
test('a microphone that stays silent is reported to the Mac', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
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
    expect(report.reopened).toBe(true)
    expect(report.track).toMatchObject({ state: 'live', muted: false })
    expect(report.page).toMatchObject({ visible: 'visible', hidden_times: 0 })
    expect(report.new_context).toMatchObject({ state: 'running', peak: 0 })
    expect(report.recorder_alone).toBeDefined()
    expect((await request.response())?.status()).toBe(204)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toBeVisible()
  })
})

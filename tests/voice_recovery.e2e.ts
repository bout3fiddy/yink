// A phone can give the page a microphone whose sound the page cannot hear. Check the recording
// the agent actually gets: a moving wave alone cannot tell us whether the words survived.
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { hold_ms } from '../src/client/press_hold'
import { board_linked, chat_open, read_event } from './whiteboard_board'

test.use({ trace: 'off' })

const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg'

// An iPhone back from another app gave the page's sound context only zeroes from a microphone
// the browser's recorder heard plainly (2026-12-13). Here every context the page makes of a
// microphone is deaf: the recording, which takes the microphone's own track, keeps the voice,
// and the strip moves with what the recorder alone hears.
test('a sound context deaf to the microphone loses nothing of the message', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, root, file, bound }) => {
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
            return out.stream
          },
        },
      })
    })
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    // Keep at least three seconds of sound even when the first bars arrive early.
    await expect.poll(() => loud.count(), { timeout: 10_000 }).toBeGreaterThan(60)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toHaveCount(0)
    await ipad.getByRole('button', { name: 'Send recording' }).click()

    const event = await read_event(root, file)
    const saved = path.join(root, 'message')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    const audio = decoded(fs.readFileSync(saved))
    // At 8 kHz, the first and the last half seconds have the tone, as all of it does.
    expect(audio.length).toBeGreaterThan(3 * 8000)
    expect(loudest(audio.subarray(0, 4000))).toBeGreaterThan(10)
    expect(loudest(audio.subarray(-4000))).toBeGreaterThan(10)
  })
})

// The chat keeps a microphone open for the next press. Hidden, the page lets it go; shown
// again, it opens another, so the press records as it lands.
test('back on screen, the chat holds a microphone again for the next press', async ({
  browser,
}) => {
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
    const states = () =>
      ipad.evaluate(() => (window as unknown as Device).opened.map((t) => t.readyState))
    const show = (to: DocumentVisibilityState) =>
      ipad.evaluate((to) => (window as unknown as Device).shown(to), to)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')

    // A first recording, then the chat keeps a microphone open for the next press.
    await chat_open(ipad)
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(5)
    await ipad.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(states).toEqual(['ended', 'live'])

    // Away, it is let go; back, another is held, and the press records with it.
    await show('hidden')
    await expect.poll(states).toEqual(['ended', 'ended'])
    await show('visible')
    await expect.poll(states).toEqual(['ended', 'ended', 'live'])

    // The browser may suspend the page before React renders the hidden state.
    // Deliver both changes before the next render. The old track must still end.
    await ipad.evaluate(() => {
      const device = window as unknown as Device
      device.shown('hidden')
      device.shown('visible')
    })
    await expect.poll(states, { timeout: 2500 }).toEqual(['ended', 'ended', 'ended', 'live'])
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(5)

    // Returning during an active recording must not open a competing input.
    await show('hidden')
    await ipad.waitForTimeout(100)
    await show('visible')
    await ipad.waitForTimeout(150)
    expect(await states()).toEqual(['ended', 'ended', 'ended', 'live'])
  })
})

// The report is about the file the listener would receive, even if the track says live.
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
    expect(report.track).toMatchObject({ state: 'live', muted: false })
    expect(report.page).toMatchObject({ visible: 'visible', hidden_times: 0 })
    expect(report.recording).toMatchObject({ peak: expect.any(Number) })
    expect(report.recording!.bytes).toBeGreaterThan(0)
    expect((await request.response())?.status()).toBe(204)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toBeVisible()
  })
})

// Reproduce a live track that stops reaching Web Audio on return. Leave the actual
// recorder and its encoded output to the browser.
async function returned(ipad: Page, silent = false) {
  await ipad.evaluate((silent) => {
    const source = new AudioContext()
    const out = source.createMediaStreamDestination()
    const tone = source.createOscillator()
    const gain = source.createGain()
    gain.gain.value = silent ? 0 : 0.3
    tone.connect(gain).connect(out)
    tone.start()
    const resets: boolean[] = []
    Object.assign(window, { resets })
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: async () => {
          void source.resume()
          const stream = out.stream.clone()
          const track = stream.getAudioTracks()[0]!
          track.getSettings = () => ({ echoCancellation: true })
          track.applyConstraints = async (constraints) => {
            resets.push(constraints?.echoCancellation === false)
            gain.gain.value = 0.3
          }
          return stream
        },
      },
    })
    let hidden = true
    Object.defineProperty(document, 'hidden', { get: () => hidden })
    Object.defineProperty(document, 'visibilityState', {
      get: () => hidden ? 'hidden' : 'visible',
    })
    document.dispatchEvent(new Event('visibilitychange'))
    AudioContext.prototype.createMediaStreamSource = function deaf(this: AudioContext) {
      return this.createGain() as unknown as MediaStreamAudioSourceNode
    }
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
  }, silent)
}

const resets = (page: Page) =>
  page.evaluate(() => (window as unknown as { resets: boolean[] }).resets)

function decoded(bytes: Buffer) {
  return execFileSync(ffmpeg, [
    '-v', 'error', '-xerror', '-i', 'pipe:0', '-ac', '1', '-ar', '8000', '-f', 'u8', '-',
  ], { input: bytes })
}

const loudest = (part: Buffer) => part.reduce((n, b) => Math.max(n, Math.abs(b - 128)), 0)

test('back from another app, a failed second recorder cannot silence the first', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, root, file, bound }) => {
    await chat_open(ipad)
    await returned(ipad)
    await ipad.evaluate(() => {
      // Even the first piece of the primary file may be undecodable by itself.
      const decode = OfflineAudioContext.prototype.decodeAudioData
      OfflineAudioContext.prototype.decodeAudioData = function () {
        OfflineAudioContext.prototype.decodeAudioData = decode
        return Promise.reject(new DOMException('Incomplete file', 'EncodingError'))
      }
      const start = MediaRecorder.prototype.start
      MediaRecorder.prototype.start = function (ms) {
        if (ms === undefined) throw new DOMException('No extra recorder', 'NotSupportedError')
        start.call(this, ms)
      }
    })
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count(), { timeout: 9000 }).toBeGreaterThan(60)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toHaveCount(0)
    expect(await resets(ipad)).toEqual([])
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    const event = await read_event(root, file)
    const saved = path.join(root, 'message')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    const audio = decoded(fs.readFileSync(saved))
    expect(loudest(audio)).toBeGreaterThan(10)
  })
})

test('back from another app, a short phrase reaches the sketch listener', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    await returned(ipad)
    const pen = ipad.getByRole('button', { name: 'Pen', exact: true })
    const parts: Buffer[] = []
    const closed = ipad.waitForResponse((response) => {
      if (!response.url().includes('/take/piece?')) return false
      const { audio, closed } = response.request().postDataJSON()
      parts.push(Buffer.from(audio, 'base64'))
      return closed
    }, { timeout: 10000 })
    await pen.click({ delay: hold_ms + 160 })
    await expect(ipad.locator('.strip__talk')).toHaveAccessibleName('Talking')
    await ipad.waitForTimeout(850)
    await ipad.getByRole('button', { name: 'Stop talking' }).click()
    expect((await closed).ok()).toBe(true)
    expect(loudest(decoded(Buffer.concat(parts)))).toBeGreaterThan(10)
  })
})

// Simulate the input returning when the device reconfigures its capture unit.
// Verify both ends of a single unbroken file and exactly one attempt.
test('a live track giving only zeros gets one reset in the same recording', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, root, file, bound }) => {
    await chat_open(ipad)
    await returned(ipad, true)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count(), { timeout: 12000 }).toBeGreaterThan(15)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toHaveCount(0)
    expect(await resets(ipad)).toEqual([true])
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    const event = await read_event(root, file)
    const saved = path.join(root, 'message')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    const audio = decoded(fs.readFileSync(saved))
    expect(loudest(audio.subarray(0, 4000))).toBeLessThan(3)
    expect(loudest(audio.subarray(-4000))).toBeGreaterThan(10)
  })
})

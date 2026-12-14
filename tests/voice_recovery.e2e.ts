// A phone can give the page a microphone whose sound the page cannot hear. Check the recording
// the agent actually gets: a moving wave alone cannot tell us whether the words survived.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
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
    await expect.poll(() => loud.count(), { timeout: 10_000 }).toBeGreaterThan(15)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toHaveCount(0)
    await ipad.getByRole('button', { name: 'Send recording' }).click()

    const event = await read_event(root, file)
    const saved = path.join(root, 'message')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    const audio = execFileSync(ffmpeg, [
      '-v', 'error', '-xerror', '-i', saved, '-ac', '1', '-ar', '8000', '-f', 'u8', '-',
    ])
    // At 8 kHz, the first and the last half seconds have the tone, as all of it does.
    const loudest = (part: Buffer) => part.reduce((n, b) => Math.max(n, Math.abs(b - 128)), 0)
    expect(audio.length).toBeGreaterThan(3 * 8000)
    expect(loudest(audio.subarray(0, 4000))).toBeGreaterThan(10)
    expect(loudest(audio.subarray(-4000))).toBeGreaterThan(10)
  })
})

// While the strip is silent the recorder alone is asked again, every two seconds, not once.
// An iPad whose sound context goes deaf (2026-12-13) gave a first check nothing, as a
// microphone still waking does, and the person was told for the rest of a recording that was
// working that their microphone gave no sound. Here the context is deaf, and the recorder's first
// moment is read back silent.
test('a deaf sound context whose first check hears nothing shows the voice once one does', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad }) => {
    await ipad.evaluate(() => {
      AudioContext.prototype.createMediaStreamSource = function deaf(this: AudioContext) {
        return this.createGain() as unknown as MediaStreamAudioSourceNode
      }
      const decode = OfflineAudioContext.prototype.decodeAudioData
      let first = true
      OfflineAudioContext.prototype.decodeAudioData = async function waking(
        this: OfflineAudioContext,
        data: ArrayBuffer,
      ) {
        const sound = await decode.call(this, data)

        if (!first) return sound

        first = false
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
    await expect(silent).toBeVisible()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count(), { timeout: 10_000 }).toBeGreaterThan(15)
    await expect(silent).toHaveCount(0)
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
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(5)
    expect(await states()).toEqual(['ended', 'ended', 'live'])
  })
})

// A microphone that gives nothing, to the page's sound context and to the recorder alone: the
// page tells the Mac what it saw, and what two other ways of hearing that microphone heard, so
// a phone that goes silent can say which part went quiet (2026-12-13).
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
    expect(report.new_context).toMatchObject({ state: 'running', peak: 0 })
    expect(report.recorder_alone).toBeDefined()
    expect((await request.response())?.status()).toBe(204)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toBeVisible()
  })
})

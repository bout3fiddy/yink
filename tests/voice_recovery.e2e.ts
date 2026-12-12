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

// A make-believe microphone for a page under test: a tone the test turns on and off, which
// can be made slow to open, and which counts the tracks it has handed out that are still
// live. Nothing is recorded from the machine.

import { expect, type Page } from '@playwright/test'

type Voice = {
  open_ms: number | 'held'
  asked: number
  waiting: Map<number, () => void>
  granted: Map<number, MediaStreamTrack[]>
  say: (on: boolean) => void
  dead: (on: boolean) => void
  mute: () => void

  // How many of the microphones handed out next give nothing, though live.
  silent_next: number

  // Those handed out so far give nothing from now on.
  deafen: () => void
  constraints: unknown[]

  // Held here: Safari forgets what was set on one that nothing holds.
  devices: MediaDevices
  wake: () => Promise<void>
  live: () => number
}

export async function microphone_fake(page: Page) {
  await page.evaluate(() => {
    const context = new AudioContext()
    const gain = context.createGain()
    const tone = context.createOscillator()
    const given: MediaStreamTrack[] = []
    const gates: GainNode[] = []

    // An open microphone is never without sound: the room is there, far below a voice.
    const room = context.createGain()
    room.gain.value = 0.001
    tone.connect(room)
    gain.gain.value = 0
    tone.frequency.value = 220
    tone.connect(gain)
    tone.start()
    const voice: Voice = {
      silent_next: 0,
      deafen: () => gates.forEach((gate) => (gate.gain.value = 0)),
      constraints: [],
      devices: navigator.mediaDevices,
      open_ms: 0,
      asked: 0,
      waiting: new Map(),
      granted: new Map(),
      say: (on) => {
        gain.gain.value = on ? 0.5 : 0
      },
      dead: (on) => {
        room.gain.value = on ? 0 : 0.001
      },
      // As an iPad mutes what the page holds when something else takes the microphone.
      mute: () => {
        for (const track of given) Object.defineProperty(track, 'muted', { get: () => true })
      },
      wake: () => context.resume(),
      live: () => given.filter((track) => track.readyState === 'live').length,
    }
    voice.devices.getUserMedia = async (asked_for) => {
      voice.constraints.push(asked_for?.audio)
      const id = ++voice.asked
      const delay = voice.open_ms
      if (delay === 'held') await new Promise<void>((ready) => voice.waiting.set(id, ready))
      else await new Promise((resolve) => setTimeout(resolve, delay))
      const mine = context.createMediaStreamDestination()
      const gate = context.createGain()
      gate.gain.value = voice.silent_next > 0 ? 0 : 1
      voice.silent_next = Math.max(0, voice.silent_next - 1)
      room.connect(gate)
      gain.connect(gate).connect(mine)
      gates.push(gate)
      const { stream } = mine
      given.push(...stream.getTracks())
      voice.granted.set(id, stream.getTracks())
      return stream
    }
    Object.assign(window, { voice })
  })
}

export const say = (page: Page, on: boolean) =>
  page.evaluate((loud) => (window as unknown as { voice: Voice }).voice.say(loud), on)

// A microphone that is handed over and gives nothing, as one muted at the headphones.
export const microphone_dead = (page: Page, on: boolean) =>
  page.evaluate((mute) => (window as unknown as { voice: Voice }).voice.dead(mute), on)

// Every microphone handed out so far is muted by the device, though still live.
export const microphone_muted = (page: Page) =>
  page.evaluate(() => (window as unknown as { voice: Voice }).voice.mute())

// The next microphones handed out give nothing, as an iPad's do once another app has had its sound.
export const microphones_silent = (page: Page, count: number) =>
  page.evaluate((n) => {
    ;(window as unknown as { voice: Voice }).voice.silent_next = n
  }, count)

// The microphones in hand give nothing from now on, though live and not muted.
export const microphones_deafen = (page: Page) =>
  page.evaluate(() => (window as unknown as { voice: Voice }).voice.deafen())

export const microphones_asked = (page: Page) =>
  page.evaluate(() => (window as unknown as { voice: Voice }).voice.constraints)

// After a press: the tone may sound. Not waited for, since it can take longer than a press.
export const microphone_wake = (page: Page) =>
  page.evaluate(() => {
    void (window as unknown as { voice: Voice }).voice.wake()
  })

// How long the make-believe microphone takes to open from now on.
export const microphone_slow = (page: Page, open_ms: Voice['open_ms']) =>
  page.evaluate((ms) => {
    ;(window as unknown as { voice: Voice }).voice.open_ms = ms
  }, open_ms)

// Hand over the actual tracks only after cancellation or a replacement.
// Zero live tracks before a grant is no evidence that the page stopped it.
export async function late_microphones_closed(page: Page) {
  const ids = await page.evaluate(() => {
    const { waiting } = (window as unknown as { voice: Voice }).voice
    const ids = [...waiting.keys()]
    for (const grant of waiting.values()) grant()
    waiting.clear()
    return ids
  })
  expect(ids.length).toBeGreaterThan(0)
  const states = () => page.evaluate((ids) => {
    const { granted } = (window as unknown as { voice: Voice }).voice
    return ids.map((id) => granted.get(id)?.map((track) => track.readyState))
  }, ids)
  await expect.poll(states, { timeout: 1800, intervals: [16, 32, 50, 100] })
    .toEqual(ids.map(() => ['ended']))
}

// Tracks handed out and not yet stopped, and how often the microphone has been asked for.
export const microphone_state = (page: Page) =>
  page.evaluate(() => {
    const { live, asked } = (window as unknown as { voice: Voice }).voice
    return { live: live(), asked }
  })

// Presses `press` and gives the milliseconds from the press coming down to `selector` being
// on the page, measured in the page.
export async function press_to_shown(page: Page, selector: string, press: () => Promise<void>) {
  await page.evaluate((shown) => {
    const timed = new Promise<number>((resolve) => {
      let down_ms = 0
      const seen = new MutationObserver(() => {
        if (down_ms === 0 || document.querySelector(shown) === null) return

        seen.disconnect()
        resolve(performance.now() - down_ms)
      })
      seen.observe(document.body, { subtree: true, childList: true, attributes: true })
      const down = () => {
        down_ms = performance.now()
      }
      addEventListener('pointerdown', down, { capture: true, once: true })
    })
    Object.assign(window, { press_timed: timed })
  }, selector)
  await press()
  return page.evaluate(() => (window as unknown as { press_timed: Promise<number> }).press_timed)
}

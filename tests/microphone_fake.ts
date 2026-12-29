import { expect, type Page } from '@playwright/test'

type Voice = {
  open_ms: number | 'held'
  asked: number
  waiting: Map<number, () => void>
  granted: Map<number, MediaStreamTrack[]>
  say: (on: boolean) => void
  dead: (on: boolean) => void
  mute: () => void

  silent_next: number

  deafen: () => void
  constraints: unknown[]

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

export const microphone_dead = (page: Page, on: boolean) =>
  page.evaluate((mute) => (window as unknown as { voice: Voice }).voice.dead(mute), on)

export const microphone_muted = (page: Page) =>
  page.evaluate(() => (window as unknown as { voice: Voice }).voice.mute())

export const microphones_silent = (page: Page, count: number) =>
  page.evaluate((n) => {
    ;(window as unknown as { voice: Voice }).voice.silent_next = n
  }, count)

export const microphones_deafen = (page: Page) =>
  page.evaluate(() => (window as unknown as { voice: Voice }).voice.deafen())

export const microphones_asked = (page: Page) =>
  page.evaluate(() => (window as unknown as { voice: Voice }).voice.constraints)

export const microphone_wake = (page: Page) =>
  page.evaluate(() => {
    void (window as unknown as { voice: Voice }).voice.wake()
  })

export const microphone_slow = (page: Page, open_ms: Voice['open_ms']) =>
  page.evaluate((ms) => {
    ;(window as unknown as { voice: Voice }).voice.open_ms = ms
  }, open_ms)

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

export const microphone_state = (page: Page) =>
  page.evaluate(() => {
    const { live, asked } = (window as unknown as { voice: Voice }).voice
    return { live: live(), asked }
  })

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

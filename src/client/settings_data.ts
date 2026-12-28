// What Settings reads from the Mac and writes to it: the person's words to every agent, how
// each agent asks, where recordings become words, the paired devices, and a code that pairs one
// more. Each write is one small POST from this page; an answer that is not the expected shape
// reads as no answer.

import qrcode from 'qrcode-generator'
import { assert } from '../shared/assert'
import { page_write, reply_unused } from './page_generation'
import { signal_within } from './signal_within'

export type Asks = 'ask' | 'auto' | 'never-ask'
export type Hear = 'here' | 'openai' | 'groq'
export type AgentSet = {
  readonly name: string
  readonly model: string | null
  readonly permissions: Asks
  readonly folder: string
}
export type Settings = {
  readonly prompt: string
  readonly agents: readonly AgentSet[]
  readonly voice: { readonly hear: Hear | null; readonly keep: boolean }
  readonly link: string | null
  readonly version: string
}
export type Device = {
  readonly id: string
  readonly name: string
  readonly paired_ms: number
  readonly seen_ms: number
  readonly this: boolean
}
export type PairCode = { readonly code: string; readonly until_ms: number }
export type ReadResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string | null; readonly message?: string | null }

export const asks_words: Readonly<Record<Asks, string>> = {
  ask: 'Asks first',
  auto: 'Asks when unsure',
  'never-ask': 'Never asks',
}
export const hear_words: Readonly<Record<Hear, string>> = {
  here: 'This computer',
  openai: 'OpenAI',
  groq: 'Groq',
}
export const prompt_length_max = 8000
export const board_prompt_length_max = 8000
const request_timeout_ms = 15_000
const device_name_unknown = 'Device'

async function read(path: string, gone: AbortSignal): Promise<ReadResult<unknown>> {
  try {
    const signal = signal_within(request_timeout_ms, gone)
    const response = await fetch(path, { cache: 'no-store', signal })
    if (!response.ok) {
      const said = (await response.json().catch(() => null)) as { message?: unknown } | null
      return {
        ok: false,
        code: response.status === 403 ? 'unpaired' : null,
        message: typeof said?.message === 'string' ? said.message : null,
      }
    }
    if (signal.aborted) {
      reply_unused(response)
      return { ok: false, code: null }
    }
    const result: unknown = await response.json()
    return signal.aborted ? { ok: false, code: null } : { ok: true, value: result }
  } catch {
    return { ok: false, code: null }
  }
}

// The answer's own words when the Mac refuses, so a refused key says why; null when kept.
export async function write(path: string, body: object): Promise<string | null> {
  assert(path.startsWith('/api/'), 'settings are written to this Mac')

  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const headers = { 'content-type': 'application/json' }
    const init = { method: 'POST', headers, body: JSON.stringify(body), signal }
    const response = await page_write(path, init)

    if (response.ok) {
      reply_unused(response)
      return null
    }

    const said = (await response.json().catch(() => null)) as { message?: unknown } | null
    return typeof said?.message === 'string' ? said.message : 'Not saved.'
  } catch {
    return 'Not saved: the computer did not answer.'
  }
}

function agents_valid(agents: readonly unknown[]): agents is readonly AgentSet[] {
  return agents.every((agent) => {
    const one = agent as Partial<AgentSet> | null
    return (
      typeof one?.name === 'string' &&
      (one.permissions === 'ask' || one.permissions === 'auto' || one.permissions === 'never-ask')
    )
  })
}

export async function settings_read(gone: AbortSignal): Promise<ReadResult<Settings>> {
  const result = await read('/api/settings', gone)
  if (!result.ok) return result
  const value = result.value as Partial<Settings> | null
  if (
    value === null || typeof value !== 'object' ||
    typeof value.prompt !== 'string' || !Array.isArray(value.agents) ||
    !agents_valid(value.agents) || typeof value.version !== 'string' ||
    value.voice === null || typeof value.voice !== 'object'
  ) return { ok: false, code: null }
  const { hear, keep } = value.voice
  const whole =
    (hear === null || hear === 'here' || hear === 'openai' || hear === 'groq') &&
    (keep === undefined || typeof keep === 'boolean') &&
    (value.link === undefined || value.link === null || typeof value.link === 'string')
  return whole ? { ok: true, value: value as Settings } : { ok: false, code: null }
}

export async function devices_read(gone: AbortSignal): Promise<ReadResult<readonly Device[]>> {
  const result = await read('/api/devices', gone)
  if (!result.ok) return result
  const value = result.value as { devices?: unknown } | null
  return Array.isArray(value?.devices)
    ? { ok: true, value: value.devices as Device[] }
    : { ok: false, code: null }
}

export type BoardPromptUnread = { readonly code: string | null; readonly message: string }

const board_prompt_unread_words = "The board's prompt could not be read. Check the computer."

function unread(code: string | null, message: string | null): BoardPromptUnread {
  return { code, message: message ?? board_prompt_unread_words }
}

export async function board_prompt_read(
  session: string, gone: AbortSignal,
): Promise<string | BoardPromptUnread> {
  const address = `/api/board/prompt?session=${encodeURIComponent(session)}`
  const result = await read(address, gone)
  if (!result.ok) return unread(result.code ?? null, result.message ?? null)
  const value = result.value as { text?: unknown } | null
  return typeof value?.text === 'string' ? value.text : unread(null, null)
}

// `base` is what was read: the Mac refuses the write if an agent has changed the words since.
export const board_prompt_write = (session: string, text: string, base: string) =>
  write(`/api/board/prompt?session=${encodeURIComponent(session)}`, { text, base })

export async function pair_code(): Promise<PairCode | null> {
  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await page_write('/api/devices/code', { method: 'POST', signal })
    const value = response.ok ? ((await response.json()) as Partial<PairCode>) : null
    const whole = typeof value?.code === 'string' && typeof value.until_ms === 'number'
    return whole && /^[0-9a-f]{32}$/.test(value.code!) ? (value as PairCode) : null
  } catch {
    return null
  }
}

// The address that pairs the device opening it: the pen's page with the code in its query, at
// the https address this Mac is reached by from anywhere, or else where this page came from.
export function pair_link(link: string | null, code: string): string {
  assert(/^[0-9a-f]{32}$/.test(code), 'a pairing code is 128 bits of hex')
  return `${link ?? window.location.origin}/?device=${code}`
}

// Least error correction, as the Mac's own code has: a screen is not torn or smudged.
export function qr_modules(text: string): string[] {
  assert(text.length > 0, 'a code says something')
  const code = qrcode(0, 'L')
  code.addData(text)
  code.make()
  const count = code.getModuleCount()
  const modules: string[] = []

  for (let row = 0; row < count; row += 1) {
    let line = ''

    for (let column = 0; column < count; column += 1) line += code.isDark(row, column) ? '1' : '0'

    modules.push(line)
  }

  assert(modules.length === count && count >= 21, 'a QR code is square, twenty-one wide or more')
  return modules
}

// What kind of thing a device is, by its name: the icon beside it.
export function device_kind(name: string): 'phone' | 'tablet' | 'computer' {
  if (/iphone|phone|android|pixel/i.test(name)) return 'phone'

  return /ipad|tablet/i.test(name) ? 'tablet' : 'computer'
}

// What this device calls itself. An iPad may say it is a Mac, and is told apart by its touch.
export function device_guess(agent = navigator.userAgent, touches = navigator.maxTouchPoints) {
  if (/iPhone/.test(agent)) return 'iPhone'

  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touches > 1)) return 'iPad'

  if (/Android/.test(agent)) return /Mobile/.test(agent) ? 'Android phone' : 'Android tablet'

  return /Macintosh/.test(agent) ? 'Mac' : 'Computer'
}

// A device paired before devices had names gives itself one, once, when it opens Settings.
export async function device_name_own(devices: readonly Device[]): Promise<boolean> {
  const own = devices.find((device) => device.this)

  if (own === undefined || own.name !== device_name_unknown) return false

  return (await write('/api/devices/name', { name: device_guess() })) === null
}

export const device_forget = (id: string) => write('/api/devices/forget-one', { id })

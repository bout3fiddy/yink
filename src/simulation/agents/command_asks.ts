// What the board answered a command of Yink's own, held against how that command ended: one that is
// used rightly asks what the board understands, and tells no less than it was told.

import type { Program } from '../outside/program'
import type { World } from '../world/world'
import type { Json } from './commands'

// The answers to one who asks wrongly, whatever is asked for. With 400 the board also says of words
// that they are no good, which it then says by another name.
const not_understood = new Set([405, 411, 413, 414, 415, 422, 431, 501])
const wrongly = ({ status, text }: Answer) => not_understood.has(status) ||
  (status === 400 && text.includes('"code":"invalid_request"'))

type Answer = { readonly where: string; readonly status: number; text: string }
type Command = { readonly name: string; readonly args: readonly string[] }

const text_max = 1 << 20
const answers_of = new WeakMap<Program, Answer[]>()

const text_of = (bytes: string | Uint8Array): string => {
  if (typeof bytes === 'string') return bytes
  const packed = bytes[0] === 0x1f && bytes[1] === 0x8b
  return Buffer.from(packed ? Bun.gunzipSync(new Uint8Array(bytes)) : bytes).toString('utf8')
}

export function asks_watch(world: World): void {
  const { on_sent } = world.network
  const open = new WeakMap<object, Answer>()
  world.network.on_sent = (to, about, bytes) => {
    on_sent?.(to, about, bytes)
    const program = to.owner as Program
    if (about.to !== world.server || about.status === null || !/^yink\b/.test(program.name)) return
    if (bytes.length === 0) {
      const where = `${about.method} ${new URL(about.url).pathname}`
      const answer = { where, status: about.status, text: '' }
      open.set(about, answer)
      const all = answers_of.get(program) ?? []
      answers_of.set(program, all)
      if (all.length < 8) all.push(answer)
      return
    }
    const answer = open.get(about)
    if (answer !== undefined && answer.text.length < text_max) answer.text += text_of(bytes)
  }
}

function json_of(text: string): Json | null {
  try {
    return JSON.parse(text) as Json
  } catch {
    return null
  }
}

// For a command that is used as it is meant to be.
export function asks_check(
  world: World, { name, args }: Command, child: Program, told: Json | null,
): void {
  const answers = answers_of.get(child) ?? []
  const line = `yink ${args.join(' ').slice(0, 600)}`
  const refused = answers.find(wrongly)
  if (refused !== undefined) {
    const { where, status, text } = refused
    world.finding('a page asks what is understood', `${status} to a command: ${name} ${where}`,
      `The computer does not understand what the command ${name} asks: ${status} to ${where}`,
      `${line}\n${text.slice(0, 600)}`)
  }
  // Each asks first whether the board is there.
  const [only, more] = answers.filter(({ where }) => where !== 'GET /api/status')
  if (told === null || only === undefined || more !== undefined || only.status >= 300) return
  const held = json_of(only.text)
  const workflows = new Set((held?.workflows as Json[] | undefined)?.map(({ id }) => id))
  for (const [list, answered] of Object.entries(held ?? {})) {
    const said = told[list]
    if (!Array.isArray(answered) || !Array.isArray(said)) continue
    // A run is told with its workflow, and no more once that is gone.
    const all = answered.filter((one) => {
      const of = (one as Json | null)?.workflow
      return of === undefined || workflows.has(of)
    })
    if (said.length >= all.length) continue
    // An agent of one board is told of that board only.
    const of_boards = all.some((one) => (one as Json)?.board !== undefined)
    if (args.includes('--binding') && of_boards) continue
    world.finding('the rest keeps working', `tells less than it was told: ${name} ${list}`,
      `The command ${name} was told ${all.length} ${list} and tells ${said.length}.`,
      `${line}\n${only.text.slice(0, 600)}`)
  }
}

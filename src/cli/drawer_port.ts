// The drawer's port, and what the drawer is told when it starts. An agent hands its drawer a
// drawing with whiteboard-draw, which finds the port of its own host beside its binding: a port
// on this Mac alone and a word only that file holds, so nothing else on the Mac hands the
// drawer work. The port is the host's own, and the board is not asked: a drawing handed over
// is no request of the person's, and it shows on the board as the drawing itself.

import fs from 'node:fs'
import type http from 'node:http'
import { assert } from '../shared/assert'
import { descriptor_read_bounded } from './proposal_reader'
import { text_code_points_max } from '../shared/whiteboard'

export type PortAnswer = {
  code: 'drawn' | 'draw_failed' | 'handed_up' | 'handed'
  answer: string
}

// What a caller asks: what to draw, and whether it waits for the drawing or goes on at once.
export type PortAsk = { text: string; wait: boolean }
type PortRefusal = { status: number; body: { code: string; answer: string } }

// What to draw is words, at most an answer's length, four bytes a character.
export const port_bytes_max = text_code_points_max * 4
export const port_wait_s_max = 600

// The file name beside the binding and its JSON fields (port, token) are read by whiteboard-draw in
// another process, so they keep their names.
export const port_file = (binding_file: string) => `${binding_file}.drawer`

export function port_text_valid(text: unknown): text is string {
  return typeof text === 'string' && text.trim() !== '' && [...text].length <= text_code_points_max
}

const refusal = (status: number, code: string, answer: string): PortRefusal => ({
  status,
  body: { code, answer },
})

// What a caller at the port asks to be drawn, or why it is turned away.
export async function port_answer_read(
  request: http.IncomingMessage,
  token: string,
): Promise<PortAsk | PortRefusal> {
  assert(token !== '', 'the port has a word')

  if (request.method !== 'POST' || request.url !== '/draw') {
    return refusal(404, 'not_found', 'The port takes a drawing at /draw.')
  }

  if (request.headers.authorization !== `Bearer ${token}`) {
    return refusal(403, 'not_authorized', "Only the host's own agent hands its drawer work.")
  }

  const chunks: Buffer[] = []
  let bytes = 0

  for await (const chunk of request as AsyncIterable<Buffer>) {
    bytes += chunk.length

    if (bytes > port_bytes_max) return refusal(413, 'too_long', 'What to draw is too long.')

    chunks.push(chunk)
  }

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
    return port_text_valid(body.text)
      ? { text: body.text, wait: body.wait === true }
      : refusal(400, 'invalid_request', 'Send {"text": what to draw}.')
  } catch {
    return refusal(400, 'invalid_request', 'Send {"text": what to draw}.')
  }
}

export function port_write(response: http.ServerResponse, status: number, body: object): void {
  if (response.writableEnded || response.destroyed) return

  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

// The port of the host that runs this binding's agent, or null when it has no drawer.
// Read the word only out of an ordinary file that this user alone owns and that nothing
// else names, so a link or a second name under the binding cannot hand the token over.
export function port_read(binding_file: string): { port: number; token: string } | null {
  const owners_uid = process.getuid?.()
  const flags = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY
  let fd: number

  try {
    fd = fs.openSync(port_file(binding_file), flags)
  } catch {
    return null
  }

  try {
    const stat = fs.fstatSync(fd)

    if ((owners_uid !== undefined && stat.uid !== owners_uid) || stat.nlink !== 1) return null

    const read = descriptor_read_bounded(fd, port_bytes_max)
    if (read.kind !== 'read') return null

    const kept = JSON.parse(new TextDecoder().decode(read.bytes)) as {
      port?: unknown
      token?: unknown
    }
    const port = kept.port
    const known = typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536
    return known && typeof kept.token === 'string' && kept.token !== ''
      ? { port, token: kept.token }
      : null
  } catch {
    return null
  } finally {
    fs.closeSync(fd)
  }
}

// How long the port takes to say it has a drawing that is not waited on.
const port_handed_s = 10

// Hands the drawer what to draw. With no wait the port answers at once that it has it, and the
// drawing is said on the board when it is done; with one, the drawer's answer is waited for.
// Null when the port did not answer in time or at all.
export async function port_ask(
  drawer: { port: number; token: string },
  text: string,
  wait_s: number | null,
): Promise<PortAnswer | PortRefusal['body'] | null> {
  assert(wait_s === null || (wait_s > 0 && wait_s <= port_wait_s_max), 'waited on for a while')

  try {
    const response = await fetch(`http://127.0.0.1:${drawer.port}/draw`, {
      method: 'POST',
      headers: { authorization: `Bearer ${drawer.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text, wait: wait_s !== null }),
      signal: AbortSignal.timeout((wait_s ?? port_handed_s) * 1000),
    })
    const body = (await response.json()) as { code?: unknown; answer?: unknown }
    return typeof body.code === 'string' && typeof body.answer === 'string'
      ? (body as PortAnswer)
      : null
  } catch {
    return null
  }
}

type DrawerBoard = { folder: string; parts: string }

// Where a board keeps how it draws each kind of thing: the drawer's own note, in its folder.
export const style_file = (folder: string) => `${folder}/style.md`

// Said first to each part of an agent (the thinker and its drawer), so that
// both speak as the one agent, in the first person, and never of each other. The thinker is told
// before it has chosen its name.
export function entity_said(name: string | null): string {
  const who = name ?? 'the agent you name'
  return (
    `You are part of ${who}, an agent entity: a thinker and a drawer. ` +
    `Speak as ${who}, in the first person.`
  )
}

// The name the person gave in Settings, which each part of an agent calls them by. Their words
// to agents and the rest of what agents are told say "the person", so this says who that is.
export function person_said(person: string | null): string[] {
  if (person === null) return []
  return [
    [
      `The person you work for is ${person}. Call them ${person}, never "the person", in your`,
      'answers, to other agents and in what you write, and use "they" unless told otherwise.',
      `Where your instructions say "the person", they mean ${person}.`,
    ].join(' '),
  ]
}

// What the drawer knows before its first drawing: what it is, the quick way to draw, where the
// board keeps its styles and the parts, and the commands, as its agent has them.
export function drawer_system(
  agent: string,
  binding_file: string,
  board: DrawerBoard | null,
  primer: string,
  person: string | null = null,
): string {
  assert(agent !== '' && binding_file !== '', 'the drawer is of an agent with a binding')
  const role = [
    entity_said(agent),
    'You are the drawer, on a Yink whiteboard: you only draw, and',
    `you draw fast. What you draw is ${agent}'s, under its name. Each message is one drawing to`,
    `do, handed to you by ${agent}. Your last words of each`,
    'drawing are its answer, read by the person on a screen or by the agent: a line or two on',
    'what you drew and where, and the ids of the main shapes when an agent asked. Do not run',
    'whiteboard-ack. When a job is more than drawing (it needs the code, a file elsewhere, the',
    'web, a decision, or what was said before on the board), draw nothing and reply HANDUP: and',
    `why, in a line: ${agent} takes it. Your board binding is ${binding_file}.`,
  ].join(' ')
  const quick = [
    'Use the page and placement your agent gave you. Read the relevant area if you need',
    'its shapes or the current sequence. Draw in one command, the',
    'edit written on its input and applied at once, then rendered where you drew:',
    `  yink whiteboard-edit --binding ${binding_file} --file - --json <<'EDIT' &&`,
    `yink whiteboard-render --binding ${binding_file} --area=<x,y,w,h> --page <page:id>`,
    '--json',
    '  {"base_sequence":<as told>,"adds":[…],"updates":[{"record":{…},"base_hash":"<hash>"}]}',
    '  EDIT',
    'An edit names only the lists it uses, with the base_sequence from that area',
    '(after an edit of yours, the one it answered with). Give every shape you add',
    'its parentId, the page. The render answers with the box each shape is drawn in: read the',
    'boxes for overlaps and for words taller than their shape, fix with one more edit if there',
    'are any, and open the picture only when the drawing is more than cards, notes and arrows.',
    'Then answer.',
  ].join(' ')
  const place =
    board === null
      ? []
      : [
          [
            `You work in the board's folder, ${board.folder}. ${style_file(board.folder)} says`,
            'how this board draws each kind of thing (a title, a card, a status, an arrow) in',
            'tldraw props: draw by it. Write to it only when you draw a new kind of thing, a',
            'line for the kind, in the same command as the edit; when there is none yet, take the',
            'styles from the shapes of the page. Drawings worth drawing again are parts, kept for',
            `every board in ${board.parts}: a folder each, with a program that prints the adds`,
            'of an edit from a few values, and a README.md saying what it draws, what it takes',
            'and how to run it. Before drawing something hard (music, a chart, a clef), list',
            'that folder and run the part that fits, its output piped to whiteboard-edit; and',
            'when you draw something by hand that would be asked for again, write it as a part',
            'and run that.',
          ].join(' '),
        ]
  return [role, ...person_said(person), quick, ...place, primer].join('\n\n')
}

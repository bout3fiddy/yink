// Real requests of the run, sent again as they never should be: by others, about other things, with
// odd values in them, twice, broken on the way, slowly or never whole, to odd addresses, and with
// headers no page of Yink sends.

import { pick } from '../outside/chance'
import type { BodyWay } from '../outside/exchange'
import type { Prng } from '../prng'
import type { Answer, Browser } from '../world/browser'
import { anywhere } from '../world/person'
import type { Kit } from '../world/run'
import type { Step } from '../world/step'
import { odd_value } from '../world/words'
import type { Recorded, World } from '../world/world'
import { yours } from './boards'
import { body_altered } from './requests/altered'

const kept_headers = ['content-type', 'x-board-stage', 'x-board-generation', 'authorization',
  'x-board-owner', 'x-board-device']

// The same request from another place. Its marks are made anew, so what comes of them is known to
// come of this one: `tried` where whoever sends it may not. Null when it holds a secret of somebody
// else's: that is not handed on.
async function again(
  world: World,
  browser: Browser,
  { method, path, headers, body }: Recorded,
  { way, more = {} }: { way?: BodyWay | undefined; more?: Record<string, string> } = {},
): Promise<Answer | null> {
  const own = browser.person.kind === 'you'
  const names = own ? kept_headers : kept_headers.filter((name) => !/auth|owner|device/.test(name))
  const kept = Object.fromEntries(names.filter((name) => headers[name] !== undefined)
    .map((name) => [name, headers[name]!]))
  const tried = own ? null : `${method} ${path.replace(/\?.*/, '')}`
  const renew = (text: string) => world.marks.in(text).reduce((now, was) => {
    const mark = world.mark(was.kind, browser.person, own ? anywhere : was.board, tried)
    return world.marks.renamed(now, was, mark)
  }, text)
  const text = body === null ? null : Buffer.from(body).toString('latin1')
  if (world.secrets_in(`${path} ${text}`, browser.person)) return null
  return browser.ask(renew(path), {
    method, headers: { ...kept, ...more }, ...(way !== undefined && { way }),
    ...(text !== null && { body: Buffer.from(renew(text), 'latin1') }),
  })
}

const others: Step = {
  name: 'somebody else asks the same', weight: 4,
  run: async (world, prng) => {
    const mine = world.asked.filter(({ by }) => by.kind === 'you')
    const strangers = world.browsers.filter(({ person }) => person.kind !== 'you')
    if (mine.length === 0 || strangers.length === 0) return
    const asked = pick(prng, mine)
    const browser = pick(prng, strangers)
    const answer = await again(world, browser, asked)
    world.note(`${browser.person.name} asks ${asked.method} ${asked.path}: ${answer?.status}`)
  },
}

// Changes something in a request: in what it says, or in its address.
export function changed(world: World, prng: Prng, asked: Recorded): Recorded {
  const altered_one = prng.chance(0.75) ? body_altered(world, prng, asked) : null
  if (altered_one !== null) return altered_one
  const url = new URL(`http://a${asked.path}`)
  const names = [...url.searchParams.keys()]
  if (names.length === 0) {
    return { ...asked, method: pick(prng, ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) }
  }
  const name = pick(prng, names)
  const value = prng.chance(0.5) ? odd_value(prng)
    : new URL(`http://a${pick(prng, world.asked).path}`).searchParams.get(name)
  if (value === null || value === undefined) url.searchParams.delete(name)
  else url.searchParams.set(name, typeof value === 'object' ? JSON.stringify(value) : String(value))
  return { ...asked, path: url.pathname + url.search }
}

const altered: Step = {
  name: 'a request is altered', weight: 5,
  run: async (world, prng) => {
    if (world.asked.length === 0) return
    const asked = changed(world, prng, pick(prng, world.asked))
    const browser = prng.chance(0.8) ? yours(world, prng) : pick(prng, world.browsers)
    const answer = await again(world, browser, asked)
    const body = asked.body === null ? '' : new TextDecoder().decode(asked.body).slice(0, 200)
    world.note(`altered: ${asked.method} ${asked.path} ${body}: ${answer?.status}`)
  },
}

const repeated: Step = {
  name: 'a request is sent again', weight: 2,
  run: async (world, prng) => {
    const mine = world.asked.filter(({ by, method }) => by.kind === 'you' && method === 'POST')
    if (mine.length === 0) return
    const asked = pick(prng, mine)
    const browser = yours(world, prng)
    const send = () => again(world, browser, asked)
    await Promise.all([send(), prng.chance(0.5) && send()])
  },
}

// Mostly one that changes something, as others say little about how a body is read.
function asked_some(world: World, prng: Prng): Recorded | null {
  const with_body = world.asked.filter(({ body }) => body !== null)
  const all = with_body.length > 0 && prng.chance(0.8) ? with_body : world.asked
  return all.length === 0 ? null : pick(prng, all)
}

const sender = (world: World, prng: Prng): Browser =>
  prng.chance(0.7) ? yours(world, prng) : pick(prng, world.browsers)

const deep_max = 20_000
const long_max = 600_000

// A body that is not what was sent, or not what its headers say.
const spoils: readonly ((prng: Prng, body: Buffer) => Buffer)[] = [
  (prng, body) => body.subarray(0, prng.below(body.length)),
  (prng, body) =>
    Buffer.concat([body, Buffer.from(pick(prng, ['}', '\0', ' {}', ',', '\n\n', 'x']))]),
  (prng, body) => {
    const next = Buffer.from(body)
    next[prng.below(next.length)]! ^= 1 << prng.below(8)
    return next
  },
  (prng, body) => {
    const at = prng.below(body.length)
    const wrong = Buffer.from(pick(prng, [[0xff], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf8]]))
    return Buffer.concat([body.subarray(0, at), wrong, body.subarray(at)])
  },
  (_, body) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]),
  (_, body) => Buffer.concat([Buffer.from('['), body, Buffer.from(']')]),
  (prng) =>
    Buffer.from(pick(prng, ['', ' ', 'null', '0', '""', '[]', '{}', '[[]]', 'true', '{"a"'])),
  (prng) => {
    const depth = prng.between(100, deep_max)
    const [open, close] = pick(prng, [['[', ']'], ['{"a":', '}']])
    return Buffer.from(`${open.repeat(depth)}1${close.repeat(prng.chance(0.8) ? depth : 0)}`)
  },
  // One of its texts, or the whole, much longer than anybody writes.
  (prng, body) => {
    const long = 'a'.repeat(prng.between(5000, long_max))
    const text = body.toString('latin1')
    const next = text.replace(/:\s*"/, (start) => `${start}${long}`)
    return Buffer.from(next === text ? text + long : next, 'latin1')
  },
]

const types = ['application/json', 'application/json; charset=utf-16', 'text/plain', 'image/png',
  'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'video/mp4', '', 'x']

const spoiled: Step = {
  name: 'a request comes broken', weight: 4,
  run: async (world, prng) => {
    const asked = asked_some(world, prng)
    if (asked === null) return
    const body = Buffer.from(asked.body ?? '{}')
    const next = body.length === 0 || prng.chance(0.15) ? body : pick(prng, spoils)(prng, body)
    const more: Record<string, string> = {}
    if (next === body || prng.chance(0.2)) more['content-type'] = pick(prng, types)
    const method = asked.method === 'GET' ? pick(prng, ['POST', 'PUT']) : asked.method
    const changed_one = { ...asked, method, body: next }
    const answer = await again(world, sender(world, prng), changed_one, { more })
    world.note(`broken: ${method} ${asked.path}, ${next.length} bytes ${
      next.toString('latin1', 0, 80)}: ${answer?.status} ${answer?.json?.code ?? ''}`)
  },
}

// Over a bad network a body comes piece by piece, or stops before its end; and nobody else waits.
const slow: Step = {
  name: 'a request comes slowly', weight: 3,
  run: async (world, prng) => {
    const asked = asked_some(world, prng)
    if (asked === null || asked.body === null) return
    const pieces = prng.between(1, 6)
    const stops = prng.chance(0.5) ? null
      : { after_pieces: prng.below(pieces), cut_ms: prng.between(100, 20_000) }
    const way = { pieces, stops, sized: prng.chance(0.7),
      gap_ms: prng.chance(0.8) ? prng.below(500) : prng.between(1000, 12_000) }
    const answer = await again(world, sender(world, prng), asked, { way })
    world.note(`slowly: ${asked.method} ${asked.path} ${JSON.stringify(way)}: ${answer?.status}`)
  },
}

const files = ['server.json', 'data/server.json', 'package.json', 'etc/passwd', 'board.sqlite',
  '.tldraw-sync/data/server.json', 'home.sqlite']

// The same address in ways that a server may read as another one, or as a file beside it.
const paths: readonly ((path: string, prng: Prng) => string)[] = [
  (path) => `/${path}`,
  (path) => path.replace(/\?|$/, (end) => `/${end}`),
  (path) => path.replace(/\/(\w)/, (_, one: string) =>
    `/%${one.charCodeAt(0).toString(16).padStart(2, '0')}`),
  (path) => path.replace('/api/', '/API/'),
  (path) => path.replace('/api/', '/assets/%2e%2e/api/'),
  (path) => path.replace(/(\?|$)/, '%2f$1'),
  (path) => path.replace(/(\?|$)/, '%00$1'),
  (path) => path.replace(/(\?|$)/, ';x=1$1'),
  (path) => path.includes('?') ? `${path}&${path.split('?')[1]}` : `${path}?${'a=1&'.repeat(500)}`,
  (path, prng) => path.replace(/=([^&]*)/, (_, value: string) =>
    `=${pick(prng, ['../', '%2e%2e%2f', '..%5c', '/', '%00', '%ff', '.'])}${value}`),
  (_, prng) => pick(prng, ['/assets/', '/s/', '/']) +
    pick(prng, ['../', '%2e%2e/', '..%2f', '.%2e/', '..%5c', '%252e%252e/'])
      .repeat(prng.between(1, 8)) + pick(prng, files),
  (_, prng) =>
    `/s/${pick(prng, ['', 'x', 'default/', '%00', 'a'.repeat(3000), '__proto__', '..'])}`,
]

const elsewhere: Step = {
  name: 'an odd address is asked', weight: 3,
  run: async (world, prng) => {
    if (world.asked.length === 0) return
    const asked = pick(prng, world.asked)
    const path = pick(prng, paths)(asked.path, prng)
    const browser = pick(prng, world.browsers)
    const answer = await again(world, browser, { ...asked, path })
    world.note(`${browser.person.name} asks ${asked.method} ${path.slice(0, 200)}: ${
      answer?.status}`)
  },
}

// Headers that say who asks, from where, and for what part, as anybody may write them.
const names_of_hosts = ['localhost', 'localhost:7357', '127.0.0.1:7357', '[::1]:7357', 'a.example',
  'a.example:7357', '0.0.0.0:7357', 'localhost.a.example:7357']
const claims: readonly ((prng: Prng) => Record<string, string>)[] = [
  (prng) => ({ host: pick(prng, names_of_hosts) }),
  (prng) => {
    const host = pick(prng, names_of_hosts)
    return { host, origin: `http://${host}` }
  },
  (prng) => ({ origin: pick(prng, ['null', 'http://localhost', 'http://localhost:7357',
    'https://localhost:7357', 'http://a.example', 'file://', 'x']) }),
  (prng) => ({ [pick(prng, ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip',
    'tailscale-user-login'])]: pick(prng, ['127.0.0.1', '::1', 'ada', '']) }),
  (prng) => ({ 'x-forwarded-proto': 'https', 'x-forwarded-host': pick(prng, names_of_hosts) }),
  (prng) => ({ range: pick(prng, ['bytes=0-', 'bytes=0-0', 'bytes=-1', 'bytes=5-2',
    'bytes=9999999-', 'bytes=0-1,3-4', 'bytes=-', 'x', 'bytes=0-99999999999999999999']) }),
  (prng) => ({ 'if-none-match': pick(prng, ['*', '""', 'W/"x"', 'x']) }),
  (prng) => ({ 'accept-encoding': pick(prng, ['identity', 'br', 'gzip;q=0', '*;q=0', '']) }),
  (prng) =>
    ({ authorization: pick(prng, ['Bearer', 'Bearer ', 'Bearer null', 'Basic YTpi', 'x']) }),
  (prng) =>
    ({ cookie: pick(prng, ['', '=', ';;;', '__proto__=1', 'a=%', `a=${'b'.repeat(9000)}`]) }),
  (prng) => ({ [pick(prng, ['x-board-owner', 'x-board-device', 'x-board-generation',
    'x-board-stage'])]: pick(prng, ['', 'null', '0', 'x'.repeat(300), '../..']) }),
  (prng) => ({ 'content-encoding': pick(prng, ['gzip', 'br', 'x']) }),
]

const claimed: Step = {
  name: 'a request has odd headers', weight: 3,
  run: async (world, prng) => {
    if (world.asked.length === 0) return
    const asked = pick(prng, world.asked)
    const browser = pick(prng, world.browsers)
    const more = pick(prng, claims)(prng)
    const answer = await again(world, browser, asked, { more })
    world.note(`${browser.person.name} asks ${asked.method} ${asked.path} with ${
      JSON.stringify(more).slice(0, 120)}: ${answer?.status}`)
  },
}

const steps: Step[] = [others, altered, repeated, spoiled, slow, elsewhere, claimed]

export const probes_kit: Kit = { steps }

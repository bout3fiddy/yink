// A page meets its computer: it asks through the handshake server to be met (server/direct.ts),
// each side says where it can be found, and a channel opens straight between the two. From then on
// the handshake server is not in it. What comes back is the page's end of the line (direct_line.ts)
// on that channel, or why the two could not find each other (shared/direct_why.ts).

import { assert } from '../shared/assert'
import { direct_why, found_in, found_read, type Found, type Why } from '../shared/direct_why'
import { lane_label } from '../shared/line_lanes'
import { candidates_max, LineFrames, LinePoll } from '../shared/line_poll'
import type { Attempt, Step } from '../shared/line_history'
import type { LineHistory } from './line_history'
import { PageLine } from './direct_line'

export const direct_path = '/api/direct'
export const direct_more_path = '/api/direct/more'
const stun = ['stun:stun.cloudflare.com:3478']

// The page asks at once, before it knows where it is. At home its computer says where to be
// found and hears the page come: waiting to say more only held the meeting up. From away the
// computer must know where the page is to let it in, so what the page has found this long after
// it began is told then.
export const first_more_ms = 150
const ask_timeout_ms = 8000
const more_after_ms = 1200
export const open_timeout_ms = 12_000
// What either side learns of itself later is said every so often while the channel waits, not
// once: a phone's Wi-Fi that wakes in the middle of a meeting is then still of use to it.
export const more_asks_max = Math.floor(open_timeout_ms / more_after_ms)
// What the page saw of a meeting that did not open, as it tells its computer (saw_said).
export const saw_chars_max = 120
// The line's second channel opens with the first or a moment after: a line is not kept
// waiting for one that does not, and goes on with the first alone.
const live_wait_ms = 2000

// A meeting that goes well takes well under a second. One begun while a phone's Wi-Fi was still
// waking says where the page was before it, and the phone does not always tell the page when the
// network changes: after this long another is had beside it, and the first to open is the line.
export const second_after_ms = 2500

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type MeetDeps = {
  // Through the handshake server, whatever road the page's other requests take.
  readonly history?: LineHistory
  readonly attempt?: Attempt
  readonly fetch: Fetch
  readonly connect: (stun: readonly string[]) => RTCPeerConnection
  readonly now_ms: () => number
  readonly wait: (ms: number) => Promise<void>
  readonly timeout: (ms: number) => AbortSignal
  // What the page saw of its last meeting that did not open: told to the computer with the next
  // offer, and then forgotten. Counts only, never an address.
  readonly saw?: { said: string | null }
}

export type Met =
  | {
    readonly line: PageLine
    readonly close: () => void
    readonly took_ms: number
    // The way it went, once that is known: nothing waits for it.
    readonly way?: Promise<Way | null>
  }
  // The two were introduced, and could not find each other: the network is in the way.
  | { readonly why: Why }
  // No meeting was had at all: there is none to be had at this address (`off`), or the handshake
  // server or the computer would not or could not take it now (`unmet`). The handshake server says
  // the rest.
  | { readonly unmet: 'off' | 'now' }

type Way = Pick<Attempt, 'way' | 'trip_ms'>

type Answer = { id: string; answer: RTCSessionDescriptionInit; live?: unknown; join?: unknown }

// A meeting, and a second beside it when the first is slow. Only a line ends the wait early:
// why the two could not meet is the first's to say, so a network in the way is told as soon as
// it ever was. Whichever opens after the other is closed, with nothing sent on it.
export async function line_meet_soon(
  deps: MeetDeps,
  ended: () => void,
  gone: AbortSignal,
): Promise<Met> {
  let chosen: PageLine | null = null
  const had = async (): Promise<Met> => {
    let mine: PageLine | null = null
    const attempt = deps.history?.begin()
    const active = { ...deps, attempt }
    const met = await line_meet(active, () => mine !== null && mine === chosen && ended())
    if (attempt) deps.history?.finish(attempt, gone.aborted || chosen ? null : met)
    if ('line' in met) mine = met.line
    return met
  }
  const first = had()
  const slow = await Promise.race([
    first.then(() => false, () => false),
    deps.wait(second_after_ms).then(() => true),
  ])
  if (!slow || gone.aborted) {
    const met = await first
    if ('line' in met) chosen = met.line
    return met
  }

  const second = had().catch((): Met => ({ unmet: 'now' }))
  const met = await Promise.race([first, second.then((one) => ('line' in one ? one : first))])
  if ('line' in met) chosen = met.line
  for (const one of [first, second]) {
    void one.then((late) => 'line' in late && late.line !== chosen && late.close(), () => {})
  }
  return met
}

export async function line_meet(deps: MeetDeps, ended: () => void): Promise<Met> {
  const started_ms = deps.attempt?.start ?? deps.now_ms()
  let peer: RTCPeerConnection
  try {
    peer = deps.connect(stun)
  } catch {
    // A browser that makes no such connection (some are set not to) has no line to offer.
    return { why: 'browser_cannot' }
  }
  const channel = peer.createDataChannel(lane_label.board, { ordered: true })
  channel.binaryType = 'arraybuffer'
  const mark = steps_marked(peer, deps)
  const mine: RTCIceCandidateInit[] = []
  let told = 0
  peer.onicecandidate = (event) => {
    if (event.candidate !== null && event.candidate.candidate !== '') {
      mine.push(event.candidate.toJSON())
      mark('place')
    }
  }
  const give_up = (met: Met): Met => {
    peer.onicecandidate = null
    channel.onopen = channel.onclose = channel.onmessage = null
    peer.close()
    return met
  }

  const met = await answered(peer, deps, mark, () => (told = mine.length))
  if ('unmet' in met || 'why' in met) return give_up(met)

  if (deps.attempt) deps.attempt.stage = 'checks'
  const computer = found_in(met.answer.sdp ?? '')
  const opened = wait_for_open(channel)

  const first_ms = Math.max(0, first_more_ms - Math.max(0, deps.now_ms() - started_ms))
  void more_said(deps, peer, channel, met.id, mine, told, computer, first_ms).catch(() => undefined)

  const open = await Promise.race([opened, deps.wait(open_timeout_ms).then(() => false)])
  if (!open) {
    const page = mine.map((one) => found_read(one.candidate ?? '')).filter((one) => one !== null)
    if (deps.saw) deps.saw.said = await saw_said(peer, deps.attempt).catch(() => null)
    return give_up({ why: direct_why(page as Found[], computer) })
  }

  mark('open')
  if (deps.attempt) deps.attempt.stage = 'channel'
  const live = await live_opened(peer, channel, deps, met.live === true)
  if (live === 'lost') return give_up({ unmet: 'now' })
  if (live !== null) mark('live')
  const elapsed = deps.now_ms() - started_ms
  const on = line_on(peer, channel, live, deps, ended, elapsed, met.join === 1)
  return deps.attempt ? { ...on, way: way_seen(peer) } : on
}

// The offer made and told, and the computer's answer taken in; or why there was none. `offered`
// is called as the offer is told: what the page finds of itself from then on is said later.
async function answered(
  peer: RTCPeerConnection,
  deps: MeetDeps,
  mark: (step: Step) => void,
  offered: () => void,
): Promise<Answer | Exclude<Met, { line: PageLine }>> {
  const { attempt } = deps
  try {
    await peer.setLocalDescription(await peer.createOffer())
    const offer = peer.localDescription
    assert(offer !== null && offer.type === 'offer', 'a page that offers has an offer')
    offered()
    mark('offer')
    const saw = deps.saw?.said ?? null
    if (deps.saw) deps.saw.said = null
    if (attempt) attempt.stage = 'handshake'
    const asked = await asked_json(deps, direct_path, {
      offer: { type: 'offer', sdp: offer.sdp },
      ...(saw === null ? {} : { saw }),
    })
    if (asked === 'full') return { why: 'pages_full' }
    if (asked === null || asked === 'off') return { unmet: asked === null ? 'now' : 'off' }
    const met = asked as Answer
    mark('answer')
    if (attempt) {
      attempt.stage = 'answer'
      attempt.meeting = typeof met.id === 'string' ? met.id.slice(0, 8) : ''
    }
    await peer.setRemoteDescription(met.answer)
    mark('taken')
    return { id: met.id, answer: met.answer, live: met.live, join: met.join }
  } catch {
    return { unmet: 'now' }
  }
}

// Notes when each step of the meeting was first done, for the computer's log.
function steps_marked(peer: RTCPeerConnection, deps: MeetDeps): (step: Step) => void {
  const { attempt } = deps
  if (!attempt) return () => undefined
  const done = (attempt.steps ??= {})
  const mark = (step: Step) => void (done[step] ??= Math.max(0, deps.now_ms() - attempt.start))
  peer.oniceconnectionstatechange = () => {
    const at = peer.iceConnectionState
    if (at === 'connected' || at === 'completed') mark('path')
  }
  // The line has a use of its own for this one once it is open (line_on).
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') mark('secure')
  }
  return mark
}

// A fast peer may finish during setRemoteDescription.
function wait_for_open(channel: RTCDataChannel) {
  return new Promise<boolean>((resolve) => {
    if (channel.readyState !== 'connecting') return resolve(channel.readyState === 'open')
    channel.onopen = () => resolve(true)
    channel.onclose = () => resolve(false)
  })
}

// The line's second channel, for its live connections (shared/line_lanes.ts), where the
// computer says it takes one: open, or null when it did not open in time. `lost`, when the
// first channel closed while the second was waited on, or the connection under both failed:
// neither is said again once it has happened.
async function live_opened(
  peer: RTCPeerConnection,
  first: RTCDataChannel,
  deps: MeetDeps,
  taken: boolean,
): Promise<RTCDataChannel | null | 'lost'> {
  assert(first.label === lane_label.board, 'the second channel follows the first')
  if (!taken) return null
  let live: RTCDataChannel
  try {
    live = peer.createDataChannel(lane_label.live, { ordered: true })
  } catch {
    return null
  }
  assert(live.label === lane_label.live, 'the second channel is named so')
  live.binaryType = 'arraybuffer'
  const opened = wait_for_open(live)
  const open = await Promise.race([opened, deps.wait(live_wait_ms).then(() => false)])
  live.onopen = live.onclose = null
  const gone = peer.connectionState === 'failed' || peer.connectionState === 'closed'
  if (first.readyState !== 'open' || gone) return 'lost'
  if (open && live.readyState === 'open') return live
  live.close()
  return null
}

// What either side learned of itself after the first word, said while the channel waits: the
// page's places from `told` on, and the computer's, heard into `computer`.
async function more_said(
  deps: MeetDeps,
  peer: RTCPeerConnection,
  channel: RTCDataChannel,
  id: string,
  mine: readonly RTCIceCandidateInit[],
  told: number,
  computer: Found[],
  first_ms: number,
): Promise<void> {
  assert(first_ms >= 0 && first_ms <= more_after_ms, 'the first word is no later than the next')
  const poll = new LinePoll(told, more_after_ms)
  const incoming = new LineFrames(candidates_max)
  // The first word goes early, and only when there is something to say.
  for (let asks = 0; asks <= more_asks_max; asks += 1) {
    await deps.wait(asks === 0 ? first_ms : poll.wait_ms)
    if (channel.readyState !== 'connecting') return
    const { batch, from, end } = poll.snapshot(mine)
    if (asks === 0 && batch.length === 0) continue
    const theirs = await more_asked(deps, id, batch, from)
    if (channel.readyState !== 'connecting') return
    // The computer has let the meeting go: there is no one to tell.
    if (theirs === 'gone') return
    // Not heard this time: back off and retry on the same meeting with any places found since.
    if (theirs === null) {
      poll.miss()
      continue
    }
    // Only what was said: a place found meanwhile is told at the next asking.
    poll.answer(end, theirs.length)
    const valid = theirs.filter(
      (one): one is RTCIceCandidateInit & { readonly candidate: string } =>
        typeof one?.candidate === 'string' && one.candidate.length > 0,
    )
    const fresh = incoming.reserve(valid) ?? []
    for (const { value: one } of fresh) {
      const read = found_read(one.candidate)
      if (read !== null) computer.push(read)
      await peer.addIceCandidate(one).catch(() => undefined)
      if (channel.readyState !== 'connecting') return
    }
  }
}

// Tells the computer where else the page was found, and hears where else the computer was
// since `from`. Gone when the computer has no such meeting now; null when it was not heard.
async function more_asked(
  deps: MeetDeps,
  id: string,
  late: readonly RTCIceCandidateInit[],
  from: number,
): Promise<RTCIceCandidateInit[] | 'gone' | null> {
  assert(id.length > 0, 'a meeting is named')
  assert(Number.isInteger(from) && from >= 0, 'what was heard is counted')
  const body = { id, candidates: late, from }
  const answered = await asked_json(deps, direct_more_path, body).catch(() => null)
  if (answered === 'off' || answered === 'full') return 'gone'
  if (answered === null) return null
  const said = answered as { candidates?: unknown }
  return Array.isArray(said.candidates) ? (said.candidates as RTCIceCandidateInit[]) : []
}

type Stat = Record<string, unknown> & { readonly type: string }
const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0)

// The way an open line goes (shared/line_history.ts), by kind alone.
export async function way_seen(peer: Pick<RTCPeerConnection, 'getStats'>): Promise<Way | null> {
  try {
    const stats = new Map<string, Stat>()
    ;(await peer.getStats()).forEach((one: Stat, id: string) => stats.set(id, one))
    const all = [...stats.values()]
    const chosen = all.find((one) => one.type === 'transport')?.selectedCandidatePairId
    const pair = stats.get(String(chosen)) ??
      all.find((one) => one.type === 'candidate-pair' && one.nominated && one.state === 'succeeded')
    if (!pair) return null
    const kind = (id: unknown) => String(stats.get(String(id))?.candidateType ?? '?').slice(0, 1)
    const trip = pair.currentRoundTripTime
    return {
      way: kind(pair.localCandidateId) + kind(pair.remoteCandidateId),
      ...(typeof trip === 'number' ? { trip_ms: Math.round(trip * 1000) } : {}),
    }
  } catch {
    return null
  }
}

// What the page saw of a meeting that did not open, in a few counts: where it found itself
// (h host, s seen from outside, r relayed; v4, v6, or a name it keeps to itself), how many
// places it knew the computer at, and how its checks went. No address, nothing of the board.
export async function saw_said(peer: RTCPeerConnection, attempt?: Attempt): Promise<string> {
  const stats: Stat[] = []
  ;(await peer.getStats()).forEach((one: Stat) => stats.push(one))
  const local = stats.filter((one) => one.type === 'local-candidate')
  const kind = (one: Stat) => String(one.candidateType ?? '?').slice(0, 1)
  const family = (one: Stat) => {
    const at = String(one.address ?? one.ip ?? '')
    return at.endsWith('.local') ? 'nm' : at.includes(':') ? 'v6' : at === '' ? 'no' : 'v4'
  }
  const mine = new Map<string, number>()
  for (const one of local) {
    const named = `${kind(one)}${family(one)}`
    mine.set(named, (mine.get(named) ?? 0) + 1)
  }
  const pairs = stats.filter((one) => one.type === 'candidate-pair')
  const sum = (field: string) => pairs.reduce((all, one) => all + count(one[field]), 0)
  if (attempt) {
    const total = (key: string) => pairs.some((p) => typeof p[key] === 'number') ? sum(key) : null
    attempt.sent = total('requestsSent')
    attempt.heard = total('requestsReceived')
    attempt.got = total('responsesReceived')
  }
  const states = new Set(pairs.map((one) => String(one.state ?? '?').slice(0, 4)))
  const net = local.map((one) => one.networkType).find((one) => typeof one === 'string')
  const words = [
    `mine ${[...mine].map(([named, n]) => `${named}=${n}`).join(' ') || 'none'}`,
    `theirs ${stats.filter((one) => one.type === 'remote-candidate').length}`,
    `pairs ${pairs.length} ${[...states].join('/')}`,
    `sent ${sum('requestsSent')} got ${sum('responsesReceived')} heard ${sum('requestsReceived')}`,
    `online ${globalThis.navigator?.onLine === false ? 0 : 1}`,
    ...(net === undefined ? [] : [`net ${String(net).slice(0, 10)}`]),
  ]
  const said = words.join('; ').toLowerCase().replace(/[^a-z0-9 ;=/.-]/g, '')
  return said.slice(0, saw_chars_max)
}

function line_on(
  peer: RTCPeerConnection,
  channel: RTCDataChannel,
  second: RTCDataChannel | null,
  deps: MeetDeps,
  ended: () => void,
  took_ms: number,
  join: boolean,
): Extract<Met, { line: PageLine }> {
  assert(channel.readyState === 'open', 'a line is made on an open channel')
  assert(second === null || second.label === lane_label.live, 'the second channel is named so')
  type Channels =
    | { phase: 'both'; live: RTCDataChannel }
    | { phase: 'single' | 'closed' }
  let channels: Channels = second ? { phase: 'both', live: second } : { phase: 'single' }
  const live_channel = () => channels.phase === 'both' ? channels.live : null
  const close = () => {
    if (channels.phase === 'closed') return
    const live = live_channel()
    channels = { phase: 'closed' }
    channel.onclose = channel.onmessage = null
    if (live !== null) live.onclose = live.onmessage = null
    peer.onconnectionstatechange = null
    line.end()
    peer.close()
    ended()
  }
  const line = new PageLine({
    join,
    send: (part, lane) => {
      // A channel closing under a send is the line ending: said by its own event.
      const by = lane === 'live' ? live_channel() : channel
      try {
        if (by?.readyState === 'open') by.send(part as Uint8Array<ArrayBuffer>)
      } catch {
        close()
      }
    },
    live: () => live_channel()?.readyState === 'open',
    drop: () => close(),
    now_ms: deps.now_ms,
  })
  const live = live_channel()
  if (live !== null) {
    live.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) line.heard(new Uint8Array(event.data), 'live')
      else close()
    }
    // The second channel closing ends the line while it carries a live connection: with
    // none on it, the line goes on by the first.
    live.onclose = () => {
      if (live_channel() !== live) return
      live.onmessage = null
      channels = { phase: 'single' }
      if (line.live_streams > 0) close()
    }
  }
  channel.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) line.heard(new Uint8Array(event.data))
    else close()
  }
  channel.onclose = () => close()
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed' || peer.connectionState === 'closed') close()
  }
  assert(!line.ended, 'a new line is open')
  return { line, close, took_ms }
}

// What the computer answered, null when it or the handshake server would not answer now, `off` when
// this is no address a device is met at (the computer's own, where nothing is in the way), and
// `full` when this device has a line for every page it may have.
async function asked_json(deps: MeetDeps, path: string, body: object): Promise<unknown | null> {
  assert(path === direct_path || path === direct_more_path, 'only a meeting is asked for here')
  const answer = await deps.fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: deps.timeout(ask_timeout_ms),
  })

  if (deps.attempt && path === direct_path) deps.attempt.status = answer.status
  if (answer.ok) return (await answer.json()) as unknown

  const refusal = (await answer.json().catch(() => null)) as { code?: string } | null
  if (refusal?.code === 'pages_full') return 'full'
  return refusal?.code === 'no_meeting_here' ? 'off' : null
}

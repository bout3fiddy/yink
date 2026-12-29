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

export const first_more_ms = 150
const ask_timeout_ms = 8000
const more_after_ms = 1200
export const open_timeout_ms = 12_000
export const more_asks_max = Math.floor(open_timeout_ms / more_after_ms)
export const saw_chars_max = 120
const live_wait_ms = 2000

export const second_after_ms = 2500

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type MeetDeps = {
  readonly history?: LineHistory
  readonly attempt?: Attempt
  readonly fetch: Fetch
  readonly connect: (stun: readonly string[]) => RTCPeerConnection
  readonly now_ms: () => number
  readonly wait: (ms: number) => Promise<void>
  readonly timeout: (ms: number) => AbortSignal
  readonly saw?: { said: string | null }
}

export type Met =
  | {
    readonly line: PageLine
    readonly close: () => void
    readonly took_ms: number
    readonly way?: Promise<Way | null>
  }
  | { readonly why: Why }
  | { readonly unmet: 'off' | 'now' }

type Way = Pick<Attempt, 'way' | 'trip_ms'>

type Answer = { id: string; answer: RTCSessionDescriptionInit; live?: unknown; join?: unknown }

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

function steps_marked(peer: RTCPeerConnection, deps: MeetDeps): (step: Step) => void {
  const { attempt } = deps
  if (!attempt) return () => undefined
  const done = (attempt.steps ??= {})
  const mark = (step: Step) => void (done[step] ??= Math.max(0, deps.now_ms() - attempt.start))
  peer.oniceconnectionstatechange = () => {
    const at = peer.iceConnectionState
    if (at === 'connected' || at === 'completed') mark('path')
  }
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') mark('secure')
  }
  return mark
}

function wait_for_open(channel: RTCDataChannel) {
  return new Promise<boolean>((resolve) => {
    if (channel.readyState !== 'connecting') return resolve(channel.readyState === 'open')
    channel.onopen = () => resolve(true)
    channel.onclose = () => resolve(false)
  })
}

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
  for (let asks = 0; asks <= more_asks_max; asks += 1) {
    await deps.wait(asks === 0 ? first_ms : poll.wait_ms)
    if (channel.readyState !== 'connecting') return
    const { batch, from, end } = poll.snapshot(mine)
    if (asks === 0 && batch.length === 0) continue
    const theirs = await more_asked(deps, id, batch, from)
    if (channel.readyState !== 'connecting') return
    if (theirs === 'gone') return
    if (theirs === null) {
      poll.miss()
      continue
    }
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

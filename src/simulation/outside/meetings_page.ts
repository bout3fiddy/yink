// The browser's own name for its side of a meeting (`RTCPeerConnection`), as much of it as pages
// use here. What the page does on hearing of something is the page's, and so is what it throws.

import type { Lane, Meetings, Message, Peer } from './meetings'
import type { Program } from './program'

type Told = ((event: unknown) => void) | null
type Words = { type: 'offer' | 'answer'; sdp: string }

// How loud something is that a side could send, asked of what gives the sound: null when this
// browser does not say.
export const loudness = new WeakMap<object, () => Promise<number | null>>()

async function sent_told(track: object): Promise<Map<string, Record<string, unknown>>> {
  const audioLevel = await loudness.get(track)?.() ?? null
  const source = { id: 'S0', type: 'media-source', kind: 'audio' }
  return new Map([['S0', { ...source, ...(audioLevel !== null && { audioLevel }) }]])
}

class Channel {
  readonly label: string
  readonly ordered = true
  binaryType: 'blob' | 'arraybuffer' = 'arraybuffer'
  onopen: Told = null
  onclose: Told = null
  onmessage: Told = null
  onerror: Told = null

  constructor(readonly lane: Lane, enter: (run: () => void) => void) {
    this.label = lane.label
    lane.on_open = () => enter(() => this.onopen?.(new Event('open')))
    lane.on_close = () => enter(() => this.onclose?.(new Event('close')))
    lane.on_message = (message) => enter(() => {
      const data = typeof message === 'string' ? message : message.slice().buffer
      this.onmessage?.(new MessageEvent('message', { data }))
    })
  }

  get readyState() { return this.lane.state }
  get bufferedAmount() { return this.lane.waiting_bytes }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.lane.state !== 'open') {
      throw new DOMException('RTCDataChannel.readyState is not “open”', 'InvalidStateError')
    }
    const message: Message = typeof data === 'string' ? data
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
        : new Uint8Array(data.slice(0))
    this.lane.send(message)
  }

  close(): void {
    this.lane.close()
  }
}

// `enter` runs what the page does on hearing of something, and `made` is told of each side made.
type Given = {
  meetings: Meetings; program: Program; enter: (run: () => void) => void
  made: (peer: Peer) => void
}

class PagePeer {
  readonly peer: Peer
  localDescription: Words | null = null
  remoteDescription: Words | null = null
  connectionState: string = 'new'
  iceConnectionState: string = 'new'
  iceGatheringState: string = 'new'
  onicecandidate: Told = null
  onconnectionstatechange: Told = null
  oniceconnectionstatechange: Told = null
  ondatachannel: Told = null

  private readonly meetings: Meetings
  private readonly enter: Given['enter']

  constructor(given: Given, wanted: { iceServers?: { urls: string | string[] }[] } = {}) {
    const { meetings, program } = given
    program.check()
    this.meetings = meetings
    this.enter = given.enter
    this.asks = (wanted.iceServers ?? []).length > 0
    const peer = this.peer = meetings.peer(program.place, true)
    program.closing(() => meetings.leave(peer))
    given.made(peer)
    this.peer.on_place = (line) => this.enter(() => {
      if (line === null) this.iceGatheringState = 'complete'
      else this.words_again()
      const said = line === null ? null : { candidate: line, sdpMid: '0', sdpMLineIndex: 0 }
      this.onicecandidate?.({
        candidate: said === null ? null : { ...said, toJSON: () => ({ ...said }) },
      })
    })
    this.peer.on_state = (state) => this.enter(() => {
      this.iceConnectionState = this.connectionState = state
      this.oniceconnectionstatechange?.(new Event('iceconnectionstatechange'))
      this.onconnectionstatechange?.(new Event('connectionstatechange'))
    })
  }

  readonly asks: boolean

  words_again(): void {
    if (this.localDescription === null) return
    this.localDescription = this.described(this.localDescription.type)
  }

  private described(type: Words['type']): Words {
    return { type, sdp: this.meetings.words(this.peer, type === 'offer' ? 'actpass' : 'active') }
  }

  // Sound that would be sent, were the two ever to meet.
  addTrack(track: object) {
    if (this.connectionState === 'closed') {
      throw new DOMException('The connection is closed.', 'InvalidStateError')
    }
    return { track, getStats: () => sent_told(track) }
  }

  createDataChannel(label: string) {
    if (this.connectionState === 'closed') {
      throw new DOMException('The connection is closed.', 'InvalidStateError')
    }
    return new Channel(this.peer.lane(label), this.enter)
  }

  async createOffer(): Promise<Words> {
    return this.described('offer')
  }

  // Given none, it says what is its turn to say.
  async setLocalDescription(words?: Words): Promise<void> {
    if (this.connectionState === 'closed') {
      throw new DOMException('The connection is closed.', 'InvalidStateError')
    }
    this.localDescription = words ??
      this.described(this.remoteDescription?.type === 'offer' ? 'answer' : 'offer')
    this.iceGatheringState = 'gathering'
    this.meetings.gather(this.peer, this.asks)
  }

  async setRemoteDescription(words: Words): Promise<void> {
    if (this.connectionState === 'closed') {
      throw new DOMException('The connection is closed.', 'InvalidStateError')
    }
    if (!words.sdp.startsWith('v=0')) {
      throw new DOMException('Failed to parse the description.', 'OperationError')
    }
    this.remoteDescription = words
    this.iceConnectionState = 'checking'
    this.connectionState = 'connecting'
    this.meetings.hears(this.peer, words.sdp)
  }

  async addIceCandidate(one: { candidate?: string } | null): Promise<void> {
    if (one?.candidate) this.meetings.place_known(this.peer, one.candidate)
  }

  close(): void {
    this.connectionState = 'closed'
    this.iceConnectionState = 'closed'
    this.meetings.close(this.peer)
  }

  async getStats(): Promise<Map<string, Record<string, unknown>>> {
    const stats = new Map<string, Record<string, unknown>>()
    const add = (id: string, type: string, more: object) => stats.set(id, { id, type, ...more })
    const kind = (line: string) => / typ (\w+)/.exec(line)?.[1] ?? 'host'
    this.peer.places.forEach((line, at) => add(`L${at}`, 'local-candidate', {
      candidateType: kind(line), address: line.split(' ')[4], networkType: 'wifi',
    }))
    const theirs = [...this.peer.known]
    theirs.forEach((at, count) => add(`R${count}`, 'remote-candidate', {
      candidateType: 'host', address: at.split(' ')[0],
    }))
    const open = this.connectionState === 'connected'
    if (theirs.length > 0) {
      add('P0', 'candidate-pair', {
        localCandidateId: 'L0', remoteCandidateId: 'R0', state: open ? 'succeeded' : 'failed',
        nominated: open, requestsSent: 4, responsesReceived: open ? 4 : 0,
        requestsReceived: open ? 2 : 0, ...(open && { currentRoundTripTime: 0.012 }),
      })
      if (open) add('T0', 'transport', { selectedCandidatePairId: 'P0' })
    }
    return stats
  }
}

// The connection as a page knows it.
export function peer_class(
  meetings: Meetings, program: Program, enter: (run: () => void) => void,
  made: (peer: Peer) => void = () => {},
) {
  return class RTCPeerConnection extends PagePeer {
    constructor(wanted?: { iceServers?: { urls: string | string[] }[] }) {
      super({ meetings, program, enter, made }, wanted)
    }
  }
}

// One where there is nobody to meet. A page may still ask it how loud its sound is.
export const peer_alone_class = () => class RTCPeerConnection {
  connectionState = 'new'
  localDescription: Words | null = null
  remoteDescription: Words | null = null

  addTrack(track: object) {
    return { track, getStats: () => sent_told(track) }
  }

  async setLocalDescription(words?: Words): Promise<void> {
    const type = this.remoteDescription?.type === 'offer' ? 'answer' : 'offer'
    this.localDescription = words ?? { type, sdp: 'v=0\r\ns=-\r\n' }
  }

  async setRemoteDescription(words: Words): Promise<void> {
    this.remoteDescription = words
  }

  close(): void {
    this.connectionState = 'closed'
  }
}

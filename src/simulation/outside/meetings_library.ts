// The library by which Yink meets a device itself where its helper program does not run: as much
// of it as Yink uses, over the run's own channels between computers.

import type { Lane, Meetings, Peer } from './meetings'
import type { Program } from './program'

const gather_ms_max = 5000

class Told<T> {
  private readonly heard: ((value: T) => void)[] = []
  subscribe(run: (value: T) => void) {
    this.heard.push(run)
    return { unSubscribe: () => void this.heard.splice(this.heard.indexOf(run), 1) }
  }
  tell(value: T): void {
    for (const run of [...this.heard]) run(value)
  }
}

class Channel {
  readonly onMessage = new Told<string | Buffer>()
  readonly stateChanged = new Told<string>()

  constructor(private readonly lane: Lane) {
    lane.on_message = (message) =>
      this.onMessage.tell(typeof message === 'string' ? message : Buffer.from(message))
    lane.on_close = () => this.stateChanged.tell('closed')
  }

  get label() { return this.lane.label }
  get readyState() { return this.lane.state }

  send(data: Buffer | string): void {
    if (this.lane.state !== 'open') throw new Error('the channel is not open')
    this.lane.send(typeof data === 'string' ? data : new Uint8Array(data))
  }

  close(): void {
    this.lane.close()
  }
}

type Words = { type: string; sdp: string }

export function meetings_library(meetings: Meetings, program: Program) {
  class RTCPeerConnection {
    readonly onDataChannel = new Told<Channel>()
    readonly onIceCandidate = new Told<{ candidate: string; sdpMid: string } | undefined>()
    readonly connectionStateChange = new Told<string>()
    connectionState = 'new'
    localDescription: Words | null = null
    readonly iceTransports: { connection: object }[] = []
    private readonly peer: Peer
    private readonly asks: boolean

    constructor(given: { iceServers?: unknown[] } = {}) {
      program.check()
      this.asks = (given.iceServers ?? []).length > 0
      const peer = this.peer = meetings.peer(program.place, false)
      peer.on_lane = (lane) => this.onDataChannel.tell(new Channel(lane))
      peer.on_state = (state) => {
        this.connectionState = state
        this.connectionStateChange.tell(state)
      }
      program.closing(() => meetings.close(peer, false))
    }

    async setRemoteDescription({ sdp }: Words): Promise<void> {
      program.check()
      this.iceTransports.push({ connection: {
        localUsername: this.peer.name, localPassword: 'secret', checkList: [],
        handleBindingRequest: async () => {},
      } })
      meetings.hears(this.peer, sdp)
    }

    async createAnswer(): Promise<Words> {
      return { type: 'answer', sdp: meetings.words(this.peer, 'active') }
    }

    // It goes on when it knows where it is, or gives up asking.
    async setLocalDescription({ type }: Words): Promise<void> {
      program.check()
      const { peer } = this
      await new Promise<void>((done) => {
        peer.on_place = (candidate) => {
          this.onIceCandidate.tell(candidate === null ? undefined : { candidate, sdpMid: '0' })
          if (candidate === null) done()
        }
        program.computer.clock.after(gather_ms_max, program, done)
        meetings.gather(peer, this.asks)
      })
      this.localDescription = { type, sdp: meetings.words(peer, 'active') }
    }

    async addIceCandidate({ candidate }: { candidate: string }): Promise<void> {
      program.check()
      meetings.place_known(this.peer, candidate)
    }

    async close(): Promise<void> {
      this.connectionState = 'closed'
      meetings.close(this.peer)
    }
  }
  return { RTCPeerConnection, parseMessage: () => ({}) }
}

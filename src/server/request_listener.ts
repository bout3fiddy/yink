import { pictures_deliverable, pictures_level, type PicturesLevel } from './crop_images'
import type { ServerSocket } from '../runtime/serve'
import type { BoardMember } from '../shared/board_member'
import { assert, AssertionError } from '../shared/assert'
import { request_frame, stream_busy, stream_detached } from '../shared/request_stream'
import { events_count_max, whiteboard_protocol } from '../shared/whiteboard'
import { gif_words } from './gif_words'
import type { Grant } from './grant'
import type { BoardRegistry } from './board_registry'
import { thinking_wanted } from './http_agents'
import { authorized } from './whiteboard_keys'

type Subscription =
  | { phase: 'admitted' | 'closed' }
  | { phase: 'waiting' | 'delivered'; unsubscribe: () => void }

type Peer = Pick<ServerSocket<unknown>, 'send' | 'close'>

// No subscription is installed until the authenticated upgrade opens. Register, then catch up
// synchronously from the durable queue. A commit before registration is seen by catch-up; a later
// commit wakes the same reader. Connections never keep a cold room or an event body alive.
export class RequestListener {
  private readonly seen = new Set<string>()
  private subscription: Subscription = { phase: 'admitted' }

  private constructor(
    private registry: BoardRegistry,
    private session: string,
    private owner: string,
    private member: BoardMember,
    private grant: Grant,
    private pictures: PicturesLevel,
  ) {}

  static admit(request: Request, registry: BoardRegistry, key: string | undefined, local: boolean) {
    const url = new URL(request.url)
    const session = url.searchParams.get('session')

    if (!local || !session || !key || request.method !== 'GET' || request.headers.has('origin')) {
      return null
    }

    if (url.searchParams.get('protocol') !== String(whiteboard_protocol)) return null

    const owner = request.headers.get('x-board-owner')
    const member = registry.member_for_owner(session, owner)

    if (!owner || !member) return null

    const term = registry.credential(key, session, owner)

    if (!authorized(request, term)) return null

    return new RequestListener(
      registry,
      session,
      owner,
      member,
      registry.agent_grant(session, member.id),
      pictures_level(request.headers),
    )
  }

  open(peer: Peer): void {
    assert(this.subscription.phase === 'admitted', 'one subscription per upgraded peer')

    if (!this.grant.live) return this.stop(peer, stream_detached)

    assert(this.seen.size === 0, 'catch-up starts with no prior deliveries')
    const unsubscribe = this.registry.subscribe(this.session, (detached) => {
      if (detached) this.stop(peer, stream_detached)
      else this.pump(peer)
    }, this.member.id)

    if (!unsubscribe) return this.stop(peer, stream_busy)

    this.subscription = { phase: 'waiting', unsubscribe }

    this.registry.listener_seen(this.session)
    this.pump(peer)
  }

  next(peer: Peer, message: unknown): void {
    if (!('unsubscribe' in this.subscription)) return

    // The host can sleep or wake on either side of a delivery. This grants no credit.
    if (message === 'sleep' || message === 'awake') {
      return this.registry.listener_sleep(this.session, this.member.id, message === 'sleep')
    }

    if (message !== 'next' || this.subscription.phase !== 'delivered') return this.stop(peer, 1002)

    this.subscription.phase = 'waiting'
    this.pump(peer)
  }

  private pump(peer: Peer): void {
    const subscription = this.subscription
    assert('unsubscribe' in subscription, 'registration precedes catch-up')

    if (subscription.phase !== 'waiting') return

    try {
      const room = this.registry.board(this.session)

      if (room.kind !== 'board') return this.stop(peer, 1013)

      assert(room.board.session === this.session, 'no listener can cross boards')

      const claim = this.registry.managed(this.session) ? this.member : undefined

      const eligible = room.board.events.eligible(claim?.id, true)

      if (!pictures_deliverable(this.pictures, eligible)) return this.stop(peer, 1002)

      // One whose GIF is still being put in words is told of once it is, or was long enough.
      const next = eligible.find((event) => !this.seen.has(event.id))

      if (next && gif_words.coming([next])) return

      const sent = room.board.events.stream_send(this.seen, claim, (event) => {
        assert(!this.seen.has(event.id), 'a live connection never repeats a request')
        assert(this.seen.size < events_count_max, 'there is space for this pending request')
        const wanted = thinking_wanted(this.session, this.member.id)
        const frame = request_frame(
          this.session, this.owner, event, wanted, gif_words.told(event),
        )
        this.registry.listener_seen(this.session)
        this.seen.add(event.id)
        subscription.phase = 'delivered'
        return peer.send(frame)
      })

      if (sent !== null && sent <= 0) this.stop(peer, 1013)
    } catch (error) {

      // Exposure I/O may fail after the Send itself committed. Fail only this transport.
      if (error instanceof AssertionError) throw error

      this.stop(peer, 1011)
    }
  }

  private stop(peer: Peer, code: number): void {
    assert(code !== 1000, 'a server refusal is never reported as graceful EOF')
    this.close()
    peer.close(code)
  }

  close(): void {
    const prior = this.subscription
    this.subscription = { phase: 'closed' }
    if ('unsubscribe' in prior) prior.unsubscribe()
    else if (prior.phase === 'closed') {
      this.registry.removed_sweep(this.session, this.member.id, this.owner)
    }
    this.seen.clear()
  }
}

// Transport, route selection and the opening handshake. See README.md for the event and state conventions.
export const network = {
  // Handshake service startup
  N01: {
    source: 'src/server/handshake_keep.ts',
    initial: 'dormant',
    states: {
      dormant: { identity: 'address', missing: 'waiting' },
      waiting: { retry: 'dormant' },
      address: { ready: 'serving', unavailable: 'backoff' },
      serving: { connect: 'published', loss: 'backoff' },
      published: { lost: 'backoff' },
      backoff: { retry: 'address' },
    },
  },
  // Computer connection to the handshake server
  N02: {
    source: 'src/server/relay_client.ts',
    initial: 'idle',
    states: {
      idle: { call: 'dialing' },
      dialing: { open: 'connected', fail: 'backoff', stop: 'closed' },
      connected: { heard: 'connected', silence: 'backoff', loss: 'backoff', stop: 'closed' },
      backoff: { redial: 'dialing', stop: 'closed' },
      closed: {},
    },
  },
  // Handshake worker restoration
  N03: {
    source: 'src/relay/worker.ts',
    initial: 'restoring',
    states: {
      restoring: { sockets: 'waiting', restored: 'bound' },
      waiting: { bind: 'bound' },
      bound: { visit: 'bound', replace: 'draining', loss: 'draining' },
      draining: { settle: 'waiting' },
    },
  },
  // Handshake admission snapshot
  N04: {
    source: 'src/relay/handshake_core.ts',
    initial: 'empty',
    states: {
      empty: { announce: 'admitting' },
      admitting: { replace: 'admitting', visit: 'checking', ttl: 'expired' },
      checking: { valid: 'admitting', reject: 'admitting' },
      expired: { reannounce: 'expired' },
    },
  },
  // Web build lookup
  N05: {
    source: 'src/relay/handshake_app.ts',
    initial: 'missing',
    states: {
      missing: { fetch: 'loading', full: 'refused' },
      loading: { join: 'loading', response: 'checking', failed: 'missing' },
      checking: { verified: 'cached', absent: 'negative', mismatch: 'missing' },
      cached: { evict: 'missing' },
      negative: { expired: 'missing' },
      refused: {},
    },
  },
  // Worker request ownership
  N06: {
    source: 'src/relay/worker.ts',
    initial: 'received',
    states: {
      received: { register: 'pending' },
      pending: { pull: 'streaming', accept: 'connected', refuse: 'closed', depart: 'closed' },
      streaming: { piece: 'streaming', answer: 'closed', cancel: 'closed' },
      connected: { depart: 'closed' },
      closed: { late: 'closed' },
    },
  },
  // Choosing a direct route
  N07: {
    source: 'src/client/direct_road.ts',
    initial: 'idle',
    states: {
      idle: { request: 'meeting', disabled: 'off' },
      meeting: { join: 'meeting', returned: 'meeting', connected: 'open', blocked: 'blocked', unmet: 'unmet' },
      open: { short_loss: 'backoff', loss: 'idle' },
      backoff: { retry: 'meeting' },
      blocked: { retry: 'meeting' },
      unmet: { retry: 'meeting' },
      off: {},
    },
  },
  // Route replay eligibility
  N08: {
    source: 'src/client/direct_road.ts',
    initial: 'initial',
    states: {
      initial: { write: 'final', cancel: 'final', line_live: 'final', read_lost: 'replacing' },
      replacing: { ready: 'retry', failed: 'final' },
      retry: { finish: 'final', fail: 'final' },
      final: {},
    },
  },
  // Rest and return of the direct line
  N09: {
    source: 'src/client/direct_road.ts',
    initial: 'active',
    states: {
      active: { hide: 'draining' },
      draining: { demand: 'active', empty: 'resting' },
      resting: { visible: 'probing', lost: 'redial' },
      probing: { traffic: 'active', timeout: 'redial' },
      redial: { open: 'active' },
    },
  },
  // Browser peer negotiation
  N10: {
    source: 'src/client/direct_meet.ts',
    initial: 'offering',
    states: {
      offering: { exchange: 'waiting', cancel: 'disposed' },
      waiting: { primary: 'attached', failure: 'disposed' },
      attached: { secondary: 'paired', handoff: 'live' },
      paired: { handoff: 'live' },
      live: { secondary_unused_closed: 'live', secondary_busy_closed: 'disposed' },
      disposed: {},
    },
  },
  // Server peer admission and expiry
  N11: {
    source: 'src/server/direct.ts',
    initial: 'offered',
    states: {
      offered: { full: 'refused', reserve: 'gathering' },
      gathering: { exchange: 'waiting', timeout: 'closed' },
      waiting: { open: 'live', timeout: 'closed' },
      live: { forgotten: 'closed', silence: 'closed' },
      refused: {},
      closed: {},
    },
  },
  // Two channels arriving out of order
  N12: {
    source: 'src/server/direct.ts',
    initial: 'waiting',
    states: {
      waiting: { live_first: 'buffering', main_first: 'attached' },
      buffering: { piece: 'buffering', main: 'flushing', close: 'closed' },
      flushing: { flushed: 'attached' },
      attached: { required_channel_closed: 'closed' },
      closed: {},
    },
  },
  // Router capability discovery
  N13: {
    source: 'src/server/port_map.ts',
    initial: 'unknown',
    states: {
      unknown: { eligible: 'probing', limited: 'cooldown' },
      probing: { success: 'known', exhausted: 'cooldown' },
      known: { fail: 'unknown' },
      cooldown: { elapsed: 'unknown' },
    },
  },
  // Router reply and retry window
  N14: {
    source: 'src/server/port_ask.ts',
    initial: 'open',
    states: {
      open: { first: 'waiting', discovery: 'collecting' },
      waiting: { retry: 'retried', valid: 'closed', fail: 'closed' },
      retried: { reply: 'closed', timeout: 'closed', error: 'closed' },
      collecting: { answer: 'collecting', timeout: 'closed' },
      closed: {},
    },
  },
  // Mapping lifetime
  N15: {
    source: 'src/server/port_map.ts',
    initial: 'missing',
    states: {
      missing: { request: 'waiting' },
      waiting: { live: 'attached', departed: 'returning', failed: 'missing' },
      attached: { due: 'renewing', close: 'returning' },
      renewing: { success: 'attached', close: 'returning' },
      returning: { released: 'closed' },
      closed: {},
    },
  },
  // Deferred mapping cleanup
  N16: {
    source: 'src/server/port_map.ts',
    initial: 'pending',
    states: {
      pending: { eligible: 'releasing', shutdown: 'draining' },
      releasing: {
        failure: 'pending',
        success: 'cleared',
        expired: 'cleared',
        shutdown: 'draining',
      },
      draining: { finish: 'closed' },
      closed: { restart: 'pending' },
      cleared: {},
    },
  },
  // Frame assembly and lane ownership
  N17: {
    source: 'src/shared/line_parts.ts',
    initial: 'idle',
    states: {
      idle: { fragment: 'assembling', whole: 'emitted' },
      assembling: { next: 'assembling', final: 'emitted' },
      emitted: { keep_lane: 'idle', terminal: 'closed' },
      closed: {},
    },
  },
  // HTTP over a shared line
  N18: {
    source: 'src/shared/relay_visitor.ts',
    initial: 'open',
    states: {
      open: { credit: 'uploading', cancel: 'closed' },
      uploading: { pause: 'blocked', response: 'streaming', fail: 'closed' },
      blocked: { credit: 'uploading', cancel: 'closed' },
      streaming: { consume: 'streaming', end: 'closed', fail: 'closed', cancel: 'closed' },
      closed: {},
    },
  },
  // Live messages over a shared line
  N19: {
    source: 'src/shared/relay_visitor.ts',
    initial: 'requesting',
    states: {
      requesting: { accept: 'open', refused: 'closed' },
      open: { fragment: 'assembling', close: 'closed' },
      assembling: { same: 'assembling', final: 'open', mixed: 'failed', overflow: 'failed' },
      closed: {},
      failed: {},
    },
  },
  // Local request on behalf of a peer
  N20: {
    source: 'src/server/relay_carrier.ts',
    initial: 'started',
    states: {
      started: { need_body: 'reading', response: 'waiting', cancel: 'closed' },
      reading: { piece: 'reading', end: 'waiting', lost: 'closed' },
      waiting: { credit: 'sending', cancel: 'closed', lost: 'closed' },
      sending: { more: 'waiting', done: 'closed' },
      closed: {},
    },
  },
  // Page request capacity and upload
  N21: {
    source: 'src/client/direct_line.ts',
    initial: 'waiting',
    states: {
      waiting: { available: 'reserved', cancel: 'closed' },
      reserved: { demand: 'reading', cancel: 'closed', lost: 'closed' },
      reading: { current: 'reserved', stale: 'closed', end: 'closed' },
      closed: {},
    },
  },
  // Page response consumption
  N22: {
    source: 'src/client/direct_line.ts',
    initial: 'pending',
    states: {
      pending: { headers: 'open', fail: 'released' },
      open: { piece: 'buffered', end: 'released', abort: 'released' },
      buffered: { pull: 'open', end: 'draining', timeout: 'released', cancel: 'released' },
      draining: { empty: 'released', cancel: 'released' },
      released: {},
    },
  },
  // Emulated browser socket
  N23: {
    source: 'src/client/direct_line.ts',
    initial: 'connecting',
    states: {
      connecting: { accepted: 'open', failed: 'closed' },
      open: { decode: 'pending', close: 'closing' },
      pending: { delivered: 'open', lost: 'closing' },
      closing: { settled: 'closed' },
      closed: {},
    },
  },
  // Node upgrade and heartbeat
  N24: {
    source: 'src/runtime/serve_node.ts',
    initial: 'offered',
    states: {
      offered: { upgrade: 'open', reject: 'closed' },
      open: {
        second_upgrade: 'open',
        activity: 'open',
        missed: 'terminated',
        error: 'terminated',
        stop: 'terminated',
        close: 'closed',
      },
      terminated: { cleanup: 'closed' },
      closed: {},
    },
  },
  // Ordered compressed sync
  N25: {
    source: 'src/client/gzip_socket.ts',
    initial: 'idle',
    states: {
      idle: { plain: 'idle', compressed: 'decoding', close: 'closed' },
      decoding: {
        enqueue: 'queued',
        decoded: 'idle',
        close: 'draining',
        abort: 'closed',
        limit: 'closed',
      },
      queued: { decoded: 'decoding', close: 'draining', abort: 'closed' },
      draining: { empty: 'closed' },
      closed: {},
    },
  },
  // Staged canvas opening
  N26: {
    source: 'src/server/opening_parts.ts',
    initial: 'first',
    states: {
      first: { remainder: 'receiving', lost: 'abandoned' },
      receiving: { batch: 'receiving', switch: 'flushing', last: 'applying', lost: 'abandoned' },
      flushing: { last: 'applying', lost: 'abandoned' },
      applying: { observed: 'usable', lost: 'abandoned' },
      abandoned: {},
      usable: {},
    },
  },
  // Board sync watchdog
  N27: {
    source: 'src/client/reconnect_watch.ts',
    initial: 'offline',
    states: {
      offline: { open: 'awaiting' },
      awaiting: { first: 'answered', timeout: 'restart' },
      answered: { wake: 'probing', traffic: 'answered', loss: 'offline' },
      probing: { traffic: 'answered', timeout: 'restart' },
      restart: { open: 'awaiting' },
    },
  },
  // Board-scoped request ownership
  N28: {
    source: 'src/client/held_fetch.ts',
    initial: 'new',
    states: {
      new: { mismatch: 'refused', register: 'reading' },
      reading: { switch: 'aborting', cancel: 'aborting', settle: 'released' },
      aborting: { finish: 'released' },
      refused: {},
      released: {},
    },
  },
  // Request cancellation and deadline
  N29: {
    source: 'src/client/signal_within.ts',
    initial: 'initial',
    states: {
      initial: { caller_gone: 'aborted', start: 'armed' },
      armed: { deadline: 'aborted', cancel: 'aborted', done: 'released' },
      aborted: { detach: 'released' },
      released: {},
    },
  },
  // Held socket acquisition and fallback
  N30: {
    source: 'src/client/held_fetch.ts',
    initial: 'idle',
    states: {
      idle: { need: 'opening', cooldown: 'plain' },
      opening: { join: 'opening', opened: 'shared', failed: 'plain' },
      shared: { pressure: 'plain', short_loss: 'cooldown', healthy: 'shared' },
      plain: { paced: 'plain', retry: 'opening' },
      cooldown: { wait: 'plain', elapsed: 'idle' },
    },
  },
  // Held request identity
  N31: {
    source: 'src/client/held_fetch.ts',
    initial: 'free',
    states: {
      free: { send: 'pending' },
      pending: { reply: 'free', cancel: 'free', close: 'closed', stale_reply: 'pending' },
      closed: {},
    },
  },
  // Held socket wake probe
  N32: {
    source: 'src/client/held_fetch.ts',
    initial: 'quiet',
    states: {
      quiet: { ask: 'watching', return: 'probing' },
      watching: { cancel_last: 'quiet', return: 'probing', silence: 'lost' },
      probing: {
        cancel_last: 'probing',
        pong_idle: 'quiet',
        pong_busy: 'watching',
        timeout: 'reconnecting',
      },
      reconnecting: { connected: 'quiet' },
      lost: {},
    },
  },
  // Background HTTP capacity
  N33: {
    source: 'src/client/poll_fetch.ts',
    initial: 'waiting',
    states: {
      waiting: { poll_slot: 'reading', media_slot: 'reading', cancel: 'discarded' },
      reading: { headers: 'body', error: 'released', abort: 'released' },
      body: { done: 'released', abort: 'released', handoff: 'released' },
      discarded: {},
      released: {},
    },
  },
  // Service worker control and repair
  N34: {
    source: 'src/client/roads.ts',
    initial: 'unregistered',
    states: {
      unregistered: { register: 'waiting' },
      waiting: { controlled: 'ready', missing: 'repairing' },
      repairing: { activated: 'ready', failed: 'uncontrolled' },
      uncontrolled: { duplicate: 'uncontrolled', claim: 'ready' },
      ready: {},
    },
  },
  // Service worker media delivery
  N35: {
    source: 'public/sw.js',
    initial: 'pending',
    states: {
      pending: { cached: 'served', miss: 'asking' },
      asking: { pass: 'network', headers: 'streaming', range: 'buffering', cancel: 'closed' },
      streaming: { pull: 'streaming', done: 'closed', cancel: 'closed' },
      buffering: { complete: 'served', cancel: 'closed' },
      served: {},
      network: {},
      closed: {},
    },
  },
  // Shared socket capacity by device
  N36: {
    source: 'src/server/http.ts',
    initial: 'opening',
    states: {
      opening: { full: 'refused', reserve: 'live' },
      live: { close: 'released', revoked: 'aborting' },
      aborting: { drained: 'released' },
      refused: {},
      released: {},
    },
  },
  // Waiting for a server-side change
  N37: {
    source: 'src/server/http_whiteboard.ts',
    initial: 'idle',
    states: {
      idle: { register: 'waiting', capacity: 'refused' },
      waiting: { notify: 'cleaning', disconnect: 'cleaning', timeout: 'cleaning' },
      cleaning: { cancel_callbacks: 'settled' },
      refused: {},
      settled: {},
    },
  },
  // First sync versus reconnection
  N38: {
    source: 'src/client/board_store.ts',
    initial: 'first',
    states: {
      first: { draw: 'staging', stage: 'ordinary' },
      staging: { complete: 'connected', interrupted: 'ordinary' },
      ordinary: { synced: 'connected' },
      connected: { reconnect: 'ordinary' },
    },
  },
  // Screen change before component teardown
  N39: {
    source: 'src/client/app.tsx',
    initial: 'mounted',
    states: {
      mounted: { repeat: 'mounted', different: 'retiring' },
      retiring: { abort_reads: 'unmounting' },
      unmounting: { next: 'mounted' },
    },
  },
  // Displayed connection and agent link
  N40: {
    source: 'src/client/steady_online.ts',
    initial: 'connected',
    states: {
      connected: { loss: 'grace', link_update: 'connected' },
      grace: { recovered: 'connected', expired: 'offline' },
      offline: { recovered: 'connected' },
    },
  },
} as const

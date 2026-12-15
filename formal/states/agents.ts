// Agent processes, turns and helpers. See README.md for the event and state conventions.
export const agents = {
  // Launch arbitration
  A01: {
    source: 'src/server/http_agents.ts',
    initial: 'ready',
    states: {
      ready: { start: 'reserved' },
      reserved: {
        duplicate: 'reserved',
        roster_growth: 'ready',
        timeout: 'ready',
        completion: 'ready',
        stale_completion: 'reserved',
      },
    },
  },
  // Provider catalogue
  A02: {
    source: 'src/server/agent_models.ts',
    initial: 'cold',
    states: {
      cold: { request: 'querying' },
      querying: { join: 'querying', result: 'cached', timeout: 'failed' },
      cached: { request: 'cached', settings: 'cold', expire: 'cold' },
      failed: { retry: 'querying' },
    },
  },
  // Name, join and adopt
  A03: {
    source: 'src/cli/agent_host.ts',
    initial: 'initial',
    states: {
      initial: { new: 'naming', adopt: 'checking' },
      naming: { named: 'joining', timeout: 'fallback' },
      fallback: { selected: 'joining' },
      joining: { joined: 'awake', missing_echo: 'ended' },
      checking: { valid: 'dormant', invalid: 'ended' },
      dormant: { wake: 'awake' },
      awake: {},
      ended: {},
    },
  },
  // Host ownership and exit
  A04: {
    source: 'src/cli/agent_host.ts',
    initial: 'joined',
    states: {
      joined: { ready: 'serving', shutdown: 'leaving' },
      serving: {
        sleep: 'retaining',
        binding_lost: 'leaving',
        child_exit: 'leaving',
        shutdown: 'leaving',
      },
      leaving: { finish: 'ended' },
      retaining: { finish: 'asleep' },
      ended: {},
      asleep: {},
    },
  },
  // Listener retry inside a host
  A05: {
    source: 'src/cli/whiteboard_listen.ts',
    initial: 'finding',
    states: {
      finding: { found: 'validating', absent: 'backoff' },
      validating: { compatible: 'connecting', mismatch: 'ended' },
      connecting: { success: 'listening', loss: 'backoff' },
      listening: { loss: 'backoff' },
      backoff: { retry: 'finding', expired: 'ended' },
      ended: {},
    },
  },
  // Host restart of a listener
  A06: {
    source: 'src/cli/agent_host.ts',
    initial: 'listening',
    states: {
      listening: {
        transient: 'delayed',
        final: 'ended',
        shutdown: 'ended',
        stale_exit: 'listening',
      },
      delayed: { due: 'listening', shutdown: 'ended' },
      ended: {},
    },
  },
  // Stream output and backpressure
  A07: {
    source: 'src/cli/whiteboard_listen.ts',
    initial: 'ready',
    states: {
      ready: { receive: 'filling' },
      filling: { prepared: 'writing', error: 'failed' },
      writing: { closed: 'draining', success: 'ready', failed: 'failed' },
      draining: { success: 'retry', failed: 'failed' },
      failed: {},
      retry: {},
    },
  },
  // Standalone listener ownership
  A08: {
    source: 'src/cli/listen_owner.ts',
    initial: 'watching',
    states: {
      watching: { owner_lost: 'aborting', pipe_closed: 'aborting' },
      aborting: { cleanup: 'released' },
      released: {},
    },
  },
  // Spool producer and consumer
  A09: {
    source: 'src/cli/listen_spool.ts',
    initial: 'idle',
    states: {
      idle: { reserve: 'producing', wait: 'waiting' },
      producing: { publish: 'available' },
      waiting: { notified: 'available', deadline: 'expired' },
      available: { claim: 'claimed', lost_race: 'waiting' },
      claimed: { prune: 'idle' },
      expired: {},
    },
  },
  // Request hydration
  A10: {
    source: 'src/cli/agent_host.ts',
    initial: 'accepted',
    states: {
      accepted: { takes: 'hydrating', plain: 'dispatched' },
      hydrating: {
        complete: 'dispatched',
        duplicate: 'hydrating',
        stopped: 'cancelled',
        exit: 'cancelled',
      },
      cancelled: { late_context: 'cancelled' },
      dispatched: {},
    },
  },
  // Turn ownership and steering
  A11: {
    source: 'src/cli/agent_host_core.ts',
    initial: 'received',
    states: {
      received: { incompatible: 'held', compatible: 'sent' },
      held: { released: 'sent', stop: 'ended' },
      sent: { echo: 'running' },
      running: { steer: 'running', result: 'ended', interrupt: 'interrupting' },
      interrupting: { result: 'ended' },
      ended: {},
    },
  },
  // Stop before or after echo
  A12: {
    source: 'src/cli/agent_host_core.ts',
    initial: 'pending',
    states: {
      pending: { hold: 'held', send: 'awaiting_echo' },
      held: { stop: 'stopped', release: 'awaiting_echo' },
      awaiting_echo: { stop: 'stop_pending', echo: 'running' },
      stop_pending: { echo: 'interrupting' },
      running: { stop: 'interrupting', result: 'answered' },
      interrupting: { duplicate: 'interrupting', result: 'stopped' },
      stopped: {},
      answered: {},
    },
  },
  // Acknowledgement ordering
  A13: {
    source: 'src/cli/agent_host.ts',
    initial: 'idle',
    states: {
      idle: { enqueue: 'posting' },
      posting: { unreachable: 'backoff', response: 'settled', exhausted: 'settled' },
      backoff: { retry: 'posting' },
      settled: { newer: 'posting', latest: 'idle' },
    },
  },
  // Engine permissions
  A14: {
    source: 'src/cli/agent_host.ts',
    initial: 'absent',
    states: {
      absent: { query: 'posting' },
      posting: { sent: 'waiting', rejected: 'absent', stop: 'absent' },
      waiting: { choice: 'answered', replacement: 'posting', stop: 'absent', terminal: 'absent' },
      answered: { clear: 'absent' },
    },
  },
  // Codex bridge
  A15: {
    source: 'src/cli/codex_bridge.ts',
    initial: 'starting',
    states: {
      starting: { ready: 'idle', buffered: 'starting' },
      idle: { send: 'starting_turn' },
      starting_turn: { notice: 'running', refused: 'idle' },
      running: { steer: 'running', approval: 'waiting', result: 'idle', stop: 'interrupting' },
      waiting: { choice: 'running', stop: 'interrupting', result: 'idle' },
      interrupting: { result: 'idle' },
    },
  },
  // Antigravity bridge
  A16: {
    source: 'src/cli/agy_bridge.ts',
    initial: 'idle',
    states: {
      idle: { send: 'running' },
      running: { interrupt: 'interrupting', result: 'idle' },
      interrupting: { exit: 'restarting', result: 'settling' },
      restarting: { resume: 'idle' },
      settling: { restart: 'restarting' },
    },
  },
  // Thinking change
  A17: {
    source: 'src/server/http_agents.ts',
    initial: 'steady',
    states: {
      steady: { choose: 'requested' },
      requested: { delivered: 'pending' },
      pending: { busy: 'deferred', missing_resume: 'deferred', matching: 'steady' },
      deferred: { ready: 'pending', supersede: 'requested' },
    },
  },
  // Idle decision and hibernation
  A18: {
    source: 'src/shared/agent_idle.ts',
    initial: 'busy',
    states: {
      busy: { quiet: 'checking' },
      checking: { work_arrived: 'busy', verdict: 'rechecking' },
      rechecking: { working: 'busy', keep: 'busy', retire: 'ended', hibernate: 'saving' },
      saving: { saved: 'sleeping', refused: 'busy' },
      ended: {},
      sleeping: {},
    },
  },
  // Sleep recovery and waking
  A19: {
    source: 'src/server/agent_sleep.ts',
    initial: 'scanning',
    states: {
      scanning: { found: 'sleeping' },
      sleeping: { eligible: 'scheduled', removed: 'retired', reconnect: 'retired' },
      scheduled: { duplicate: 'scheduled', claim: 'adopting', lost: 'sleeping' },
      adopting: { joined: 'retired', failed: 'sleeping' },
      retired: {},
    },
  },
  // Drawer capacity and lifetime
  A20: {
    source: 'src/cli/agent_host.ts',
    initial: 'cold',
    states: {
      cold: { demand: 'retained' },
      retained: { busy: 'occupied', shed: 'cold', exit: 'cold' },
      occupied: {
        spare: 'overflow',
        full: 'occupied',
        finish: 'retained',
        timeout: 'cold',
        exit: 'cold',
      },
      overflow: { spare_done: 'occupied', exit: 'cold' },
    },
  },
  // Delegated drawing result
  A21: {
    source: 'src/cli/drawer_core.ts',
    initial: 'queued',
    states: {
      queued: { dispatch: 'working', lost: 'failed' },
      working: { question: 'waiting', finished: 'settling', lost: 'failed' },
      waiting: { answer: 'working', lost: 'failed' },
      settling: { attached: 'returned', detached: 'reported' },
      failed: {},
      returned: {},
      reported: {},
    },
  },
  // Context already delivered
  A22: {
    source: 'src/cli/agent_host.ts',
    initial: 'first',
    states: {
      first: { send: 'briefed' },
      briefed: { page: 'visited' },
      visited: {
        same_page: 'visited',
        new_page: 'visited',
        change_pack: 'updated',
        withdraw: 'updated',
      },
      updated: { send: 'visited' },
    },
  },
  // Brief refresh
  A23: {
    source: 'src/cli/agent_host.ts',
    initial: 'ready',
    states: {
      ready: { result: 'waiting' },
      waiting: { acknowledged: 'writing' },
      writing: { repeat: 'dirty', done: 'ready', ending: 'stopped' },
      dirty: { complete: 'writing', repeat: 'dirty', ending: 'stopped' },
      stopped: {},
    },
  },
  // Background notes and cleanup
  A24: {
    source: 'src/cli/agent_host.ts',
    initial: 'inactive',
    states: {
      inactive: { quiet: 'running' },
      running: { incoming: 'cancelled', complete: 'checking' },
      checking: { stale: 'discarded', error: 'discarded', valid: 'saving' },
      saving: { saved: 'inactive' },
      cancelled: {},
      discarded: {},
    },
  },
  // Host control polling
  A25: {
    source: 'src/cli/agent_host.ts',
    initial: 'lookup',
    states: {
      lookup: { found: 'reading', missing: 'backoff' },
      reading: { snapshot: 'waiting', failed: 'backoff' },
      waiting: { stop: 'delivering', answer: 'delivering', failed: 'backoff' },
      delivering: { done: 'waiting' },
      backoff: { retry: 'lookup' },
    },
  },
} as const

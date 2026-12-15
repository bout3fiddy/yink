// Requests, answers and local receivers. See README.md for the event and state conventions.
export const requests = {
  // Exposure and claim
  Q01: {
    source: 'src/server/board_events.ts',
    initial: 'fresh',
    states: {
      fresh: { deliver: 'exposed', handoff: 'fresh' },
      exposed: {
        first_dropped: 'fresh',
        replay: 'exposed',
        ack: 'claimed',
        handoff: 'interrupted',
      },
      claimed: { reconnect: 'claimed', handoff: 'interrupted', answer: 'ended' },
      interrupted: {},
      ended: {},
    },
  },
  // Reason for termination
  Q03: {
    source: 'src/server/board_events.ts',
    initial: 'open',
    states: {
      open: {
        stop: 'stopped',
        handoff: 'interrupted',
        retired: 'retired',
        addressee_gone: 'departed',
        success: 'updated',
        error: 'failed',
      },
      stopped: {},
      interrupted: {},
      retired: {},
      departed: {},
      updated: {},
      failed: {},
    },
  },
  // Submission identity and retention
  Q04: {
    source: 'src/server/board_events.ts',
    initial: 'unseen',
    states: {
      unseen: { commit: 'saved', failed: 'unseen' },
      saved: { exact: 'saved', different: 'conflict', retire: 'expired' },
      conflict: { exact: 'saved' },
      expired: { retry: 'expired' },
    },
  },
  // Partial answer and progress
  Q05: {
    source: 'src/server/board_events.ts',
    initial: 'working',
    states: {
      working: { draft: 'draft', progress: 'working', speak: 'spoken', finish: 'ended' },
      draft: { replace: 'draft', progress: 'draft', speak: 'spoken', finish: 'ended' },
      spoken: { draft: 'spoken', progress: 'spoken', finish: 'ended' },
      ended: {},
    },
  },
  // Permission question
  Q06: {
    source: 'src/server/board_events.ts',
    initial: 'absent',
    states: {
      absent: { ask: 'pending' },
      pending: { answer: 'chosen', replace: 'pending', end: 'ended' },
      chosen: { replay: 'chosen', conflict: 'chosen', new_key: 'pending', end: 'ended' },
      ended: {},
    },
  },
  // Review after retention
  Q07: {
    source: 'src/server/board_events.ts',
    initial: 'open',
    states: {
      open: { end: 'unchecked' },
      unchecked: { check: 'checked', rotate: 'kept_unchecked' },
      checked: { uncheck: 'unchecked', rotate: 'kept_checked', expire: 'hidden' },
      kept_unchecked: { check: 'kept_checked' },
      kept_checked: { uncheck: 'kept_unchecked', expire: 'hidden' },
      hidden: {},
    },
  },
  // Agent-to-agent wait graph
  Q08: {
    source: 'src/server/http_whiteboard.ts',
    initial: 'free',
    states: {
      free: { cycle: 'free', too_deep: 'free', enqueue: 'waiting' },
      waiting: { answer: 'free', leave: 'free' },
    },
  },
  // Listener lease and presence
  Q09: {
    source: 'src/server/board_registry.ts',
    initial: 'detached',
    states: {
      detached: { subscribe: 'awake', recover: 'sleeping' },
      awake: { sleep: 'sleeping', detach: 'detached', stale_unsubscribe: 'awake' },
      sleeping: { wake: 'awake', detach: 'detached', replace: 'awake' },
    },
  },
  // Listener demand and replay
  Q10: {
    source: 'src/server/request_listener.ts',
    initial: 'open',
    states: {
      open: { credit: 'waiting', close: 'closed' },
      waiting: { deliver: 'open', duplicate: 'closed', revoked: 'closed', dropped: 'closed' },
      closed: {},
    },
  },
  // Receiver reservation
  Q11: {
    source: 'src/server/board_wake.ts',
    initial: 'disabled',
    states: {
      disabled: { reserve: 'reserved' },
      reserved: { saved: 'scheduled', fail: 'disabled' },
      scheduled: { run: 'active', revoke: 'disabled' },
      active: { cancel: 'retiring', finish: 'disabled' },
      retiring: { finish: 'disabled' },
    },
  },
  // Receiver dispatch and uncertainty
  Q12: {
    source: 'src/server/board_wake.ts',
    initial: 'scheduled',
    states: {
      scheduled: { prepare: 'durable', contention: 'scheduled' },
      durable: { call: 'sent', definite_refusal: 'scheduled' },
      sent: { acknowledged: 'settled', lost: 'uncertain' },
      uncertain: { reconciled: 'settled', not_started: 'scheduled' },
      settled: {},
    },
  },
  // Piped CLI answer
  Q13: {
    source: 'src/cli/whiteboard_stream.ts',
    initial: 'receiving',
    states: {
      receiving: { changed: 'dirty', eof: 'finishing' },
      dirty: { publish: 'writing', eof: 'finishing' },
      writing: { updated: 'dirty', settled: 'receiving', eof: 'draining' },
      draining: { settled: 'finishing' },
      finishing: { valid: 'answered', invalid: 'rejected' },
      answered: {},
      rejected: {},
    },
  },
  // Receiver send boundary
  Q14: {
    source: 'src/server/local_wake.ts',
    initial: 'connecting',
    states: {
      connecting: { connected: 'preparing', timeout: 'not_started' },
      preparing: { lost_claim: 'contended', write: 'sent', timeout: 'not_started' },
      sent: { timeout: 'uncertain', disconnect: 'uncertain', response: 'finished' },
      not_started: {},
      contended: {},
      uncertain: {},
      finished: {},
    },
  },
  // Agent CLI waiting for another agent
  Q15: {
    source: 'src/cli/whiteboard_commands.ts',
    initial: 'new',
    states: {
      new: { submit: 'polling', resume: 'polling' },
      polling: { pending: 'polling', expire: 'waiting', terminal: 'answered' },
      waiting: { resume: 'polling' },
      answered: {},
    },
  },
} as const

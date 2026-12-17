// Device access and guests. See README.md for the event and state conventions.
export const devices = {
  // Computer identity and door assignment
  D01: {
    source: 'src/server/own_name.ts',
    initial: 'anonymous',
    states: {
      anonymous: { claim: 'named' },
      named: { save: 'stored' },
      stored: { lookup: 'resolving' },
      resolving: { allocate: 'assigned', reuse: 'assigned', fail: 'stored' },
      assigned: { reopen: 'stored' },
    },
  },
  // Pairing link in the browser
  D02: {
    source: 'src/client/main_app.tsx',
    initial: 'empty',
    states: {
      empty: { visit: 'redeeming', legacy: 'cleaning' },
      // Icons on the home screen redeem a successful link in their own storage.
      redeeming: { paired: 'retained', kept: 'retained', refused: 'cleaning' },
      retained: { reopen: 'redeeming' },
      cleaning: { strip: 'empty' },
    },
  },
  // Pair code and device enrolment
  D03: {
    source: 'src/server/devices.ts',
    initial: 'missing',
    states: {
      missing: { mint: 'valid' },
      valid: { spend: 'enrolling', expire: 'expired', evict: 'cleared', forget: 'cleared' },
      enrolling: { saved: 'valid', last: 'exhausted', failed: 'spent' },
      spent: { remaining: 'valid', none: 'exhausted' },
      expired: {},
      cleared: {},
      exhausted: {},
    },
  },
  // Live device authority
  D04: {
    source: 'src/server/devices.ts',
    initial: 'unknown',
    states: {
      unknown: { recognize: 'live' },
      live: { seen: 'live', forget: 'withdrawn' },
      withdrawn: { sweep: 'closed', setup_finished: 'closed' },
      closed: {},
    },
  },
  // Pairing address discovery
  D05: {
    source: 'src/server/tailnet.ts',
    initial: 'cold',
    states: {
      cold: { lookup: 'probing' },
      probing: { join: 'probing', saturated: 'probing', ready: 'fresh', error: 'cold' },
      fresh: { reuse: 'fresh', stale: 'cold' },
    },
  },
  // Owner invite sheet
  D06: {
    source: 'src/client/multiplayer_owner.tsx',
    initial: 'closed',
    states: {
      closed: { open: 'issuing' },
      issuing: { issued: 'live', fail: 'failed', close: 'closed' },
      live: {
        expire: 'expired',
        reissue: 'issuing',
        settle_knock: 'live',
        end_visit: 'live',
        close: 'closed',
      },
      expired: { renew: 'issuing', close: 'closed' },
      failed: { retry: 'issuing', close: 'closed' },
    },
  },
  // Guest admission and one-time pickup
  D07: {
    source: 'src/server/guests.ts',
    initial: 'invited',
    states: {
      invited: { knock: 'waiting', expire: 'expired' },
      waiting: { admit: 'ready', deny: 'denied', expire: 'expired' },
      ready: { pickup: 'consumed', expire: 'expired' },
      consumed: { pickup: 'consumed' },
      expired: {},
      denied: {},
    },
  },
  // Guest lease and sockets
  D08: {
    source: 'src/server/guests.ts',
    initial: 'live',
    states: {
      live: { expire: 'revoking', kick: 'revoking', room_ended: 'revoking', restart: 'ended' },
      revoking: { close_sockets: 'ended' },
      ended: {},
    },
  },
  // Guest page recovery
  D09: {
    source: 'src/client/app.tsx',
    initial: 'entering',
    states: {
      entering: { invite: 'checking', returning: 'identity' },
      checking: { valid: 'knocking', invalid: 'ended' },
      knocking: { sent: 'waiting', rejected: 'ended' },
      waiting: { poll: 'waiting', admitted: 'identity', expired: 'ended', denied: 'ended' },
      identity: { owner: 'owner', guest: 'visiting', missing: 'ended' },
      visiting: { revoked: 'ended' },
      ended: {},
      owner: {},
    },
  },
  // People and guest chat polling
  D10: {
    source: 'src/client/multiplayer_data.ts',
    initial: 'absent',
    states: {
      absent: { visit: 'snapshot' },
      snapshot: { loaded: 'polling', revoked: 'ended' },
      polling: { hide: 'paused', refresh: 'snapshot', revoked: 'ended', response: 'polling' },
      paused: { visible: 'snapshot', revoked: 'ended' },
      ended: { late_result: 'ended' },
    },
  },
  // Guest mark ownership
  D11: {
    source: 'src/server/board.ts',
    initial: 'absent',
    states: {
      absent: { create: 'stamped' },
      stamped: {
        own_edit: 'stamped',
        other_edit: 'stamped',
        transfer: 'stamped',
        own_delete: 'removed',
      },
      removed: {},
    },
  },
  // Guest approval and rollback
  D12: {
    source: 'src/server/board_multiplayer.ts',
    initial: 'frozen',
    states: {
      frozen: { cancel: 'dismissed', dismiss: 'dismissed', accept: 'approving' },
      approving: { refused: 'frozen', written: 'accepted', uncertain: 'checking' },
      checking: { committed: 'accepted', failed: 'frozen' },
      accepted: { prune: 'removed', retry: 'accepted' },
      dismissed: { prune: 'removed' },
      removed: {},
    },
  },
  // People-only chat
  D13: {
    source: 'src/client/people_chat.tsx',
    initial: 'ready',
    states: {
      ready: { send: 'posting', read: 'ready' },
      posting: { repeat: 'posting', success: 'cleared', refusal: 'preserved' },
      preserved: { retry: 'posting' },
      cleared: { edit: 'ready' },
    },
  },
} as const

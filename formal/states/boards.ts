// Board server, workspace and durable writes. See README.md for the event and state conventions.
export const boards = {
  // Find or launch the server
  B01: {
    source: 'src/cli/commands.ts',
    initial: 'probing',
    states: {
      probing: { compatible: 'serving', unresponsive: 'waiting', absent: 'building' },
      waiting: { recovered: 'serving', expired: 'failed' },
      building: { built: 'starting', error: 'failed' },
      starting: { ready: 'serving', child_exited: 'failed', timeout: 'failed' },
      serving: {},
      failed: {},
    },
  },
  // Server ownership
  B02: {
    source: 'src/server/server_state.ts',
    initial: 'free',
    states: {
      free: { claim: 'claimed', busy: 'occupied' },
      occupied: { stale: 'free' },
      claimed: { listen: 'serving', fail: 'free' },
      serving: { release: 'free', old_release: 'serving' },
    },
  },
  // Shutdown and drain
  B03: {
    source: 'src/server/server_run.ts',
    initial: 'accepting',
    states: {
      accepting: { signal: 'draining' },
      draining: { signal: 'draining', work_left: 'draining', pools_empty: 'closing' },
      closing: { boards_closed: 'stopped' },
      stopped: {},
    },
  },
  // Workspace activation
  B04: {
    source: 'src/server/board_registry.ts',
    initial: 'probing',
    states: {
      probing: { empty: 'initializing', registry: 'validating' },
      initializing: { created: 'validating', failed: 'blocked' },
      validating: { compatible: 'serving', missing: 'blocked', mismatch: 'blocked' },
      blocked: {},
      serving: {},
    },
  },
  // Board address allocation
  B05: {
    source: 'src/server/board_registry.ts',
    initial: 'choosing',
    states: {
      choosing: { occupied: 'choosing', unused: 'initializing' },
      initializing: { saved: 'publishing', failed: 'orphan' },
      publishing: { committed: 'listed', rejected: 'orphan' },
      orphan: { retry: 'choosing' },
      listed: {},
    },
  },
  // Project and board placement
  B06: {
    source: 'src/server/board_registry.ts',
    initial: 'loose',
    states: {
      loose: { file: 'filed', reorder: 'loose' },
      filed: {
        reparent: 'filed',
        cycle: 'filed',
        stale_move: 'filed',
        unfile: 'loose',
        remove_root_parent: 'loose',
      },
    },
  },
  // Board deletion
  B07: {
    source: 'src/server/board_registry.ts',
    initial: 'listed',
    states: {
      listed: { remove: 'pending' },
      pending: { prune: 'pruned', restart: 'pending' },
      pruned: { unlink: 'removed', restart: 'pending' },
      removed: { clear: 'absent', restart: 'pending' },
      absent: {},
    },
  },
  // Room residency
  B08: {
    source: 'src/server/board_registry.ts',
    initial: 'cold',
    states: {
      cold: { open: 'resident' },
      resident: { idle: 'candidate', use: 'resident' },
      candidate: {
        used: 'resident',
        eviction_failed: 'resident',
        default_board: 'resident',
        saved: 'cached',
      },
      cached: { reopen: 'resident' },
    },
  },
  // Room sessions
  B09: {
    source: 'src/server/board.ts',
    initial: 'absent',
    states: {
      absent: { join: 'current' },
      current: { replace: 'replaced', close: 'absent', message: 'current' },
      replaced: {
        old_close: 'replaced',
        old_message: 'replaced',
        current_close: 'absent',
        replace: 'replaced',
      },
    },
  },
  // Snapshot persistence
  B10: {
    source: 'src/server/board.ts',
    initial: 'clean',
    states: {
      clean: { change: 'dirty', close: 'closed' },
      dirty: { change: 'dirty', deadline: 'saving', flush: 'saving', destroy: 'closed' },
      saving: { saved: 'clean', failed: 'dirty', close_saved: 'closed' },
      closed: {},
    },
  },
  // Ambiguous file replacement
  B11: {
    source: 'src/server/storage.ts',
    initial: 'old',
    states: {
      old: { stage: 'prepared' },
      prepared: { rename: 'replaced', error: 'old' },
      replaced: { synced: 'confirmed', error: 'uncertain' },
      uncertain: { bytes_match: 'confirmed', old_bytes: 'old', unreadable: 'blocked' },
      confirmed: {},
      blocked: {},
    },
  },
  // Native write admission
  B12: {
    source: 'src/server/native_scene.ts',
    initial: 'checking',
    states: {
      checking: { revoked: 'refused', stale: 'refused', authorized: 'deciding' },
      deciding: { conflict: 'refused', dry: 'checked', replay: 'answered',
        commit: 'committed', rollback: 'unavailable' },
      committed: { copied: 'answered', interrupted: 'unconfirmed' },
      unconfirmed: { retry: 'answered' },
      unavailable: { retry: 'checking' },
      refused: {},
      checked: {},
      answered: {},
    },
  },
  // Import and atomic revision write
  B13: {
    source: 'src/server/native_edit_revision.ts',
    initial: 'opening',
    states: {
      opening: { current: 'settled', old_intent: 'inspecting' },
      inspecting: { evidence: 'importing', no_evidence: 'importing', invalid: 'blocked' },
      importing: { commit: 'settled', restart: 'opening' },
      settled: { plan: 'writing', restart: 'opening' },
      writing: { invalid: 'settled', rollback: 'settled', commit: 'committed' },
      committed: { reply: 'settled', restart: 'opening' },
      blocked: {},
    },
  },
  // Edit replay and conflict
  B14: {
    source: 'src/server/native_scene.ts',
    initial: 'new',
    states: {
      new: { retained: 'replay', changed_input: 'refused', fresh: 'checking' },
      checking: { stale: 'refused', conflict: 'refused', apply: 'committed' },
      committed: { retry: 'replay' },
      replay: {},
      refused: {},
    },
  },
  // Roster and binding authority
  B15: {
    source: 'src/server/board_registry.ts',
    initial: 'absent',
    states: {
      absent: { add: 'assigned' },
      assigned: { replace: 'assigned', stale: 'assigned', revoke: 'revoked', refuse: 'assigned' },
      revoked: { detach: 'reconciling' },
      reconciling: { settled: 'absent' },
    },
  },
  // Takeover and interruption
  B16: {
    source: 'src/server/board_registry.ts',
    initial: 'inspecting',
    states: {
      inspecting: { confirm: 'checking' },
      checking: { stale: 'inspecting', save: 'assigned' },
      assigned: { fresh: 'preserved', exposed: 'interrupted' },
      interrupted: { restart: 'assigned', flush: 'settled' },
      preserved: {},
      settled: {},
    },
  },
  // Binding handoff to a file
  B17: {
    source: 'src/server/http_attach.ts',
    initial: 'unbound',
    states: {
      unbound: { assign: 'committed' },
      committed: { stage: 'temporary', restart: 'checking' },
      temporary: { link: 'installed', restart: 'checking' },
      checking: { missing: 'committed', linked: 'installed' },
      installed: { active: 'installed', prune: 'removed' },
      removed: {},
    },
  },
  // Temporary output retention
  B18: {
    source: 'src/cli/native_commands.ts',
    initial: 'retained',
    states: {
      retained: { due: 'eligible', active_log: 'protected' },
      protected: { host_exited: 'retained' },
      eligible: { throttled: 'eligible', sweep: 'removed' },
      removed: {},
    },
  },
} as const

// Stage, previews and rendering. See README.md for the event and state conventions.
export const rendering = {
  // Stage preview versus first paint
  R01: {
    source: 'src/client/stage_page.tsx',
    initial: 'loading',
    states: {
      loading: { cached: 'preview', request: 'fetching', paint: 'live' },
      fetching: { current: 'preview', mismatch: 'loading', paint: 'live', cancel: 'closed' },
      preview: { paint: 'live', generation: 'loading' },
      live: { late_preview: 'live' },
      closed: {},
    },
  },
  // Stage preview retention
  R02: {
    source: 'src/client/stage_preview_cache.ts',
    initial: 'empty',
    states: {
      empty: { put: 'cached' },
      cached: {
        reuse: 'cached',
        replace: 'cached',
        mismatch: 'empty',
        expiry: 'empty',
        evict: 'empty',
        hide: 'empty',
      },
    },
  },
  // Stage page following
  R03: {
    source: 'src/client/stage_mount.ts',
    initial: 'following',
    states: {
      following: { change: 'following', detach: 'detached' },
      detached: { change: 'remembered', resume: 'following' },
      remembered: { change: 'remembered', resume: 'checking' },
      checking: { exists: 'following', gone: 'following' },
    },
  },
  // Stage camera control
  R04: {
    source: 'src/client/stage_mount.ts',
    initial: 'auto',
    states: {
      auto: { user: 'detached', layout: 'fitting', ink: 'fitting' },
      detached: { outside: 'waiting' },
      waiting: { move: 'detached', quiet: 'fitting' },
      fitting: { applied: 'auto', user: 'detached' },
    },
  },
  // Borrowed stage tab
  R05: {
    source: 'src/client/stage_lent.ts',
    initial: 'unclaimed',
    states: {
      unclaimed: { marker: 'borrowed' },
      borrowed: { render: 'borrowed', trusted_input: 'owned', deadline: 'closed' },
      owned: { deadline: 'owned' },
      closed: {},
    },
  },
  // Preview upload scheduling
  R06: {
    source: 'src/client/drawing_uploader.ts',
    initial: 'idle',
    states: {
      idle: { edit: 'waiting' },
      waiting: { edit: 'waiting', quiet: 'rendering', stop: 'closed' },
      rendering: { ready: 'checking', stop: 'closed', error: 'retry' },
      checking: { stale: 'waiting', current: 'publishing' },
      publishing: { success: 'idle', fail: 'retry', stop: 'closed' },
      retry: { allowed: 'waiting', exhausted: 'idle' },
      closed: {},
    },
  },
  // Quiet and paint scheduling
  R07: {
    source: 'src/client/page_quiet.ts',
    initial: 'pending',
    states: {
      pending: { input: 'pending', deadline: 'scheduled', hidden: 'background' },
      scheduled: { paint: 'done', timeout: 'done', cancel: 'cancelled' },
      background: { tick: 'done', cancel: 'cancelled' },
      done: {},
      cancelled: {},
    },
  },
  // Hidden-tab frame and timer transfer
  R08: {
    source: 'src/client/hidden_frames.ts',
    initial: 'native',
    states: {
      native: { hide: 'worker', cancel: 'cleared', due: 'running' },
      worker: { show: 'native', tick: 'running', cancel: 'cleared' },
      running: { repeat_visible: 'native', repeat_hidden: 'worker', once: 'cleared' },
      cleared: {},
    },
  },
  // Canvas encoding worker
  R09: {
    source: 'src/client/canvas_blob_worker.ts',
    initial: 'dormant',
    states: {
      dormant: { supported: 'available', unsupported: 'browser' },
      available: { admit: 'encoding', full: 'browser' },
      encoding: {
        reply: 'available',
        wrong_id: 'encoding',
        timeout: 'stopped',
        failure: 'stopped',
      },
      stopped: { fallback: 'browser' },
      browser: {},
    },
  },
  // Layered preview assembly
  R10: {
    source: 'src/client/preview_layers.ts',
    initial: 'loading',
    states: {
      loading: {
        layer: 'loading',
        all: 'fonts',
        reader_error: 'failed',
        image_error: 'failed',
        timeout: 'failed',
      },
      fonts: { ready: 'complete', timeout: 'failed' },
      failed: {},
      complete: {},
    },
  },
  // Export serialization
  R11: {
    source: 'src/client/export_lane.ts',
    initial: 'queued',
    states: {
      queued: { predecessor_done: 'acquired' },
      acquired: { start: 'rendering' },
      rendering: { success: 'releasing', failure: 'releasing' },
      releasing: { waiting: 'handoff', last: 'removed' },
      handoff: {},
      removed: {},
    },
  },
  // Latest drawing and waiting readers
  R12: {
    source: 'src/server/board.ts',
    initial: 'inspecting',
    states: {
      inspecting: { empty: 'blank', current: 'ready', stale: 'stale' },
      stale: { stage: 'waiting', absent: 'unavailable' },
      waiting: { current: 'ready', timeout: 'unavailable', destroy: 'closed' },
      blank: {},
      ready: {},
      unavailable: {},
      closed: {},
    },
  },
  // On-demand render rendezvous
  R13: {
    source: 'src/server/board_renders.ts',
    initial: 'initial',
    states: {
      initial: { dispatch: 'waiting', absent: 'unavailable', capacity: 'refused' },
      waiting: { current: 'settled', stale: 'waiting', timeout: 'expired', teardown: 'closed' },
      settled: { duplicate: 'settled' },
      expired: { late: 'expired' },
      unavailable: {},
      refused: {},
      closed: {},
    },
  },
  // Opening a stage for the CLI
  R14: {
    source: 'src/cli/whiteboard_render.ts',
    initial: 'requesting',
    states: {
      requesting: { success: 'done', absent: 'checking' },
      checking: { allowed: 'opening', denied: 'failed' },
      opening: { retry: 'waiting' },
      waiting: { available: 'requesting', limit: 'failed', wait: 'waiting' },
      done: {},
      failed: {},
    },
  },
  // Local page thumbnail work
  R15: {
    source: 'src/client/page_thumbs.ts',
    initial: 'closed',
    states: {
      closed: { open: 'queued' },
      queued: { visible: 'running', close_last: 'closed', dispose: 'disposed' },
      running: { stale: 'queued', current: 'ready', close_last: 'closed', dispose: 'disposed' },
      ready: { dirty: 'queued', close_last: 'closed', dispose: 'disposed' },
      disposed: {},
    },
  },
  // Shared page previews
  R16: {
    source: 'src/client/page_thumbs.ts',
    initial: 'missing',
    states: {
      missing: { begin: 'rendering' },
      rendering: { finish: 'validating', cancel: 'missing' },
      validating: { stale: 'missing', current: 'offering' },
      offering: { saved: 'current', refused: 'suppressed', stale: 'missing' },
      current: { edit: 'missing' },
      suppressed: { retry: 'suppressed', change: 'missing' },
    },
  },
} as const

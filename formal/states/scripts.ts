// Local views, board scripts and living sketches. See README.md for the event and state conventions.
export const scripts = {
  // Local view selection
  S01: {
    source: 'src/client/native_view_choice.tsx',
    initial: 'current',
    states: {
      current: { choose: 'loading', render: 'resting', ink: 'current' },
      loading: { confirmed: 'switching' },
      switching: { clear_hidden: 'current' },
      resting: { release: 'current' },
    },
  },
  // View switch navigation
  S02: {
    source: 'src/client/native_view_choice.tsx',
    initial: 'idle',
    states: {
      idle: { press: 'armed', browse: 'browsing' },
      armed: { mismatch: 'idle', match: 'selected' },
      selected: { announce: 'idle' },
      browsing: { browse: 'browsing', choose: 'selected' },
    },
  },
  // Board script activation
  S03: {
    source: 'src/client/board_scripts.ts',
    initial: 'blocked',
    states: {
      blocked: { allow: 'allowed' },
      allowed: { reconcile: 'starting' },
      starting: { ready: 'running', error: 'failed' },
      running: { change: 'retiring', stop: 'blocked', error: 'failed' },
      retiring: { reconcile: 'starting' },
      failed: { replace: 'allowed' },
    },
  },
  // Sandbox readiness and calls
  S04: {
    source: 'src/client/script_sandbox.ts',
    initial: 'loading',
    states: {
      loading: { event: 'buffering', ready: 'ready', stop: 'closed' },
      buffering: { scene: 'buffering', ready: 'flushing', stop: 'closed' },
      flushing: { deliver: 'ready' },
      ready: { call: 'waiting', stale: 'ready', stop: 'closed' },
      waiting: { matching: 'ready', wrong_frame: 'waiting', stop: 'closed' },
      closed: {},
    },
  },
  // Script scene and edit admission
  S05: {
    source: 'src/client/board_scripts.ts',
    initial: 'ready',
    states: {
      ready: { change: 'queued', edit: 'checking' },
      queued: { change: 'queued', publish: 'ready' },
      checking: { stale: 'refused', readonly: 'refused', over_budget: 'refused', valid: 'applied' },
      applied: { change: 'queued' },
      refused: {},
    },
  },
  // Script visual overlays
  S06: {
    source: 'src/client/board_scripts.ts',
    initial: 'empty',
    states: {
      empty: { request: 'pending' },
      pending: { merge: 'painting', clear: 'empty' },
      painting: { paint: 'visible' },
      visible: { update: 'pending', clear_last: 'empty', one_owner_ends: 'pending' },
    },
  },
  // Script label handoff
  S07: {
    source: 'src/client/board_scripts.ts',
    initial: 'original',
    states: {
      original: { replace: 'entering' },
      entering: { ready: 'established', clear: 'leaving' },
      established: { clear: 'leaving' },
      leaving: { reverse: 'entering', finish: 'original' },
    },
  },
  // Script drag activation
  S08: {
    source: 'src/client/script_drags.ts',
    initial: 'idle',
    states: {
      idle: { down: 'waking' },
      waking: {
        target: 'dragging',
        early_lift: 'released',
        timeout: 'idle',
        second: 'idle',
        cancel: 'idle',
      },
      released: { target: 'ended', timeout: 'idle' },
      dragging: { move: 'dragging', lift: 'ended', second: 'idle', cancel: 'idle' },
      ended: {},
    },
  },
  // Audio ownership for scripts
  S09: {
    source: 'src/client/script_tones.ts',
    initial: 'silent',
    states: {
      silent: { gesture: 'ready' },
      ready: { voice: 'playing', last_owner: 'silent' },
      playing: {
        add: 'playing',
        capacity: 'playing',
        last_end: 'ready',
        hush: 'ready',
        last_owner: 'silent',
      },
    },
  },
  // Each living sketch
  S10: {
    source: 'src/client/sketch_layer.tsx',
    initial: 'idle',
    states: {
      idle: { start: 'running' },
      running: {
        decision: 'review',
        independent: 'running',
        overlap: 'stopped',
        hidden: 'stopped',
        missing: 'stopped',
        changed: 'stopped',
        timeout: 'stopped',
        teardown: 'stopped',
      },
      review: { independent: 'review', overlap: 'review', resolved: 'running', teardown: 'stopped' },
      stopped: {},
    },
  },
  // Sketch input revision
  S11: {
    source: 'src/client/sketch_run.ts',
    initial: 'ready',
    states: {
      ready: { change: 'checking' },
      checking: { unchanged: 'ready', reader: 'refreshing', writer: 'stopped' },
      refreshing: { scene: 'ready' },
      stopped: {},
    },
  },
  // Sketch move approval
  S12: {
    source: 'src/client/sketch_run.ts',
    initial: 'preview',
    states: {
      preview: { propose: 'frozen' },
      frozen: { discard: 'discarded', apply: 'checking' },
      checking: { stale: 'stale', current: 'sending' },
      sending: { approved: 'applied', conflict: 'stale', replaced: 'replaced', lost: 'uncertain' },
      discarded: {},
      stale: {},
      applied: {},
      replaced: {},
      uncertain: {},
    },
  },
  // Sketch handle arbitration
  S13: {
    source: 'src/client/sketch_layer.tsx',
    initial: 'free',
    states: {
      free: { press: 'armed', pen: 'free' },
      armed: { lift: 'tapped', move: 'drag', second: 'pinch', cancel: 'free' },
      drag: { lift: 'free', second: 'pinch', cancel: 'free' },
      pinch: { release: 'free', reset: 'free' },
      tapped: {},
    },
  },
  // CLI script rehearsal
  S14: {
    source: 'src/cli/script_try.ts',
    initial: 'initial',
    states: {
      initial: { launch: 'running' },
      running: {
        timer: 'callback',
        scene: 'callback',
        input: 'callback',
        complete: 'done',
        bounds: 'stopped',
        error: 'failed',
      },
      callback: { edit: 'applying', frame: 'running', error: 'failed' },
      applying: { finish: 'running' },
      done: {},
      stopped: {},
      failed: {},
    },
  },
} as const

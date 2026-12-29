export const navigation = {
  P01: {
    source: 'src/client/app.tsx',
    initial: 'loading',
    states: {
      loading: { listed: 'current' },
      current: { explicit: 'pushed', follow: 'replaced', pop: 'restoring', vanished: 'missing' },
      restoring: { parsed: 'current' },
      pushed: { shown: 'current' },
      replaced: { shown: 'current' },
      missing: { fallback: 'replaced' },
    },
  },
  P02: {
    source: 'src/client/page_generation.ts',
    initial: 'loading',
    states: {
      loading: { capture: 'current' },
      current: { replacement: 'stale' },
      stale: { write: 'stale', sync: 'stale', reload: 'loading' },
    },
  },
  P03: {
    source: 'src/client/session_rail.tsx',
    initial: 'restoring',
    states: {
      restoring: { selection: 'closed' },
      closed: { open: 'visible' },
      visible: { focus: 'focused', close: 'restoring_focus' },
      focused: { move: 'focused', close: 'restoring_focus' },
      restoring_focus: { finish: 'closed' },
    },
  },
  P04: {
    source: 'src/client/session_rail.tsx',
    initial: 'idle',
    states: {
      idle: { open: 'choosing' },
      choosing: { name: 'editing', remove: 'confirm', cancel: 'idle' },
      editing: { commit: 'posting', cancel: 'idle' },
      confirm: { cancel: 'idle', accept: 'removing' },
      posting: { repeat: 'posting', success: 'idle', failed: 'editing' },
      removing: { finish: 'idle', reject: 'confirm' },
    },
  },
  P05: {
    source: 'src/client/board_pages.ts',
    initial: 'opening',
    states: {
      opening: { choose: 'selected' },
      selected: { choose: 'selected', last_page: 'selected', delete: 'neighbor_saved' },
      neighbor_saved: { removed: 'checking' },
      checking: { exists: 'selected', missing: 'opening' },
    },
  },
  P06: {
    source: 'src/client/board_pages_view.tsx',
    initial: 'closed',
    states: {
      closed: { request: 'waiting' },
      waiting: { ready: 'listed', cancel: 'closed' },
      listed: { rename: 'editing', close: 'closed' },
      editing: { blur: 'settled', enter: 'settled', escape: 'listed', unmount: 'closed' },
      settled: { finish: 'listed' },
    },
  },
  P07: {
    source: 'src/client/place_arrive.ts',
    initial: 'idle',
    states: {
      idle: { request: 'pending', elsewhere: 'opening', covered: 'lowering', no_board: 'idle' },
      lowering: { lowered: 'opening' },
      opening: { again: 'opening', opened: 'pending' },
      pending: { covered: 'pending', ready: 'scheduled', leave: 'idle' },
      scheduled: { exists: 'revealed', missing: 'missing', cancel: 'idle' },
      revealed: {},
      missing: {},
    },
  },
  P08: {
    source: 'src/client/view_keep.ts',
    initial: 'opening',
    states: {
      opening: { saved: 'restored', empty: 'waiting' },
      waiting: { content: 'fitted', move: 'dirty' },
      restored: { move: 'dirty' },
      fitted: { move: 'dirty' },
      dirty: { move: 'dirty', debounce: 'restored', leave: 'flushed' },
      flushed: {},
    },
  },
  P09: {
    source: 'src/client/view_glide.ts',
    initial: 'idle',
    states: {
      idle: { start: 'gliding' },
      gliding: { internal: 'gliding', replace: 'gliding', external: 'idle', finish: 'idle' },
    },
  },
  P10: {
    source: 'src/client/top_strip_view.tsx',
    initial: 'closed',
    states: {
      closed: { open: 'visible' },
      visible: { inside: 'visible', navigate: 'closed', outside: 'closed', escape: 'closed' },
    },
  },
  P11: {
    source: 'src/client/plain_text.ts',
    initial: 'editing',
    states: {
      editing: { start: 'composing', enter: 'submitted' },
      composing: { interim: 'composing', end: 'syncing' },
      syncing: { apply: 'editing' },
      submitted: {},
    },
  },
  P12: {
    source: 'src/client/motion.tsx',
    initial: 'absent',
    states: {
      absent: { show: 'shown' },
      shown: { hide: 'exiting' },
      exiting: { finish: 'absent', show: 'shown', cancel: 'absent' },
    },
  },
  P13: {
    source: 'src/client/surface.tsx',
    initial: 'deferred',
    states: {
      deferred: { visible: 'rendering', unmount: 'disposed' },
      rendering: { painted: 'shown', unmount: 'disposed' },
      shown: { removed: 'repairing', unmount: 'disposed' },
      repairing: { repainted: 'shown', unmount: 'disposed' },
      disposed: {},
    },
  },
  P15: {
    source: 'src/client/native_local_history.ts',
    initial: 'empty',
    states: {
      empty: { local: 'local', shared: 'shared' },
      local: { marker: 'shared', undo: 'empty' },
      shared: {
        local: 'local',
        stale: 'shared',
        miss: 'barrier',
        expired: 'barrier',
        non_top: 'barrier',
        undo: 'empty',
      },
      barrier: { edit: 'local' },
    },
  },
  P16: {
    source: 'src/client/native_history_flow.ts',
    initial: 'idle',
    states: {
      idle: { begin: 'inking', history: 'applying' },
      inking: { remote: 'split', end: 'idle' },
      split: { continue: 'rebased', end: 'idle' },
      rebased: { end: 'idle' },
      applying: { change: 'applying', done: 'idle' },
    },
  },
  P17: {
    source: 'src/client/native_history_flow.ts',
    initial: 'idle',
    states: {
      idle: { tap: 'active' },
      active: { tap: 'queued', timeout: 'idle', settled: 'idle', dispose: 'closed' },
      queued: {
        tap: 'queued',
        full: 'queued',
        settled: 'active',
        change: 'active',
        timeout: 'idle',
        dispose: 'closed',
      },
      closed: {},
    },
  },
  P18: {
    source: 'src/client/screen_keyboard.ts',
    initial: 'measuring',
    states: {
      measuring: { record: 'clear' },
      clear: { height_lost: 'keyboard', rotate: 'measuring' },
      keyboard: { sheet: 'adjusting', restored: 'clear', rotate: 'measuring' },
      adjusting: { centered: 'keyboard' },
    },
  },
  P19: {
    source: 'src/client/board_loading.ts',
    initial: 'ready',
    states: {
      ready: { complete: 'moved', partial: 'waiting' },
      waiting: { observed: 'scheduled', leave: 'cancelled' },
      scheduled: { owned: 'moved', leave: 'cancelled', incomplete: 'waiting' },
      moved: {},
      cancelled: {},
    },
  },
  P20: {
    source: 'src/client/board_menu.ts',
    initial: 'absent',
    states: {
      absent: { mount: 'registered' },
      registered: { change: 'replacing', unmount: 'absent' },
      replacing: { add: 'registered' },
    },
  },
  P21: {
    source: 'src/client/notice.tsx',
    initial: 'hidden',
    states: {
      hidden: { show: 'visible' },
      visible: { replace: 'visible', ended: 'lingering', timeout: 'hidden', dispose: 'hidden' },
      lingering: { restart: 'visible', timeout: 'hidden', dispose: 'hidden' },
    },
  },
  P22: {
    source: 'src/client/undo_log.ts',
    initial: 'disabled',
    states: {
      disabled: { enable: 'logging' },
      logging: { sample: 'queued', force: 'repainting', disable: 'disabled' },
      queued: { sample: 'queued', frame: 'logging' },
      repainting: { force: 'repainting', restored: 'logging' },
    },
  },
} as const

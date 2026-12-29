export const home = {
  F01: {
    source: 'src/client/board_sessions.ts',
    initial: 'ready',
    states: {
      ready: { poll: 'reading' },
      reading: { changed: 'ready', local_change: 'superseded', same: 'ready' },
      superseded: { late: 'ready' },
    },
  },
  F02: {
    source: 'src/server/http_latest.ts',
    initial: 'visible',
    states: {
      visible: { missing: 'loading', hide: 'hidden' },
      loading: { changed: 'visible', unchanged: 'visible', hide: 'hidden' },
      hidden: { show: 'visible' },
    },
  },
  F03: {
    source: 'src/client/follow_client.ts',
    initial: 'disabled',
    states: {
      disabled: { enable: 'reading' },
      reading: { loaded: 'watching', return: 'restarting', disable: 'disabled' },
      watching: { newer: 'watching', older: 'watching', return: 'restarting', disable: 'disabled' },
      restarting: { abort: 'reading', disable: 'disabled' },
    },
  },
  F04: {
    source: 'src/client/follow_client.ts',
    initial: 'idle',
    states: {
      idle: { edit: 'queued', clear: 'draining' },
      queued: { merge: 'queued', full: 'queued', start: 'draining' },
      draining: { edit: 'pending', finished: 'idle' },
      pending: { coalesce: 'pending', finished: 'draining' },
    },
  },
  F05: {
    source: 'src/client/follow_client.ts',
    initial: 'empty',
    states: {
      empty: { publish: 'current' },
      current: { foreign: 'checking', local: 'sending', pruned: 'empty' },
      checking: { blocked: 'current', wrong_board: 'current', apply: 'current' },
      sending: { local: 'sending', foreign: 'deferred', ack: 'current', stop: 'empty' },
      deferred: {
        foreign: 'deferred', local: 'deferred', echo: 'current', failed: 'checking',
        newer: 'checking', stop: 'empty',
      },
    },
  },
  F06: {
    source: 'src/client/follow_client.ts',
    initial: 'empty',
    states: {
      empty: { draft: 'stored', read: 'stored' },
      stored: { newer: 'stored', stale: 'stored', echo: 'stored', prune: 'empty' },
    },
  },
  F08: {
    source: 'src/shared/todos.ts',
    initial: 'eligible',
    states: {
      eligible: { existing: 'suppressed', skip: 'muted' },
      muted: { expires: 'eligible', offer: 'offered' },
      offered: { accept: 'board_muted', decline: 'muted' },
      board_muted: { unmute: 'eligible' },
      suppressed: { completed: 'eligible' },
    },
  },
  F09: {
    source: 'src/shared/todos.ts',
    initial: 'room',
    states: {
      room: { add: 'room', fill: 'full', remove_board: 'pruning' },
      full: { reclaim: 'room', refuse: 'full', remove_board: 'pruning' },
      pruning: { accepted: 'kept', suggested: 'removed' },
      kept: {},
      removed: {},
    },
  },
  F10: {
    source: 'src/client/todos_data.ts',
    initial: 'idle',
    states: {
      idle: { subscribe: 'reading' },
      reading: {
        changed: 'waiting',
        same: 'waiting',
        unavailable: 'unavailable',
        offline: 'offline',
        unsubscribe_last: 'idle',
      },
      waiting: { visible: 'reading', poll: 'reading', unsubscribe_last: 'idle' },
      offline: { retry: 'reading' },
      unavailable: { refresh: 'reading' },
    },
  },
  F11: {
    source: 'src/client/todo_view.tsx',
    initial: 'viewing',
    states: {
      viewing: { edit: 'editing', skip: 'saving' },
      editing: { due: 'editing', project: 'editing', submit: 'saving' },
      saving: { busy: 'saving', success: 'viewing', refusal: 'editing', mute_offer: 'confirm' },
      confirm: { settle: 'viewing' },
    },
  },
  F12: {
    source: 'src/shared/features.ts',
    initial: 'defaults',
    states: {
      defaults: { subscribe: 'reading' },
      reading: { active: 'known', fail: 'defaults', unsubscribe_last: 'defaults' },
      known: { visible: 'refreshing', unsubscribe_last: 'defaults' },
      refreshing: { fail: 'known', response: 'known', unsubscribe_last: 'defaults' },
    },
  },
  F13: {
    source: 'src/client/home_work.tsx',
    initial: 'ready',
    states: {
      ready: { down: 'pressed', keyboard: 'opened' },
      pressed: { reorder: 'pressed', click: 'opened', new_press: 'pressed', cancel: 'ready' },
      opened: {},
    },
  },
  F17: {
    source: 'src/client/board_prompt.tsx',
    initial: 'loading',
    states: {
      loading: { loaded: 'saved' },
      saved: { edit: 'dirty' },
      dirty: { idle: 'writing', submit: 'writing' },
      writing: { edit: 'superseded', conflict: 'refused', success: 'saved' },
      superseded: { response: 'dirty' },
      refused: { edit: 'dirty' },
    },
  },
  F18: {
    source: 'src/client/settings_page.tsx',
    initial: 'reading',
    states: {
      reading: { loaded: 'choosing' },
      choosing: { invalid: 'refused', valid: 'saving' },
      saving: { saved: 'reading', failed: 'refused' },
      refused: { change: 'choosing' },
    },
  },
  F19: {
    source: 'src/client/settings_devices.tsx',
    initial: 'loading',
    states: {
      loading: { loaded: 'visible', close: 'closed' },
      visible: { refresh: 'loading', forget: 'confirm', pair: 'issuing', close: 'closed' },
      confirm: { cancel: 'visible', confirm: 'loading' },
      issuing: { done: 'visible' },
      closed: { late: 'closed' },
    },
  },
} as const

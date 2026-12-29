export const chat = {
  C01: {
    source: 'src/client/chat_delivery.ts',
    initial: 'empty',
    states: {
      empty: { read: 'shared' },
      shared: { join: 'shared', cancel_one: 'shared', cancel_last: 'aborted', complete: 'retired' },
      aborted: { finish: 'retired' },
      retired: { read: 'shared' },
    },
  },
  C02: {
    source: 'src/client/chat_state.ts',
    initial: 'empty',
    states: {
      empty: { fetch: 'reading' },
      reading: { response: 'waiting', refresh: 'restarting', denied: 'ended', close: 'ended' },
      waiting: { changed: 'reading', unlink: 'empty', refresh: 'restarting', close: 'ended' },
      restarting: { abort: 'reading', close: 'ended' },
      ended: {},
    },
  },
  C03: {
    source: 'src/client/chat_state.ts',
    initial: 'unset',
    states: {
      unset: { restore: 'selected', choose: 'selected' },
      selected: { join: 'waiting', choose: 'selected' },
      waiting: { same_roster: 'waiting', added: 'selected', timeout: 'selected' },
    },
  },
  C04: {
    source: 'src/client/chat_agents.tsx',
    initial: 'closed',
    states: {
      closed: { open: 'loading' },
      loading: { models: 'choosing', unmount: 'closed' },
      choosing: { start: 'joining', close: 'closed' },
      joining: { listed: 'closed', refused: 'choosing' },
    },
  },
  C05: {
    source: 'src/client/composer_slots.ts',
    initial: 'absent',
    states: {
      absent: { open: 'watching', corrupt: 'unreadable' },
      watching: { edit: 'watching', lock: 'sending', unwatch: 'absent' },
      sending: { unwatch: 'retained', unlock: 'watching' },
      retained: { unlock: 'absent', watch: 'sending' },
      unreadable: { edit: 'unreadable', unwatch: 'absent' },
    },
  },
  C06: {
    source: 'src/client/chat_delivery.ts',
    initial: 'dirty',
    states: {
      dirty: { write: 'saved', empty: 'removed', pressure: 'reclaiming' },
      reclaiming: { retry: 'saving' },
      saving: { success: 'saved', failed: 'volatile' },
      volatile: { retry: 'dirty' },
      saved: {},
      removed: {},
    },
  },
  C07: {
    source: 'src/client/composer_slots.ts',
    initial: 'original',
    states: {
      original: { copy: 'both', failed: 'original' },
      both: { cleanup: 'moved', fail: 'rollback', crash: 'duplicate' },
      rollback: { undone: 'original', error: 'duplicate' },
      moved: {},
      duplicate: {},
    },
  },
  C08: {
    source: 'src/client/chat_state.ts',
    initial: 'initial',
    states: {
      initial: { empty_remote: 'eligible', restore: 'eligible' },
      eligible: { address: 'moved', remote: 'eligible', submit: 'protected' },
      protected: { remote: 'protected', settle: 'eligible' },
      moved: { focus: 'eligible' },
    },
  },
  C09: {
    source: 'src/client/chat_state.ts',
    initial: 'editing',
    states: {
      editing: { validate: 'persisting', blocked: 'editing' },
      persisting: { saved: 'locked', failed: 'editing' },
      locked: { send: 'posting' },
      posting: { success: 'editing', refused: 'editing', uncertain: 'pending' },
      pending: { retry: 'locked', discard: 'editing' },
    },
  },
  C10: {
    source: 'src/client/chat_delivery.ts',
    initial: 'ready',
    states: {
      ready: { dispatch: 'sending' },
      sending: { receipt: 'accepted', refusal: 'restored', ambiguous: 'uncertain' },
      uncertain: {
        retry: 'sending',
        matched_poll: 'accepted',
        discard: 'discarded',
        edit: 'uncertain',
      },
      accepted: {},
      restored: {},
      discarded: {},
    },
  },
  C11: {
    source: 'src/client/chat_state.ts',
    initial: 'draft',
    states: {
      draft: { separate_send: 'sending' },
      sending: { lost: 'uncertain', success: 'sent', refused: 'refused' },
      uncertain: { retry: 'sending', matched: 'sent', discard: 'draft' },
      sent: {},
      refused: {},
    },
  },
  C12: {
    source: 'src/client/chat_thread.ts',
    initial: 'placeholder',
    states: {
      placeholder: { confirmed: 'row' },
      row: { working: 'tray', visible: 'thread' },
      tray: { answer: 'thread' },
      thread: { return: 'thread' },
    },
  },
  C13: {
    source: 'src/client/chat_state.ts',
    initial: 'unread',
    states: {
      unread: { view: 'dirty', remote: 'merged' },
      dirty: { publish: 'synced', newer: 'dirty' },
      merged: { advance: 'dirty', same: 'synced' },
      synced: { answer: 'unread' },
    },
  },
  C14: {
    source: 'src/client/chat_pane.tsx',
    initial: 'following',
    states: {
      following: {
        scroll_up: 'detached', append: 'following', resize: 'resizing', swap: 'resizing',
      },
      resizing: { settle: 'following' },
      detached: { append: 'fresh', bottom: 'following', swap: 'detached' },
      fresh: { bottom: 'following', swap: 'fresh' },
    },
  },
  C15: {
    source: 'src/client/chat_attachment.tsx',
    initial: 'closed',
    states: {
      closed: { open: 'choosing' },
      choosing: { pick: 'preparing', crop: 'cropping', close: 'closed' },
      cropping: { confirm: 'preparing', cancel: 'choosing' },
      preparing: { result: 'attached', fail: 'failed', replace: 'choosing', close: 'closed' },
      failed: { retry: 'choosing' },
      attached: {},
    },
  },
  C16: {
    source: 'src/client/chat_film.ts',
    initial: 'idle',
    states: {
      idle: { upload: 'uploading' },
      uploading: {
        progress: 'uploading',
        migrate: 'uploading',
        error: 'failed',
        finish: 'attached',
        remove: 'removed',
      },
      failed: { retry: 'uploading', remove: 'removed' },
      removed: { late: 'removed' },
      attached: {},
    },
  },
  C17: {
    source: 'src/client/ask_sheet.tsx',
    initial: 'closed',
    states: {
      closed: { open: 'waiting' },
      waiting: { answer: 'visible', missing: 'closed' },
      visible: { seen: 'read', reply: 'retargeting', close: 'closed' },
      read: { reply: 'retargeting', close: 'closed' },
      retargeting: { found: 'waiting', close: 'closed' },
    },
  },
  C18: {
    source: 'src/client/home_asks.ts',
    initial: 'server',
    states: {
      server: { toggle: 'optimistic' },
      optimistic: { success: 'confirmed', failure: 'server', question: 'attention' },
      confirmed: { refresh: 'server', question: 'attention' },
      attention: { answer: 'server' },
    },
  },
  C19: {
    source: 'src/client/agent_marks.ts',
    initial: 'visible',
    states: {
      visible: { open: 'viewing', resolve: 'hidden' },
      viewing: { dismiss: 'visible', resolve: 'hidden', removed: 'hidden' },
      hidden: { new_answer: 'visible' },
    },
  },
  C20: {
    source: 'src/client/chat_work.tsx',
    initial: 'active',
    states: {
      active: { silence: 'quiet', text: 'active', stop: 'stopping' },
      quiet: { text: 'active', stop: 'stopping' },
      stopping: { stop: 'stopping', unmount: 'gone' },
      gone: {},
    },
  },
  C21: {
    source: 'src/client/chat_message.tsx',
    initial: 'ready',
    states: {
      ready: { copy: 'pending' },
      pending: { success: 'tick', failed: 'selected' },
      tick: { elapsed: 'ready', unmount: 'closed' },
      selected: { dismiss: 'ready' },
      closed: {},
    },
  },
} as const

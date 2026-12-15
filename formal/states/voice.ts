// Microphone, voice messages and talking while drawing. See README.md for the event and state conventions.
export const voice = {
  // Microphone permission and opening
  V01: {
    source: 'src/client/voice_record.ts',
    initial: 'checking',
    states: {
      checking: { eligible: 'opening', blocked: 'denied' },
      opening: { stream: 'owned', reject: 'denied', timeout: 'expired' },
      expired: { late: 'released' },
      owned: { last_stop: 'released' },
      denied: {},
      released: {},
    },
  },
  // Warm microphone ownership
  V02: {
    source: 'src/client/voice_record.ts',
    initial: 'cold',
    states: {
      cold: { prime: 'opening' },
      opening: { ready: 'warm', cancelled: 'releasing' },
      warm: { transfer: 'recording', stale: 'opening', hide: 'releasing', expiry: 'releasing' },
      recording: { finish: 'releasing' },
      releasing: { complete: 'cold' },
    },
  },
  // Silence diagnosis
  V03: {
    source: 'src/client/voice_heard.ts',
    initial: 'watching',
    states: {
      watching: { silent: 'counting' },
      counting: { sound: 'watching', visible: 'probing', end: 'closed' },
      probing: { audio: 'samples', empty: 'watching', end: 'closed' },
      samples: { stop: 'closed' },
      closed: { late: 'closed' },
    },
  },
  // Voice button and asynchronous start
  V04: {
    source: 'src/client/chat_voice.tsx',
    initial: 'idle',
    states: {
      idle: { press: 'starting' },
      starting: { mic: 'recording', discard: 'discarded', error: 'idle' },
      recording: { pause: 'paused', finish: 'finishing', discard: 'discarded' },
      paused: { resume: 'recording', finish: 'finishing', discard: 'discarded' },
      discarded: { late_mic: 'idle', restart: 'starting' },
      finishing: { ready: 'idle' },
    },
  },
  // Recorder stop and draft creation
  V05: {
    source: 'src/client/voice_record.ts',
    initial: 'idle',
    states: {
      idle: { start: 'capturing' },
      capturing: { data: 'capturing', limit: 'closing', stop: 'closing', cancel: 'released' },
      closing: { final: 'validating', cancel: 'released' },
      validating: { valid: 'draft', invalid: 'released' },
      released: {},
      draft: {},
    },
  },
  // Early voice prefetch
  V06: {
    source: 'src/client/voice_record.ts',
    initial: 'empty',
    states: {
      empty: { piece: 'posting' },
      posting: { success: 'stored', failure: 'broken' },
      stored: { next: 'posting', stale: 'stored', expire: 'empty', forget: 'empty' },
      broken: {},
    },
  },
  // Talk capture and input ownership
  V07: {
    source: 'src/client/talk_take.ts',
    initial: 'eligible',
    states: {
      eligible: { press: 'gathering', full: 'eligible' },
      gathering: { ready: 'live', cancel: 'idle', hidden: 'idle', page_change: 'idle' },
      live: { pause: 'paused', stop: 'idle', hidden: 'idle', page_change: 'idle' },
      paused: { resume: 'live', stop: 'idle' },
      idle: {},
    },
  },
  // Linking speech to marks
  V08: {
    source: 'src/client/talk_take.ts',
    initial: 'clear',
    states: {
      clear: { edit: 'marked', tap: 'target', stroke: 'path' },
      marked: { phrase: 'clear' },
      target: { phrase: 'target', blank: 'clear' },
      path: { append: 'path', blank: 'clear', phrase: 'clear', last_empty: 'destination' },
      destination: {},
    },
  },
  // Phrase recorder handoff
  V09: {
    source: 'src/client/talk_take.ts',
    initial: 'recording',
    states: {
      recording: { rotate: 'closing' },
      closing: { slice: 'holding', unused: 'discarded', stopped: 'waiting' },
      holding: { known: 'waiting', unused: 'discarded' },
      waiting: { older_done: 'flushing' },
      flushing: { finish: 'sent' },
      discarded: {},
      sent: {},
    },
  },
  // Take upload and final stop
  V10: {
    source: 'src/client/talk_take.ts',
    initial: 'recording',
    states: {
      recording: { piece: 'writing', stop: 'closing' },
      writing: {
        queued: 'writing',
        sent: 'recording',
        stop: 'closing',
        overflow: 'failed',
        refused: 'failed',
      },
      closing: { tail_ready: 'finishing', tail_failed: 'failed' },
      finishing: { saved: 'stopped', fail: 'failed' },
      failed: {},
      stopped: {},
    },
  },
  // Host take and phrase durability
  V11: {
    source: 'src/server/board_takes.ts',
    initial: 'open',
    states: {
      open: { piece: 'open', replay: 'open', gap: 'refused', stop: 'closed' },
      closed: {
        no_audio: 'silent',
        absent_listener: 'unheard',
        backlog: 'unheard',
        ready: 'waiting',
      },
      waiting: { transcript: 'heard' },
      refused: {},
      silent: {},
      unheard: {},
      heard: {},
    },
  },
  // Provisional versus final transcript
  V12: {
    source: 'src/server/board_takes.ts',
    initial: 'empty',
    states: {
      empty: { audio: 'offered' },
      offered: { partial: 'provisional', whole: 'waiting' },
      provisional: { newer: 'offered', whole: 'waiting' },
      waiting: { incomplete: 'waiting', matching: 'final' },
      final: {},
    },
  },
  // Held take and chat attachment
  V13: {
    source: 'src/client/talk_take.ts',
    initial: 'live',
    states: {
      live: { stop: 'held' },
      held: { watch: 'held', send: 'checking', discard: 'released' },
      checking: { missing: 'held', exists: 'sending' },
      sending: { accepted: 'released', refused: 'held' },
      released: {},
    },
  },
  // Transcript copied into an event
  V14: {
    source: 'src/server/board.ts',
    initial: 'submitted',
    states: {
      submitted: { complete: 'resolved', missing: 'unheard' },
      unheard: { pending: 'unheard', settled: 'resolving' },
      resolving: { save: 'resolved' },
      resolved: {},
    },
  },
  // Observer of an active take
  V15: {
    source: 'src/server/board_takes.ts',
    initial: 'idle',
    states: {
      idle: { watch: 'polling' },
      polling: { found: 'showing', absent: 'empty', stop: 'closed' },
      showing: { update: 'showing', stale: 'empty', stopped: 'closed' },
      empty: { next: 'polling', stop: 'closed' },
      closed: {},
    },
  },
  // Listener transcriber child
  V16: {
    source: 'src/cli/listen_ear.ts',
    initial: 'cold',
    states: {
      cold: { request: 'starting' },
      starting: { launched: 'idle', error: 'failed' },
      idle: { begin: 'busy', quiet: 'cold' },
      busy: { enqueue: 'busy', success: 'idle', failure: 'idle', timeout: 'killed' },
      killed: { retry: 'starting' },
      failed: {},
    },
  },
  // Shared speech daemon
  V17: {
    source: 'tools/hear.py',
    initial: 'absent',
    states: {
      absent: { connect: 'ready', missing: 'starting' },
      starting: { retry: 'connecting' },
      connecting: { live: 'ready', failed: 'absent' },
      ready: { demand: 'serving', idle: 'stopped', changed: 'stopped' },
      serving: { complete: 'ready', loss: 'connecting' },
      stopped: {},
    },
  },
  // Incremental transcription
  V18: {
    source: 'tools/hear.py',
    initial: 'waiting',
    states: {
      waiting: { enough: 'recognizing', replay: 'completed' },
      recognizing: { pause: 'committed', whole: 'finalizing' },
      committed: { chunk: 'recognizing', whole: 'finalizing' },
      finalizing: { done: 'completed' },
      completed: { retry: 'completed' },
    },
  },
  // Stability of interim words
  V19: {
    source: 'src/client/talk_board.tsx',
    initial: 'empty',
    states: {
      empty: { partial: 'interim' },
      interim: { compare: 'stable', reset: 'empty' },
      stable: { partial: 'stable', phrase: 'empty' },
    },
  },
  // Microphone incident reporting
  V20: {
    source: 'src/client/voice_record.ts',
    initial: 'observing',
    states: {
      observing: { switch: 'observing', silence: 'probing' },
      probing: { bounded: 'reporting', oversized: 'observing' },
      reporting: { more: 'observing', cap: 'disabled' },
      disabled: {},
    },
  },
  // Speech cleanup model installation
  V21: {
    source: 'tools/voice_cleanup.py',
    initial: 'missing',
    states: {
      missing: { installed: 'ready', lock: 'checking' },
      checking: { installed: 'ready', absent: 'downloading' },
      downloading: { finish: 'verifying', fail: 'cleaning' },
      verifying: { valid: 'staging', invalid: 'cleaning' },
      staging: { replace: 'ready', fail: 'cleaning' },
      cleaning: { release: 'unavailable' },
      ready: {},
      unavailable: {},
    },
  },
  // Board vocabulary cache
  V22: {
    source: 'tools/voice_cleanup.py',
    initial: 'lookup',
    states: {
      lookup: { fresh: 'cached', missing: 'building', expired: 'building' },
      building: { capacity: 'clearing', free: 'cached' },
      clearing: { store: 'cached' },
      cached: { read: 'lookup' },
    },
  },
} as const

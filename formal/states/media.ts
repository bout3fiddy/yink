// Pictures, video and file delivery. See README.md for the event and state conventions.
export const media = {
  // Picture preparation and placement
  M01: {
    source: 'src/client/picture_attach.ts',
    initial: 'chosen',
    states: {
      chosen: { read: 'resizing', error: 'failed' },
      resizing: { encoded: 'validating', error: 'failed' },
      validating: { invalid: 'failed', attach: 'draft', upload: 'sending' },
      sending: { receipt: 'placed', mismatch: 'failed' },
      failed: {},
      draft: {},
      placed: {},
    },
  },
  // Crop interaction
  M02: {
    source: 'src/client/crop_dialog.tsx',
    initial: 'open',
    states: {
      open: { down: 'captured', key: 'open', accept: 'confirmed', close: 'cancelled' },
      captured: { move: 'pending', lift: 'open', cancel: 'open' },
      pending: { frame: 'captured', release: 'open', cancel: 'open' },
      confirmed: {},
      cancelled: {},
    },
  },
  // Selection and crop render exclusion
  M03: {
    source: 'src/client/crop_capture.ts',
    initial: 'available',
    states: {
      available: { selection: 'busy', crop: 'busy' },
      busy: {
        concurrent: 'busy',
        error: 'available',
        oversized: 'available',
        success: 'available',
      },
    },
  },
  // Picture storage and reachability
  M04: {
    source: 'src/server/board_pictures.ts',
    initial: 'opening',
    states: {
      opening: { valid: 'ready', invalid: 'sweeping' },
      ready: { reuse: 'ready', write: 'ready', full: 'ready', prune: 'sweeping' },
      sweeping: { done: 'ready' },
    },
  },
  // Server picture copy worker
  M05: {
    source: 'src/server/picture_copies.ts',
    initial: 'absent',
    states: {
      absent: { hit: 'cached', miss: 'converting', full: 'refused' },
      converting: { join: 'converting', reply: 'cached', stale: 'converting', fail: 'absent' },
      cached: { pressure: 'absent', reuse: 'cached' },
      refused: {},
    },
  },
  // Browser media admission
  M06: {
    source: 'src/client/picture_reads.ts',
    initial: 'idle',
    states: {
      idle: { submit: 'queued' },
      queued: { join: 'queued', admit: 'active', discard: 'idle', stop: 'closed' },
      active: { complete: 'deferred', fail: 'idle', stop: 'closed' },
      deferred: { release: 'idle', stop: 'closed' },
      closed: {},
    },
  },
  // Still frame extraction
  M07: {
    source: 'src/client/video_still.ts',
    initial: 'queued',
    states: {
      queued: { cancel: 'discarded', admit: 'loading' },
      loading: { frame: 'releasing', error: 'releasing', abort: 'releasing' },
      releasing: { detach: 'settled' },
      discarded: {},
      settled: {},
    },
  },
  // Outgoing media cache
  M08: {
    source: 'src/client/media_kept.ts',
    initial: 'local',
    states: {
      local: { persist: 'stored', limit: 'local', refusal: 'removed' },
      stored: { evict: 'removed', load: 'visible' },
      visible: { replace: 'released', unmount: 'released' },
      released: { load: 'visible' },
      removed: {},
    },
  },
  // Video and PDF upload reservation
  M09: {
    source: 'src/server/board_videos.ts',
    initial: 'ready',
    states: {
      ready: { reserve: 'reserved', saturated: 'refused' },
      reserved: { tight: 'sweeping', capacity: 'admitted' },
      sweeping: { enough: 'admitted', full: 'refused' },
      admitted: { finish: 'released', error: 'released' },
      refused: {},
      released: {},
    },
  },
  // Partial file commit
  M10: {
    source: 'src/server/http_video.ts',
    initial: 'writing',
    states: {
      writing: { chunk: 'writing', end: 'checking', abort: 'discarded' },
      checking: { valid: 'authorizing', malformed: 'discarded' },
      authorizing: { current: 'renaming', reassigned: 'discarded' },
      renaming: { committed: 'kept', failed: 'discarded' },
      discarded: {},
      kept: {},
    },
  },
  // Canvas media publication
  M11: {
    source: 'src/server/board.ts',
    initial: 'uploaded',
    states: {
      uploaded: { inspect: 'checking' },
      checking: { invalid: 'rejected', valid: 'revalidating' },
      revalidating: { left: 'rejected', current: 'receipt' },
      receipt: { mismatch: 'rejected', verified: 'usable' },
      rejected: {},
      usable: {},
    },
  },
  // Shared media retention
  M12: {
    source: 'src/server/board_videos.ts',
    initial: 'unreferenced',
    states: {
      unreferenced: { used: 'retained', grace_elapsed: 'eligible' },
      retained: { still_used: 'retained', released: 'unreferenced' },
      eligible: { used: 'retained', sweep: 'removed' },
      removed: {},
    },
  },
  // Canvas video source recovery
  M13: {
    source: 'src/client/canvas_video.tsx',
    initial: 'inline',
    states: {
      inline: { loaded: 'ready', error: 'recovering', timeout: 'recovering' },
      recovering: { cached: 'ready', fetched: 'ready', replaced: 'discarded', failed: 'failed' },
      ready: { evict: 'revoked', change: 'inline' },
      discarded: {},
      failed: {},
      revoked: {},
    },
  },
  // Canvas video viewer
  M14: {
    source: 'src/client/canvas_video.tsx',
    initial: 'inline',
    states: {
      inline: { tap: 'opening' },
      opening: { metadata: 'playing', dismiss: 'closing' },
      playing: { ended: 'ended', close: 'closing' },
      ended: { close: 'reset' },
      reset: { pause: 'inline' },
      closing: { pause: 'inline', unmount: 'detached' },
      detached: {},
    },
  },
  // Chat media viewer
  M15: {
    source: 'src/client/chat_media.tsx',
    initial: 'closed',
    states: {
      closed: { choose: 'opening' },
      opening: { position: 'visible', play: 'playing', missing: 'closed' },
      visible: { select: 'opening', dismiss: 'closed', lost: 'closed' },
      playing: { dismiss: 'closed', lost: 'closed' },
    },
  },
  // File preparation and storage
  M16: {
    source: 'src/client/download.ts',
    initial: 'chosen',
    states: {
      chosen: { memory: 'streaming', disk: 'streaming' },
      streaming: {
        chunk: 'streaming',
        complete: 'prepared',
        overflow: 'cleanup',
        error: 'cleanup',
      },
      prepared: { deliver: 'delivered', cancel: 'cleanup' },
      delivered: { dispose: 'cleanup' },
      cleanup: { finish: 'disposed' },
      disposed: {},
    },
  },
  // Shared file-card download
  M17: {
    source: 'src/client/file_downloads.ts',
    initial: 'idle',
    states: {
      idle: { start: 'loading' },
      loading: {
        duplicate: 'loading',
        progress: 'loading',
        save: 'ready',
        deliver: 'done',
        abort: 'idle',
        fail: 'failed',
      },
      ready: { gesture: 'done', stop: 'idle' },
      done: { timeout: 'idle' },
      failed: { retry: 'loading' },
    },
  },
  // Canvas download sheet
  M18: {
    source: 'src/client/download_sheet.tsx',
    initial: 'closed',
    states: {
      closed: { hold: 'checking', keyboard: 'preparing', menu: 'preparing' },
      checking: { same: 'preparing', changed: 'closed' },
      preparing: { cancel: 'closed', prepared: 'ready', deliver: 'cleanup' },
      ready: { save: 'cleanup', close: 'closed' },
      cleanup: { release: 'closed' },
    },
  },
  // Server admission of attachment submissions
  M19: {
    source: 'src/server/http_whiteboard.ts',
    initial: 'free',
    states: {
      free: { claim: 'reading' },
      reading: { concurrent: 'reading', body: 'checking', error: 'free' },
      checking: { invalid: 'free', authorized: 'processing' },
      processing: { final: 'retiring', finish: 'free', failed: 'free' },
      retiring: { release: 'free' },
    },
  },
  // CLI video download integrity
  M20: {
    source: 'src/cli/whiteboard_video.ts',
    initial: 'response',
    states: {
      response: { valid: 'opening', invalid: 'failed' },
      opening: { new_file: 'streaming', error: 'failed' },
      streaming: { overflow: 'cleanup', end: 'checking', failed: 'cleanup' },
      checking: { match: 'kept', mismatch: 'cleanup' },
      cleanup: { unlink: 'failed' },
      failed: {},
      kept: {},
    },
  },
} as const

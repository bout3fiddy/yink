// Installation and updates. See README.md for the event and state conventions.
export const install = {
  // Installer job supervision
  U01: {
    source: 'site/install',
    initial: 'preparing',
    states: {
      preparing: { launch: 'running' },
      running: { progress: 'running', required_failed: 'failed', required_done: 'installed' },
      installed: { optional_pending: 'waiting', optional_failed: 'warning' },
      waiting: { success: 'complete', failure: 'warning' },
      failed: {},
      warning: {},
      complete: {},
    },
  },
  // Native or container installation
  U02: {
    source: 'site/install',
    initial: 'discover',
    states: {
      discover: { native: 'preparing', container: 'pulling' },
      preparing: { runtime: 'downloading', error: 'failed' },
      downloading: { verified: 'replacing', error: 'failed' },
      pulling: { ready: 'replacing', failed: 'failed' },
      replacing: { retire_old: 'starting', fresh: 'starting' },
      starting: { verified: 'installed', failed: 'failed' },
      failed: {},
      installed: {},
    },
  },
  // First-run configuration
  U03: {
    source: 'src/cli/install.ts',
    initial: 'loading',
    states: {
      loading: { existing: 'initializing', new: 'choices' },
      choices: { accepted: 'initializing' },
      initializing: { configured: 'identifying' },
      identifying: { saved: 'waiting' },
      waiting: { connected: 'reachable', unavailable: 'waiting' },
      reachable: {},
    },
  },
  // Release lookup
  U04: {
    source: 'src/server/http_update.ts',
    initial: 'unknown',
    states: {
      unknown: { read: 'looking' },
      looking: { join: 'looking', success: 'cached', failure: 'unknown' },
      cached: { refresh: 'refreshing', aged: 'refreshing' },
      refreshing: { read_stale: 'refreshing', success: 'cached', failure: 'cached' },
    },
  },
  // Update execution and recovery
  U05: {
    source: 'src/cli/update.ts',
    initial: 'idle',
    states: {
      idle: { launch: 'updating' },
      updating: { progress: 'updating', installed: 'checking', stalled: 'failed' },
      checking: { current: 'reload', mismatch: 'failed' },
      failed: { expired: 'idle', retry: 'updating' },
      reload: { loaded: 'idle' },
    },
  },
} as const

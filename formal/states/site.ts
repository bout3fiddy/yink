export const site = {
  W01: {
    source: 'src/client/demo_page.tsx',
    initial: 'loading',
    states: {
      loading: { fetched: 'mounted', failed: 'error', teardown: 'closed' },
      mounted: { notify: 'auto' },
      auto: { resize: 'auto', manual: 'detached', teardown: 'closed' },
      detached: { resize: 'detached', teardown: 'closed' },
      closed: { late: 'closed' },
      error: {},
    },
  },
  W02: {
    source: 'site/site.js',
    initial: 'silent',
    states: {
      silent: { gesture: 'playing' },
      playing: { mute: 'muted', press: 'animating' },
      animating: { repeat: 'animating', ended: 'playing', mute: 'muted' },
      muted: { unmute: 'playing' },
    },
  },
  W03: {
    source: 'site/site.js',
    initial: 'paused',
    states: {
      paused: { enter: 'loop' },
      loop: { leave: 'paused', explicit: 'film' },
      film: { ended: 'paused' },
    },
  },
  W04: {
    source: 'site/site.js',
    initial: 'idle',
    states: {
      idle: { copy: 'copying' },
      copying: { success: 'shown', failed: 'selected' },
      shown: { repeat: 'copying', reset: 'idle' },
      selected: { dismiss: 'idle' },
    },
  },
  W05: {
    source: 'site/docs/docs.js',
    initial: 'closed',
    states: {
      closed: { toggle: 'open', hide: 'saved' },
      open: { choose: 'closed', dismiss: 'closed', resize: 'closed', hide: 'saved' },
      saved: { restore: 'closed' },
    },
  },
  W06: {
    source: 'site/docs/docs.js',
    initial: 'hidden',
    states: {
      hidden: { enter: 'playing', reveal: 'visible_diagram' },
      playing: { leave: 'hidden', pause: 'paused' },
      paused: { leave: 'offscreen', play: 'playing' },
      offscreen: { enter: 'paused' },
      visible_diagram: { unobserve: 'revealed' },
      revealed: {},
    },
  },
  W07: {
    source: 'site/docs/docs.js',
    initial: 'cold',
    states: {
      cold: { intent: 'preloading', open: 'waiting' },
      preloading: { ready: 'cached', open: 'waiting' },
      waiting: { ready: 'shown', close: 'preloading' },
      cached: { open: 'shown' },
      shown: { key: 'shown', follow: 'navigated', close: 'cached' },
      navigated: {},
    },
  },
} as const

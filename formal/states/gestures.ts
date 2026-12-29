export const gestures = {
  G02: {
    source: 'src/client/contacts.ts',
    initial: 'idle',
    states: {
      idle: { eligible_end: 'armed' },
      armed: { same_target: 'clicked', second_touch: 'idle', moved: 'idle' },
      clicked: { release: 'idle' },
    },
  },
  G03: {
    source: 'src/client/finger.ts',
    initial: 'touch',
    states: {
      touch: { pen: 'pen_mode', first_tool: 'hint_shown' },
      hint_shown: { pen: 'pen_mode', touch: 'hint_shown' },
      pen_mode: { reload: 'pen_mode', finger: 'pan' },
      pan: { lift: 'pen_mode' },
    },
  },
  G04: {
    source: 'src/client/finger_board.ts',
    initial: 'free',
    states: {
      free: { down: 'press', recent_pen: 'free' },
      press: { move: 'pan', hold: 'select', second: 'pinch', tap: 'free', cancel: 'free' },
      pan: { second: 'pinch', lift: 'free', reset: 'free' },
      select: { lift: 'free', cancel: 'free' },
      pinch: { first_lift: 'draining', blur: 'free', primary: 'press' },
      draining: { last_lift: 'free', primary: 'press', reset: 'free' },
    },
  },
  G05: {
    source: 'src/client/pencil_contact.ts',
    initial: 'idle',
    states: {
      idle: { pen_down: 'drawing' },
      drawing: { fresh_down: 'drawing', chat: 'idle', lift: 'idle', cancel: 'idle' },
    },
  },
  G06: {
    source: 'src/client/pencil_selection.ts',
    initial: 'idle',
    states: {
      idle: { blank_down: 'pending' },
      pending: { short_up: 'cleared', move: 'drawing', hold: 'drawing', cancel: 'idle' },
      drawing: { lift: 'idle', interrupt: 'idle' },
      cleared: { next: 'idle' },
    },
  },
  G07: {
    source: 'src/client/eraser_ink_first.ts',
    initial: 'idle',
    states: {
      idle: { start: 'rubbing' },
      rubbing: { shape: 'deferred', ink: 'ink', lift: 'lifting' },
      deferred: { ink: 'ink', lift: 'restoring' },
      ink: { shape: 'ink', lift: 'lifting' },
      restoring: { complete: 'lifting' },
      lifting: { reenter: 'lifting', finish: 'idle' },
    },
  },
  G08: {
    source: 'src/client/press_hold.ts',
    initial: 'idle',
    states: {
      idle: { down: 'press' },
      press: { wait: 'preview', move: 'idle', up: 'idle' },
      preview: { hold: 'consumed', release: 'idle', cancel: 'idle' },
      consumed: { pointer_click: 'idle', keyboard: 'activated' },
      activated: {},
    },
  },
  G09: {
    source: 'src/client/tool_strip.tsx',
    initial: 'pointer',
    states: {
      pointer: { tool: 'selected', pen_hold: 'speaking', lasso: 'lasso_take' },
      selected: { repeat: 'pointer', pen_hold: 'speaking', lasso: 'lasso_take' },
      speaking: { stop: 'selected' },
      lasso_take: { leave: 'pointer' },
    },
  },
  G11: {
    source: 'src/client/lasso.ts',
    initial: 'idle',
    states: {
      idle: { start: 'preview' },
      preview: {
        release: 'selected',
        voice_stroke: 'targeted',
        empty_wide: 'trail',
        cancel: 'idle',
      },
      targeted: { append: 'targeted', blank: 'idle', finish: 'trail' },
      trail: { expire: 'idle' },
      selected: { start: 'preview' },
    },
  },
  G12: {
    source: 'src/client/block_scroll.ts',
    initial: 'idle',
    states: {
      idle: { scrollable: 'drag', wheel: 'wheel', focus: 'focused' },
      drag: { move: 'drag', flick: 'gliding', up: 'idle', cancel: 'idle' },
      gliding: { edge: 'idle', touch: 'drag', cancel: 'idle' },
      wheel: { recent: 'wheel', timeout: 'idle' },
      focused: { key: 'focused', blur: 'idle' },
    },
  },
  G13: {
    source: 'src/client/chat_sheet.tsx',
    initial: 'half',
    states: {
      half: { down: 'testing', grip: 'drag', dismiss: 'closed' },
      testing: { vertical: 'drag', scroll: 'half', cancel: 'half' },
      drag: { expand: 'full', collapse: 'half', dismiss: 'closed', cancel: 'half' },
      full: { grip: 'drag', dismiss: 'closed' },
      closed: {},
    },
  },
  G14: {
    source: 'src/client/chat_resize.tsx',
    initial: 'restored',
    states: {
      restored: { drag: 'preview', keyboard: 'saved', resize: 'clamped' },
      preview: { move: 'preview', commit: 'saved', cancel: 'restored' },
      saved: { drag: 'preview', resize: 'clamped' },
      clamped: { expand: 'restored', drag: 'preview' },
    },
  },
  G15: {
    source: 'src/client/pull.ts',
    initial: 'idle',
    states: {
      idle: { down: 'testing' },
      testing: { rejected: 'idle', allowed: 'pull', cancel: 'idle' },
      pull: { short: 'returning', horizontal: 'consumed', dismiss: 'closed', cancel: 'idle' },
      returning: { settle: 'idle' },
      consumed: { click: 'closed' },
      closed: {},
    },
  },
  G16: {
    source: 'src/client/rail_drag.ts',
    initial: 'idle',
    states: {
      idle: { down: 'waiting' },
      waiting: { hold: 'captured', release: 'idle' },
      captured: { move: 'preview', still: 'menu', cancel: 'idle' },
      preview: { hover: 'unfolding', scroll: 'preview', drop: 'guarded', cancel: 'idle' },
      unfolding: { ready: 'preview', cancel: 'idle' },
      guarded: { click: 'idle' },
      menu: { close: 'idle' },
    },
  },
  G17: {
    source: 'src/client/thinking_dial.tsx',
    initial: 'steady',
    states: {
      steady: { press: 'sliding', keyboard: 'pending' },
      sliding: { move: 'sliding', release: 'pending', cancel: 'steady' },
      pending: { refusal: 'steady', report: 'steady' },
    },
  },
  G18: {
    source: 'src/client/focus_press.ts',
    initial: 'keyboard',
    states: {
      keyboard: { pointer: 'pointer' },
      pointer: { tab: 'keyboard', arrow: 'keyboard', text_arrow: 'pointer' },
    },
  },
} as const

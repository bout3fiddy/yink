// The icons an agent may name in a visual, by what they show (visual_icon.tsx draws them).
export const visual_icon_names = [
  'agent', 'board', 'check', 'computer', 'copy', 'cross', 'delete', 'download', 'home', 'lock',
  'microphone', 'offline', 'page', 'pause', 'pen', 'people', 'phone', 'pin', 'play', 'plus',
  'retry', 'search', 'settings', 'tablet', 'thumb',
] as const
export type VisualIcon = (typeof visual_icon_names)[number]

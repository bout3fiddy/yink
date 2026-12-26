// Count different seeds at the comparison itself. Starting a step or entering a checker does
// not mean it had anything to compare. Keep the vocabulary fixed so that zeroes show up too.
export const comparisons = [
  'accepted fields', 'returned list', 'untouched fields', 'saved fields',
  'guest approval', 'approval retry', 'approval after restart', 'approved handoff', 'agent answer',
  'drawing IDs', 'shape fields', 'revert target', 'reverted records', 'restored contents',
  'Undo and Redo',
  'drawing', 'fresh page', 'paired device', 'restart', 'Home reads',
  'Play retry', 'Play read back', 'Play after restart', 'final workflow result',
  'workflow and chat', 'deleted workflow', 'suggestion limits', 'kept suggestion', 'to-do removed',
  'lost Play reply', 'stale instructions', 'prompt limit', 'to-do round trip',
] as const

export type Comparison = typeof comparisons[number]
export type Compared = Partial<Record<Comparison, readonly number[]>>

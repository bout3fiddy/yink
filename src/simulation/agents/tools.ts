// The tools an AI program uses besides commands, under Claude's names. Codex and agy call them
// otherwise: see codex.ts and agy.ts.

import { pick, pick_weighted } from '../outside/chance'
import type { Prng } from '../prng'

const names = [
  'Read', 'Edit', 'Write', 'NotebookEdit', 'Grep', 'Glob', 'WebSearch', 'WebFetch', 'Skill',
  'TodoWrite', 'ToolSearch', 'mcp__maps__find',
] as const
export type ToolName = 'Bash' | 'Agent' | (typeof names)[number]
export type Tool = {
  readonly id: string
  readonly name: ToolName
  readonly input: Record<string, unknown>
}

// Those that change something, or reach beyond the computer, are asked about first.
export const files_change: ReadonlySet<ToolName> = new Set(['Edit', 'Write', 'NotebookEdit'])
export const asked_about: ReadonlySet<ToolName> =
  new Set([...files_change, 'Bash', 'WebFetch', 'Skill', 'mcp__maps__find'])

const sites = ['https://example.com', 'http://localhost:3000', 'https://docs.example.org:8443']
const endings = ['', '.md', '.ts', '.png', '.ipynb']

// One of them, about something that goes by these words.
export function tool_other(prng: Prng, id: string, words: string): Tool {
  const name = pick_weighted(prng, names.map((one) => [one, one === 'Read' ? 4 : 1] as const))
  const file = `/Users/ada/notes/${words}${pick(prng, endings)}`
  const inputs: Record<(typeof names)[number], Record<string, unknown>> = {
    Read: { file_path: file, ...(prng.chance(0.3) && { offset: 100, limit: 50 }) },
    Edit: { file_path: file, old_string: 'a', new_string: words },
    Write: { file_path: file, content: words },
    NotebookEdit: { notebook_path: file, new_source: words },
    Grep: { pattern: words, path: '/Users/ada/notes' },
    Glob: { pattern: `**/${words}*` },
    WebSearch: { query: words },
    // Half a character has no place in an address.
    WebFetch: { prompt: words,
      url: `${pick(prng, sites)}/${encodeURI(Buffer.from(words).toString())}` },
    Skill: { skill: 'drawing', args: words },
    TodoWrite: { todos: [{ content: words, status: 'pending', activeForm: words }] },
    ToolSearch: { query: words, max_results: 5 },
    mcp__maps__find: { near: words },
  }
  return { id, name, input: inputs[name] }
}

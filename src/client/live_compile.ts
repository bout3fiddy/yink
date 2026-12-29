// The compiler runs in a short-lived worker. It returns JavaScript as text.
// Only the inner document in live_frame.ts is ever allowed to execute it.
import { parse, type Node } from 'acorn'
import { transform } from 'sucrase'

import {
  live_source_bytes_max, live_source_too_large, live_clip, live_compile_error_code_points_max,
} from './live_frame_messages'

const output_bytes_max = 256 * 1024
const guard = '__yink_loop_tick__'

type Tree = Node & {
  body?: Node
  callee?: { name?: string }
  arguments?: { value?: string }[]
}

function visit(root: Node, read: (node: Tree) => void) {
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()!
    read(node)
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (item?.type) pending.push(item)
      } else if (child?.type) pending.push(child)
    }
  }
}

function import_check(node: Tree) {
  const require_call = node.type === 'CallExpression' && node.callee?.name === 'require'
  if (require_call && node.arguments?.length === 1 && node.arguments[0]?.value === 'react') {
    return
  }
  if (node.type === 'ImportExpression' || require_call) {
    throw Error('Line ' + node.loc!.start.line + '. Only react can be imported.')
  }
}

// Help recover from accidental synchronous loops. This is a usability limit, not
// CPU isolation. Include unbraced bodies and preserve the original line numbers.
function checked(code: string): string {
  const edits: { at: number; text: string }[] = []
  const tree = parse(code, { ecmaVersion: 'latest', locations: true })
  visit(tree, (node) => {
    import_check(node)
    if (!/^(While|DoWhile|For|ForOf|ForIn)Statement$/.test(node.type)) return
    const body = node.body!
    edits.push({ at: body.start, text: '{' + guard + '(' + node.loc!.start.line + ');' })
    edits.push({ at: body.end, text: '}' })
  })
  let from = 0
  let output = ''
  for (const { at, text } of edits.sort((a, b) => a.at - b.at)) {
    output += code.slice(from, at) + text
    from = at
  }
  return output + code.slice(from)
}

export function live_compile(source: string): string {
  if (new TextEncoder().encode(source).length > live_source_bytes_max) {
    throw Error(live_source_too_large)
  }
  // Paper can return a JSX expression as well as an exported TSX component.
  const text = source.trimStart().startsWith('<') ? 'export default () => ' + source : source
  const result = transform(text, {
    transforms: ['jsx', 'typescript', 'imports'],
    production: true,
    preserveDynamicImport: true,
    keepUnusedImports: true,
    disableESTransforms: true,
  })
  const code = checked(result.code)
  if (new TextEncoder().encode(code).length > output_bytes_max) {
    throw Error('The compiled component exceeds 256 KiB.')
  }
  return 'window.__live((React,require,exports,' + guard + ')=>{' + code +
    '\n})\n//# sourceURL=Component.tsx'
}

export function compile_error(error: unknown): string {
  if (!(error instanceof Error)) return 'Could not compile this component.'
  const line = (error as { loc?: { line?: number } }).loc?.line
  const prefix = line ? 'Line ' + line + '. ' : ''
  return prefix + live_clip(error.message, live_compile_error_code_points_max)
}

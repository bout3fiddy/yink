// What an agent a host runs knows of the board before its first request: the commands it will
// use, its binding named once for them, the rules of working on a board, and the essentials of
// an edit. It is made from the CLI's own directives and help each time an agent starts, so an
// agent always reads the CLI it runs, and nothing on disk has to be kept up to date.

import path from 'node:path'
import { assert } from '../shared/assert'
import { context_home } from './board_context'
import { data_directory, home_root } from './board_process'
import { feature_is_on } from './features_kept'
import { edit_essentials } from './help'
import { start_instructions, visual_instructions } from './visual_lesson'
import {
  answers_shown, capabilities_answer, directives, working_rules,
} from './whiteboard_directives'

// The primer's own words are held to a budget, so that what an agent reads before its first
// stroke does not grow back to the help it replaced. The binding is apart from it: its path is
// as long as the Mac makes it, and is said once. Each command names it by this word.
export const primer_chars_max = 10_850
export const binding_word = '<binding>'

// One copyable, tested one-edit living sketch included in the primer when sketches are on.
export const sketch_example =
  '{"adds":[{"id":"shape:new-pad","type":"geo","x":100,"y":120,"props":{"w":240,"h":160}},' +
  '{"id":"shape:new-cap","type":"text","x":100,"y":40,"props":{"text":"Sketch"},"meta":{"sketch":' +
  '{"action":"Play","roles":{"Pad":["shape:new-pad"]},"controls":["Pad"],"writable":[],' +
  '"source":"board.on(\'tap\',({id,x,y})=>{board.label(id,Math.round(x)+\',\'+Math.round(y));' +
  'board.paths([{points:[{x:x-14,y},{x:x+14,y}],color:\'amber\',width:\'thick\'}]);' +
  'board.tone({hz:523,for:0.12})})"}}}]}'

// The commands of the work itself, by what they do: joining, listening and acknowledging are
// the host's.
const commands = [
  ['find words (omit --find for all regions)', 'map'],
  ['read one area with hashes', 'scene_area'],
  ['read the whole scene', 'scene'],
  ['apply one edit', 'edit'],
  ['see what you drew (or --area=<x,y,w,h> --page <page:id>)', 'render'],
  ['mark the shapes you are working on', 'working_at'],
  ['save a picture the request carries', 'crop'],
  ['save a recording', 'voice'],
  ['save a video', 'video'],
  ['show lines of text', 'show'],
  ['share PDF, PNG, MP4 or MOV for download (add returned shape via edit)', 'picture'],
  ['say something unasked', 'say'],
  [
    'ask or discuss with another agent (on any other board, in any project: add --board <id>; ' +
      'yink project-list gives boards, yink whiteboard-members --session <id> their agents)',
    'ask',
  ],
] as const

// The capabilities an agent needs at hand, as the directives say them.
const capabilities_kept = [
  'name what was asked',
  'pin comments to shapes',
  'make and name pages',
  'see what you drew',
]

export function primer(
  binding_file: string,
  home: string | null = context_home(data_directory(), path.join(home_root, 'data')),
): string {
  assert(binding_file !== '' && !binding_file.includes('\n'), 'a binding is one path')
  const shown = answers_shown(home)
  const outcome = directives(binding_word, shown)
  assert(outcome.kind === 'success', 'the directives are made')
  const { argv, capabilities } = outcome.data as {
    argv: Record<string, string[]>
    capabilities: { name: string; how: string }[]
  }
  const lines = commands.map(([what, key]) => {
    const words = argv[key]
    assert(words !== undefined, 'every command named is in the directives')
    return `  ${what}: ${words.join(' ')}`
  })
  if (feature_is_on('sketches', home)) lines.push(...sketch_instructions)
  if (feature_is_on('components', home)) {
    lines.push('On request add a live React geo 560x420, text App.tsx, ' +
      'meta.live={name:"App.tsx",source}. Default export, react only, local Play.')
  }
  if (feature_is_on('todos', home)) {
    lines.push(
      `  suggest a human-only follow-up (errand, approval, date; max 1/turn, 2/board): ` +
        `yink todo-suggest --binding ${binding_word} --title <words> --note <what-to-do> ` +
        `[--due YYYY-MM-DD] [--key <topic>] [--event <id>] --json`,
      `  add a to-do when the person explicitly asks for one: ` +
        `yink todo-add --binding ${binding_word} --requested-by <event-id> ` +
        `--title <words> --note <what-to-do> [--due YYYY-MM-DD] --json`,
      '  --note is read later, without this chat: the exact steps, where (page, link, file), ' +
        'and what finishes it; at most 400 characters of Markdown, each step on its own line.',
    )
  }
  lines.push(
    '  inspect/test SQLite data feeds: yink feed-list|feed-schema|feed-query|feed-path --json',
    'Live data widgets (meta.widget, meta.bind, meta.view_anchor, meta.state_defaults): bind geo ' +
      'shapes to read-only SQLite SELECTs (zero tokens once live); test edits with ' +
      'yink feed-query --edit <f> --json. See yink feed-query --help.',
  )
  if (feature_is_on('web_research', home)) {
    lines.push('  sandboxed web research: yink web-search|web-read|web-shot --json')
  }
  const wanted = [...capabilities_kept, ...capabilities_answer(shown)]
  const kept = capabilities.filter((capability) => wanted.includes(capability.name))
  assert(kept.length === wanted.length, 'every capability named is in the directives')
  const text = [
    'Yink board commands. Use --help only for scripts, view controls, takes, feeds or errors.',
    '',
    `Your binding is ${binding_file}: put it for ${binding_word} in the commands.`,
    'Commands (substitute whole arguments; run them without a shell):',
    ...lines,
    '',
    working_rules.join(' '),
    '',
    ...kept.map((capability) => `To ${capability.name}: ${capability.how}`),
    '',
    'Editing:',
    edit_essentials,
    '',
    'An edit answers with the hashes of what it wrote and the next base_sequence: build the next',
    'edit from them, and read the scene again only to see what others changed. A render reports',
    "each shape's box, {id, type, x, y, w, h} in page units: check words and overlaps there.",
  ].join('\n')
  // The visuals keep a budget of their own (visual_lesson.ts), apart from the primer's.
  const visuals = shown.visuals ? visual_instructions(shown.builds).join(' ').length : 0
  const lesson = visuals + (shown.starts ? start_instructions.join(' ').length : 0)
  assert(text.length - binding_file.length - lesson <= primer_chars_max, 'the primer stays short')
  return text
}

const sketch_instructions = [
  'Living sketches (one edit): put meta.sketch on a caption shape (never in its own roles):',
  '{action, source, roles:{Name:[shapeIds<=128]}, controls:[names], writable:[names]}.',
  'roles rewrites shape:new-* from the same edit; whiteboard-edit checks refs & JS syntax.',
  'gather:{Name:AreaRole}: while it runs, marks drawn inside AreaRole join Name, scene anew',
  '(drawing extends it live; not with writable).',
  'Events: scene([{role,id,type,x,y,w,h,bounds:{x,y,w,h,cx,cy},rotation,text,paths,links}]),',
  'tap({id,role,x,y}), drag({id,role,phase,x,y}) (parent/page coords; start|move|end|cancel).',
  'Verbs: pose([{id,x,y,rotation,scale,opacity}]) ({id} resets; opacity:0 disables handle),',
  'label(id,text|null) below shape maxY. Touch controls to start; starts? limits entry roles.',
  'Tap initial=true if it starts. Caption toggles (action spoken); empty paper stops.',
  'paths([{points:[{x,y},…],color,width}]) (page; green|ink|lead|amber|rose|guest|sprout;',
  'thin|medium|thick), tone({hz,at,for,gain,wave}), hush(), edit({update:[{id,x,y,rotation}]})',
  '(writable only, person confirms). Use setInterval/setTimeout (no rAF in Safari Workers).',
  'Local check: yink script-try --scene <f> --edit <f> --shape <id> --tap <role> --json',
  `Example (add base_sequence): ${sketch_example}`,
]

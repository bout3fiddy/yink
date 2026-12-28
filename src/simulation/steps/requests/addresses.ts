// Every address the board answers, as its own text names them: where a run asks for it, or why
// none does. A new address shows up in the test beside this until somebody chose.

import { assert } from '../../../shared/assert'

const settings = 'requests/settings.ts'
const gifs = 'requests/gifs.ts'
const signals = 'requests/signals.ts'
const files = 'requests/files.ts'
const talk = 'requests/talk.ts'
const films = 'requests/films.ts'
const hearing = '../agents/hearing.ts'
const life = 'agents/life.ts'
const people = 'people.ts'
const boards = 'boards.ts'
const commands = '../agents/commands_work.ts'
const canvas = '../agents/commands_canvas.ts'
const host = 'agents/life.ts'
const read = '../world/views.ts'
const roads = 'roads.ts'

// The file of a run's steps that asks for it. What an agent's host asks by itself is named by the
// step that starts the agent.
export const addresses_asked: Readonly<Record<string, string>> = {
  '/api/autosend': signals,
  '/api/board/prompt': settings,
  '/api/data': read,
  '/api/devices': people,
  '/api/devices/code': people,
  '/api/devices/cookie': 'screens/life.ts',
  '/api/devices/forget': signals,
  '/api/devices/forget-one': people,
  '/api/devices/name': signals,
  '/api/devices/pair': 'screens/life.ts',
  '/api/direct': roads,
  '/api/direct/more': roads,
  '/api/drawing.json': files,
  '/api/drawing.png': files,
  '/api/features': signals,
  '/api/feeds/': 'requests/feeds.ts',
  '/api/follow': signals,
  '/api/gifs': gifs,
  '/api/gifs/file': gifs,
  '/api/gifs/key': gifs,
  '/api/gifs/words': life,
  '/api/held': 'screens/life.ts',
  '/api/latest': read,
  '/api/page-shots': files,
  '/api/pairing': people,
  '/api/pdf': films,
  '/api/picture': files,
  '/api/projects': boards,
  '/api/projects/delete': boards,
  '/api/projects/move': boards,
  '/api/projects/rename': boards,
  '/api/render': 'requests/pictures.ts',
  '/api/sessions': boards,
  '/api/sessions/delete': boards,
  '/api/sessions/move': boards,
  '/api/sessions/order': boards,
  '/api/sessions/rename': boards,
  '/api/settings': settings,
  '/api/settings/agent': settings,
  '/api/settings/prompt': settings,
  '/api/settings/voice': settings,
  '/api/settings/voice-keep': settings,
  '/api/sketches': 'requests/sketches.ts',
  '/api/stage-preview.png': files,
  '/api/starts': 'agents/offered.ts',
  '/api/status': read,
  '/api/telemetry': signals,
  '/api/todos': 'requests/todos.ts',
  '/api/update': 'versions.ts',
  '/api/video': films,
  '/api/voice/report': signals,
  '/api/workflows': 'agents/flows.ts',
  '/api/multiplayer/admit': people,
  '/api/multiplayer/chat': people,
  '/api/multiplayer/deny': people,
  '/api/multiplayer/draft': talk,
  '/api/multiplayer/draft/cancel': talk,
  '/api/multiplayer/draft/decide': talk,
  '/api/multiplayer/invite': people,
  '/api/multiplayer/invite-info': people,
  '/api/multiplayer/kick': people,
  '/api/multiplayer/knock': people,
  '/api/multiplayer/knock/poll': people,
  '/api/multiplayer/me': 'requests/drawing.ts',
  '/api/multiplayer/name': people,
  '/api/whiteboard/ack': host,
  '/api/whiteboard/agent/end': life,
  '/api/whiteboard/agent/models': life,
  '/api/whiteboard/agent/start': life,
  '/api/whiteboard/agent/thinking': life,
  '/api/whiteboard/ask': commands,
  '/api/whiteboard/attach': commands,
  '/api/whiteboard/binding': host,
  '/api/whiteboard/chat': life,
  '/api/whiteboard/crop': commands,
  '/api/whiteboard/event/check': life,
  '/api/whiteboard/event/choose': life,
  '/api/whiteboard/event/crop': life,
  '/api/whiteboard/event/stop': life,
  '/api/whiteboard/event/v2': life,
  '/api/whiteboard/event/voice': life,
  '/api/whiteboard/gauges': host,
  '/api/whiteboard/helpers': host,
  '/api/whiteboard/idle': host,
  '/api/whiteboard/inspect': commands,
  '/api/whiteboard/members': host,
  '/api/whiteboard/native/edit': canvas,
  '/api/whiteboard/native/revert': 'requests/taken_back.ts',
  '/api/whiteboard/native/scene': canvas,
  '/api/whiteboard/pdf': '../agents/edit_kinds.ts',
  '/api/whiteboard/picture': canvas,
  '/api/whiteboard/poll': commands,
  '/api/whiteboard/question': host,
  '/api/whiteboard/render': canvas,
  '/api/whiteboard/run': host,
  '/api/whiteboard/say': commands,
  '/api/whiteboard/take/now': talk,
  '/api/whiteboard/take/piece': talk,
  '/api/whiteboard/take/read': commands,
  '/api/whiteboard/take/stop': talk,
  '/api/whiteboard/take/view': talk,
  '/api/whiteboard/thinking': host,
  '/api/whiteboard/take/hear': hearing,
  '/api/whiteboard/take/heard': hearing,
  '/api/whiteboard/video': talk,
  '/api/whiteboard/video/show': '../agents/edit_kinds.ts',
  '/api/whiteboard/voice': commands,
  '/api/whiteboard/voice/early': talk,
  '/api/whiteboard/voice/hear': hearing,
  '/api/whiteboard/wake': 'agents/receivers.ts',
}

export const addresses_left: Readonly<Record<string, string>> = {
  '/api/whiteboard/event': 'the older form of event/v2, which no page of this release sends',
  '/api/whiteboard/stage-attach': 'the older form of attach, for hosts of earlier releases',
  '/api/whiteboard/stage-inspect': 'the older form of inspect, for hosts of earlier releases',
}

// The text of a pack names the file each part of it comes from.
function text_of_file(text: string, file: string): string {
  const parts = text.split(/^\/\/ (src\/\S+)$/m)
  const found = parts.filter((_, at) => at % 2 === 0 && at > 0 && parts[at - 1] === file)
  assert(found.length > 0, `the pack has no ${file}`)
  return found.join('\n')
}

// All the text says it answers. Actions of a board and of its guests are named without the path.
export function addresses_of(text: string): string[] {
  const found = new Set<string>()
  const take = (part: string, pattern: RegExp, before: string) => {
    for (const [, ...names] of part.matchAll(pattern)) {
      const name = names.find((one) => one !== undefined)
      if (name !== undefined) found.add(before + name)
    }
  }
  take(text, /["'`](\/api\/[a-z][^"'`\s$]*)["'`]/g, '')
  take(text_of_file(text, 'src/server/http_multiplayer.ts'), /\bsub\d* === "([^"]+)"/g,
    '/api/multiplayer')
  take(text_of_file(text, 'src/server/http_whiteboard.ts'),
    /\baction\d* === "([^"]+)"|^\s*\["([a-z][\w/-]*)", [\w(]/gm, '/api/whiteboard/')
  // Those that are named by a word of their own: `const picture_route = 'picture'`.
  const named = /\b(?:\w+_route|\w+_action|native_route_\w+)\d* = "([a-z][\w/-]*)"/g
  take(text, named, '/api/whiteboard/')
  const lists = /\btake_(?:page|host)_actions\d* = \[([^\]]*)\]/g
  for (const [, names = ''] of text.matchAll(lists)) take(names, /"([^"]+)"/g, '/api/whiteboard/')
  // What only stands before the names of others.
  for (const one of ['/api/multiplayer', '/api/whiteboard/', '/api/devices/']) found.delete(one)
  return [...found].sort()
}

export const addresses_uncovered = (text: string): string[] =>
  addresses_of(text).filter((one) => !(one in addresses_asked) && !(one in addresses_left))

// The features still in doubt, each behind a flag: a name here, whether a build has it on, and
// the ways into it. A flag is temporary. It ends when the person keeps the feature, and its
// line is taken away, or drops it, and the code goes with the line. What is not in doubt has
// no line: it is the app.
//
// A feature is closed at the four places that hand out work, never at each use: the server
// refuses its routes (http_features.ts), the command line its commands (feature_commands.ts),
// the page shows none of its places (features_data.ts), and what its agents are told is asked
// of `feature_on` where it is read. Take a name off this list and the build fails at each of
// them: that is the map for removing it.

import { assert } from './assert'

type Flag = {
  // Whether a build has it on, where this computer's own switch says nothing.
  readonly on: boolean

  // When it was put behind a flag, and the day by which to keep it or drop it.
  readonly asked: string
  readonly decide_by: string

  // A flagged feature it is built on: off while that one is off.
  readonly needs: string | null

  // Its ways in. A route is its own path and every path under it.
  readonly routes: readonly string[]
  readonly commands: readonly string[]
  readonly places: readonly string[]
}

export const features = {
  // A prototype: what is said, drawn or marked is sent by itself once the person is done. Nothing
  // on screen is new, and Send is still there. Its models run on this computer.
  auto_send: {
    on: false,
    asked: '2026-12-16',
    decide_by: '2027-01-16',
    needs: null,
    routes: ['/api/autosend'],
    commands: [],
    places: [],
  },
  // The chat's microphone, flicked left or held: the sound alone is recorded. No transcriber
  // hears it and nothing sends it by itself (client/voice_flick.ts).
  hold_record: {
    on: false,
    asked: '2026-12-23',
    decide_by: '2027-01-23',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  // A GIF in a message (client/gif_held.ts): it plays in the chat, and its agent is given its
  // frames in order as one picture. Find a GIF searches Giphy through this computer, with the
  // person's own key (server/http_gifs.ts). Off, a GIF is a still picture, as it always was.
  gifs: {
    on: true,
    asked: '2026-12-28',
    decide_by: '2027-01-28',
    needs: null,
    routes: ['/api/gifs'],
    commands: [],
    places: [],
  },
  // Update, on a page older than its computer's Yink that the person is using
  // (client/newer_page.tsx). Off, such a page changes only when it is come back to or reopened.
  page_update: {
    on: false,
    asked: '2026-12-25',
    decide_by: '2027-01-25',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  // Visuals an agent composes in its answer from Yink's own parts (client/visual_catalog.ts),
  // drawn by json-render. Off, agents are not told of them, and one already sent shows as the
  // code it was sent as. On for everyone since 2026-12-26.
  chat_visuals: {
    on: true,
    asked: '2026-12-26',
    decide_by: '2027-01-26',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  // Visuals built of smaller parts, with things to set and a Send (client/visual_build.tsx).
  // Agents are then told to build what explains best, and to ask in the visual, in place of
  // questions listed under an answer. Off, one already sent shows as its code. On for everyone
  // since 2026-12-26.
  chat_builds: {
    on: true,
    asked: '2026-12-26',
    decide_by: '2027-01-26',
    needs: 'chat_visuals',
    routes: [],
    commands: [],
    places: [],
  },
  // An agent offers to start another on the board a piece of work belongs on, in its answer, and
  // the person starts it there with one press (server/starts.ts). Off, agents are not told of it,
  // and an offer already made is only read. On for everyone since 2026-12-28.
  starts: {
    on: true,
    asked: '2026-12-28',
    decide_by: '2027-01-28',
    needs: 'chat_builds',
    routes: ['/api/starts'],
    commands: [],
    places: ['start-offer'],
  },
  // Sandboxed read-only web research via Blood Browser (cli/web_commands.ts, cli/web_sandbox.ts).
  // On for everyone since 2026-12-26.
  web_research: {
    on: true,
    asked: '2026-12-26',
    decide_by: '2027-01-26',
    needs: null,
    routes: [],
    commands: ['web-search', 'web-read', 'web-shot'],
    places: [],
  },
  // Agents place source. Only an explicit local Play runs it.
  components: {
    on: true,
    asked: '2026-12-16',
    decide_by: '2027-01-16',
    needs: null,
    routes: [],
    commands: [],
    places: ['live-component'],
  },
  sketches: {
    on: true,
    asked: '2026-12-13',
    decide_by: '2027-01-13',
    needs: null,
    routes: ['/api/sketches'],
    commands: [],
    places: [],
  },
  follow: {
    on: true,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/follow'],
    commands: [],
    places: [],
  },
  todos: {
    on: true,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/todos'],
    commands: ['todo-list', 'todo-suggest', 'todo-add'],
    places: [],
  },
  // The chat's own composer at the foot of an ask's sheet, on Home and a project's page.
  ask_reply: {
    on: true,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  // An agent ends its answer with questions, and the person says yes to each with a thumb, in
  // the chat, on an ask's sheet and on Home's waiting line (shared/answer_yes.ts). On for everyone
  // since 2026-12-23.
  yes_thumbs: {
    on: true,
    asked: '2026-12-23',
    decide_by: '2027-01-23',
    needs: null,
    routes: [],
    commands: [],
    places: ['yes-thumbs'],
  },
  // Board-scoped guest multiplayer: 1-time QR, Knock-to-Admit, guest gate, and Draft & Approve.
  multiplayer: {
    on: true,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/multiplayer'],
    commands: [],
    places: [],
  },
  // A file an agent shares shows what it is and how to take it: a card on the canvas, a line in
  // the answer that pins it, and the board's files from a button in the corner.
  files: {
    on: true,
    asked: '2026-12-15',
    decide_by: '2027-01-15',
    needs: null,
    routes: [],
    commands: [],
    places: ['files'],
  },
  // Agent-written recipes that run once on their own and report back: played by the person or
  // an agent, and on a schedule if it is on. On for everyone since 2026-12-15.
  workflows: {
    on: true,
    asked: '2026-12-15',
    decide_by: '2027-01-15',
    needs: null,
    routes: ['/api/workflows'],
    commands: [
      'workflow-list',
      'workflow-add',
      'workflow-change',
      'workflow-play',
      'workflow-stop',
      'workflow-done',
      'workflow-remove',
    ],
    // The Workflows tab on Home and a project's page, a workflow's sheet, its When sheet, the
    // chat it opens for Edit and Investigate, and a run's mark in the chat.
    places: [
      'workflows-tab',
      'workflows',
      'workflow-sheet',
      'workflow-when',
      'workflow-chat',
      'workflow-mark',
    ],
  },
} as const satisfies Record<string, Flag>

export type Feature = keyof typeof features
export const feature_names = Object.keys(features) as Feature[]

// This computer's own switches: only the features its person switched, on or off.
export type Switched = Partial<Record<Feature, boolean>>
export type FeaturesNow = Record<Feature, boolean>

export const features_file_bytes_max = 4096

export const feature_named = (name: string): Feature | null =>
  feature_names.find((known) => known === name) ?? null

// Whether a feature is on: as this computer switched it, else as the build has it, and never
// while a feature it is built on is off.
export function feature_on(name: Feature, switched: Switched): boolean {
  assert(feature_names.includes(name), 'a feature asked after is on the list')
  let flag: Flag = features[name]
  let asked: Feature = name

  for (let depth = 0; depth < feature_names.length; depth++) {
    assert(depth === 0 || asked !== name, 'no feature is built on itself')

    if (!(switched[asked] ?? flag.on)) return false

    const needs = flag.needs === null ? null : feature_named(flag.needs)

    if (needs === null) return true

    asked = needs
    flag = features[needs]
  }

  assert(false, 'what a feature is built on ends within the list')
}

export function features_now(switched: Switched): FeaturesNow {
  const now = {} as FeaturesNow

  for (const name of feature_names) now[name] = feature_on(name, switched)

  const said = (name: Feature) => !now[name] || (switched[name] ?? features[name].on)
  assert(Object.keys(now).length === feature_names.length, 'every feature is said')
  assert(feature_names.every(said), 'a feature that is on was switched on or released on')
  return now
}

// The switches as their file holds them. The file is the person's to edit and may be damaged:
// what is not a known name with true or false is passed by, and the build's own say stands.
export function switched_parse(text: string): Switched {
  assert(text.length <= features_file_bytes_max, 'the switches read are bounded')
  const switched: Switched = {}
  let read: unknown

  try {
    read = JSON.parse(text)
  } catch {
    return switched
  }

  if (read === null || typeof read !== 'object' || Array.isArray(read)) return switched

  for (const name of feature_names) {
    const value = (read as Record<string, unknown>)[name]

    if (typeof value === 'boolean') switched[name] = value
  }

  assert(Object.keys(switched).length <= feature_names.length, 'only known features are switched')
  return switched
}

function feature_with(way: 'routes' | 'commands' | 'places', named: string): Feature | null {
  assert(named.length > 0, 'a way in has a name')
  const under = (route: string) => named === route || named.startsWith(`${route}/`)
  const found = feature_names.find((name) => {
    const ways: readonly string[] = features[name][way]
    return way === 'routes' ? ways.some(under) : ways.includes(named)
  })
  assert(found === undefined || feature_names.includes(found), 'a found feature is on the list')
  return found ?? null
}

// The feature a route, a command or a place of the page belongs to, or null for the app's own.
export const feature_of_route = (pathname: string) => feature_with('routes', pathname)
export const feature_of_command = (command: string) => feature_with('commands', command)
export const feature_of_place = (place: string) => feature_with('places', place)

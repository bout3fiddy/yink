import { assert } from './assert'

type Flag = {
  readonly on: boolean

  readonly asked: string
  readonly decide_by: string

  readonly needs: string | null

  readonly routes: readonly string[]
  readonly commands: readonly string[]
  readonly places: readonly string[]
}

export const features = {
  auto_send: {
    on: false,
    asked: '2026-12-16',
    decide_by: '2027-01-16',
    needs: null,
    routes: ['/api/autosend'],
    commands: [],
    places: [],
  },
  hold_record: {
    on: false,
    asked: '2026-12-23',
    decide_by: '2027-01-23',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  gifs: {
    on: true,
    asked: '2026-12-28',
    decide_by: '2027-01-28',
    needs: null,
    routes: ['/api/gifs'],
    commands: [],
    places: [],
  },
  page_update: {
    on: false,
    asked: '2026-12-25',
    decide_by: '2027-01-25',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  chat_visuals: {
    on: true,
    asked: '2026-12-26',
    decide_by: '2027-01-26',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  chat_builds: {
    on: true,
    asked: '2026-12-26',
    decide_by: '2027-01-26',
    needs: 'chat_visuals',
    routes: [],
    commands: [],
    places: [],
  },
  starts: {
    on: true,
    asked: '2026-12-28',
    decide_by: '2027-01-28',
    needs: 'chat_builds',
    routes: ['/api/starts'],
    commands: [],
    places: ['start-offer'],
  },
  web_research: {
    on: true,
    asked: '2026-12-26',
    decide_by: '2027-01-26',
    needs: null,
    routes: [],
    commands: ['web-search', 'web-read', 'web-shot'],
    places: [],
  },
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
  ask_reply: {
    on: true,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  yes_thumbs: {
    on: true,
    asked: '2026-12-23',
    decide_by: '2027-01-23',
    needs: null,
    routes: [],
    commands: [],
    places: ['yes-thumbs'],
  },
  multiplayer: {
    on: true,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/multiplayer'],
    commands: [],
    places: [],
  },
  files: {
    on: true,
    asked: '2026-12-15',
    decide_by: '2027-01-15',
    needs: null,
    routes: [],
    commands: [],
    places: ['files'],
  },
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

export type Switched = Partial<Record<Feature, boolean>>
export type FeaturesNow = Record<Feature, boolean>

export const features_file_bytes_max = 4096

export const feature_named = (name: string): Feature | null =>
  feature_names.find((known) => known === name) ?? null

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

export const feature_of_route = (pathname: string) => feature_with('routes', pathname)
export const feature_of_command = (command: string) => feature_with('commands', command)
export const feature_of_place = (place: string) => feature_with('places', place)

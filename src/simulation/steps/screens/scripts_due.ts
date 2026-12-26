// What a drawing comes to by the edits of a program that were made, and where it is otherwise.

import { script_read } from '../../../shared/board_script'
import { sketch_read } from '../../../shared/living_sketch'
import type { RecordLike } from '../../pen/ledger'
import { value_of, type Change, type Edit } from './scripts_any'

export type Shapes = ReadonlyMap<string, RecordLike>
export type Apart = { readonly key: string; readonly words: string }

type Props = Readonly<Record<string, unknown>>
const props_of = (record: RecordLike) => (record.props ?? {}) as Props
const placed = ['x', 'y', 'rotation', 'opacity'] as const

// The words of a shape, line by line.
const words_of = (props: Props): string => {
  const { content = [] } = (props.richText ?? {}) as {
    content?: { content?: { text?: string }[] }[] }
  return content.map((line) => (line.content ?? []).map(({ text }) => text).join('')).join('\n')
}

function changed(record: RecordLike, change: Change): RecordLike {
  const { id: _, props, text, ...rest } = Object.fromEntries(Object.entries(change)
    .map(([name, one]) => [name, value_of(one)]).filter(([, one]) => one !== undefined))
  const given = typeof props !== 'object' || props === null ? {}
    : Object.fromEntries(Object.entries(props).map(([name, one]) => [name, value_of(one)])
      .filter(([, one]) => one !== undefined))
  const said = text === undefined || !('richText' in props_of(record)) ? {} : { said: text }
  return { ...record, ...rest, props: { ...props_of(record), ...given, ...said } } as RecordLike
}

const inside = (all: Shapes, id: string): string[] =>
  [...all.values()].filter(({ parentId }) => parentId === id)
    .flatMap((one) => [one.id, ...inside(all, one.id)])

export function edit_reckoned(all: Map<string, RecordLike>, edit: Edit): void {
  for (const change of edit.update) {
    const record = all.get(change.id)
    if (record !== undefined) all.set(record.id, changed(record, change))
  }
  for (const id of edit.remove) {
    for (const one of [id, ...inside(all, id)]) all.delete(one)
  }
}

// A shape a program may never change, by itself or by what it is in.
export function kept_from(all: Shapes, record: RecordLike): string | null {
  for (let at: RecordLike | undefined = record; at !== undefined;
    at = all.get(String(at.parentId))) {
    if (at.isLocked === true) return 'locked'
    if (at === record && script_read(at.meta) !== null) return 'with a program'
    if (at === record && sketch_read(at.meta) !== null) return 'with a sketch'
  }
  return null
}

// Where on the page it stands, in whatever it is.
function place_on(all: Shapes, record: RecordLike): string {
  let [x, y, turn] = [0, 0, 0]
  for (let at: RecordLike | undefined = record; at?.typeName === 'shape';
    at = all.get(String(at.parentId))) {
    const [by, own_x, own_y] = [Number(at.rotation), Number(at.x), Number(at.y)]
    ;[x, y, turn] = [own_x + x * Math.cos(by) - y * Math.sin(by),
      own_y + x * Math.sin(by) + y * Math.cos(by), turn + by]
  }
  return [x, y].map((one) => Math.round(one * 10) / 10 + 0).join(' ')
}

// What tldraw reckons anew by itself, from the words and the size of a shape.
const reckoned = new Set(['growY', 'fontSizeAdjustment', 'said', 'richText'])

function shape_apart(due_all: Shapes, now_all: Shapes, due: RecordLike, now: RecordLike) {
  const wrong: string[] = []
  const moved = now.parentId !== due.parentId
  // Alone in a group it is let go of, and stands where it stood.
  if (moved && (now_all.has(String(due.parentId)) ||
    place_on(due_all, due) !== place_on(now_all, now))) wrong.push('parentId')
  if (!moved) wrong.push(...placed.filter((name) => due[name] !== now[name] &&
    !(name === 'x' && now.type === 'text' && props_of(now).textAlign !== 'start')))
  for (const name of ['isLocked', 'type', 'meta'] as const) {
    if (!Bun.deepEquals(due[name], now[name])) wrong.push(name)
  }
  const [is, was] = [props_of(now), props_of(due)]
  // A text takes the room of its words, and what has words is large enough for them.
  const grown = (name: string) => 'said' in was && Number(is[name]) >= Number(was[name])
  const sized = (name: string) => name === 'w' && now.type === 'text' && is.autoSize === true ||
    ['w', 'h'].includes(name) && now.type === 'geo' && grown(name)
  // An arrow goes along with what it is tied to.
  if (now.type !== 'arrow') {
    wrong.push(...Object.keys(is).filter((name) => !reckoned.has(name) &&
      !sized(name) && !Bun.deepEquals(is[name], was[name])))
  }
  const said = 'said' in was ? was.said : words_of(was)
  if ('richText' in is && words_of(is) !== said) wrong.push('the words')
  return wrong
}

// Those the edits left as they were, with all they are in.
export function untouched(before: Shapes, due: Shapes): Set<string> {
  const same = (record: RecordLike | undefined): boolean => record?.typeName !== 'shape' ||
    before.get(record.id) === due.get(record.id) && same(before.get(String(record.parentId)))
  return new Set([...before.keys()].filter((id) => due.has(id) && same(before.get(id))))
}

export function shapes_apart(
  before: Shapes, due: Shapes, now: Shapes, added: readonly string[], run: string,
): Apart[] {
  const apart: Apart[] = []
  const say = (key: string, about: unknown, id: string) => apart.push({ key,
    words: `${id}\nwas ${JSON.stringify(before.get(id))?.slice(0, 700)}\nis  ${
      JSON.stringify(now.get(id))?.slice(0, 700)}\ndue ${JSON.stringify(due.get(id))
      ?.slice(0, 700)}\n${JSON.stringify(about)}` })
  for (const [id, was] of before) {
    if (was.typeName !== 'shape') continue
    const [is, will] = [now.get(id), due.get(id)]
    const kept = kept_from(before, was)
    if (kept !== null) {
      if (is === undefined) say(`a shape is gone, one ${kept}`, null, id)
      else if (place_on(before, was) !== place_on(now, is) ||
        !Bun.deepEquals([was.props, was.meta], [is.props, is.meta])) {
        if (is.type !== 'arrow') say(`a shape is changed, one ${kept}`, null, id)
      }
      continue
    }
    if (will === undefined) {
      if (is !== undefined) say('a shape it removed is there', null, id)
      continue
    }
    if (is === undefined) {
      const rest = [...due.values()].filter(({ parentId }) => parentId === id).length
      // A group of one or of nothing is no group.
      if (was.type !== 'group' || rest > 1) say('a shape is gone', null, id)
      continue
    }
    const wrong = shape_apart(due, now, will, is)
    if (wrong.length > 0) say(`a shape has another ${wrong.join(', ')}`, wrong, id)
  }
  const fresh = [...now.values()].filter(({ id, typeName }) =>
    typeName === 'shape' && !before.has(id)).map((one) => words_of(props_of(one)))
    .filter((text) => text.startsWith(`edit ${run}-`))
  for (const text of [...new Set([...fresh, ...added])]) {
    const [is, will] = [fresh, added].map((all) => all.filter((one) => one === text).length)
    if (is !== will) say('a part of an edit is there, or missing', { text, is, will }, text)
  }
  return apart
}

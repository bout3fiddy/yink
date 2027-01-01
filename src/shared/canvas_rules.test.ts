import { expect, test } from 'bun:test'
import {
  binding_record,
  canvas_rules_rows,
  geo_record,
  guest_sam,
  type CanvasRecord,
  type CanvasRulesFixtureEnv,
} from '../../tests/fixtures/canvas_rules_table'
import { picture_asset, picture_hash_pattern, type Picture } from './board_picture'
import { script_key } from './board_script'
import { canvas_video_asset, canvas_video_src, type CanvasVideo } from './canvas_video'
import { video_hash_pattern, type VideoKept } from './chat_video'
import { canvas_records_count_max } from './constants'
import { guest_shapes_max, shape_guest_stamp, type GuestStamp } from './multiplayer'

export type CanvasRuleRecord = {
  readonly id?: unknown
  readonly typeName?: unknown
  readonly type?: unknown
  readonly props?: unknown
  readonly meta?: Record<string, unknown>
  readonly fromId?: unknown
}

export type CanvasMedia = {
  readonly picture: (hash: string) => Picture | null
  readonly video: (hash: string) => VideoKept | null
}

export type RecordKept = CanvasMedia & {
  readonly pictures_named: ReadonlySet<string>
  readonly videos_shown: ReadonlySet<string>
}

export type RecordAuthContext = CanvasMedia & {
  readonly session: string
  readonly record_get: (id: string) => CanvasRuleRecord | undefined
  readonly guest_shapes_count: () => number
  readonly canvas_records_count: () => number
}

export type RecordWrite<T extends CanvasRuleRecord = CanvasRuleRecord> = {
  readonly guest: GuestStamp | null
} & (
  | { readonly prev: null; readonly next: T }
  | { readonly prev: T; readonly next: T }
  | { readonly prev: T; readonly next: null }
)

export type RecordDecision<T extends CanvasRuleRecord = CanvasRuleRecord> =
  | { readonly kind: 'kept'; readonly record: T }
  | { readonly kind: 'stamped'; readonly record: T }
  | { readonly kind: 'refused' }

type CanvasRulesModule = {
  readonly shape_has_script: (record: { readonly meta?: Record<string, unknown> }) => boolean
  readonly asset_own: (record: CanvasRuleRecord, session: string, media: CanvasMedia) => boolean
  readonly record_stays: (record: CanvasRuleRecord, session: string, kept: RecordKept) => boolean
  readonly record_authorize: <T extends CanvasRuleRecord>(
    write: RecordWrite<T>,
    context: RecordAuthContext,
  ) => RecordDecision<T>
}

const canvas_rules_module = './canvas_rules'
const load_canvas_rules = async (): Promise<CanvasRulesModule> =>
  (await import(canvas_rules_module)) as CanvasRulesModule

const session_a = '0123456789abcdef'
const session_b = 'fedcba9876543210'
const pic_kept: Picture = { hash: '1'.repeat(64), width: 3, height: 2, bytes: 72 }
const pic_file: Picture = { hash: '2'.repeat(64), width: 4, height: 3, bytes: 80 }
const pic_missing = '3'.repeat(64)
const vid_shown: CanvasVideo = {
  sha256: '4'.repeat(64),
  type: 'video/mp4',
  bytes: 4096,
  width: 640,
  height: 360,
}
const vid_file: CanvasVideo = {
  sha256: '5'.repeat(64),
  type: 'video/mp4',
  bytes: 2048,
  width: 320,
  height: 240,
}
const vid_mov: CanvasVideo = {
  sha256: '6'.repeat(64),
  type: 'video/quicktime',
  bytes: 1024,
  width: 480,
  height: 640,
}
const vid_webm: VideoKept = { sha256: '7'.repeat(64), type: 'video/webm', bytes: 1024 }
const vid_missing = '8'.repeat(64)

const fixture_env: CanvasRulesFixtureEnv = {
  session: session_a,
  other_session: session_b,
  picture_kept: pic_kept,
  picture_file_only: pic_file,
  picture_missing_hash: pic_missing,
  video_shown: vid_shown,
  video_file_only: vid_file,
  video_webm: vid_webm,
  video_missing_hash: vid_missing,
}

function strict_media(): CanvasMedia {
  const pics = new Map([
    [pic_kept.hash, pic_kept],
    [pic_file.hash, pic_file],
  ])
  const vids = new Map<string, VideoKept>([
    [vid_shown.sha256, { sha256: vid_shown.sha256, type: vid_shown.type, bytes: vid_shown.bytes }],
    [vid_file.sha256, { sha256: vid_file.sha256, type: vid_file.type, bytes: vid_file.bytes }],
    [vid_mov.sha256, { sha256: vid_mov.sha256, type: vid_mov.type, bytes: vid_mov.bytes }],
    [vid_webm.sha256, vid_webm],
  ])
  return {
    picture(hash) {
      expect(picture_hash_pattern.test(hash)).toBe(true)
      return pics.get(hash) ?? null
    },
    video(hash) {
      expect(video_hash_pattern.test(hash)).toBe(true)
      return vids.get(hash) ?? null
    },
  }
}

function write_of(
  guest: GuestStamp | null,
  prev: CanvasRecord | null,
  next: CanvasRecord | null,
): RecordWrite<CanvasRecord> {
  if (prev === null && next !== null) return { guest, prev: null, next }
  if (prev !== null && next === null) return { guest, prev, next: null }
  if (prev !== null && next !== null) return { guest, prev, next }
  throw new Error('table row must have prev or next')
}

test('record_authorize matches every row of the shared canvas rules table', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed, rows } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  const media = strict_media()

  for (const row of rows) {
    const before_next = row.next === null ? null : structuredClone(row.next)
    const context: RecordAuthContext = {
      session: session_a,
      ...media,
      record_get: (id) => by_id.get(id),
      guest_shapes_count: () => row.counts.guest_shapes,
      canvas_records_count: () => row.counts.canvas_records ?? seed.records.length,
    }
    const decision = record_authorize(write_of(row.guest, row.prev, row.next), context)
    expect({ row: row.name, kind: decision.kind }).toEqual({ row: row.name, kind: row.expected })
    if (decision.kind === 'kept') {
      expect(decision.record, row.name).toEqual((row.next ?? row.prev)!)
    } else if (decision.kind === 'stamped') {
      expect(decision.record, row.name).toEqual(row.stamped_record!)
      expect(shape_guest_stamp(decision.record), row.name).toEqual(row.guest)
      expect('sketch' in (decision.record.meta ?? {}), row.name).toBe(false)
      expect(row.next, row.name).toEqual(before_next)
    }
  }
})

test('record_authorize fails closed on unknown types, bad bindings, and over-cap', async () => {
  const { record_authorize } = await load_canvas_rules()
  const media = strict_media()
  let looked_up = 0
  const context: RecordAuthContext = {
    session: session_a,
    ...media,
    record_get: () => {
      looked_up += 1
      return undefined
    },
    guest_shapes_count: () => guest_shapes_max + 1,
    canvas_records_count: () => 0,
  }
  const unknown: CanvasRuleRecord = { id: 'custom:1', typeName: 'custom', meta: {} }
  expect(record_authorize({ guest: null, prev: null, next: unknown }, context)).toEqual({
    kind: 'refused',
  })
  expect(record_authorize({ guest: guest_sam, prev: null, next: unknown }, context)).toEqual({
    kind: 'refused',
  })

  const bad_binding: CanvasRuleRecord = {
    id: 'binding:bad',
    typeName: 'binding',
    fromId: 42,
    meta: {},
  }
  expect(record_authorize({ guest: guest_sam, prev: null, next: bad_binding }, context)).toEqual({
    kind: 'refused',
  })
  expect(looked_up).toBe(0)

  const over = geo_record('shape:over', 'Over cap')
  expect(record_authorize({ guest: guest_sam, prev: null, next: over }, context)).toEqual({
    kind: 'refused',
  })
})

test('record_authorize counts canvas records only on new guest shapes and bindings', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  let record_calls = 0
  let total = seed.records.length
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: (id) => by_id.get(id),
    guest_shapes_count: () => 0,
    canvas_records_count: () => {
      record_calls += 1
      return total
    },
  }
  const to = seed.shape_owner_target.id
  const from_owner = binding_record('b:o', seed.shape_owner.id, to)
  const from_sam = binding_record('b:cap', seed.shape_sam.id, to)
  record_authorize({ guest: null, prev: null, next: from_owner }, context)
  record_authorize({ guest: guest_sam, prev: seed.binding_sam, next: null }, context)
  record_authorize({ guest: guest_sam, prev: seed.binding_sam, next: seed.binding_sam }, context)
  record_authorize({ guest: guest_sam, prev: null, next: from_owner }, context)
  expect(record_calls).toBe(0)

  total = canvas_records_count_max
  expect(record_authorize({ guest: guest_sam, prev: null, next: from_sam }, context)).toEqual({
    kind: 'refused',
  })
  expect(record_calls).toBe(1)
})

test('record_authorize calls guest_shapes_count only on guest creates past scripts', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  let count_calls = 0
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: (id) => by_id.get(id),
    guest_shapes_count: () => {
      count_calls += 1
      return 0
    },
    canvas_records_count: () => seed.records.length,
  }

  record_authorize({ guest: null, prev: null, next: geo_record('shape:o1') }, context)
  record_authorize({ guest: guest_sam, prev: seed.shape_sam, next: null }, context)
  record_authorize({ guest: guest_sam, prev: seed.shape_sam, next: seed.shape_sam }, context)
  record_authorize(
    { guest: guest_sam, prev: null, next: geo_record('shape:s1', 'S', { [script_key]: '1' }) },
    context,
  )
  record_authorize(
    { guest: guest_sam, prev: null, next: geo_record('shape:l1', 'L', { live: {} }) },
    context,
  )
  expect(count_calls).toBe(0)

  const created = record_authorize(
    { guest: guest_sam, prev: null, next: geo_record('shape:g_ok') },
    context,
  )
  expect(created.kind).toBe('stamped')
  expect(count_calls).toBe(1)
})

test('shape_has_script detects script and live meta keys by presence', async () => {
  const { shape_has_script } = await load_canvas_rules()
  type ScriptCase = readonly [string, { readonly meta?: Record<string, unknown> }, boolean]
  const cases: readonly ScriptCase[] = [
      ['no meta', {}, false],
      ['empty meta', { meta: {} }, false],
      ['guest stamp only', { meta: { guest: guest_sam } }, false],
      ['sketch only', { meta: { sketch: { source: '1' } } }, false],
      ['script object', { meta: { [script_key]: { source: '1' } } }, true],
      ['script null', { meta: { [script_key]: null } }, true],
      ['script undefined', { meta: { [script_key]: undefined } }, true],
      ['live object', { meta: { live: { name: 'A.tsx', source: 'x' } } }, true],
      ['live false', { meta: { live: false } }, true],
      ['live null', { meta: { live: null } }, true],
      ['both keys', { meta: { [script_key]: '1', live: '2' } }, true],
    ]
  for (const [label, record, expected] of cases) {
    expect({ label, found: shape_has_script(record) }).toEqual({ label, found: expected })
  }
})

function asset_own_cases(): readonly (readonly [string, CanvasRuleRecord, boolean])[] {
  const pic_ok = picture_asset(session_a, pic_kept)
  const vid_ok = canvas_video_asset(session_a, vid_shown)
  const mov_ok = canvas_video_asset(session_a, vid_mov)
  const webm_rec = {
    id: `asset:${vid_webm.sha256}`,
    typeName: 'asset',
    type: 'video',
    meta: {},
    props: {
      name: 'video',
      src: canvas_video_src(session_a, vid_webm.sha256),
      w: 320,
      h: 240,
      mimeType: vid_webm.type,
      isAnimated: true,
      fileSize: vid_webm.bytes,
    },
  }
  const bookmark_with_pic_hash = {
    id: pic_ok.id,
    typeName: 'asset',
    type: 'bookmark',
    meta: {},
    props: { title: 'X', description: '', image: '', favicon: '', src: 'https://x.test' },
  }
  return [
    ['proper image asset', pic_ok, true],
    ['missing image hash', picture_asset(session_a, { ...pic_kept, hash: pic_missing }), false],
    ['image non-hash id', { ...pic_ok, id: 'asset:external' }, false],
    ['image wrong session', picture_asset(session_b, pic_kept), false],
    ['image wrong width', { ...pic_ok, props: { ...pic_ok.props, w: 99 } }, false],
    ['image wrong bytes', { ...pic_ok, props: { ...pic_ok.props, fileSize: 1 } }, false],
    ['image extra prop', { ...pic_ok, props: { ...pic_ok.props, extra: 1 } }, false],
    ['image non-empty meta', { ...pic_ok, meta: { a: 1 } }, false],
    ['proper mp4 video asset', vid_ok, true],
    ['proper quicktime video asset', mov_ok, true],
    [
      'video different valid dimensions',
      { ...vid_ok, props: { ...vid_ok.props, w: 100, h: 50 } },
      true,
    ],
    ['video zero width', { ...vid_ok, props: { ...vid_ok.props, w: 0 } }, false],
    ['video oversized edge', { ...vid_ok, props: { ...vid_ok.props, w: 16385 } }, false],
    ['video non-integer height', { ...vid_ok, props: { ...vid_ok.props, h: 1.5 } }, false],
    ['video non-hash id', { ...vid_ok, id: 'asset:external' }, false],
    [
      'missing video hash',
      canvas_video_asset(session_a, { ...vid_shown, sha256: vid_missing }),
      false,
    ],
    ['unplayable webm video', webm_rec, false],
    ['video wrong session', canvas_video_asset(session_b, vid_shown), false],
    ['video non-empty meta', { ...vid_ok, meta: { a: 1 } }, false],
    ['bookmark asset with kept picture hash', bookmark_with_pic_hash, false],
  ]
}

test('asset_own accepts only the board own kept picture or playable video', async () => {
  const { asset_own } = await load_canvas_rules()
  const media = strict_media()
  for (const [label, record, expected] of asset_own_cases()) {
    expect({ label, own: asset_own(record, session_a, media) }).toEqual({ label, own: expected })
  }
})

test('record_stays keeps non-assets and only referenced own assets', async () => {
  const { record_stays } = await load_canvas_rules()
  const kept: RecordKept = {
    ...strict_media(),
    pictures_named: new Set([pic_kept.hash, pic_missing, vid_file.sha256]),
    videos_shown: new Set([vid_shown.sha256, vid_missing, vid_webm.sha256, pic_file.hash]),
  }
  const pic_ok = picture_asset(session_a, pic_kept)
  const pic_unshown = picture_asset(session_a, pic_file)
  const pic_gone = picture_asset(session_a, { ...pic_kept, hash: pic_missing })
  const vid_ok = canvas_video_asset(session_a, vid_shown)
  const vid_unshown = canvas_video_asset(session_a, vid_file)
  const vid_gone = canvas_video_asset(session_a, { ...vid_shown, sha256: vid_missing })
  const cases: readonly (readonly [string, CanvasRuleRecord, boolean])[] = [
    ['document stays', { id: 'document:document', typeName: 'document' }, true],
    ['page stays', { id: 'page:page', typeName: 'page' }, true],
    ['shape stays', geo_record('shape:1'), true],
    ['binding stays', { id: 'binding:1', typeName: 'binding' }, true],
    ['named kept picture asset stays', pic_ok, true],
    ['unreferenced kept picture asset drops', pic_unshown, false],
    ['named missing picture file drops', pic_gone, false],
    ['tampered named picture drops', { ...pic_ok, meta: { bad: 1 } }, false],
    ['shown kept video asset stays', vid_ok, true],
    ['unshown kept video asset drops', vid_unshown, false],
    ['shown missing video file drops', vid_gone, false],
    ['shown webm video drops', { ...vid_ok, id: `asset:${vid_webm.sha256}` }, false],
    ['video asset with non-hash id drops', { ...vid_ok, id: 'asset:external' }, false],
    ['image asset with non-hash id drops', { ...pic_ok, id: 'asset:external' }, false],
    ['bookmark asset drops', { id: pic_ok.id, typeName: 'asset', type: 'bookmark' }, false],
  ]
  for (const [label, record, expected] of cases) {
    expect({ label, stays: record_stays(record, session_a, kept) }).toEqual({
      label,
      stays: expected,
    })
  }
})

test('record_authorize refuses a record holding an own __proto__ key', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: (id) => by_id.get(id),
    guest_shapes_count: () => 0,
    canvas_records_count: () => seed.records.length,
  }
  const proto = { ['__proto__']: { length: 3 } }
  const created = geo_record('shape:proto_new', 'P', proto)
  expect(record_authorize({ guest: guest_sam, prev: null, next: created }, context)).toEqual({
    kind: 'refused',
  })

  const nested = geo_record(seed.shape_sam.id, 'Moved', { guest: guest_sam, deep: { proto } }, 30)
  expect(
    record_authorize({ guest: guest_sam, prev: seed.shape_sam, next: nested }, context),
  ).toEqual({ kind: 'refused' })

  const shaped = geo_record(seed.shape_sam.id, 'P', { guest: guest_sam })
  const with_props = { ...shaped, props: { ...shaped.props, extra: proto } }
  expect(
    record_authorize({ guest: guest_sam, prev: seed.shape_sam, next: with_props }, context),
  ).toEqual({ kind: 'refused' })

  const owner_made = geo_record('shape:proto_owner', 'O', proto)
  expect(record_authorize({ guest: null, prev: null, next: owner_made }, context)).toEqual({
    kind: 'refused',
  })

  const legacy = geo_record(seed.shape_sam.id, 'Moved', { ...proto, guest: guest_sam }, 30)
  const cleaned = geo_record(seed.shape_sam.id, 'Moved', { guest: guest_sam }, 30)
  const legacy_by_id = new Map(by_id)
  legacy_by_id.set(legacy.id, legacy)
  const legacy_context: RecordAuthContext = {
    ...context,
    record_get: (id) => legacy_by_id.get(id),
  }
  expect(
    record_authorize({ guest: guest_sam, prev: legacy, next: cleaned }, legacy_context),
  ).toEqual({ kind: 'refused' })
})

test('record_authorize refuses rich text tldraw cannot draw', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: (id) => by_id.get(id),
    guest_shapes_count: () => 0,
    canvas_records_count: () => seed.records.length,
  }
  const shape_with = (id: string, richText: unknown) => {
    const base = geo_record(id, 'Box')
    return { ...base, props: { ...base.props, richText } }
  }
  const valid = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Hi', marks: [{ type: 'bold' }] }],
      },
    ],
  }
  expect(record_authorize({ guest: null, prev: null, next: shape_with('shape:ok', valid) },
    context)).toEqual({ kind: 'kept', record: shape_with('shape:ok', valid) })
  expect(record_authorize(
    { guest: guest_sam, prev: null, next: shape_with('shape:g_ok', valid) }, context,
  ).kind).toBe('stamped')

  const paragraph = (content: unknown) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content }],
  })
  const bad: readonly unknown[] = [
    paragraph([{ type: 'quux', text: 'x' }]),
    paragraph([{ type: 'text', text: '' }]),
    paragraph([{ content: [] }]),
    paragraph([{ type: 'doc', content: [] }]),
    paragraph([{ type: 'text', text: 'x', marks: [{ type: 'blink' }] }]),
    paragraph([{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 42 } }] }]),
  ]
  for (const [index, richText] of bad.entries()) {
    const id = `shape:bad_${index}`
    expect(record_authorize({ guest: null, prev: null, next: shape_with(id, richText) },
      context)).toEqual({ kind: 'refused' })
    expect(record_authorize(
      { guest: guest_sam, prev: null, next: shape_with(id, richText) }, context,
    )).toEqual({ kind: 'refused' })
  }

  const held = shape_with(seed.shape_sam.id, valid)
  const stamped = { ...held, meta: seed.shape_sam.meta }
  const updated = { ...held, meta: seed.shape_sam.meta, props: { ...held.props, richText: bad[0] } }
  expect(record_authorize(
    { guest: guest_sam, prev: stamped, next: updated }, context,
  )).toEqual({ kind: 'refused' })
})

test('guest shapes refuse live data and board state metadata', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: (id) => by_id.get(id),
    guest_shapes_count: () => 0,
    canvas_records_count: () => seed.records.length,
  }
  const metas: readonly Record<string, unknown>[] = [
    { widget: { kind: 'header', feed: 'runs', sql: 'SELECT 1' } },
    { bind: { feed: 'runs', sql: 'SELECT 1' } },
    { view_anchor: { id: 'spot', label: 'Spot', home: true } },
    { state_defaults: { window: 'attacker' } },
  ]
  for (const [index, meta] of metas.entries()) {
    const created = geo_record(`shape:g_data_${index}`, 'Data', meta)
    expect(record_authorize({ guest: guest_sam, prev: null, next: created }, context)).toEqual({
      kind: 'refused',
    })
    const held = geo_record(seed.shape_sam.id, 'Mine', { guest: guest_sam })
    const updated = geo_record(seed.shape_sam.id, 'Mine', { ...meta, guest: guest_sam }, 30)
    expect(record_authorize({ guest: guest_sam, prev: held, next: updated }, context)).toEqual({
      kind: 'refused',
    })
  }
})

test('guest shape writes refuse hidden marks that the draft path refuses', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: (id) => by_id.get(id),
    guest_shapes_count: () => 0,
    canvas_records_count: () => seed.records.length,
  }
  for (const mark of ['\u061c', '\u202e', '\u2066', '\u{e0041}', '\x07']) {
    const created = geo_record('shape:g_hidden', `safe${mark}text`)
    expect(record_authorize({ guest: guest_sam, prev: null, next: created }, context)).toEqual({
      kind: 'refused',
    })
    const held = geo_record('shape:g_hidden', 'Mine', { guest: guest_sam })
    const updated = geo_record('shape:g_hidden', `safe${mark}text`, { guest: guest_sam }, 30)
    expect(record_authorize({ guest: guest_sam, prev: held, next: updated }, context)).toEqual({
      kind: 'refused',
    })
    const noted = geo_record('shape:g_hidden', 'Plain', { note: `safe${mark}text` })
    expect(record_authorize({ guest: guest_sam, prev: null, next: noted }, context)).toEqual({
      kind: 'refused',
    })
  }
  const linked = geo_record('shape:g_link', 'Read')
  const href = `https://x.test/\u202epath`
  const marked_link = {
    ...linked,
    props: {
      ...linked.props,
      richText: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Read', marks: [{ type: 'link', attrs: { href } }] }],
          },
        ],
      },
    },
  }
  expect(record_authorize({ guest: guest_sam, prev: null, next: marked_link }, context)).toEqual({
    kind: 'refused',
  })

  const plain_meta = geo_record('shape:g_key', 'Plain')
  const keyed = { ...plain_meta, meta: { ['\u202enote']: 'hidden' } }
  expect(record_authorize({ guest: guest_sam, prev: null, next: keyed }, context)).toEqual({
    kind: 'refused',
  })
  const plain = geo_record('shape:g_plain_words', 'Hello \u{1f469}\u200d\u{1f4bb} there')
  expect(record_authorize({ guest: guest_sam, prev: null, next: plain }, context).kind).toBe(
    'stamped',
  )
  const owner_mark = geo_record('shape:owner_marked', 'Owner \u202e words', {}, 30)
  expect(record_authorize({ guest: null, prev: null, next: owner_mark }, context)).toEqual({
    kind: 'kept',
    record: owner_mark,
  })
})

test('record_authorize refuses a guest shape parented to itself', async () => {
  const { record_authorize } = await load_canvas_rules()
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: () => undefined,
    guest_shapes_count: () => 0,
    canvas_records_count: () => 2,
  }
  const self_parent = { ...geo_record('shape:guest_self', 'Loop'), parentId: 'shape:guest_self' }
  expect(record_authorize({ guest: guest_sam, prev: null, next: self_parent }, context)).toEqual({
    kind: 'refused',
  })
  const on_page = geo_record('shape:guest_page', 'Box')
  expect(record_authorize({ guest: guest_sam, prev: null, next: on_page }, context).kind).toBe(
    'stamped',
  )
  const a = { ...geo_record('shape:a_cycle', 'A', { guest: guest_sam }), parentId: 'shape:b_cycle' }
  const b = { ...geo_record('shape:b_cycle', 'B', { guest: guest_sam }), parentId: 'shape:a_cycle' }
  const cycle_by_id = new Map<string, CanvasRecord>([
    [a.id, a],
    [b.id, b],
  ])
  const cycle_context: RecordAuthContext = { ...context, record_get: (id) => cycle_by_id.get(id) }
  expect(record_authorize({ guest: guest_sam, prev: b, next: b }, cycle_context)).toEqual({
    kind: 'refused',
  })
})

test('guest shapes refuse view metadata while owner shapes keep it', async () => {
  const { record_authorize } = await load_canvas_rules()
  const context: RecordAuthContext = {
    session: session_a,
    ...strict_media(),
    record_get: () => undefined,
    guest_shapes_count: () => 0,
    canvas_records_count: () => 2,
  }
  const mark = { view: { on_tap: { control: 'stage', value: 'build' } } }
  const guest_marked = geo_record('shape:g_view', 'View', mark)
  expect(record_authorize({ guest: guest_sam, prev: null, next: guest_marked }, context)).toEqual({
    kind: 'refused',
  })
  const owner_marked = geo_record('shape:o_view', 'View', mark)
  expect(record_authorize({ guest: null, prev: null, next: owner_marked }, context)).toEqual({
    kind: 'kept',
    record: owner_marked,
  })
})

test('record_authorize refuses guest binding cycles while allowing deletes', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const arrow_a = { ...geo_record('shape:arrow_a', 'A', { guest: guest_sam }), type: 'arrow' }
  const arrow_b = { ...geo_record('shape:arrow_b', 'B', { guest: guest_sam }), type: 'arrow' }
  const by_id = new Map<string, CanvasRecord>(seed.records.map((rec) => [rec.id, rec]))
  by_id.set(arrow_a.id, arrow_a)
  by_id.set(arrow_b.id, arrow_b)
  const base = {
    session: session_a,
    ...strict_media(),
    record_get: (id: string) => by_id.get(id),
    guest_shapes_count: () => 2,
    canvas_records_count: () => seed.records.length,
  }
  const self_bound = binding_record('binding:self_cycle', arrow_a.id, arrow_a.id)
  expect(record_authorize({ guest: guest_sam, prev: null, next: self_bound }, base)).toEqual({
    kind: 'refused',
  })
  const a_to_b = binding_record('binding:a_to_b', arrow_a.id, arrow_b.id)
  const b_to_a = binding_record('binding:b_to_a', arrow_b.id, arrow_a.id)
  const cycle = {
    ...base,
    bindings_from: (id: string) => (id === arrow_b.id ? [b_to_a] : []),
  }
  expect(record_authorize({ guest: guest_sam, prev: null, next: a_to_b }, cycle)).toEqual({
    kind: 'refused',
  })
  const graph_cycle = {
    ...base,
    binding_graph: () => new Map([[arrow_b.id, [b_to_a]]]),
  }
  expect(record_authorize({ guest: guest_sam, prev: null, next: a_to_b }, graph_cycle)).toEqual({
    kind: 'refused',
  })
  expect(record_authorize({ guest: guest_sam, prev: b_to_a, next: null }, cycle)).toEqual({
    kind: 'kept',
    record: b_to_a,
  })
  let scanned = 0
  const full = {
    ...base,
    canvas_records_count: () => canvas_records_count_max,
    bindings_from: () => {
      scanned += 1
      return []
    },
  }
  const cap_bound = binding_record('binding:cap_cycle', arrow_a.id, arrow_b.id)
  expect(record_authorize({ guest: guest_sam, prev: null, next: cap_bound }, full)).toEqual({
    kind: 'refused',
  })
  expect(scanned).toBe(0)
  const valid = binding_record('binding:valid', arrow_a.id, seed.shape_owner_target.id)
  expect(record_authorize({ guest: guest_sam, prev: null, next: valid }, base)).toEqual({
    kind: 'kept',
    record: valid,
  })
})

test('an owner sync cannot activate a planted guest stamp without a minted source', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const by_id = new Map(seed.records.map((rec) => [rec.id, rec]))
  const base = {
    session: session_a,
    ...strict_media(),
    record_get: (id: string) => by_id.get(id),
    guest_shapes_count: () => 0,
    canvas_records_count: () => seed.records.length,
  }
  const copied = geo_record('shape:owner_copy', 'Box', { guest: guest_sam })
  expect(record_authorize({ guest: null, prev: null, next: copied }, base)).toEqual({
    kind: 'kept',
    record: copied,
  })
  const planted = { ...base, minted_guest_present: () => true }
  expect(record_authorize({ guest: null, prev: null, next: copied }, planted)).toEqual({
    kind: 'kept',
    record: { ...copied, meta: {} },
  })
  expect(shape_guest_stamp(copied)).toEqual(guest_sam)
  const plain = geo_record('shape:owner_plain', 'Box')
  by_id.set(plain.id, plain)
  const injected = geo_record(plain.id, 'Box', { guest: guest_sam })
  expect(record_authorize({ guest: null, prev: plain, next: injected }, base)).toEqual({
    kind: 'kept',
    record: { ...injected, meta: {} },
  })
  const preserved = geo_record(seed.shape_sam.id, 'Edited', { guest: guest_sam })
  expect(
    record_authorize({ guest: null, prev: seed.shape_sam, next: preserved }, base),
  ).toEqual({ kind: 'kept', record: preserved })
})

test('deleting the last remaining page is refused', async () => {
  const { record_authorize } = await load_canvas_rules()
  const { seed } = canvas_rules_rows(fixture_env)
  const base = {
    session: session_a,
    ...strict_media(),
    record_get: () => undefined,
    guest_shapes_count: () => 0,
    canvas_records_count: () => 2,
  } as unknown as RecordAuthContext
  expect(record_authorize({ guest: null, prev: seed.page_extra, next: null }, base)).toEqual({
    kind: 'refused',
  })
  const renamed = { ...seed.page_extra, name: 'Renamed' }
  expect(record_authorize({ guest: null, prev: seed.page_extra, next: renamed }, base)).toEqual({
    kind: 'kept',
    record: renamed,
  })
  const roomy = { ...base, canvas_records_count: () => seed.records.length }
  expect(record_authorize({ guest: null, prev: seed.page_extra, next: null }, roomy)).toEqual({
    kind: 'kept',
    record: seed.page_extra,
  })
})

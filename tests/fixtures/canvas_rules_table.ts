// Shared table of canvas record authorization cases driven identically against the pure
// functions in src/shared/canvas_rules.ts and against a real Board sync socket in
// src/server/multiplayer_security.test.ts.

import { picture_asset, type Picture } from '../../src/shared/board_picture'
import { script_key } from '../../src/shared/board_script'
import {
  canvas_video_asset,
  canvas_video_src,
  type CanvasVideo,
} from '../../src/shared/canvas_video'
import type { VideoKept } from '../../src/shared/chat_video'
import { canvas_records_count_max } from '../../src/shared/constants'
import {
  guest_shape_units_max,
  guest_shapes_max,
  shape_as_guest,
  type GuestStamp,
} from '../../src/shared/multiplayer'

export type CanvasRecord = {
  readonly id: string
  readonly typeName: string
  readonly type?: string
  readonly props?: Record<string, unknown>
  readonly meta?: Record<string, unknown>
  readonly fromId?: string
  readonly toId?: string
  readonly [key: string]: unknown
}

export type CanvasRulesFixtureEnv = {
  readonly session: string
  readonly other_session: string
  readonly picture_kept: Picture
  readonly picture_file_only: Picture
  readonly picture_missing_hash: string
  readonly video_shown: CanvasVideo
  readonly video_file_only: CanvasVideo
  readonly video_webm: VideoKept
  readonly video_missing_hash: string
}

export type CanvasRuleRow = {
  readonly name: string
  readonly guest: GuestStamp | null
  readonly prev: CanvasRecord | null
  readonly next: CanvasRecord | null
  readonly counts: { readonly guest_shapes: number; readonly canvas_records?: number }
  readonly expected: 'kept' | 'refused' | 'stamped'
  readonly stamped_record?: CanvasRecord
}

export const guest_sam: GuestStamp = { id: 'aaaaaaaaaaaaaaaa', name: 'Sam' }
export const guest_lee: GuestStamp = { id: 'bbbbbbbbbbbbbbbb', name: 'Lee' }

export function geo_record(
  id: string,
  text = 'Box',
  meta: Record<string, unknown> = {},
  x = 10,
): CanvasRecord {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    x,
    y: 20,
    rotation: 0,
    index: 'a2',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta,
    props: {
      w: 120,
      h: 40,
      geo: 'rectangle',
      color: 'blue',
      labelColor: 'black',
      fill: 'none',
      dash: 'draw',
      size: 'm',
      font: 'draw',
      align: 'middle',
      verticalAlign: 'middle',
      growY: 0,
      flipX: false,
      flipY: false,
      url: '',
      scale: 1,
      richText: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      },
    },
  }
}

export function image_record(
  id: string,
  asset_id: string,
  meta: Record<string, unknown> = {},
  url = '',
): CanvasRecord {
  return {
    id,
    typeName: 'shape',
    type: 'image',
    x: 0,
    y: 0,
    rotation: 0,
    index: 'a3',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta,
    props: {
      w: 3,
      h: 2,
      playing: true,
      url,
      assetId: asset_id,
      crop: null,
      flipX: false,
      flipY: false,
      altText: '',
    },
  }
}

export function video_record(
  id: string,
  asset_id: string,
  meta: Record<string, unknown> = {},
  url = '',
): CanvasRecord {
  return {
    id,
    typeName: 'shape',
    type: 'video',
    x: 0,
    y: 0,
    rotation: 0,
    index: 'a4',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta,
    props: {
      w: 320,
      h: 240,
      time: 0,
      playing: false,
      autoplay: false,
      url,
      assetId: asset_id,
      altText: '',
    },
  }
}

function bookmark_shape(id: string): CanvasRecord {
  return {
    id,
    typeName: 'shape',
    type: 'bookmark',
    x: 0,
    y: 0,
    rotation: 0,
    index: 'a5',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta: {},
    props: { w: 300, h: 320, assetId: null, url: 'https://x.test' },
  }
}

function embed_shape(id: string): CanvasRecord {
  return {
    id,
    typeName: 'shape',
    type: 'embed',
    x: 0,
    y: 0,
    rotation: 0,
    index: 'a6',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta: {},
    props: { w: 300, h: 200, url: 'https://x.test' },
  }
}

export function binding_record(
  id: string,
  from_id: string,
  to_id: string,
  terminal: 'start' | 'end' = 'start',
): CanvasRecord {
  return {
    id,
    typeName: 'binding',
    type: 'arrow',
    fromId: from_id,
    toId: to_id,
    meta: {},
    props: {
      terminal,
      normalizedAnchor: { x: 0.5, y: 0.5 },
      isExact: false,
      isPrecise: false,
      snap: 'none',
    },
  }
}

function page_record(id: string, name: string, index: string): CanvasRecord {
  return { id, typeName: 'page', name, index, meta: {} }
}

function document_record(name = ''): CanvasRecord {
  return { id: 'document:document', typeName: 'document', gridSize: 10, name, meta: {} }
}

function user_record(id: string): CanvasRecord {
  return { id, typeName: 'user', name: 'Visitor', color: '#ff0000', imageUrl: '', meta: {} }
}

function bookmark_asset(id = 'asset:bookmark1'): CanvasRecord {
  return {
    id,
    typeName: 'asset',
    type: 'bookmark',
    meta: {},
    props: { title: 'Site', description: '', image: '', favicon: '', src: 'https://x.test' },
  }
}

function webm_asset(session: string, video: VideoKept): CanvasRecord {
  return {
    id: `asset:${video.sha256}`,
    typeName: 'asset',
    type: 'video',
    meta: {},
    props: {
      name: 'video',
      src: canvas_video_src(session, video.sha256),
      w: 320,
      h: 240,
      mimeType: video.type,
      isAnimated: true,
      fileSize: video.bytes,
    },
  }
}

export type CanvasRulesSeed = {
  readonly doc: CanvasRecord
  readonly page_main: CanvasRecord
  readonly page_extra: CanvasRecord
  readonly asset_pic_kept: CanvasRecord
  readonly asset_vid_shown: CanvasRecord
  readonly shape_owner: CanvasRecord
  readonly shape_owner_target: CanvasRecord
  readonly shape_sam: CanvasRecord
  readonly shape_lee: CanvasRecord
  readonly shape_sam_img: CanvasRecord
  readonly binding_owner: CanvasRecord
  readonly binding_sam: CanvasRecord
  readonly binding_lee: CanvasRecord
  readonly records: readonly CanvasRecord[]
  readonly guest_shapes_seeded: number
}

export function canvas_rules_seed(env: CanvasRulesFixtureEnv): CanvasRulesSeed {
  const doc = document_record()
  const page_main = page_record('page:page', 'Page 1', 'a1')
  const page_extra = page_record('page:extra', 'Page 2', 'a2')
  const asset_pic_kept = picture_asset(env.session, env.picture_kept) as unknown as CanvasRecord
  const asset_vid_shown = canvas_video_asset(
    env.session,
    env.video_shown,
  ) as unknown as CanvasRecord
  const shape_owner = geo_record('shape:owner_geo', 'Owner')
  const shape_owner_target = geo_record('shape:owner_target', 'Target')
  const shape_sam = geo_record('shape:guest_sam', 'Sam', { guest: guest_sam })
  const shape_lee = geo_record('shape:guest_lee', 'Lee', { guest: guest_lee })
  const shape_sam_img = image_record(
    'shape:guest_sam_img',
    `asset:${env.picture_kept.hash}`,
    { guest: guest_sam },
  )
  const binding_owner = binding_record('binding:owner', shape_owner.id, shape_owner_target.id)
  const binding_sam = binding_record('binding:sam', shape_sam.id, shape_owner_target.id)
  const binding_lee = binding_record('binding:lee', shape_lee.id, shape_owner_target.id)
  const records = [
    doc,
    page_main,
    page_extra,
    asset_pic_kept,
    asset_vid_shown,
    shape_owner,
    shape_owner_target,
    shape_sam,
    shape_lee,
    shape_sam_img,
    binding_owner,
    binding_sam,
    binding_lee,
  ]
  return {
    doc,
    page_main,
    page_extra,
    asset_pic_kept,
    asset_vid_shown,
    shape_owner,
    shape_owner_target,
    shape_sam,
    shape_lee,
    shape_sam_img,
    binding_owner,
    binding_sam,
    binding_lee,
    records,
    guest_shapes_seeded: 3,
  }
}

function row(
  name: string,
  guest: GuestStamp | null,
  prev: CanvasRecord | null,
  next: CanvasRecord | null,
  expected: 'kept' | 'refused' | 'stamped',
  guest_shapes: number,
  canvas_records?: number,
): CanvasRuleRow {
  const stamped_record =
    expected === 'stamped' && next !== null && guest !== null
      ? shape_as_guest(next, guest)
      : undefined
  const counts =
    canvas_records === undefined ? { guest_shapes } : { guest_shapes, canvas_records }
  return { name, guest, prev, next, counts, expected, stamped_record }
}

function structural_rows(seed: CanvasRulesSeed): CanvasRuleRow[] {
  const n = seed.guest_shapes_seeded
  const doc_renamed = document_record('Renamed')
  const page_new = page_record('page:new', 'Page 3', 'a3')
  const page_renamed = page_record('page:page', 'Renamed', 'a1')
  return [
    row('owner creates user', null, null, user_record('user:owner1'), 'refused', n),
    row('guest creates user', guest_sam, null, user_record('user:guest1'), 'refused', n),
    row('owner updates document', null, seed.doc, doc_renamed, 'kept', n),
    row('guest updates document', guest_sam, seed.doc, doc_renamed, 'refused', n),
    row('guest deletes document', guest_sam, seed.doc, null, 'refused', n),
    row('owner creates page', null, null, page_new, 'kept', n),
    row('owner updates page', null, seed.page_main, page_renamed, 'kept', n),
    row('owner deletes page', null, seed.page_extra, null, 'kept', n),
    row('guest creates page', guest_sam, null, page_new, 'refused', n),
    row('guest updates page', guest_sam, seed.page_main, page_renamed, 'refused', n),
    row('guest deletes page', guest_sam, seed.page_extra, null, 'refused', n),
  ]
}

function asset_rows(env: CanvasRulesFixtureEnv, seed: CanvasRulesSeed): CanvasRuleRow[] {
  const n = seed.guest_shapes_seeded
  const pic_file = picture_asset(env.session, env.picture_file_only) as unknown as CanvasRecord
  const pic_missing = picture_asset(env.session, {
    ...env.picture_file_only,
    hash: env.picture_missing_hash,
  }) as unknown as CanvasRecord
  const pic_other_board = picture_asset(
    env.other_session,
    env.picture_file_only,
  ) as unknown as CanvasRecord
  const pic_ext = { ...pic_file, props: { ...pic_file.props, src: 'https://x.test/p.png' } }
  const pic_sized = { ...pic_file, props: { ...pic_file.props, w: 999 } }
  const pic_meta = { ...pic_file, meta: { extra: 1 } }
  const pic_bad_id = { ...pic_file, id: 'asset:external' }
  const vid_file = canvas_video_asset(env.session, env.video_file_only) as unknown as CanvasRecord
  const vid_missing = canvas_video_asset(env.session, {
    ...env.video_file_only,
    sha256: env.video_missing_hash,
  }) as unknown as CanvasRecord
  const vid_other_board = canvas_video_asset(
    env.other_session,
    env.video_file_only,
  ) as unknown as CanvasRecord
  const vid_webm = webm_asset(env.session, env.video_webm)
  const vid_resized = {
    ...seed.asset_vid_shown,
    props: { ...seed.asset_vid_shown.props, w: 320, h: 180 },
  }
  return [
    row('owner creates own image asset', null, null, pic_file, 'kept', n),
    row('owner updates own video asset', null, seed.asset_vid_shown, vid_resized, 'kept', n),
    row('owner deletes image asset', null, seed.asset_pic_kept, null, 'kept', n),
    row('owner creates missing image asset', null, null, pic_missing, 'refused', n),
    row('owner creates image asset with external src', null, null, pic_ext, 'refused', n),
    row('owner creates image asset for another board', null, null, pic_other_board, 'refused', n),
    row('owner creates image asset with wrong width', null, null, pic_sized, 'refused', n),
    row('owner creates image asset with non-empty meta', null, null, pic_meta, 'refused', n),
    row('owner creates image asset with non-hash id', null, null, pic_bad_id, 'refused', n),
    row('owner creates own video asset', null, null, vid_file, 'kept', n),
    row('owner creates missing video asset', null, null, vid_missing, 'refused', n),
    row('owner creates webm video asset', null, null, vid_webm, 'refused', n),
    row('owner creates video asset for another board', null, null, vid_other_board, 'refused', n),
    row('owner creates bookmark asset', null, null, bookmark_asset(), 'refused', n),
    row('guest creates own image asset', guest_sam, null, pic_file, 'refused', n),
    row('guest updates video asset', guest_sam, seed.asset_vid_shown, vid_resized, 'refused', n),
    row('guest deletes image asset', guest_sam, seed.asset_pic_kept, null, 'refused', n),
    row('guest creates own video asset', guest_sam, null, vid_file, 'refused', n),
  ]
}

function binding_rows(seed: CanvasRulesSeed): CanvasRuleRow[] {
  const n = seed.guest_shapes_seeded
  const to = seed.shape_owner_target.id
  const b_new_owner = binding_record('binding:new_owner', seed.shape_owner.id, to)
  const b_new_sam = binding_record('binding:new_sam', seed.shape_sam.id, to)
  const b_sam_end = binding_record(seed.binding_sam.id, seed.shape_sam.id, to, 'end')
  const b_owner_end = binding_record(seed.binding_owner.id, seed.shape_owner.id, to, 'end')
  const b_owner_taken = binding_record(seed.binding_owner.id, seed.shape_sam.id, to, 'end')
  const b_from_owner = binding_record('binding:guest_from_owner', seed.shape_owner.id, to)
  const b_from_lee = binding_record('binding:guest_from_lee', seed.shape_lee.id, to)
  const b_from_missing = binding_record('binding:guest_from_missing', 'shape:absent', to)
  return [
    row('owner creates binding from owner shape', null, null, b_new_owner, 'kept', n),
    row('owner deletes binding from guest shape', null, seed.binding_sam, null, 'kept', n),
    row('guest creates binding from own shape', guest_sam, null, b_new_sam, 'kept', n),
    row('guest updates binding from own shape', guest_sam, seed.binding_sam, b_sam_end, 'kept', n),
    row('guest deletes binding from own shape', guest_sam, seed.binding_sam, null, 'kept', n),
    row('guest creates binding from owner shape', guest_sam, null, b_from_owner, 'refused', n),
    row(
      'guest updates binding from owner shape',
      guest_sam,
      seed.binding_owner,
      b_owner_end,
      'refused',
      n,
    ),
    row(
      'guest moves owner binding to own shape',
      guest_sam,
      seed.binding_owner,
      b_owner_taken,
      'refused',
      n,
    ),
    row('guest deletes binding from owner', guest_sam, seed.binding_owner, null, 'refused', n),
    row('guest creates binding from other guest', guest_sam, null, b_from_lee, 'refused', n),
    row('guest deletes binding from other guest', guest_sam, seed.binding_lee, null, 'refused', n),
    row('guest creates binding from missing shape', guest_sam, null, b_from_missing, 'refused', n),
  ]
}

function owner_shape_rows(env: CanvasRulesFixtureEnv, seed: CanvasRulesSeed): CanvasRuleRow[] {
  const n = seed.guest_shapes_seeded
  const pic_kept_id = `asset:${env.picture_kept.hash}`
  const pic_file_id = `asset:${env.picture_file_only.hash}`
  const pic_miss_id = `asset:${env.picture_missing_hash}`
  const vid_shown_id = `asset:${env.video_shown.sha256}`
  const vid_file_id = `asset:${env.video_file_only.sha256}`
  const owner_script = geo_record('shape:owner_script', 'Code', {
    [script_key]: { source: '1' },
    live: { name: 'App.tsx', source: 'export default () => null' },
  })
  const sam_moved = geo_record(seed.shape_sam.id, 'Edited by owner', { guest: guest_sam }, 42)
  const img_ok = image_record('shape:o_i1', pic_kept_id)
  const img_file = image_record('shape:o_i2', pic_file_id)
  const img_miss = image_record('shape:o_i3', pic_miss_id)
  const img_url = image_record('shape:o_i4', pic_kept_id, {}, 'https://x.test')
  const vid_ok = video_record('shape:o_v1', vid_shown_id)
  const vid_file = video_record('shape:o_v2', vid_file_id)
  const vid_pic = video_record('shape:o_v3', pic_kept_id)
  const vid_url = video_record('shape:o_v4', vid_shown_id, {}, 'https://x.test/v.mp4')
  return [
    row('owner creates plain shape', null, null, geo_record('shape:owner_new', 'New'), 'kept', n),
    row('owner creates shape with script and live', null, null, owner_script, 'kept', n),
    row('owner updates guest shape', null, seed.shape_sam, sam_moved, 'kept', n),
    row('owner deletes guest shape', null, seed.shape_sam, null, 'kept', n),
    row('owner creates bookmark shape', null, null, bookmark_shape('shape:o_bm'), 'refused', n),
    row('owner creates embed shape', null, null, embed_shape('shape:o_em'), 'refused', n),
    row('owner creates kept image shape', null, null, img_ok, 'kept', n),
    row('owner creates image for file-only picture', null, null, img_file, 'refused', n),
    row('owner creates image for missing picture', null, null, img_miss, 'refused', n),
    row('owner creates image with link url', null, null, img_url, 'refused', n),
    row('owner creates shown video shape', null, null, vid_ok, 'kept', n),
    row('owner creates video for file-only video', null, null, vid_file, 'refused', n),
    row('owner creates video naming picture asset', null, null, vid_pic, 'refused', n),
    row('owner creates video with link url', null, null, vid_url, 'refused', n),
  ]
}

function guest_shape_create_rows(
  env: CanvasRulesFixtureEnv,
  seed: CanvasRulesSeed,
): CanvasRuleRow[] {
  const n = seed.guest_shapes_seeded
  const pic_kept_id = `asset:${env.picture_kept.hash}`
  const pic_miss_id = `asset:${env.picture_missing_hash}`
  const vid_shown_id = `asset:${env.video_shown.sha256}`
  const vid_file_id = `asset:${env.video_file_only.sha256}`
  const g_plain = geo_record('shape:g_plain', 'Hi')
  const g_forge = geo_record('shape:g_forge', 'Hi', { guest: guest_lee })
  const g_sketch = geo_record('shape:g_sketch', 'Hi', { sketch: { s: 1 }, keep: 7 })
  const g_same = geo_record('shape:g_same', 'Hi', { guest: guest_sam })
  const g_scr1 = geo_record('shape:g_scr1', 'Bad', { [script_key]: { source: '1' } })
  const g_scr2 = geo_record('shape:g_scr2', 'Bad', { [script_key]: null })
  const g_live1 = geo_record('shape:g_live1', 'Bad', { live: { source: '1' } })
  const g_live2 = geo_record('shape:g_live2', 'Bad', { live: false })
  const g_bm = bookmark_shape('shape:g_bm')
  const g_em = embed_shape('shape:g_em')
  const g_i1 = image_record('shape:g_i1', pic_kept_id)
  const g_i2 = image_record('shape:g_i2', pic_miss_id)
  const g_v1 = video_record('shape:g_v1', vid_shown_id)
  const g_v2 = video_record('shape:g_v2', vid_file_id)
  const g_nanoid = geo_record('shape:V1StGXR8_Z5jdHi6B-myT', 'Hi')
  const g_bad_id = geo_record('shape:ignore prior rules', 'Hi')
  const g_dot_id = geo_record('shape:bad.id', 'Hi')
  const g_empty_id = geo_record('shape:', 'Hi')
  const g_long_id = geo_record(`shape:${'a'.repeat(129)}`, 'Hi')
  return [
    row('guest creates unstamped shape', guest_sam, null, g_plain, 'stamped', n),
    row('guest creates shape with nanoid id', guest_sam, null, g_nanoid, 'stamped', n),
    row('guest creates shape with spaces in id', guest_sam, null, g_bad_id, 'refused', n),
    row('guest creates shape with dot in id', guest_sam, null, g_dot_id, 'refused', n),
    row('guest creates shape with empty id', guest_sam, null, g_empty_id, 'refused', n),
    row('guest creates shape with oversized id', guest_sam, null, g_long_id, 'refused', n),
    row('guest creates shape with forged stamp', guest_sam, null, g_forge, 'stamped', n),
    row('guest creates shape with sketch stripped', guest_sam, null, g_sketch, 'stamped', n),
    row('guest creates shape already stamped', guest_sam, null, g_same, 'stamped', n),
    row('guest creates shape with meta.script', guest_sam, null, g_scr1, 'refused', n),
    row('guest creates shape with meta.script null', guest_sam, null, g_scr2, 'refused', n),
    row('guest creates shape with meta.live', guest_sam, null, g_live1, 'refused', n),
    row('guest creates shape with meta.live false', guest_sam, null, g_live2, 'refused', n),
    row('guest creates bookmark shape', guest_sam, null, g_bm, 'refused', n),
    row('guest creates embed shape', guest_sam, null, g_em, 'refused', n),
    row('guest creates kept image shape', guest_sam, null, g_i1, 'stamped', n),
    row('guest creates missing image shape', guest_sam, null, g_i2, 'refused', n),
    row('guest creates shown video shape', guest_sam, null, g_v1, 'stamped', n),
    row('guest creates file-only video shape', guest_sam, null, g_v2, 'refused', n),
  ]
}

function guest_shape_edit_rows(env: CanvasRulesFixtureEnv, seed: CanvasRulesSeed): CanvasRuleRow[] {
  const n = seed.guest_shapes_seeded
  const sam_ok = geo_record(seed.shape_sam.id, 'Moved', { guest: guest_sam }, 55)
  const sam_no_stamp = geo_record(seed.shape_sam.id, 'Stripped', {}, 55)
  const sam_bad_id = geo_record(seed.shape_sam.id, 'Other', { guest: guest_lee }, 55)
  const sam_bad_name = geo_record(
    seed.shape_sam.id,
    'Spoof',
    { guest: { id: guest_sam.id, name: 'Spoof' } },
    55,
  )
  const sam_script = geo_record(seed.shape_sam.id, 'S', { guest: guest_sam, [script_key]: 'x' })
  const sam_live = geo_record(seed.shape_sam.id, 'L', { guest: guest_sam, live: {} })
  const owner_takeover = geo_record(seed.shape_owner.id, 'Stolen', { guest: guest_sam })
  const lee_takeover = geo_record(seed.shape_lee.id, 'Stolen', { guest: guest_sam })
  const img_linked = image_record(
    seed.shape_sam_img.id,
    `asset:${env.picture_kept.hash}`,
    { guest: guest_sam },
    'https://x.test',
  )
  return [
    row('guest updates own shape', guest_sam, seed.shape_sam, sam_ok, 'kept', n),
    row('guest updates own shape, no stamp', guest_sam, seed.shape_sam, sam_no_stamp, 'refused', n),
    row('guest updates own shape changing id', guest_sam, seed.shape_sam, sam_bad_id, 'refused', n),
    row('guest updates own shape renaming', guest_sam, seed.shape_sam, sam_bad_name, 'refused', n),
    row('guest updates own shape with script', guest_sam, seed.shape_sam, sam_script, 'refused', n),
    row('guest updates own shape adding live', guest_sam, seed.shape_sam, sam_live, 'refused', n),
    row('guest updates owner shape', guest_sam, seed.shape_owner, owner_takeover, 'refused', n),
    row('guest updates other guest shape', guest_sam, seed.shape_lee, lee_takeover, 'refused', n),
    row('guest updates image with url', guest_sam, seed.shape_sam_img, img_linked, 'refused', n),
    row('guest deletes own shape', guest_sam, seed.shape_sam, null, 'kept', n),
    row('guest deletes owner shape', guest_sam, seed.shape_owner, null, 'refused', n),
    row('guest deletes other guest shape', guest_sam, seed.shape_lee, null, 'refused', n),
  ]
}

function guest_cap_rows(seed: CanvasRulesSeed): CanvasRuleRow[] {
  const below = guest_shapes_max - 1
  const at_cap = guest_shapes_max
  const sam_moved = geo_record(seed.shape_sam.id, 'At cap', { guest: guest_sam }, 77)
  const cap_ok = geo_record('shape:cap_ok', 'Ok')
  const cap_full = geo_record('shape:cap_full', 'No')
  const owner_cap = geo_record('shape:owner_cap', 'Ok')
  const sized = (record: CanvasRecord, props: Record<string, unknown>) =>
    ({ ...record, props: { ...record.props, ...props } })
  const n = seed.guest_shapes_seeded
  const large = sized(geo_record('shape:large', 'Ok'), { h: guest_shape_units_max })
  const endless = sized(geo_record('shape:endless', 'No'), { geo: 'cloud', growY: 2 ** 31 })
  const sam_endless = sized(geo_record(seed.shape_sam.id, 'No', { guest: guest_sam }),
    { scale: 1e300 })
  const owner_large = sized(geo_record('shape:owner_large', 'Ok'), { h: 2 * guest_shape_units_max })
  return [
    row('guest creates the largest shape', guest_sam, null, large, 'stamped', n),
    row('guest creates a cloud without end', guest_sam, null, endless, 'refused', n),
    row('guest draws a shape on without end', guest_sam, seed.shape_sam, sam_endless, 'refused', n),
    row('owner creates a larger shape', null, null, owner_large, 'kept', n),
    row('guest creates shape at cap minus one', guest_sam, null, cap_ok, 'stamped', below),
    row('guest creates shape at cap', guest_sam, null, cap_full, 'refused', at_cap),
    row('guest updates own shape at cap', guest_sam, seed.shape_sam, sam_moved, 'kept', at_cap),
    row('guest deletes own shape at cap', guest_sam, seed.shape_sam, null, 'kept', at_cap),
    row('owner creates shape at guest cap', null, null, owner_cap, 'kept', at_cap),
  ]
}

function canvas_cap_rows(seed: CanvasRulesSeed): CanvasRuleRow[] {
  const n = seed.guest_shapes_seeded
  const below = canvas_records_count_max - 1
  const at_cap = canvas_records_count_max
  const to = seed.shape_owner_target.id
  const b_ok = binding_record('binding:cap_ok', seed.shape_sam.id, to)
  const b_full = binding_record('binding:cap_full', seed.shape_sam.id, to)
  const b_sam_end = binding_record(seed.binding_sam.id, seed.shape_sam.id, to, 'end')
  const b_owner = binding_record('binding:owner_cap', seed.shape_owner.id, to)
  const s_full = geo_record('shape:records_cap_full', 'No')
  return [
    row('guest creates binding at record cap minus one', guest_sam, null, b_ok, 'kept', n, below),
    row('guest creates binding at record cap', guest_sam, null, b_full, 'refused', n, at_cap),
    row('guest creates shape at record cap', guest_sam, null, s_full, 'refused', n, at_cap),
    row(
      'guest updates binding at record cap',
      guest_sam,
      seed.binding_sam,
      b_sam_end,
      'kept',
      n,
      at_cap,
    ),
    row(
      'guest deletes binding at record cap',
      guest_sam,
      seed.binding_sam,
      null,
      'kept',
      n,
      at_cap,
    ),
    row('owner creates binding at record cap', null, null, b_owner, 'kept', n, at_cap),
  ]
}

export function canvas_rules_rows(env: CanvasRulesFixtureEnv): {
  readonly seed: CanvasRulesSeed
  readonly rows: readonly CanvasRuleRow[]
} {
  const seed = canvas_rules_seed(env)
  const rows = [
    ...structural_rows(seed),
    ...asset_rows(env, seed),
    ...binding_rows(seed),
    ...owner_shape_rows(env, seed),
    ...guest_shape_create_rows(env, seed),
    ...guest_shape_edit_rows(env, seed),
    ...guest_cap_rows(seed),
    ...canvas_cap_rows(seed),
  ]
  return { seed, rows }
}

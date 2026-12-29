import { assert } from './assert'

export const native_marker_key = 'native_revision'
export const native_trail_key = 'native_revision_trail'

export const native_trail_max = 8

export type NativeMarker = { readonly sequence: number; readonly reverts: number | null }
export type NativeTrail = readonly NativeMarker[]

export const native_route_scene = 'native/scene'
export const native_route_edit = 'native/edit'
export const native_route_revert = 'native/revert'

export const scene_operations_max = 800
export const scene_placeholder_pattern = /^(shape|binding|page):new-[A-Za-z0-9_-]{1,64}$/
export const scene_minted_pattern = /^(shape|binding|page):edit-/
export const native_edit_bytes_max = 1024 * 1024 + 4096
export const native_revert_bytes_max = 256

export const native_request_id_pattern = /^[A-Za-z0-9_-]{8,64}$/

export function native_marker_read(meta: unknown): NativeMarker | null {
  if (typeof meta !== 'object' || meta === null) return null

  return revision_read((meta as Record<string, unknown>)[native_marker_key])
}

function revision_read(value: unknown): NativeMarker | null {
  if (typeof value !== 'object' || value === null) return null

  const { sequence, reverts } = value as { sequence?: unknown; reverts?: unknown }

  if (!sequence_valid(sequence)) return null

  if (reverts !== null && !sequence_valid(reverts)) return null

  if (reverts !== null && reverts >= sequence) return null

  const marker = { sequence, reverts: reverts as number | null }
  assert(marker.sequence >= 1, 'a marker names a revision')
  assert(marker.reverts === null || marker.reverts < marker.sequence, 'a revert is newer')
  return marker
}

export function native_trail_read(meta: unknown, marker: NativeMarker): NativeTrail | null {
  if (typeof meta !== 'object' || meta === null) return null

  const value = (meta as Record<string, unknown>)[native_trail_key]

  if (!Array.isArray(value) || value.length === 0 || value.length > native_trail_max) return null

  const trail: NativeMarker[] = []

  for (const item of value) {
    const revision = revision_read(item)
    const previous = trail[trail.length - 1]

    if (revision === null) return null

    if (previous !== undefined && revision.sequence !== previous.sequence + 1) return null

    trail.push(revision)
  }

  const last = trail[trail.length - 1]
  assert(last !== undefined, 'a trail that was read is not empty')
  assert(trail.length <= native_trail_max, 'a trail is bounded')

  if (last.sequence !== marker.sequence || last.reverts !== marker.reverts) return null

  return trail
}

export function native_trail_write(retained: NativeTrail, marker: NativeMarker): NativeTrail {
  assert(sequence_valid(marker.sequence), 'a trail ends at a revision')

  const trail: NativeMarker[] = [{ sequence: marker.sequence, reverts: marker.reverts }]

  for (let i = retained.length - 1; i >= 0 && trail.length < native_trail_max; i--) {
    const revision = retained[i]
    const next = trail[0]
    assert(revision !== undefined && next !== undefined, 'both ends of the step exist')

    if (revision.sequence !== next.sequence - 1) break

    trail.unshift({ sequence: revision.sequence, reverts: revision.reverts })
  }

  assert(trail.length >= 1 && trail.length <= native_trail_max, 'a trail is bounded')
  assert(trail[trail.length - 1]?.sequence === marker.sequence, 'a trail ends at its marker')
  return trail
}

export function sequence_valid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

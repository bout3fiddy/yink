import { assert } from './assert'
import { board_id_pattern, board_query } from './board_session'
import { canvas_video_shape_problem } from './canvas_video'

export const path_picture = '/api/picture'
export const picture_route = 'picture'

export const picture_bytes_max = 8 * 1024 * 1024
export const picture_base64_max = Math.ceil(picture_bytes_max / 3) * 4
export const picture_edge_max = 8192
export const picture_pixels_max = 32 * 1024 * 1024
export const pictures_page_max = 64
export const pictures_count_max = 1024
export const pictures_bytes_max = 512 * 1024 * 1024
export const picture_hash_pattern = /^[0-9a-f]{64}$/

export type Picture = { hash: string; width: number; height: number; bytes: number }

export type PictureAsset = ReturnType<typeof picture_asset>

export const picture_asset_id = (hash: string) => `asset:${hash}`

export function picture_hash_of(asset_id: unknown): string | null {
  if (typeof asset_id !== 'string' || !asset_id.startsWith('asset:')) return null

  const hash = asset_id.slice('asset:'.length)
  return picture_hash_pattern.test(hash) ? hash : null
}

export function picture_src(session: string, hash: string): string {
  assert(board_id_pattern.test(session), 'a picture belongs to one board')
  assert(picture_hash_pattern.test(hash), 'a picture is named by its hash')
  return `${path_picture}?${board_query(session)}&hash=${hash}`
}

export const picture_copy_width_min = 64
export const picture_copy_param = 'w'

export function picture_copy_width(width: number, drawn_px: number): number | null {
  assert(Number.isInteger(width) && width >= 1, 'a picture has a width')
  assert(!Number.isNaN(drawn_px), 'a picture is drawn over some width')
  const wanted = Math.max(picture_copy_width_min, Math.ceil(drawn_px))
  const copy = 2 ** Math.ceil(Math.log2(wanted))
  assert(copy >= wanted && copy >= picture_copy_width_min, 'a copy shows all that is drawn')
  return copy < width ? copy : null
}

export function picture_copy_proper(width: number, copy: number): boolean {
  assert(Number.isInteger(width) && width >= 1, 'a picture has a width')
  const min = picture_copy_width_min
  assert(min > 0 && (min & (min - 1)) === 0, 'the narrowest copy is a power of two')
  const power = Number.isInteger(copy) && copy > 0 && (copy & (copy - 1)) === 0
  return power && copy >= min && copy < width
}

export function picture_src_drawn(src: string, width: number, drawn_px: number): string {
  assert(src.startsWith(`${path_picture}?`), 'a copy is of a picture the board keeps')
  const copy = picture_copy_width(width, drawn_px)
  assert(copy === null || picture_copy_proper(width, copy), 'a page asks for a copy a board makes')
  return copy === null ? src : `${src}&${picture_copy_param}=${copy}`
}

export function picture_asset(session: string, picture: Picture) {
  assert(picture.width >= 1 && picture.height >= 1, 'a picture has a size')
  assert(picture.bytes >= 1 && picture.bytes <= picture_bytes_max, 'a picture is bounded')
  return {
    id: picture_asset_id(picture.hash),
    typeName: 'asset' as const,
    type: 'image' as const,
    props: {
      name: 'picture',
      src: picture_src(session, picture.hash),
      w: picture.width,
      h: picture.height,
      mimeType: 'image/png',
      isAnimated: false,
      fileSize: picture.bytes,
    },
    meta: {},
  }
}

export function picture_asset_proper(record: unknown, session: string, picture: Picture): boolean {
  assert(picture_hash_pattern.test(picture.hash), 'the picture is one the board keeps')
  assert(board_id_pattern.test(session), 'a record is judged for one board')
  const own = picture_asset(session, picture)
  const offered = record as Partial<PictureAsset> | null

  if (typeof offered !== 'object' || offered === null || offered.id !== own.id) return false

  if (offered.typeName !== 'asset' || offered.type !== 'image') return false

  if (typeof offered.meta !== 'object' || offered.meta === null) return false

  if (Object.keys(offered.meta).length !== 0) return false

  const props = offered.props as Record<string, unknown> | undefined
  const keys = Object.keys(own.props) as (keyof typeof own.props)[]
  return (
    typeof props === 'object' &&
    props !== null &&
    Object.keys(props).length === keys.length &&
    keys.every((key) => props[key] === own.props[key])
  )
}

export const shape_types_foreign = ['bookmark', 'embed'] as const

export function picture_shape_problem(
  shape: { type?: unknown; props?: unknown; id?: unknown },
  kept: (hash: string) => boolean,
  partial = false,
  shown: (hash: string) => boolean = () => false,
): string | null {
  assert(typeof kept === 'function', 'the board says which pictures it keeps')
  assert(typeof shape === 'object' && shape !== null, 'a shape is a record')

  if ((shape_types_foreign as readonly unknown[]).includes(shape.type)) {
    return `${String(shape.id)}: a board holds no ${String(shape.type)}`
  }

  if (shape.type === 'video') return canvas_video_shape_problem(shape, shown, partial)

  if (shape.type !== 'image') return null

  const props = (shape.props ?? {}) as { assetId?: unknown; url?: unknown }
  const hash = picture_hash_of(props.assetId)
  const unnamed = partial && props.assetId === undefined

  if (!unnamed && (hash === null || !kept(hash))) {
    return `${String(shape.id)}: an image names a picture this board keeps, as asset:<sha256>`
  }

  if (props.url !== undefined && props.url !== '') {
    return `${String(shape.id)}: a picture on a board is not a link`
  }

  return null
}

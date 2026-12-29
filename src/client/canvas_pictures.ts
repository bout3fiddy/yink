import { createShapeId, defaultHandleExternalTextContent, type Editor, type TLAsset } from 'tldraw'
import { assert } from '../shared/assert'
import {
  path_picture,
  picture_asset,
  picture_bytes_max,
  picture_hash_pattern,
  type Picture,
} from '../shared/board_picture'
import { board_query } from '../shared/board_session'
import { picture_shrink } from '../shared/picture_fit'
import { page_write } from './page_generation'
import {
  bytes_base64, native_png, picture_measure, PictureError, picture_resizer,
} from './picture_attach'

const edge_max = 4096
const pixels_max = 12_000_000
const attempts_max = 6
const view_share = 0.8

const unreadable = () => new PictureError('Cannot read this picture. Choose another.')

type Size = { width: number; height: number }

export function picture_drawn_size(width: number, height: number, shrink = 1): Size | null {
  assert(shrink > 0 && shrink <= 1, 'a picture is only ever made smaller')

  if (![width, height].every((side) => Number.isFinite(side) && side >= 1)) return null

  const by_area = Math.sqrt(pixels_max / (width * height))
  const fit = Math.min(1, edge_max / Math.max(width, height), by_area)
  const size = {
    width: Math.max(1, Math.floor(width * fit * shrink)),
    height: Math.max(1, Math.floor(height * fit * shrink)),
  }
  assert(size.width <= edge_max && size.height <= edge_max, 'a drawn picture is within the limits')
  return size
}

async function decoded(file: Blob): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = URL.createObjectURL(file)

  try {
    await image.decode()
  } catch {
    throw unreadable()
  } finally {
    URL.revokeObjectURL(image.src)
  }

  return image
}

export async function picture_png(file: Blob): Promise<Uint8Array> {
  const source = await picture_measure(file)
  let original: Promise<HTMLImageElement> | undefined
  const resize = picture_resizer(file, async (size) => {
    original ??= decoded(file)
    return native_png(file, size, await original)
  })
  let shrink = 1

  for (let attempt = 0; attempt < attempts_max; attempt++) {
    const size = picture_drawn_size(source.width, source.height, shrink)

    if (size === null) throw unreadable()

    const blob = await resize(size)
    const png = new Uint8Array(await blob.arrayBuffer())

    if (png.byteLength <= picture_bytes_max) return png

    shrink = picture_shrink(shrink, png.byteLength, picture_bytes_max)
  }

  throw new PictureError('This picture has too much detail for the board. Choose a simpler one.')
}

export async function picture_keep(
  session: string,
  png: Uint8Array,
  page: string,
): Promise<Picture> {
  assert(png.byteLength > 0 && png.byteLength <= picture_bytes_max, 'a picture is bounded')
  assert(page.startsWith('page:'), 'a picture goes on a page')
  const response = await page_write(`${path_picture}?${board_query(session)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ png: bytes_base64(png), page }),
  }).catch(() => null)
  const body = (await response?.json().catch(() => null)) as Partial<Picture> | null
  const { hash, width, height, bytes } = body ?? {}

  if (response?.status === 409) {
    const page_full = (body as { code?: unknown } | null)?.code === 'page_pictures_full'
    const page_message = 'This page is full of pictures. Put it on another page, then try again.'
    const board_message = 'The board is full of pictures. Remove one, then try again.'
    throw new PictureError(page_full ? page_message : board_message)
  }

  if (!response?.ok || typeof hash !== 'string' || !picture_hash_pattern.test(hash)) {
    throw new PictureError('The board did not keep this picture. Try again.')
  }

  if (!Number.isInteger(width) || !Number.isInteger(height) || bytes !== png.byteLength) {
    throw new PictureError('The board did not keep this picture. Try again.')
  }

  return { hash, width: width as number, height: height as number, bytes }
}

type Point = { x: number; y: number }

export function picture_place(editor: Editor, session: string, picture: Picture, at?: Point) {
  const asset = picture_asset(session, picture) as unknown as TLAsset
  const view = editor.getViewportPageBounds()
  const room = { w: view.w * view_share, h: view.h * view_share }
  const share = Math.min(1, room.w / picture.width, room.h / picture.height)
  const w = picture.width * share
  const h = picture.height * share
  const centre = at ?? view.center
  const id = createShapeId()
  assert(w > 0 && h > 0, 'a placed picture has a size')
  editor.run(() => {
    if (!editor.getAsset(asset.id)) editor.createAssets([asset])

    const props = { assetId: asset.id, w, h }
    editor.createShape({ id, type: 'image', x: centre.x - w / 2, y: centre.y - h / 2, props })
  })
  return id
}

export async function picture_add(
  editor: Editor,
  session: string,
  file: Blob,
  notice_show: (text: string) => void,
  at?: Point,
): Promise<void> {
  try {
    const pictured = file.type.startsWith('image/')

    if (!pictured) throw new PictureError('Only pictures can go on the board.')

    const picture = await picture_keep(session, await picture_png(file), editor.getCurrentPageId())
    picture_place(editor, session, picture, at)
  } catch (error) {
    if (!(error instanceof PictureError)) throw error

    notice_show(error.message)
  }
}

export async function picture_paste(
  editor: Editor,
  session: string,
  notice_show: (text: string) => void,
): Promise<void> {
  if (typeof navigator.clipboard?.read !== 'function') {
    return notice_show('Pasting needs the board on its secure link.')
  }

  let items: ClipboardItems

  try {
    items = await navigator.clipboard.read()
  } catch {
    return
  }

  for (const item of items) {
    const type = item.types.find((candidate) => candidate.startsWith('image/'))

    if (type === undefined) continue

    return picture_add(editor, session, await item.getType(type), notice_show)
  }

  notice_show('There is no picture to paste. Copy one first.')
}

export function canvas_pictures_install(
  editor: Editor,
  session: string,
  notice_show: (text: string) => void,
): () => void {
  editor.registerExternalContentHandler('files', async ({ files, point }) => {
    for (const file of files.slice(0, 4)) {
      await picture_add(editor, session, file, notice_show, point)
    }
  })
  editor.registerExternalContentHandler('svg-text', ({ text, point }) => {
    const file = new Blob([text], { type: 'image/svg+xml' })
    return picture_add(editor, session, file, notice_show, point)
  })
  editor.registerExternalContentHandler('url', ({ url, point }) => {
    return defaultHandleExternalTextContent(editor, { text: url, point })
  })
  editor.registerExternalContentHandler('embed', null)
  return () => {
    for (const kind of ['files', 'svg-text', 'url'] as const) {
      editor.registerExternalContentHandler(kind, null)
    }
  }
}

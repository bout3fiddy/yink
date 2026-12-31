import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { board_query } from '../shared/board_session'
import { crop_bytes_max, pictures_count_max } from '../shared/chat_crop'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import type { Options } from './commands'
import { failure, success } from './output'
import { file_forced, folder_forced } from './context_files'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'

const crop_unavailable = (message: string) =>
  failure('crop_unavailable', message, {
    action: 'fix_usage',
    command: 'yink whiteboard-crop --help',
  })

function crop_save(file: string, bytes: Buffer) {
  try {
    fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
    file_forced(file)
  } catch {
    return failure('crop_not_saved', 'The cropped image could not be saved.', {
      action: 'fix_usage',
      command: 'yink whiteboard-crop --out <file>',
    })
  }
  try {
    folder_forced(path.dirname(file))
  } catch {}
  return null
}

export async function download_crop(binding: Binding, options: Options) {
  const id = options.event

  if (!id || !/^[a-f0-9-]{36}$/.test(id) || !options.out) {
    return crop_unavailable('Supply the delivered event id and a new output file.')
  }

  const picture = options.picture ?? '1'

  if (!/^[1-9]\d?$/.test(picture) || Number(picture) > pictures_count_max) {
    return crop_unavailable(
      `Use --picture 1 to ${pictures_count_max}: which of the event's pictures.`,
    )
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const query = `${board_query(binding.session)}&event=${id}&picture=${picture}`
  const route = `${whiteboard_path}crop?${query}`
  let bytes: Buffer
  let sha256: string

  try {
    const reply = await fetch(`http://127.0.0.1:${port}${route}`, {
      headers: binding_headers(binding),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })

    const length = Number(reply.headers.get('content-length'))

    if (
      !reply.ok ||
      reply.headers.get('content-type') !== 'image/png' ||
      reply.headers.has('content-encoding') ||
      !Number.isInteger(length) ||
      length <= 0 ||
      length > crop_bytes_max
    ) {
      await reply.body?.cancel()
      return crop_unavailable(
        'No active crop for this binding and event. Never substitute the board image.',
      )
    }

    bytes = Buffer.from(await reply.arrayBuffer())
    sha256 = createHash('sha256').update(bytes).digest('hex')

    if (bytes.length !== length || sha256 !== reply.headers.get('x-crop-sha256')) {
      return crop_unavailable('Incomplete crop. Fetch the same event again.')
    }
  } catch {
    return crop_unavailable('The board did not answer. Fetch the same event again.')
  }

  const file = path.resolve(options.out)
  const unsaved = crop_save(file, bytes)
  if (unsaved !== null) return unsaved
  return success('crop_saved', `Saved the cropped image to ${file}.`, file, {
    session: binding.session,
    event: id,
    picture: Number(picture),
    path: file,
    bytes: bytes.length,
    sha256,
  })
}

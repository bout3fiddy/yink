import fs from 'node:fs'
import path from 'node:path'
import { board_query } from '../shared/board_session'
import { take_id_pattern } from '../shared/take'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request } from './board_client'
import type { Options } from './commands'
import { failure, success } from './output'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'
import { file_forced, folder_forced, temp_partial, temps_swept } from './context_files'

export async function download_take(binding: Binding, options: Options) {
  const id = options.take
  const refuse = (message: string) =>
    failure('take_unavailable', message, {
      action: 'fix_usage',
      command: 'yink whiteboard-take --help',
    })

  if (!id || !take_id_pattern.test(id) || !options.out) {
    return refuse('Supply the take id from the request and a new output file.')
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const route = `${whiteboard_path}take/read?${board_query(binding.session)}&take=${id}`
  const read = await api_request(port, route, null, binding_headers(binding))

  if (read.kind !== 'answer' || read.status !== 200 || read.body.id !== id) {
    return refuse('The board no longer keeps this take for this binding.')
  }

  const file = path.resolve(options.out)
  if (!take_saved(file, JSON.stringify(read.body))) {
    return failure('take_not_saved', 'The take could not be saved.', {
      action: 'fix_usage',
      command: 'yink whiteboard-take --out <file>',
    })
  }
  const phrases = Array.isArray(read.body.phrases) ? read.body.phrases.length : 0
  const shapes = Array.isArray(read.body.shapes) ? read.body.shapes.length : 0
  return success('take_saved', `Saved the take to ${file}.`, file, {
    session: binding.session,
    take: id,
    path: file,
    seconds: read.body.seconds,
    phrases_count: phrases,
    shapes_count: shapes,
  })
}

function take_saved(file: string, text: string): boolean {
  temps_swept(path.dirname(file), (base) => base === path.basename(file))
  const temporary = temp_partial(file)
  try {
    fs.rmSync(temporary, { force: true })
    fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
    file_forced(temporary)
    try {
      fs.linkSync(temporary, file)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const unsupported =
        ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(code ?? '')
      const kept = fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined
      if (unsupported && !kept) fs.renameSync(temporary, file)
      else {
        const staged = fs.lstatSync(temporary, { throwIfNoEntry: false }) !== undefined
        if (code !== 'ENOENT' || !staged) throw error
        fs.renameSync(temporary, file)
      }
    }
    fs.rmSync(temporary, { force: true })
    try {
      folder_forced(path.dirname(file))
    } catch {}
    return true
  } catch {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {}
    return false
  }
}

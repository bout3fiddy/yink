import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import {
  area_parse,
  area_valid,
  render_ids_count_max,
  render_route,
  shape_ids_parse,
  type RenderAsk,
} from '../shared/board_render'
import { board_query } from '../shared/board_session'
import { png_size } from '../shared/png'
import { page_id_pattern } from '../shared/take'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request, type ApiAnswer } from './board_client'
import { data_directory } from './board_process'
import {
  output_directory,
  output_directory_root,
  output_native_folders,
  session_find,
  stage_open,
  type Options,
} from './commands'
import { file_forced, folder_forced, folder_make, temp_partial, temps_swept } from './context_files'
import { outputs_prune, refusal } from './native_commands'
import { exit_codes, failure, success, type Outcome } from './output'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'

const render_help = 'yink whiteboard-render --help'

const render_asks_after_open_max = 3

const usage = (message: string) =>
  failure('usage_error', message, { action: 'fix_usage', command: render_help })

export function render_ask_of(options: Options): RenderAsk | Outcome {
  const { shapes, area, page } = options

  if ((shapes === undefined) === (area === undefined)) {
    return usage('Give --shapes <id,id,…> or --area=<x,y,w,h>, one of them.')
  }

  if (page !== undefined && (area === undefined || !page_id_pattern.test(page))) {
    return usage('Give --page <page:id> with --area, for the page the area is of.')
  }

  if (shapes !== undefined) {
    const ids = shape_ids_parse(shapes)
    const ask = ids && { shapes: ids }
    return ask ?? usage(`Give --shapes 1 to ${render_ids_count_max} shape ids, each once.`)
  }

  const box = area_parse(area!)
  const asked = box && { area: box, ...(page !== undefined && { page }) }
  return asked ?? usage('Give --area=<x,y,w,h> in page units, w and h above 0.')
}

export async function render_command(
  binding: Binding,
  options: Options,
  output_root = output_directory_root,
): Promise<Outcome> {
  const ask = render_ask_of(options)

  if ('kind' in ask) return ask

  const port = await board_port()

  if (typeof port !== 'number') return port

  let answer = await render_request(port, binding, ask)

  if (render_next(answer, 'initial') === 'settle') {
    return render_saved(answer, binding, options, output_root)
  }

  const stage = await stage_opened(binding, options.no_open)

  if (stage !== null) return stage

  for (let ask_count = 1; ask_count <= render_asks_after_open_max; ask_count += 1) {
    answer = await render_request(port, binding, ask)

    if (render_next(answer, 'opened') === 'settle') break
  }

  return render_saved(answer, binding, options, output_root)
}

function render_next(answer: ApiAnswer, phase: 'initial' | 'opened') {
  if (answer.kind !== 'answer') return 'settle'
  if (phase === 'initial' && answer.body.code === 'stage_closed') return 'open'
  if (phase === 'opened' && answer.body.code === 'render_not_ready') return 'retry'
  return 'settle'
}

function render_request(port: number, binding: Binding, ask: RenderAsk): Promise<ApiAnswer> {
  const route = `${whiteboard_path}${render_route}?${board_query(binding.session)}`
  return api_request(port, route, JSON.stringify(ask), binding_headers(binding))
}

async function stage_opened(binding: Binding, no_open: boolean): Promise<Outcome | null> {
  const found = await session_find(binding.session)

  if ('kind' in found) return found

  if (!no_open) return stage_open(found.status, false, false)

  return failure(
    'stage_closed',
    'The tab that renders the board is closed.',
    {
      action: 'ask_human',
      message: `Open ${found.status.stage_url} on the computer, then ask again.`,
    },
    exit_codes.not_ready,
  )
}

function render_saved(
  answer: ApiAnswer,
  binding: Binding,
  options: Options,
  output_root: string,
): Outcome {
  if (answer.kind !== 'answer' || answer.status !== 200) return render_refusal(answer)

  const { session, document_hash, bounds, scale, width, height, shapes, shapes_count } = answer.body
  const png = typeof answer.body.png === 'string' ? Buffer.from(answer.body.png, 'base64') : null
  const size = png && png_size(png)

  if (
    session !== binding.session ||
    size === null ||
    size.width_px !== width ||
    size.height_px !== height ||
    !area_valid(bounds) ||
    typeof scale !== 'number' ||
    !Array.isArray(shapes)
  ) {
    return failure('invalid_response', 'Unexpected response from the board.', {
      action: 'ask_human',
      message: 'Update the board and the CLI together.',
    })
  }

  const custom = options.out ?? null
  const file = path.resolve(custom ?? render_path(binding.session, output_root))
  if (custom === null) {
    try {
      folder_make(output_native_folders(binding.session, output_root), (held) => {
        png_write(path.join(held, path.basename(file)), png!)
      })
    } catch {
      return failure('render_not_saved', 'The rendered picture could not be saved.', {
        action: 'fix_usage',
        command: `${render_help.replace(' --help', '')} --out <file>`,
      })
    }
    outputs_prune(file, Date.now(), path.join(data_directory(), 'agents'))
  } else {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      png_write(file, png!)
    } catch {
      return failure('render_not_saved', 'The rendered picture could not be saved.', {
        action: 'fix_usage',
        command: `${render_help.replace(' --help', '')} --out <file>`,
      })
    }
  }
  const data = { path: file, session, document_hash, bounds, scale, width, height, shapes }
  const counted = { ...data, shapes_count }
  const counted_text = shapes_count === 1 ? '1 shape' : `${String(shapes_count)} shapes`
  const human = `Rendered ${counted_text}, ${width} by ${height} pixels, to ${file}`
  return success('render_saved', human, file, counted)
}

function render_refusal(answer: ApiAnswer): Outcome {
  const code = answer.kind === 'answer' ? answer.body.code : null
  const retry = `${render_help.replace(' --help', '')} --binding <file> … --json`

  if (code === 'render_not_ready' || code === 'stage_closed') {
    const message = code === 'stage_closed'
      ? 'The tab that renders the board is closed.'
      : 'The local tab did not render the picture in time.'
    return failure(code, message, { action: 'retry', command: retry }, exit_codes.not_ready)
  }

  if (code === 'area_empty') {
    const message = 'No shape lies in that area: it is free to draw in.'
    const next = { action: 'fix_usage' as const, command: render_help }
    return failure('area_empty', message, next, exit_codes.board_empty)
  }

  const refused = refusal(answer, render_help)
  const missing = answer.kind === 'answer' ? answer.body.missing : undefined

  if (refused.kind !== 'failure' || !Array.isArray(missing)) return refused

  return { ...refused, data: { missing: missing.slice(0, render_ids_count_max) } }
}

function render_path(session: string, output_root = output_directory_root): string {
  const directory = path.join(output_directory(session, output_root), 'native')
  const file = path.join(directory, `render-${Date.now()}-${process.pid}.png`)
  assert(path.isAbsolute(file), 'a picture path is absolute')
  return file
}

function png_write(file: string, png: Uint8Array): void {
  assert(png.byteLength > 0, 'a picture is never empty')
  temps_swept(path.dirname(file), (base) => base === path.basename(file))
  const partial = temp_partial(file)
  fs.rmSync(partial, { force: true })
  try {
    fs.writeFileSync(partial, png, { mode: 0o600, flag: 'wx' })
    file_forced(partial)
    fs.renameSync(partial, file)
    try {
      folder_forced(path.dirname(file))
    } catch {}
  } finally {
    fs.rmSync(partial, { force: true })
  }
  assert(fs.lstatSync(file).size === png.byteLength, 'the saved picture is whole')
}

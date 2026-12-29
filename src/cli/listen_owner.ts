import { parent_reader } from '../runtime/runtime'
import { fstatSync, readFileSync } from 'node:fs'

const parent_check_ms = 1000
const spawning_parent = process.ppid
export const owner_unavailable = 'session_owner_unavailable'

function parent_probe() {

  const live = parent_reader()

  if (live !== null) return live

  if (process.platform !== 'linux') throw Error(owner_unavailable)

  return {
    read: () => {

      const stat = readFileSync('/proc/self/stat', 'utf8')
      const match = /^ \S (\d+) /.exec(stat.slice(stat.lastIndexOf(')') + 1))

      if (!match) throw Error(owner_unavailable)

      return Number(match[1])
    },
    close: () => {},
  }
}

function watch_pipe(controller: AbortController) {
  const fd = fstatSync(0)

  if (!fd.isFIFO() && !fd.isSocket()) throw Error(owner_unavailable)

  const pipe = process.stdin
  const stop = () => controller.abort()
  const invalid = () => controller.abort(owner_unavailable)
  pipe.once('end', stop)
  pipe.once('error', invalid)
  pipe.once('data', invalid)
  pipe.resume()

  return () => {
    pipe.pause()
    pipe.off('end', stop)
    pipe.off('error', invalid)
    pipe.off('data', invalid)
  }
}

export function watch_owner(mode: 'pipe' | 'parent', controller: AbortController) {
  if (mode === 'pipe') return watch_pipe(controller)

  const probe = parent_probe()
  const check = () => {
    if (controller.signal.aborted) return

    try {
      if (spawning_parent <= 1 || probe.read() !== spawning_parent) controller.abort()
    } catch {
      controller.abort(owner_unavailable)
    }
  }

  check()
  const timer = setInterval(check, parent_check_ms)

  return () => {
    clearInterval(timer)
    probe.close()
  }
}

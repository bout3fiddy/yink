import { assert } from '../shared/assert'

export const engine_line_chars_max = 256 * 1024

export function lines(
  stream: NodeJS.ReadableStream,
  each: (message: Record<string, unknown>) => void,
  chars_max = Number.POSITIVE_INFINITY,
) {
  let buffered = ''
  let passing = false
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    let fresh = chunk

    if (passing) {
      const end = fresh.indexOf('\n')
      if (end < 0) return

      fresh = fresh.slice(end + 1)
      passing = false
    }

    buffered += fresh

    for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
      const line = buffered.slice(0, end).trim()
      buffered = buffered.slice(end + 1)

      if (line === '' || line.length > chars_max) continue
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }

      if (message && typeof message === 'object' && !Array.isArray(message)) {
        each(message as Record<string, unknown>)
      }
    }

    if (buffered.length > chars_max) {
      buffered = ''
      passing = true
    }

    assert(buffered.length <= chars_max, 'an unfinished line is held only up to its bound')
  })
}

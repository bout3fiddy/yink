import { assert } from '../shared/assert'

// The longest line a thinker or drawer may print that the host reads. A picture the
// agent looks at comes back to it whole, base64 in one line of 2 MB and more: kept whole, such
// lines left the host holding 150 MB more after days (2026-12-11), and the host reads no
// picture. A longer line is passed over to its end, unread.
export const engine_line_chars_max = 256 * 1024

// Each JSON line a child prints, parsed; a line that is not JSON is skipped, and so is one
// longer than chars_max, unread, to its end.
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

      // A failure keeping the work must reach the host, never pass as a bad JSON line.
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

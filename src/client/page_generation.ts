import { generation_header } from '../shared/generation'
import { page_holds } from './page_hold'

// Captured once, including the absence on older roots. Never upgrade a live page on reconnect.
export const page_generation =
  typeof document === 'undefined' ? undefined : document.documentElement.dataset.boardGeneration

// Something is on its way to the computer until it has answered.
let writing = 0
page_holds(() => writing > 0)

export function page_write(path: string, init: RequestInit): Promise<Response> {
  writing += 1
  return write_sent(path, init).finally(() => (writing -= 1))
}

async function write_sent(path: string, init: RequestInit): Promise<Response> {
  if (!page_generation) return fetch(path, init)

  const headers = new Headers(init.headers)
  headers.set(generation_header, page_generation)
  return fetch(path, { ...init, headers })
}

// Fetch resolves at the headers. An unread answer to each second of sound can keep a
// connection busy until the timeout. Give up the body as soon as the status is enough.
export function reply_unused(response: Response): void {
  void response.body?.cancel().catch(() => undefined)
}

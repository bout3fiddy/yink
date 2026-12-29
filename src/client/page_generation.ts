import { generation_header } from '../shared/generation'
import { page_holds } from './page_hold'

export const page_generation =
  typeof document === 'undefined' ? undefined : document.documentElement.dataset.boardGeneration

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

export function reply_unused(response: Response): void {
  void response.body?.cancel().catch(() => undefined)
}

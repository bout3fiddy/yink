// The pictures of a board's pages (src/shared/page_shots.ts). Asked for with no page, the board
// names the pages whose picture is current and the hash each is named by. Asked for a page and
// a hash, it rechecks the drawing before sending the picture. The URL is not a credential.
// Sent a page and a hash with a picture, it keeps it if that is what the page draws.

import { assert } from '../shared/assert'
import { document_hash_pattern } from '../shared/constants'
import { page_id_pattern } from '../shared/take'
import { page_shot_bytes_max, path_page_shots } from '../shared/page_shots'
import type { Board } from './board'
import { json_error, preview_put } from './http_body'
import { json_no_store } from './http_sessions'

type BoardWith = (run: (board: Board) => Response) => Response | Promise<Response>

export function page_shots_route(
  request: Request,
  url: URL,
  board_with: BoardWith,
  owner: () => boolean,
): Response | Promise<Response> {
  assert(url.pathname === path_page_shots, 'only the pictures of pages come here')
  const page = url.searchParams.get('page')
  const hash = url.searchParams.get('hash')

  if (page === null && hash === null && request.method === 'GET') {
    return board_with((board) => json_no_store({ pages: board.page_shots.fresh() }))
  }

  if (!page_id_pattern.test(page ?? '') || !document_hash_pattern.test(hash ?? '')) {
    return json_error(400, 'malformed_page', 'Name a page and the hash of its picture.')
  }

  assert(page !== null && hash !== null, 'a picture is named by its page and hash')

  if (request.method === 'GET') return board_with((board) => shot_get(board, page, hash))

  if (request.method !== 'PUT') return json_error(405, 'wrong_method', 'Use GET or PUT.')

  return preview_put(request, page_shot_bytes_max, owner, (bytes) =>
    board_with((board) => {
      const kept = board.page_shots.put(page, hash, bytes)
      if (kept === 'refused') return json_error(415, 'not_a_picture', 'Send a small PNG.')
      if (kept === 'stale') return json_error(409, 'page_changed', 'The page has changed since.')
      return new Response(null, { status: 204 })
    }),
  )
}

function shot_get(board: Board, page: string, hash: string): Response {
  assert(page_id_pattern.test(page), 'a picture belongs to one named page')
  const bytes = board.page_shots.get(page, hash)

  if (bytes === null) return json_error(404, 'no_picture', 'The board has no such picture.')

  assert(bytes.byteLength <= page_shot_bytes_max, 'a kept picture is bounded')
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'content-type': 'image/png',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
    },
  })
}

import { assert } from './assert'

const posts = ['/api/devices/pair', '/api/devices/cookie', '/api/direct', '/api/direct/more']

export function handshake_carries(method: string, path: string): boolean {
  assert(path.startsWith('/'), 'a path is absolute')
  const pathname = path.split('?')[0]!
  const board = pathname.startsWith('/api/') || pathname === '/sync'

  if (!board) return method === 'GET' || method === 'HEAD'

  assert(board, 'a board route is judged by the allowed meeting posts')
  return method === 'POST' && posts.includes(pathname)
}

import { expect, test } from 'bun:test'
import * as page from '@tldraw/sync'
import * as board from '@tldraw/sync-core'

test('the page and the board load one patched sync-core', () => {
  expect(page.TLSyncClient).toBe(board.TLSyncClient)
  expect(page.TLSocketRoom).toBe(board.TLSocketRoom)
  expect(board.TLSyncClient.toString()).toContain('lastCommittedClientClock')
})

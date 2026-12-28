import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feed_api_prefix } from '../shared/data_feed'
import { feed_route } from './http_feeds'
import { SqliteFeedStore } from './sqlite_feed'

async function request_with(body: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-http-feeds-test-'))
  const database = new Database(path.join(directory, 'live.sqlite'))
  database.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);')
  database.close()
  const store = new SqliteFeedStore(directory)
  try {
    const request = new Request(`http://localhost${feed_api_prefix}live/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    const response = await feed_route(request, new URL(request.url), store)
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  } finally {
    store.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

async function query_with(params: Record<string, unknown>) {
  return request_with(
    JSON.stringify({ queries: [{ id: 'q', sql: 'SELECT :active AS value', params }] }),
  )
}

test('query parameters outside string, finite number or null are refused', async () => {
  for (const params of [{ active: true }, { active: false }, { active: [1, 2] }, { active: {} }]) {
    expect((await query_with(params)).status).toBe(400)
  }
  const infinite =
    '{"queries":[{"id":"q","sql":"SELECT :active AS value","params":{"active":1e999}}]}'
  expect((await request_with(infinite)).status).toBe(400)
  const text = await query_with({ active: 'yes' })
  expect(text.status).toBe(200)
  expect((text.body.results as Record<string, unknown>).q).toEqual({
    ok: true,
    rows: [{ value: 'yes' }],
  })
  const number = await query_with({ active: 7 })
  expect(number.status).toBe(200)
  expect((number.body.results as Record<string, unknown>).q).toEqual({
    ok: true,
    rows: [{ value: 7 }],
  })
})

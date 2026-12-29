import { expect, test } from 'bun:test'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { lookup_error } from './http_body'

test('a damaged board refusal names its cause and a recovery step', async () => {
  const refused = lookup_error({
    kind: 'damaged',
    message: 'native.journal is damaged: header line is missing',
  })
  expect(refused.status).toBe(503)
  const body = await refused.json() as { code: string; message: string }
  expect(body.code).toBe('storage_damaged')
  expect(body.message.startsWith('native.journal is damaged: header line is missing.')).toBe(true)
  expect(body.message).not.toContain('missing Nothing')
  expect(body.message).toMatch(/restore|backup/i)
  expect(body.message.endsWith('or delete the board and start a new one.')).toBe(true)

  const tidy = await lookup_error({ kind: 'damaged', message: 'Missing board ab.\n\n  ' }).json() as
    { message: string }
  expect(tidy.message.startsWith('Missing board ab. Nothing')).toBe(true)
  expect(tidy.message).not.toContain('..')

  const bare = await lookup_error({ kind: 'damaged', message: '   ' }).json() as { message: string }
  expect(bare.message.startsWith('The board saved data is damaged. Nothing')).toBe(true)

  const long = await lookup_error({ kind: 'damaged', message: 'x'.repeat(241) }).json() as
    { message: string }
  expect(long.message.startsWith('The board saved data is damaged. Nothing')).toBe(true)

  const missing = lookup_error({ kind: 'not_found' })
  expect(missing.status).toBe(404)
  expect((await missing.json() as { code: string }).code).toBe('unknown_session')
})

test('the recovery a damaged board refusal offers works from the board list', async () => {
  const env = registry_environment_simulated(time_real)
  const registry = BoardRegistry.open(env)
  const made = registry.create('Damaged')
  expect(made.kind).toBe('created')
  if (made.kind !== 'created') return
  const id = made.session.id
  env.disk_board(id).write_atomic('native.journal', new Uint8Array([1, 2, 3, 4]))
  const lookup = registry.board(id)
  expect(lookup.kind).toBe('damaged')
  if (lookup.kind !== 'damaged') return
  const refusal = await lookup_error(lookup).json() as { message: string }
  expect(refusal.message).toMatch(/delete the board/i)
  expect(registry.remove(id)).toBe('removed')
  registry.destroy()
  const again = BoardRegistry.open(env)
  expect(again.board(id).kind).toBe('not_found')
  again.destroy()
})

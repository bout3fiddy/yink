import { expect, test } from 'bun:test'
import { board_name_clean } from './board_session'

test('a board name keeps at least one visible character', () => {
  for (const blank of [
    '\u2060',
    '\u2060\u2060\u2060',
    '\u200b',
    '\u200c',
    '\u200d',
    '\u00ad',
    '\u2800',
    '\ufffc',
    '\u{13441}',
    '\u{1d159}',
  ]) {
    expect(board_name_clean(blank, 80)).toBeNull()
  }
  expect(board_name_clean('  Payments   map ', 80)).toBe('Payments map')
  const emoji = 'Plan \u{1f469}\u200d\u{1f4bb}'
  expect(board_name_clean(emoji, 80)).toBe(emoji)
  expect(board_name_clean('\ud83d', 80)).toBe('\ud83d')
})

test('a name of only combining marks is not a name', () => {
  for (const mark of ['\u0301', '\u0301\u0301', ' \u0301 ', '\u200b\u0301', '\u0946']) {
    expect(board_name_clean(mark, 80)).toBeNull()
  }
  expect(board_name_clean('e\u0301clair', 80)).toBe('e\u0301clair')
  expect(board_name_clean('\u0928\u092e\u0938\u094d\u0924\u0947', 80)).toBe(
    '\u0928\u092e\u0938\u094d\u0924\u0947',
  )
})

// The name gate at its boundary: the routes that make and rename boards and projects refuse a
// name holding half a sign, which no file writes as it is, while ordinary emoji is still taken.
test('a board or project cannot be given a name holding half a sign', async () => {
  const { path_projects, path_projects_rename, path_sessions, path_sessions_rename } =
    await import('./constants')
  const { time_real } = await import('./time')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { BoardRegistry } = await import('../server/board_registry')
  const { projects_route } = await import('../server/http_projects')
  const { session_create_route, session_rename_route } = await import('../server/http_sessions')
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const post = async (path: string, body: Record<string, unknown>): Promise<Response> => {
    const text = JSON.stringify(body)
    const request = new Request(`http://127.0.0.1${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(text)),
      },
      body: text,
    })
    if (path === path_sessions) return session_create_route(request, registry)
    if (path === path_sessions_rename) return session_rename_route(request, registry)
    return projects_route(request, registry)
  }
  const said = async (response: Response) =>
    ((await response.json()) as { code?: string }).code

  try {
    const held = await post(path_sessions, { name: 'Ledger' })
    expect(held.status).toBe(200)
    const id = ((await held.json()) as { session: { id: string } }).session.id

    const half = 'Ledger\ud800approved'
    const created = await post(path_sessions, { name: half })
    expect(created.status).toBe(400)
    expect(await said(created)).toBe('invalid_name')

    const renamed = await post(path_sessions_rename, { session: id, name: half })
    expect(renamed.status).toBe(400)
    expect(await said(renamed)).toBe('invalid_name')
    expect((await post(path_sessions_rename, { session: id, name: '\ud83d' })).status).toBe(400)

    const project = await post(path_projects, { name: 'Ledger', parent: null })
    expect(project.status).toBe(200)
    const project_id = ((await project.json()) as { project: { id: string } }).project.id
    const filed = await post(path_projects, { name: half, parent: null })
    expect(filed.status).toBe(400)
    expect(await said(filed)).toBe('invalid_name')
    const renamed_back = await post(path_projects_rename, { project: project_id, name: half })
    expect(renamed_back.status).toBe(400)

    const emoji = 'Plan \u{1f469}\u200d\u{1f4bb}'
    const renamed_to_emoji = await post(path_sessions_rename, { session: id, name: emoji })
    expect(renamed_to_emoji.status).toBe(200)
    const renamed_project = await post(path_projects_rename, { project: project_id, name: emoji })
    expect(renamed_project.status).toBe(200)
  } finally {
    registry.destroy()
  }
})

test('a saved board name loses half a sign when the registry reads it', async () => {
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { BoardRegistry } = await import('../server/board_registry')
  const { envelope_decode, envelope_encode } = await import('../server/storage')
  const { board_label, board_unnamed } = await import('./board_session')
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const made = registry.create('Ledger')
  if (made.kind !== 'created') throw new Error(made.kind)
  const only = registry.create('Plan')
  if (only.kind !== 'created') throw new Error(only.kind)
  const id = made.session.id
  const only_id = only.session.id
  registry.close()

  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
  if (!decoded.ok) throw new Error(decoded.reason)
  const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  const edit = (one: string, name: string) => {
    json.sessions.find((session: { id: string }) => session.id === one).name = name
  }
  edit(id, 'Ledger\ud800')
  edit(only_id, '\ud800')
  const payload = new TextEncoder().encode(JSON.stringify(json))
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))

  const reopened = BoardRegistry.open(env)
  try {
    expect(reopened.find(id)?.name).toBe('Ledger')
    expect(board_label(reopened.find(id)!)).toBe('Ledger')
    expect(reopened.find(only_id)?.name).toBeNull()
    expect(board_label(reopened.find(only_id)!)).toBe(board_unnamed)
    expect(reopened.list().some((one) => /\p{Cs}/u.test(one.name ?? ''))).toBe(false)
  } finally {
    reopened.destroy()
  }
})

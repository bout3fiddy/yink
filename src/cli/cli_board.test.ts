// CLI board, assignment, project, media, protocol 4 and workflow integration tests.
import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { whiteboard_protocol } from '../shared/whiteboard'
import { port_free as disposable_port } from '../../tests/board_child'
import { cli, cli_from, cli_harness, protocol, type Json } from './cli_test_harness'

const { directory_create, daemon, draw, cleanup } = cli_harness()
afterEach(cleanup)

async function assignment_pair(board: Awaited<ReturnType<typeof daemon>>, owner: string) {
  const file = path.join(board.dir, owner)
  const link = () =>
    board.run('whiteboard-link', '--protocol', protocol, '--owner', owner, '--out', file)
  const linked = await link()
  expect(linked.code).toBe('linked')
  const session = String(linked.session)
  const base = `${board.origin}/api/whiteboard`

  // A page with the board's link: it reads and sends without any credential.
  const headers = { 'content-type': 'application/json' }
  const chat = async (id = session) => fetch(`${base}/chat?session=${id}`, { headers })
  const send = async (digit = '1') =>
    fetch(`${base}/event/v2?session=${session}`, {
      headers,
      method: 'POST',
      body: JSON.stringify({
        kind: 'sketch_notify',
        text: digit === '1' ? owner : `${owner} history`,
        request_id: `00000000-0001-7aaa-8000-00000000000${digit}`,
        include_sketch: false,
      }),
    })
  const hash = await draw(board, session)
  const prior = await (await send('0')).json()
  const poll = await board.run('whiteboard-poll', '--protocol', protocol, '--binding', file)
  expect(poll.events).toMatchObject([{ id: prior.id }])
  const ack = ['whiteboard-ack', '--binding', file, '--event', prior.id]
  expect((await board.run(...ack, '--state', 'received')).code).toBe('acknowledged')
  expect(
    (await board.run(...ack, '--state', 'updated', '--message', `Answered ${owner}`)).code,
  ).toBe('acknowledged')
  expect((await send()).status).toBe(200)

  // Rechecking an existing binding must not deliver a message to a nonexistent listener.
  expect((await link()).code).toBe('linked')
  const history = (await (await chat()).json()).items
  return { session, file, owner, chat, hash, send, history }
}

test('CLI selects by id and preserves both queues and pairing across restart', async () => {
  const board = await daemon()
  const { dir, run } = board
  const source = await assignment_pair(board, 'source')
  const target = await assignment_pair(board, 'target')
  expect(source.hash).not.toBe(target.hash)
  const ids = (await run('session-list')).sessions.map((item: Json) => item.id)
  expect(ids).toEqual(['default', source.session, target.session])
  const selection = ['--owner', source.owner, '--target', `${board.origin}/s/${target.session}`]
  const before = fs.readFileSync(path.join(dir, 'sessions.registry'))
  const plan = await run('whiteboard-inspect', ...selection)
  expect(plan.deliveries[0]).toMatchObject({ session: target.session, unpolled: 1, queued: 0 })
  expect(plan).toMatchObject({
    code: 'inspected',
    session: target.session,
    leave: source.session,
    displace: target.owner,
  })
  const out = path.join(dir, 'new-binding')
  const args = ['whiteboard-attach', ...selection, '--revision', plan.revision, '--out', out]

  for (const flags of [[], ['--leave', source.session], ['--displace', target.owner]]) {
    expect((await run(...args, ...flags)).code).toBe('confirmation_required')
  }

  expect(fs.readFileSync(path.join(dir, 'sessions.registry'))).toEqual(before)
  expect(fs.existsSync(out)).toBe(false)
  const confirm = ['--leave', source.session, '--displace', target.owner, '--interrupt', '~']
  const race = await Promise.all([
    run(...args, ...confirm),
    run(...args.slice(0, -1), path.join(dir, 'other-binding'), ...confirm),
  ])
  expect(race.map((r) => r.code).sort()).toEqual(['assignment_changed', 'attached'])
  const binding = race[0]!.code === 'attached' ? out : path.join(dir, 'other-binding')
  expect(race.find((r) => r.code === 'attached')).toEqual({
    status: 'success',
    code: 'attached',
    session: target.session,
  })
  expect(fs.statSync(binding).mode & 0o777).toBe(0o600)
  await run('stop')
  await board.start()
  const poll = (file: string) => run('whiteboard-poll', '--binding', file, '--protocol', protocol)

  for (const prior of [source, target]) {
    expect((await poll(prior.file)).code).toBe('not_authorized')
    expect((await run('status', '--session', prior.session)).document_hash).toBe(prior.hash)
  }

  const received = (await poll(binding)).events
  expect(received.map((event: Json) => event.text)).toEqual([target.owner])
  expect((await target.chat(source.session)).status).toBe(403)
  expect((await (await target.chat()).json()).items).toEqual(target.history)
  expect((await (await target.send()).json()).id).toBe(received[0].id)
  const pickup = ['--owner', 'new-host', '--target', source.session]
  const vacant = await run('whiteboard-inspect', ...pickup)
  expect(vacant).toMatchObject({ leave: null, displace: null })
  const third = path.join(dir, 'third')
  expect(
    (await run('whiteboard-attach', ...pickup, '--revision', vacant.revision, '--out', third,
      '--leave', '~', '--displace', '~', '--interrupt', '~')).code,
  ).toBe('attached')
  expect((await poll(third)).events.map((e: Json) => e.text)).toEqual(['source'])
  expect((await (await source.chat()).json()).items).toEqual(source.history)
  expect((await run('session-list')).sessions.map((item: Json) => item.id)).toEqual(ids)
}, 120_000)

test('a dead listener needs exact human confirmation, never replay of exposed work', async () => {
  const board = await daemon()
  const { dir, run } = board
  const old = await assignment_pair(board, 'old')
  expect((await old.send('2')).status).toBe(200)
  expect((await old.send('3')).status).toBe(200)
  const poll = (file: string) => run('whiteboard-poll', '--binding', file, '--protocol', protocol)
  const { events } = await poll(old.file)
  const select = ['--owner', 'incoming', '--target', old.session]
  const inspect = () => run('whiteboard-inspect', ...select)
  const out = path.join(dir, 'replacement')
  const initial = await inspect()
  const attach = (revision: string, interrupt: string) => run('whiteboard-attach', ...select,
    '--revision', revision, '--out', out, '--leave', '~', '--displace', old.owner,
    '--interrupt', interrupt)
  expect((await attach(initial.revision, '~')).code).toBe('event_in_flight')
  expect(initial.deliveries).toEqual([
    { session: old.session, queued: 3, unpolled: 0, received: 0, working: 0 },
  ])
  expect(initial.interrupted).toEqual(events.map((e: Json) => ({
    session: old.session, id: e.id, state: 'queued',
  })))
  expect(JSON.stringify(initial)).not.toContain('old history')

  // Even a repeat poll with no state transition means the listener may have come back.
  expect((await poll(old.file)).events).toHaveLength(3)
  expect((await attach(initial.revision, initial.recovery)).code).toBe('assignment_changed')
  const stale = await inspect()
  const unpolled = await (await old.send('4')).json()
  const history = async () => (await old.chat()).json()
  const before = await history()
  const plan = await inspect()
  expect(plan.deliveries[0].unpolled).toBe(1)

  for (const token of [stale.recovery, '0'.repeat(64)]) {
    expect((await attach(plan.revision, token)).code).toBe('assignment_changed')
    expect(await history()).toEqual(before)
    expect(fs.existsSync(out)).toBe(false)
  }

  expect((await attach(plan.revision, plan.recovery)).code).toBe('attached')
  await run('stop')
  await board.start()
  const late = ['whiteboard-ack', '--binding', old.file, '--event', events[0].id]
  expect((await run(...late, '--state', 'received')).code).toBe('not_authorized')
  const after = await history()
  expect(after.answers_count).toBe(before.answers_count)
  expect(after.items).toHaveLength(before.items.length)
  expect(after.items[0]).toEqual(before.items[0])

  for (const i of [1, 2, 3]) {
    expect(after.items[i]).toEqual({
      ...before.items[i],
      state: 'failed',
      status: 'Interrupted by handoff',
    })
    expect(after.items[i].reply).toBeNull()
    expect(after.items[i].answer_seq).toBeNull()
  }

  expect(after.items[4]).toEqual(before.items[4])
  expect((await (await old.send()).json()).id).toBe(events[0].id)
  const fresh = await (await old.send('5')).json()
  expect((await poll(out)).events.map((e: Json) => e.id)).toEqual([unpolled.id, fresh.id])
}, 60_000)

test('a project files boards without changing them, and survives a restart', async () => {
  const board = await daemon()
  const { run } = board
  const tempo = (await run('project-create', '--name', 'Tempo')).project.id
  const inside = (await run('session-create', '--name', 'FastBridge', '--project', tempo)).session
  const loose = (await run('session-create', '--name', 'testing board')).session
  expect(await run('project-list')).toMatchObject({
    projects: [{ id: tempo, name: 'Tempo', boards: [inside.id] }],
    loose: [loose.id, 'default'],
  })
  expect(await run('session-move', '--session', loose.id, '--project', tempo)).toMatchObject({
    code: 'session_moved',
    project: { id: tempo, boards: [loose.id, inside.id] },
  })
  expect(await run('session-move', '--session', inside.id, '--loose')).toMatchObject({
    code: 'session_moved',
    project: null,
  })
  expect((await run('session-move', '--session', inside.id)).code).toBe('usage_error')
  const both = ['--project', tempo, '--loose']
  expect((await run('session-move', '--session', inside.id, ...both)).code).toBe('usage_error')
  const unknown = ['--session', inside.id, '--project', 'f'.repeat(16)]
  expect((await run('session-move', ...unknown)).code).toBe('unknown_project')
  expect((await run('project-create')).code).toBe('usage_error')

  // The boards are the boards they were: same ids, names and addresses.
  const sessions = (await run('session-list')).sessions
  expect(sessions.map((s: Json) => [s.id, s.name])).toEqual([
    ['default', null],
    [inside.id, 'FastBridge'],
    [loose.id, 'testing board'],
  ])

  expect((await run('stop')).code).toBe('stopped')
  await board.start()
  expect((await run('project-list')).projects).toMatchObject([{ id: tempo, boards: [loose.id] }])
}, 60_000)

test('a project goes inside another and back to the top, never inside itself', async () => {
  const { run } = await daemon()
  const work = (await run('project-create', '--name', 'Work')).project.id
  const tempo = (await run('project-create', '--name', 'Tempo', '--in', work)).project
  expect(tempo).toMatchObject({ name: 'Tempo', parent: work })
  const inside = (await run('session-create', '--name', 'FastBridge', '--project', tempo.id))
  expect((await run('project-list')).projects).toMatchObject([
    { id: tempo.id, parent: work, boards: [inside.session.id] },
    { id: work, boards: [] },
  ])

  const into_itself = ['--project', work, '--in', tempo.id]
  expect((await run('project-move', ...into_itself)).code).toBe('project_inside')
  expect(await run('project-move', '--project', tempo.id, '--top')).toMatchObject({
    code: 'project_moved',
    project: { id: tempo.id },
  })
  expect((await run('project-list')).projects[0].parent).toBeUndefined()
  expect(await run('project-move', '--project', work, '--in', tempo.id)).toMatchObject({
    project: { id: work, parent: tempo.id },
  })
  expect((await run('project-move', '--project', work)).code).toBe('usage_error')
  const unknown = ['--project', work, '--in', 'f'.repeat(16)]
  expect((await run('project-move', ...unknown)).code).toBe('unknown_project')
  const nowhere = ['--name', 'X', '--in', 'f'.repeat(16)]
  expect((await run('project-create', ...nowhere)).code).toBe('unknown_project')
}, 60_000)

test('inspect accepts an exact id or local stage, never a label or arbitrary URL', async () => {
  const { run, port } = await daemon()
  const first = await run('session-create', '--name', 'Notes')
  const second = await run('session-create', '--name', 'Notes')
  const list = (await run('session-list')).sessions.filter((s: Json) => s.name === 'Notes')
  expect(list.map((s: Json) => s.id)).toEqual([first.session.id, second.session.id])
  expect(list.map((s: Json) => s.label)).toEqual(list.map((s: Json) => `Notes (${s.id})`))
  const inspect = (target: string) =>
    run('whiteboard-inspect', '--owner', 'next', '--target', target)
  expect((await inspect(list[1].stage_url)).session).toBe(second.session.id)
  const stage = `/s/${second.session.id}`

  for (const target of [
    'Notes',
    `https://example.invalid${stage}`,
    `http://localhost:0${stage}`,
    `http://localhost:${port}${stage}/draw`,
    `${list[1].stage_url}#pair=ignored`,
    `${list[1].stage_url}?session=${first.session.id}`,
  ]) {
    expect((await inspect(target)).code).toBe('usage_error')
  }

  expect((await inspect('default')).code).toBe('personal_board')
  expect((await inspect('ffffffffffffffff')).code).toBe('unknown_session')
  await run('stop')
  expect((await inspect(second.session.id)).code).toBe('not_running')
  expect((await run('status')).code).toBe('not_running')
}, 30_000)

async function host_link() {
  const { dir, run, origin, start } = await daemon()
  const file = path.join(dir, 'private', 'binding.json')
  const args = ['whiteboard-link', '--protocol', protocol, '--owner', 'cli-test', '--out', file]
  const linked = await run(...args)
  expect(linked).toMatchObject({ code: 'linked', native: true, protocol: whiteboard_protocol })
  const { session } = linked
  const binding = fs.readFileSync(file, 'utf8')
  expect(JSON.stringify(linked)).not.toContain(JSON.parse(binding).token)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  const bound = (action: string, ...fields: string[]) =>
    run(`whiteboard-${action}`, '--binding', file, ...fields)
  return { dir, run, origin, start, file, args, session, binding, bound }
}

test('explicit relink distinguishes a deleted board from a rejected host key', async () => {
  const { file, args, run, session, binding, origin, bound } = await host_link()
  const wrong = JSON.stringify({ ...JSON.parse(binding), token: '0'.repeat(64) })
  fs.writeFileSync(file, wrong)
  expect((await run(...args)).code).toBe('not_authorized')
  expect(fs.readFileSync(file, 'utf8') === wrong).toBe(true)
  fs.writeFileSync(file, binding)

  const removed = await fetch(`${origin}/api/sessions/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session }),
  })
  expect(removed.status).toBe(200)
  expect((await bound('poll', '--protocol', protocol)).code).toBe('not_authorized')

  const result = await run(...args)
  expect(result).toMatchObject({
    status: 'failure',
    code: 'binding_session_missing',
    session,
    exit_code: 1,
    next_action: { action: 'ask_human' },
  })
  expect(result.next_action.message).toContain('new private binding path')
  expect(JSON.stringify(result).includes(JSON.parse(binding).token)).toBe(false)
  expect(fs.readFileSync(file, 'utf8') === binding).toBe(true)
  expect((await run('session-list')).sessions.map((s: Json) => s.id)).toEqual(['default'])
  await run('stop')
  expect((await bound('poll', '--protocol', protocol)).code).toBe('not_running')
}, 30_000)

// An agent names its binding and files from the folder it works in. What it is told back is
// enough for the next step: the reason a file failed, the field a record lacks, the hashes an
// edit wrote and every record a delete would leave behind.
test('paths are read from the folder a command runs in; edits say what to do next', async () => {
  const { dir, file, session } = await host_link()
  const run = async (...args: string[]) => (await cli_from(dir, dir, ...args, '--json')).json
  const relative = path.relative(dir, file)
  expect(relative).toBe(path.join('private', 'binding.json'))
  const read = await run('whiteboard-scene', '--binding', relative, '--out', 'scene.json')
  const scene_path = path.join(dir, 'scene.json')
  expect(read).toMatchObject({ code: 'scene_read', session, scene_path })
  expect((await run('whiteboard-directives', '--binding', relative)).argv.scene).toContain(file)

  const gone = await run('whiteboard-scene', '--binding', path.join('private', 'gone.json'))
  expect(gone).toMatchObject({ code: 'whiteboard_io', exit_code: 1 })
  expect(gone.reason).toContain(path.join(dir, 'private', 'gone.json'))
  expect(gone.message).toContain(gone.reason)

  const edit = async (name: string, value: object) => {
    const body = { base_sequence: read.base_sequence, adds: [], updates: [], deletes: [], ...value }
    fs.writeFileSync(path.join(dir, name), JSON.stringify(body))
    return run('whiteboard-edit', '--binding', relative, '--file', name)
  }
  const zigzag = await edit('zigzag.json', {
    adds: [{ id: 'shape:new-z', type: 'geo', props: { dash: 'zigzag' } }],
  })
  expect(zigzag).toMatchObject({ code: 'invalid_records', exit_code: 1 })
  expect(zigzag.reason).toContain('props.dash')

  const drawn = await edit('drawn.json', {
    adds: [
      { id: 'shape:new-group', type: 'group' },
      { id: 'shape:new-box', type: 'geo', parentId: 'shape:new-group', props: { text: 'hi' } },
    ],
  })
  expect(drawn).toMatchObject({ code: 'edit_written', base_sequence: read.base_sequence + 1 })
  const [group, box] = drawn.minted.map((pair: Json) => pair.id)
  expect(Object.keys(drawn.hashes).sort()).toEqual([group, box].sort())

  // The map and area commands load the geometry code in separate, fresh processes.
  const found = await run('whiteboard-map', '--binding', relative, '--find', 'hi')
  expect(found).toMatchObject({ code: 'map_found', found: [{ id: box }] })
  const { page, area } = found.found[0]
  const part = await run('whiteboard-scene', '--binding', relative, '--page', page,
    '--area=' + area, '--out', 'part.json')
  expect(part).toMatchObject({ code: 'scene_read', base_sequence: drawn.base_sequence })
  const kept = JSON.parse(fs.readFileSync(part.scene_path, 'utf8'))
  expect(kept.records.map((r: Json) => r.id).sort()).toEqual([page, group, box].sort())

  const alone = await edit('alone.json', {
    base_sequence: drawn.base_sequence,
    deletes: [{ id: group, base_hash: drawn.hashes[group] }],
  })
  expect(alone).toMatchObject({ code: 'conflict', exit_code: 5, missing_count: 1 })
  expect(alone.missing).toEqual([{ id: box, base_hash: drawn.hashes[box] }])
  const whole = await edit('whole.json', {
    base_sequence: drawn.base_sequence,
    deletes: [{ id: group, base_hash: drawn.hashes[group] }, ...alone.missing],
  })
  expect(whole).toMatchObject({ code: 'edit_written', hashes: {} })
}, 30_000)

test('whiteboard-video saves a delivered video whole, and never one unlike its hash', async () => {
  const { dir, origin, session, bound } = await host_link()
  const head = Buffer.from('\0\0\0\x18ftypisom', 'latin1')
  const bytes = Buffer.concat([head, Buffer.alloc(300_000, 7)])
  const visit = (action: string, type: string, body: Blob | string) =>
    fetch(`${origin}/api/whiteboard/${action}?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': type },
      body,
    })
  const kept = await visit('video', 'video/mp4', new Blob([new Uint8Array(bytes)]))
  expect(kept.status).toBe(200)
  const video = { session, ...(await kept.json()).video }
  const message = {
    kind: 'sketch_notify',
    include_sketch: false,
    request_id: '00000000-0003-7aaa-8000-000000000003',
    text: 'Why does it wobble?',
    video,
  }
  expect((await visit('event/v2', 'application/json', JSON.stringify(message))).status).toBe(200)
  const [event] = (await bound('poll', '--protocol', protocol)).events
  expect(event.video).toEqual(video)

  const out = path.join(dir, 'private', 'film.mp4')
  expect(await bound('video', '--event', event.id, '--out', out)).toMatchObject({
    code: 'video_saved',
    path: out,
    bytes: bytes.length,
    sha256: video.sha256,
  })
  expect(fs.readFileSync(out).equals(bytes)).toBe(true)
  expect(fs.statSync(out).mode & 0o777).toBe(0o600)
  expect((await bound('video', '--event', event.id, '--out', out)).exit_code).toBe(1)
  expect(fs.readFileSync(out).equals(bytes)).toBe(true)

  // The board's copy no longer matches its hash: nothing is saved.
  const [stored] = [...new Bun.Glob(`**/videos/${video.sha256}`).scanSync({ cwd: dir })]
  const file = path.join(dir, stored!)
  const changed = Buffer.from(bytes)
  changed[1000] = 8
  fs.writeFileSync(file, changed)
  const other = path.join(dir, 'private', 'other.mp4')
  const refused = await bound('video', '--event', event.id, '--out', other)
  expect(refused).toMatchObject({ code: 'video_unavailable', exit_code: 1 })
  expect(fs.existsSync(other)).toBe(false)

  // Answered, the video goes from the board.
  expect((await bound('ack', '--event', event.id, '--state', 'received')).code).toBe('acknowledged')
  const answer = ['--message', 'The hinge wobbles.']
  expect((await bound('ack', '--event', event.id, '--state', 'updated', ...answer)).state).toBe(
    'updated',
  )
  expect(fs.existsSync(file)).toBe(false)
  expect((await bound('video', '--event', event.id, '--out', other)).code).toBe(
    'video_unavailable',
  )
}, 30_000)

test('protocol 4 host links, polls, answers and reopens its private native room', async () => {
  const { dir, run, origin, start, file, args, session, binding, bound } = await host_link()
  const poll = () => bound('poll', '--protocol', protocol)
  const base = `${origin}/api/whiteboard`
  const pad = (action: string, body?: Json) =>
    fetch(`${base}/${action}?session=${session}`, {
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    })
  const text = 'Say the gateway times out instead'
  const kind = 'sketch_notify'
  expect(
    (
      await pad('event/v2', {
        kind,
        text,
        include_sketch: false,
        request_id: '00000000-0001-7aaa-8000-000000000001',
      })
    ).status,
  ).toBe(200)
  const { document_hash } = await run('status', '--session', session)
  expect(
    (
      await pad('event/v2', {
        kind,
        sketch_hash: document_hash,
        include_sketch: true,
        request_id: '00000000-0002-7aaa-8000-000000000002',
      })
    ).status,
  ).toBe(200)
  const events = (await poll()).events
  expect(events).toMatchObject([{ include_sketch: false, text }, { include_sketch: true }])
  const ack = (state: string, ...message: string[]) =>
    bound('ack', '--event', events[0].id, '--state', state, ...message)
  expect((await ack('received')).code).toBe('acknowledged')
  expect((await ack('working', '--message', 'Reading')).state).toBe('working')
  expect((await ack('working', '--message', 'x'.repeat(281))).code).toBe('usage_error')
  expect((await ack('updated', '--message', '🌱'.repeat(4097))).code).toBe('usage_error')
  const answer = 'The lower path loses fewer orders.\nI drew nothing.'
  expect((await ack('updated', '--message', answer)).state).toBe('updated')
  expect((await run('stop')).code).toBe('stopped')
  expect((await start()).code).toBe('started')
  expect(await run(...args, '--native')).toMatchObject({ code: 'linked', native: true, session })
  expect(fs.readFileSync(file, 'utf8')).toBe(binding)
  expect((await poll()).events.map((e: Json) => e.id)).toEqual([events[1].id])
  expect((await (await pad('chat')).json()).items[0]).toMatchObject({ text, reply: answer })
  expect(await bound('scene', '--out', path.join(dir, 'scene'))).toMatchObject({
    code: 'scene_read',
    session,
  })
  const wrong = path.join(dir, 'private', 'wrong')
  fs.writeFileSync(wrong, JSON.stringify({ ...JSON.parse(binding), token: '0'.repeat(64) }), {
    mode: 0o600,
  })
  const out = path.join(dir, 'must-not-exist')
  expect((await run('whiteboard-scene', '--binding', wrong, '--out', out)).code).toBe(
    'not_authorized',
  )
  expect(fs.existsSync(out)).toBe(false)
}, 60_000)

type Run = (...args: string[]) => Promise<any>

// Until it is done: the board's agent says so, and why; switched on again, it begins anew.
async function done_checked(run: Run, list: () => Promise<string>, file: string, id: string) {
  const ends = ['workflow-done', '--binding', file, '--id', id]
  expect((await run(...ends, '--why', 'All sorted.')).code).toBe('invalid')
  const means = ['--until', 'done', '--done-means', 'Every note has a topic']
  const until = await run('workflow-change', '--id', id, ...means)
  const open = { at_ms: null, why: null }
  expect(until.workflow).toMatchObject({ done_means: means[3], schedule: { done: open } })
  const later = await run('workflow-change', '--id', id, '--at', '18:30')
  expect(later.workflow.schedule.done).toEqual(open)
  const thrice = await run('workflow-change', '--id', id, '--at', '21:00,09:40,15:00')
  expect(thrice.workflow.schedule).toMatchObject({ minute: 580, also: [900, 1260], done: open })
  expect(await list()).toContain('9:40 am, 3 pm, 9 pm')
  const moved = await run('workflow-change', '--id', id, '--days', 'daily')
  expect(moved.workflow.schedule).toMatchObject({ minute: 580, also: [900, 1260] })
  expect((await run('workflow-change', '--id', id, '--at', '9:00,x')).code).toBe('usage_error')
  expect((await run(...ends)).code).toBe('usage_error')
  const done = await run(...ends, '--why', 'All sorted.')
  expect(done).toMatchObject({ code: 'workflow_done', workflow: { schedule: { until: null } } })
  expect(done.workflow.schedule.done.why).toBe('All sorted.')
  expect(await list()).toContain('until it is done, ended')
  const paused = await run('workflow-change', '--id', id, '--schedule', 'off')
  expect(paused.workflow.schedule.done.why).toBe('All sorted.')
  const anew = await run('workflow-change', '--id', id, '--schedule', 'on')
  expect(anew.workflow.schedule.done).toEqual(open)
  const never = await run('workflow-change', '--id', id, '--until', 'none')
  expect(never.workflow.schedule.done).toBeUndefined()
}

test('workflow commands are off with their flag, and add, play, stop and remove on', async () => {
  const dir = directory_create()
  const run = async (...args: string[]) => (await cli(dir, ...args, '--json')).json
  expect((await run('feature-off', '--name', 'workflows')).status).toBe('success')
  expect((await run('workflow-list')).code).toBe('feature_off')
  expect((await run('feature-on', '--name', 'workflows')).status).toBe('success')
  const port = await disposable_port()
  expect(await run('start', '--no-open', '--port', String(port))).toMatchObject({ port })
  const file = path.join(dir, 'agent')
  const link = ['whiteboard-link', '--protocol', protocol, '--owner', 'w1', '--out', file]
  const linked = await run(...link)
  expect(linked.code).toBe('linked')
  const board = String(linked.session)
  const name = ['--name', 'Tidy the notes', '--recipe', 'Sort the notes by topic.']
  expect((await run('workflow-add', ...name)).code).toBe('usage_error')
  const bad = ['--board', board, '--at', '9am']
  expect((await run('workflow-add', ...name, ...bad)).code).toBe('usage_error')
  const added = await run('workflow-add', ...name, '--board', board, '--at', '09:00')
  expect(added).toMatchObject({ code: 'workflow_added', workflow: { name: 'Tidy the notes' } })
  const id = added.workflow.id
  const changed = await run('workflow-change', '--id', id, '--days', 'weekdays', '--at', '18:30')
  expect(changed.workflow.schedule).toMatchObject({ days: [1, 2, 3, 4, 5], minute: 1110 })
  expect((await cli(dir, 'workflow-list')).stdout).toContain('Manual and Weekdays 6:30 pm')
  const window = ['--from', '2026-01-01', '--until', '2026-01-31']
  const bounded = await run('workflow-change', '--id', id, ...window)
  expect(bounded.workflow.schedule).toMatchObject({ minute: 1110, until: '2026-01-31' })
  expect((await cli(dir, 'workflow-list')).stdout).toContain('until 2026-01-31, ended')
  const off = await run('workflow-change', '--id', id, '--schedule', 'off')
  expect(off.workflow.schedule).toMatchObject({ on: false, minute: 1110, from: '2026-01-01' })
  const on = await run('workflow-change', '--id', id, '--schedule', 'on', '--until', 'none')
  expect(on.workflow.schedule).toMatchObject({ on: true, minute: 1110, until: null })
  expect((await run('workflow-change', '--id', id, '--from', '1 May')).code).toBe('usage_error')
  expect((await run('workflow-change', '--id', id, '--after', id)).code).toBe('usage_error')

  await done_checked(run, async () => (await cli(dir, 'workflow-list')).stdout, file, id)

  // A model is one the board's agents offer; a level needs a model, and there is no none.
  const bads = [['--thinking', 'loud'], ['--thinking', 'high'], ['--model', '--x']]
  for (const bad of [...bads, ['--model', 'none']]) {
    expect((await run('workflow-change', '--id', id, ...bad)).code).toBe('usage_error')
  }
  expect((await cli(dir, 'workflow-list')).stdout).not.toContain(' at ')

  // The person plays it; the agent's play with the same key is the same run, and its own key
  // is a run named as the agent's. No agent is set up here: no board agent takes it in
  // their place, and it fails at once, saying why.
  const played = await run('workflow-play', '--id', id, '--key', 'once')
  expect(played.run.by).toEqual({ kind: 'person' })
  const failed = { outcome: 'failed', output: expect.stringContaining('No agent is set up') }
  expect(played.run.outcome).toMatchObject(failed)
  const by_agent = ['workflow-play', '--binding', file, '--id', id]
  expect((await run(...by_agent, '--key', 'once')).run.id).toBe(played.run.id)
  const agent_run = (await run(...by_agent, '--key', 'agent')).run
  expect(agent_run.by.kind).toBe('agent')
  expect((await run('workflow-stop', '--run', played.run.id)).code).toBe('ended')
  expect((await run('workflow-remove', '--id', id)).code).toBe('workflow_removed')
  expect((await run('workflow-list')).workflows).toEqual([])
}, 60_000)

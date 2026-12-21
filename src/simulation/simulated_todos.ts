// Deterministic simulation of `/api/todos` (`todos_route`) and `TodoStore`.
// Drives real `BoardRegistry`, `todos_route`, `grant_open`, and `body_admit` from one seed,
// injecting malformed JSON fields, revoked agent grants, wall-clock steps, disk write faults,
// and restarts while checking strict input refusal and post-fault durability.

import { BoardRegistry } from '../server/board_registry'
import { grant_open, type Grant } from '../server/grant'
import { body_admit } from '../server/http_body'
import { todos_route } from '../server/http_todos'
import { whiteboard_route } from '../server/http_whiteboard'
import { StorageError } from '../server/storage'
import { assert } from '../shared/assert'
import { path_todos, todo_event_pattern, todos_count_max } from '../shared/todos'
import type { Prng } from './prng'
import { SimulatedCrash, SimulatedDisk } from './simulated_disk'
import {
  registry_environment_simulated,
  type SimulatedRegistryEnvironment,
} from './simulated_registry'
import { VirtualTime } from './virtual_time'

const machine_key = 'b'.repeat(64)
const todos_url = new URL(`http://127.0.0.1${path_todos}`)
const bad_values: readonly unknown[] = [123, true, {}, ['x']]

type TodoActor = {
  readonly project: string
  readonly board: string
  readonly member_id: string
  readonly human_event_id: string
  readonly workflow_event_id: string
  readonly guest_event_id: string
}

function todo_request(body: unknown, actor?: { member_id: string; grant: Grant }): Request {
  const payload = JSON.stringify(body)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(payload)),
  }
  if (actor !== undefined) headers['x-board-owner'] = actor.member_id
  const request = new Request(todos_url, {
    method: 'POST',
    headers,
    body: payload,
  })
  if (actor !== undefined) body_admit(request, actor.grant)
  return request
}

async function post_json(
  registry: BoardRegistry,
  body: unknown,
  actor?: { member_id: string; grant: Grant },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await todos_route(todo_request(body, actor), todos_url, {
    registry,
    wait_ms: 50,
    machine_key,
  })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

function setup_board(registry: BoardRegistry, time: VirtualTime, prng: Prng): TodoActor {
  const project = registry.project_create('Sim')
  assert(project.kind === 'project', 'simulated todo project creates')
  const created = registry.create('SimBoard', undefined, project.project.id)
  assert(created.kind === 'created', 'simulated todo board creates')
  const board = created.session.id
  const joined = registry.change_members(machine_key, board, 'Flint')
  assert(
    typeof joined === 'object' && joined.member !== null && joined.member !== undefined,
    'simulated agent joins',
  )
  const member_id = joined.member.id

  const room = registry.board(board)
  assert(room.kind === 'board', 'simulated board opens')
  const now_ms = time.now_ms()
  const stamp = now_ms.toString(16).padStart(12, '0')
  const suffix = prng.between(1, 0xffff_fffe).toString(16).padStart(12, '0')
  const request_id = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${suffix}`
  const idem = `00000000-0000-7000-8000-${suffix}`
  const event = room.board.events.queue('sketch_notify', '1'.repeat(16), now_ms, idem, {
    request_id,
    text: 'Please add this reminder',
    include_sketch: false,
  })
  assert(typeof event !== 'string' && todo_event_pattern.test(event.id), 'human event queued')
  const wf_suffix = ((parseInt(suffix, 16) + 1) >>> 0).toString(16).padStart(12, '0')
  const wf_event = room.board.queue_event(null, {
    request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${wf_suffix}`,
    text: 'Scheduled workflow run',
    include_sketch: false,
    workflow: { id: '0123456789abcdef', name: 'Nightly' },
    held_for: joined.member,
  })
  assert(typeof wf_event !== 'string' && todo_event_pattern.test(wf_event.id), 'workflow queued')
  const guest_suffix = ((parseInt(suffix, 16) + 2) >>> 0).toString(16).padStart(12, '0')
  const guest_event = room.board.events.queue(
    'sketch_notify',
    '1'.repeat(16),
    now_ms,
    `00000000-0000-7000-8000-${guest_suffix}`,
    {
      request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${guest_suffix}`,
      text: 'Guest note',
      include_sketch: false,
      guest_name: 'Guest',
    },
  )
  assert(
    typeof guest_event !== 'string' && todo_event_pattern.test(guest_event.id),
    'guest event queued',
  )
  return {
    project: project.project.id,
    board,
    member_id,
    human_event_id: event.id,
    workflow_event_id: wf_event.id,
    guest_event_id: guest_event.id,
  }
}

type MalformedCase = {
  readonly payload: Record<string, unknown>
  readonly as_agent: boolean
  readonly code: string
}

function malformed_cases(prng: Prng, human_event_id: string): readonly MalformedCase[] {
  const bad = () => bad_values[prng.below(bad_values.length)]
  return [
    {
      payload: { action: 'add', title: 'Bad key', key: bad() },
      as_agent: false,
      code: 'invalid_key',
    },
    {
      payload: { action: 'suggest', title: 'Blank key', key: '   ' },
      as_agent: true,
      code: 'invalid_key',
    },
    {
      payload: { action: 'add', title: 'Empty key', key: '' },
      as_agent: false,
      code: 'invalid_key',
    },
    {
      payload: { action: 'add', title: 'Pay alice (not bob\u202e)' },
      as_agent: false,
      code: 'invalid_title',
    },
    {
      payload: { action: 'suggest', title: 'Plain title', note: 'Hidden \u202e note' },
      as_agent: true,
      code: 'invalid_note',
    },
    {
      payload: { action: 'add', title: 'Bad note', note: bad() },
      as_agent: false,
      code: 'invalid_note',
    },
    {
      payload: { action: 'suggest', title: 'Bad event', event: bad() },
      as_agent: true,
      code: 'invalid_event',
    },
    {
      payload: { action: 'suggest', title: 'Bad replace', replace: bad() },
      as_agent: true,
      code: 'invalid_replace',
    },
    {
      payload: { action: 'add', title: 'Bad req', requested_by: bad(), event: human_event_id },
      as_agent: true,
      code: 'invalid_requested_by',
    },
    {
      payload: { action: 'add', title: 'Null req', requested_by: null, event: human_event_id },
      as_agent: true,
      code: 'invalid_requested_by',
    },
    {
      payload: { action: 'add', title: 'Bad evt', requested_by: human_event_id, event: bad() },
      as_agent: true,
      code: 'invalid_event',
    },
    {
      payload: { action: 'add', title: 'Null evt', requested_by: human_event_id, event: null },
      as_agent: true,
      code: 'invalid_event',
    },
    {
      payload: { action: 'add', title: 'Bad ev', requested_by: human_event_id, event: 'bad-id' },
      as_agent: true,
      code: 'invalid_event',
    },
  ]
}

async function agent_mint_check(
  registry: BoardRegistry,
  time: VirtualTime,
  prng: Prng,
  actor: TodoActor,
  agent: { member_id: string; grant: Grant },
): Promise<void> {
  const stamp = time.now_ms().toString(16).padStart(12, '0')
  const suffix = prng.between(1, 0xffff_fffe).toString(16).padStart(12, '0')
  const send_body = JSON.stringify({
    kind: 'sketch_notify',
    request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${suffix}`,
    text: 'Agent minted request',
    include_sketch: false,
  })
  const send_req = new Request(`http://127.0.0.1/api/whiteboard/event/v2?session=${actor.board}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(send_body)),
      'x-board-owner': actor.member_id,
    },
    body: send_body,
  })
  body_admit(send_req, agent.grant)
  const sent = await whiteboard_route(send_req, registry, actor.board, machine_key, true)
  assert(sent.status === 200, 'bound agent Send returns 200')
  const minted = (await sent.json()) as { id: string }
  const self_auth = await post_json(
    registry,
    { action: 'add', title: 'Agent minted', requested_by: minted.id },
    agent,
  )
  assert(self_auth.status === 403, 'agent-sent event requested_by returns 403')
  assert(self_auth.body.code === 'unknown_human_event', 'agent-sent reports unknown_human_event')

  for (const bad_event of ['cccccccc-0000-0000-0000-000000000099', minted.id]) {
    const forged = await post_json(
      registry,
      { action: 'suggest', title: 'Forged turn', event: bad_event, key: 'forged:turn' },
      agent,
    )
    assert(forged.status === 403, 'unknown or agent-sent suggest event returns 403')
    assert(forged.body.code === 'unknown_event', 'forged suggest event reports unknown_event')
  }
}

async function agent_get_refused_check(
  registry: BoardRegistry,
  actor: TodoActor,
  agent: { member_id: string; grant: Grant },
): Promise<void> {
  const url = new URL(`http://127.0.0.1${path_todos}?session=${actor.board}`)
  const req = new Request(url, { headers: { 'x-board-owner': actor.member_id } })
  body_admit(req, agent.grant)
  const res = await todos_route(req, url, { registry, wait_ms: 50, machine_key })
  assert(res.status === 403, 'bound agent GET /api/todos returns 403')
  const body = (await res.json()) as Record<string, unknown>
  assert(body.code === 'agent_forbidden', 'bound agent GET reports agent_forbidden')

  const token = registry.credential(machine_key, actor.board, actor.member_id)
  const bearer_req = new Request(url, { headers: { authorization: `Bearer ${token}` } })
  const bearer_res = await todos_route(bearer_req, url, { registry, wait_ms: 50, machine_key })
  assert(bearer_res.status === 403, 'bearer-only GET /api/todos returns 403')
  const bearer_body = (await bearer_res.json()) as Record<string, unknown>
  assert(bearer_body.code === 'unauthorized_agent', 'bearer-only GET reports unauthorized_agent')
}

async function agent_post_scope_check(
  registry: BoardRegistry,
  time: VirtualTime,
  actor: TodoActor,
): Promise<void> {
  const other = registry.create('PrivateSimBoard')
  assert(other.kind === 'created', 'private sim board creates')
  const other_board = other.session.id
  const other_joined = registry.change_members(machine_key, other_board, 'OtherAgent')
  assert(
    typeof other_joined === 'object' &&
      other_joined.member !== null &&
      other_joined.member !== undefined,
    'other board agent joins',
  )
  const other_grant = grant_open({
    kind: 'agent',
    id: other_joined.member.id,
    time,
    board: other_board,
  })
  try {
    const secret = await post_json(
      registry,
      { action: 'suggest', title: 'Private cross-board secret' },
      { member_id: other_joined.member.id, grant: other_grant },
    )
    assert(secret.status === 200, 'other board secret suggestion succeeds')
    assert(secret.body.state === undefined, 'bound agent suggest omits owner state')
    assert(
      !JSON.stringify(secret.body).includes('Final durable task'),
      'bound agent suggest leaks no personal to-dos',
    )
  } finally {
    other_grant.end()
  }
  const grant = grant_open({ kind: 'agent', id: actor.member_id, time, board: actor.board })
  try {
    const res = await post_json(
      registry,
      { action: 'suggest', title: 'Actor scoped suggestion' },
      { member_id: actor.member_id, grant },
    )
    assert(res.status === 200 || res.status === 409, 'actor suggest completes')
    assert(res.body.state === undefined, 'bound agent POST omits owner state')
    const raw = JSON.stringify(res.body)
    assert(!raw.includes('Private cross-board secret'), 'POST response leaks no other board title')
    assert(!raw.includes(other_board), 'POST response leaks no other board id')
  } finally {
    grant.end()
  }
}

async function malformed_fields_check(
  registry: BoardRegistry,
  time: VirtualTime,
  prng: Prng,
  actor: TodoActor,
): Promise<void> {
  const before = registry.todos.read(time.now_ms())
  const grant = grant_open({ kind: 'agent', id: actor.member_id, time, board: actor.board })
  const agent = { member_id: actor.member_id, grant }

  for (const check of malformed_cases(prng, actor.human_event_id)) {
    const out = await post_json(registry, check.payload, check.as_agent ? agent : undefined)
    assert(out.status === 400, `malformed ${check.code} returns 400`)
    assert(out.body.code === check.code, `malformed payload reports ${check.code}`)
  }

  for (const non_owner of [actor.workflow_event_id, actor.guest_event_id]) {
    const out = await post_json(
      registry,
      { action: 'add', title: 'Not owner', requested_by: non_owner },
      agent,
    )
    assert(out.status === 403, 'non-owner event requested_by returns 403')
    assert(out.body.code === 'unknown_human_event', 'non-owner event reports unknown_human_event')
  }

  await agent_get_refused_check(registry, actor, agent)
  await agent_mint_check(registry, time, prng, actor, agent)

  grant.end()
  const revoked = await post_json(
    registry,
    { action: 'add', title: 'Revoked', requested_by: actor.human_event_id },
    agent,
  )
  assert(revoked.status === 403, 'revoked agent grant is refused')

  const after = registry.todos.read(time.now_ms())
  assert(after.version === before.version, 'refused requests never advance todo version')
  assert(after.items.length === before.items.length, 'refused requests create no items')
}

async function todos_step(
  registry: BoardRegistry,
  time: VirtualTime,
  prng: Prng,
  actor: TodoActor,
  step: number,
): Promise<void> {
  const grant = grant_open({ kind: 'agent', id: actor.member_id, time, board: actor.board })
  const agent = { member_id: actor.member_id, grant }
  const roll = prng.below(6)
  try {
    if (roll === 0) {
      await post_json(registry, { action: 'add', title: `Task ${step}`, key: `sim:${step}` })
    } else if (roll === 1) {
      await post_json(
        registry,
        {
          action: 'suggest',
          title: `Idea ${step}`,
          key: `idea:${step}`,
          event: actor.human_event_id,
        },
        agent,
      )
    } else if (roll === 2) {
      await post_json(
        registry,
        { action: 'add', title: `Asked ${step}`, requested_by: actor.human_event_id },
        agent,
      )
    } else if (roll === 3) {
      const items = registry.todos.read(time.now_ms()).items
      const pick = items[prng.below(Math.max(1, items.length))]
      if (pick !== undefined) {
        const action = pick.status === 'suggested' ? (prng.chance(0.5) ? 'keep' : 'skip') : 'update'
        const body =
          action === 'update'
            ? { action, id: pick.id, status: pick.status === 'open' ? 'done' : 'open' }
            : { action, id: pick.id }
        await post_json(registry, body)
      }
    } else if (roll === 4) {
      await post_json(registry, {
        action: 'mute_board',
        board: actor.board,
        muted: prng.chance(0.4),
      })
    } else {
      const delta_ms = (prng.chance(0.5) ? -1 : 1) * prng.between(1000, 3_600_000)
      time.wall_step(delta_ms)
    }
  } finally {
    grant.end()
  }
}

async function state_matches_get(registry: BoardRegistry, time: VirtualTime): Promise<void> {
  const expected = registry.todos.read(time.now_ms())
  assert(expected.items.length <= todos_count_max, 'todo item list stays bounded')
  const response = await todos_route(new Request(todos_url), todos_url, {
    registry,
    wait_ms: 50,
    machine_key,
  })
  assert(response.status === 200, 'GET /api/todos succeeds')
  const shown = (await response.json()) as { version: number; items: unknown[] }
  assert(shown.version === expected.version, 'GET /api/todos matches store version')
  assert(shown.items.length === expected.items.length, 'GET /api/todos matches item count')
}

async function turn_add_exercise(
  registry: BoardRegistry,
  agent: { member_id: string; grant: Grant },
  ev: string,
): Promise<void> {
  const add1 = await post_json(
    registry,
    { action: 'add', title: 'Asked one', requested_by: ev },
    agent,
  )
  assert(add1.status === 200, 'first direct add succeeds')
  const add2 = await post_json(
    registry,
    { action: 'add', title: 'Asked two', requested_by: ev },
    agent,
  )
  assert(add2.status === 200, 'second direct add succeeds')
  const add1_id = (add1.body.item as { id: string }).id
  const add2_id = (add2.body.item as { id: string }).id
  assert(
    (await post_json(registry, { action: 'update', id: add1_id, status: 'done' })).status === 200,
    'person marks first direct add done',
  )
  const add3 = await post_json(
    registry,
    { action: 'add', title: 'Asked three after done', requested_by: ev },
    agent,
  )
  assert(add3.status === 429, 'third direct add after completion returns 429')
  assert(add3.body.error === 'turn_limit', 'third direct add reports turn_limit')
  assert(
    (await post_json(registry, { action: 'delete', id: add2_id })).status === 200,
    'person deletes second direct add',
  )
}

function queue_turn_event(
  registry: BoardRegistry,
  board: string,
  time: VirtualTime,
  suffix: string,
  text: string,
): string {
  const room = registry.board(board)
  assert(room.kind === 'board', 'turn-limit board opens')
  const stamp = time.now_ms().toString(16).padStart(12, '0')
  const queued = room.board.queue_event(null, {
    request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-${suffix}`,
    text,
    include_sketch: false,
  })
  assert(typeof queued !== 'string', 'turn-limit request queues')
  return queued.id
}

async function turn_limit_persist_check(
  registry: BoardRegistry,
  time: VirtualTime,
  prng: Prng,
  reopen: () => BoardRegistry,
): Promise<BoardRegistry> {
  const created = registry.create('TurnBoard')
  assert(created.kind === 'created', 'turn-limit board creates')
  const board = created.session.id
  const joined = registry.change_members(machine_key, board, 'Rowan')
  assert(
    typeof joined === 'object' && joined.member !== null && joined.member !== undefined,
    'turn-limit agent joins',
  )
  const member_id = joined.member.id
  const suffix = prng.between(1, 0xffff_fffe).toString(16).padStart(12, '0')
  const add_suffix = ((parseInt(suffix, 16) + 1) >>> 0).toString(16).padStart(12, '0')
  const ev = queue_turn_event(registry, board, time, suffix, 'Turn limit request')
  const ev_add = queue_turn_event(registry, board, time, add_suffix, 'Turn direct add request')
  const grant = grant_open({ kind: 'agent', id: member_id, time, board })
  const agent = { member_id, grant }
  try {
    const first = await post_json(
      registry,
      { action: 'suggest', title: 'Turn idea one', event: ev, key: 'turn:one' },
      agent,
    )
    assert(first.status === 200, 'first turn suggestion succeeds')
    const item = first.body.item as { id: string }
    const kept = await post_json(registry, { action: 'keep', id: item.id })
    assert(kept.status === 200, 'person keeps first turn suggestion')
    await turn_add_exercise(registry, agent, ev_add)
  } finally {
    grant.end()
  }

  const next_reg = reopen()
  const next_grant = grant_open({ kind: 'agent', id: member_id, time, board })
  try {
    const second = await post_json(
      next_reg,
      { action: 'suggest', title: 'Turn idea two', event: ev, key: 'turn:two' },
      { member_id, grant: next_grant },
    )
    assert(second.status === 429, 'second suggestion from kept turn returns 429')
    assert(second.body.error === 'turn_limit', 'second suggestion reports turn_limit')
    const same_key = await post_json(
      next_reg,
      { action: 'suggest', title: 'Same key from kept turn', event: ev, key: 'turn:one' },
      { member_id, grant: next_grant },
    )
    assert(same_key.status === 429, 'same-key suggestion from kept turn returns 429')
    assert(same_key.body.error === 'turn_limit', 'same-key suggestion reports turn_limit')
    const add4 = await post_json(
      next_reg,
      { action: 'add', title: 'Asked four after restart', requested_by: ev_add },
      { member_id, grant: next_grant },
    )
    assert(add4.status === 429, 'direct add after completion, deletion, and restart returns 429')
    assert(add4.body.error === 'turn_limit', 'post-restart direct add reports turn_limit')
  } finally {
    next_grant.end()
  }
  return next_reg
}

async function open_intact_check(
  registry: BoardRegistry,
  time: VirtualTime,
  actor: TodoActor,
): Promise<void> {
  const unmuted = await post_json(registry, {
    action: 'mute_board',
    board: actor.board,
    muted: false,
  })
  assert(unmuted.status === 200, 'board unmutes before open-intact check')
  const added = await post_json(registry, {
    action: 'add',
    title: 'Person open task',
    note: 'person note',
    due_date: '2026-12-25',
    key: 'open:intact',
    project: actor.project,
  })
  assert(added.status === 200, 'personal keyed add succeeds')
  const grant = grant_open({ kind: 'agent', id: actor.member_id, time, board: actor.board })
  try {
    const res = await post_json(
      registry,
      {
        action: 'suggest',
        title: 'Agent rewrite',
        note: 'agent note',
        due_date: '2026-12-30',
        key: 'open:intact',
      },
      { member_id: actor.member_id, grant },
    )
    assert(res.status === 200, 'suggest on open key returns 200')
    assert(res.body.deduped === true, 'suggest on open key dedupes')
    assert(res.body.changed === false, 'suggest on open key leaves state unchanged')
  } finally {
    grant.end()
  }
  const matches = registry.todos
    .read(time.now_ms())
    .items.filter((one) => one.key === 'open:intact')
  assert(matches.length === 1, 'suggest on open key adds no duplicate item')
  assert(matches[0]?.title === 'Person open task', 'open task title stays intact')
  assert(matches[0]?.note === 'person note', 'open task note stays intact')
  assert(matches[0]?.due_date === '2026-12-25', 'open task due date stays intact')
}

export async function todos_simulate(prng: Prng, trace: (event: string) => void): Promise<void> {
  const time = new VirtualTime()
  const disk = new SimulatedDisk()
  const env: SimulatedRegistryEnvironment = registry_environment_simulated(time, disk)
  let registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine_key))
  const reopen = () => {
    registry.destroy()
    disk.revive()
    registry = BoardRegistry.open(env)
  }

  try {
    const actor = setup_board(registry, time, prng)
    await malformed_fields_check(registry, time, prng, actor)

    for (let step = 0; step < 6; step += 1) {
      trace(`todos step ${step}`)
      const fault = prng.chance(0.35)
      if (fault) {
        disk.dies_on_fault = prng.chance(0.5)
        disk.write_fault_armed = true
      }
      try {
        await todos_step(registry, time, prng, actor, step)
      } catch (error) {
        if (error instanceof SimulatedCrash) reopen()
        else if (!(fault && error instanceof StorageError)) throw error
      }
      if (disk.dead) reopen()
      disk.write_fault_armed = false
      await state_matches_get(registry, time)
    }

    // Once faults stop, a committed personal add survives a restart intact.
    await post_json(registry, { action: 'add', title: 'Final durable task', key: 'sim:final' })
    const before_restart = registry.todos.read(time.now_ms())
    reopen()
    await malformed_fields_check(registry, time, prng, actor)
    const after_restart = registry.todos.read(time.now_ms())
    assert(after_restart.version === before_restart.version, 'todo version survives restart')
    assert(
      after_restart.items.length === before_restart.items.length,
      'todo items survive restart',
    )
    registry = await turn_limit_persist_check(registry, time, prng, () => {
      reopen()
      return registry
    })
    await open_intact_check(registry, time, actor)
    await agent_post_scope_check(registry, time, actor)
    await state_matches_get(registry, time)
  } finally {
    registry.destroy()
  }
}

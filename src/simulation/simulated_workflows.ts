// Deterministic simulation of `/api/workflows` (`workflows_route`) and `Workflows`.
// Drives real `BoardRegistry`, `workflows_route`, `grant_open`, and `body_admit` from one seed,
// checking per-board read/write scoping, non-machine bearer refusal, revoked grants, clock jumps,
// disk write faults, and post-restart durability.

import { BoardRegistry } from '../server/board_registry'
import { grant_open, type Grant } from '../server/grant'
import { body_admit } from '../server/http_body'
import { workflows_route } from '../server/http_workflows'
import { StorageError } from '../server/storage'
import { assert } from '../shared/assert'
import { path_workflows, workflows_count_max } from '../shared/workflows'
import type { Prng } from './prng'
import { SimulatedCrash, SimulatedDisk } from './simulated_disk'
import {
  registry_environment_simulated,
  type SimulatedRegistryEnvironment,
} from './simulated_registry'
import { VirtualTime } from './virtual_time'

const machine_key = 'c'.repeat(64)

type WorkflowActors = {
  readonly board_a: string
  readonly board_b: string
  readonly member_id: string
  readonly token: string
}

type RequestAuth =
  | { readonly kind: 'browser' }
  | { readonly kind: 'machine' }
  | { readonly kind: 'agent'; readonly member_id: string; readonly grant: Grant }
  | { readonly kind: 'bearer_only'; readonly token: string }
  | { readonly kind: 'bad_owner'; readonly member_id: string }

function workflow_request(
  method: 'GET' | 'POST',
  query: string,
  auth: RequestAuth,
  body?: unknown,
): { readonly request: Request; readonly url: URL } {
  const url = new URL(`http://127.0.0.1${path_workflows}${query}`)
  const headers: Record<string, string> = {}
  if (auth.kind === 'machine') headers.authorization = `Bearer ${machine_key}`
  if (auth.kind === 'bearer_only') headers.authorization = `Bearer ${auth.token}`
  if (auth.kind === 'agent') headers['x-board-owner'] = auth.member_id
  if (auth.kind === 'bad_owner') headers['x-board-owner'] = auth.member_id
  const payload = body === undefined ? undefined : JSON.stringify(body)
  if (payload !== undefined) {
    headers['content-type'] = 'application/json'
    headers['content-length'] = String(Buffer.byteLength(payload))
  }
  const request = new Request(url, { method, headers, body: payload })
  if (auth.kind === 'agent') body_admit(request, auth.grant)
  return { request, url }
}

async function call_json(
  registry: BoardRegistry,
  method: 'GET' | 'POST',
  query: string,
  auth: RequestAuth,
  body?: unknown,
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const { request, url } = workflow_request(method, query, auth, body)
  const response = await workflows_route(request, url, { registry, machine_key })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

function queue_note(
  registry: BoardRegistry,
  board: string,
  time: VirtualTime,
  prng: Prng,
  label: string,
): void {
  const room = registry.board(board)
  assert(room.kind === 'board', 'simulated workflow board opens')
  const stamp = time.now_ms().toString(16).padStart(12, '0')
  const suffix = prng.between(1, 0xffff_fffe).toString(16).padStart(12, '0')
  const queued = room.board.queue_event(null, {
    request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${suffix}`,
    text: label,
    include_sketch: false,
  })
  assert(typeof queued !== 'string', 'simulated workflow board queues stream note')
}

function setup_boards(
  registry: BoardRegistry,
  time: VirtualTime,
  prng: Prng,
): WorkflowActors {
  const a = registry.create('Board A')
  const b = registry.create('Board B')
  assert(a.kind === 'created' && b.kind === 'created', 'simulated workflow boards create')
  const joined = registry.change_members(machine_key, a.session.id, 'Wren')
  assert(
    typeof joined === 'object' && joined.member !== null && joined.member !== undefined,
    'simulated workflow agent joins board A',
  )
  const member_id = joined.member.id
  const token = registry.credential(machine_key, a.session.id, member_id)
  queue_note(registry, a.session.id, time, prng, 'Initial note on A')
  queue_note(registry, b.session.id, time, prng, 'Secret note on B')
  return { board_a: a.session.id, board_b: b.session.id, member_id, token }
}

async function bound_reads_check(
  registry: BoardRegistry,
  actors: WorkflowActors,
  agent: RequestAuth,
): Promise<void> {
  const list = await call_json(registry, 'GET', `?session=${actors.board_a}`, agent)
  assert(list.status === 200, 'bound agent GET list succeeds')
  const listed = list.body.workflows as { board: string }[]
  const runs = list.body.runs as { board: string }[]
  assert(
    listed.every((w) => w.board === actors.board_a),
    'bound agent list contains only its own board workflows',
  )
  assert(
    runs.every((r) => r.board === actors.board_a),
    'bound agent list contains only its own board runs',
  )

  const stream = await call_json(registry, 'GET', `?after=0&session=${actors.board_a}`, agent)
  assert(stream.status === 200, 'bound agent GET stream succeeds')
  const entries = stream.body.entries as { board: string }[]
  assert(
    entries.every((e) => e.board === actors.board_a),
    'bound agent stream contains only its own board entries',
  )
}

async function scope_check(
  registry: BoardRegistry,
  time: VirtualTime,
  actors: WorkflowActors,
): Promise<void> {
  const before = registry.workflows().read()
  assert(before.workflows.length <= workflows_count_max, 'workflow count stays bounded')
  const grant = grant_open({
    kind: 'agent',
    id: actors.member_id,
    time,
    board: actors.board_a,
  })
  const agent: RequestAuth = { kind: 'agent', member_id: actors.member_id, grant }
  await bound_reads_check(registry, actors, agent)

  for (const auth of [
    { kind: 'bearer_only', token: actors.token } as const,
    { kind: 'bearer_only', token: '0'.repeat(64) } as const,
    { kind: 'bad_owner', member_id: actors.member_id } as const,
  ]) {
    for (const query of [`?session=${actors.board_a}`, `?after=0&session=${actors.board_a}`, '']) {
      const denied = await call_json(registry, 'GET', query, auth)
      assert(denied.status === 403, 'unverified agent or bearer GET is refused')
      assert(denied.body.code === 'unauthorized_agent', 'refusal reports unauthorized_agent')
    }
    const denied_post = await call_json(registry, 'POST', `?session=${actors.board_a}`, auth, {
      action: 'add',
      name: 'Sneaky',
      board: actors.board_b,
      recipe: 'Should be refused.',
    })
    assert(denied_post.status === 403, 'unverified agent or bearer POST is refused')
    assert(denied_post.body.code === 'unauthorized_agent', 'POST refusal names unauthorized_agent')
  }

  grant.end()
  const revoked_get = await call_json(registry, 'GET', `?session=${actors.board_a}`, agent)
  assert(revoked_get.status === 403, 'revoked agent grant GET is refused')
  const revoked_post = await call_json(registry, 'POST', `?session=${actors.board_a}`, agent, {
    action: 'add',
    name: 'Revoked',
    board: actors.board_a,
    recipe: 'Should fail.',
  })
  assert(revoked_post.status === 403, 'revoked agent grant POST is refused')

  const after = registry.workflows().read()
  assert(after.version === before.version, 'refused workflow calls never advance version')
  assert(
    after.workflows.length === before.workflows.length,
    'refused workflow calls never alter workflow count',
  )
}

async function host_access_check(
  registry: BoardRegistry,
  actors: WorkflowActors,
): Promise<void> {
  const expected = registry.workflows().read()
  for (const auth of [{ kind: 'browser' } as const, { kind: 'machine' } as const]) {
    const list = await call_json(registry, 'GET', '', auth)
    assert(list.status === 200, 'owner read succeeds')
    assert(list.body.version === expected.version, 'owner read matches stored version')
    const workflows = list.body.workflows as { board: string }[]
    assert(workflows.length === expected.workflows.length, 'owner read returns all workflows')
    const stream = await call_json(registry, 'GET', '?after=0', auth)
    assert(stream.status === 200, 'owner stream read succeeds')
    const boards = new Set((stream.body.entries as { board: string }[]).map((e) => e.board))
    assert(
      boards.has(actors.board_a) && boards.has(actors.board_b),
      'owner stream read includes both boards',
    )
  }
}

async function workflows_step(
  registry: BoardRegistry,
  time: VirtualTime,
  prng: Prng,
  actors: WorkflowActors,
  step: number,
): Promise<void> {
  const grant = grant_open({
    kind: 'agent',
    id: actors.member_id,
    time,
    board: actors.board_a,
  })
  const agent: RequestAuth = { kind: 'agent', member_id: actors.member_id, grant }
  const roll = prng.below(6)
  try {
    if (roll === 0) {
      const board = prng.chance(0.5) ? actors.board_a : actors.board_b
      await call_json(registry, 'POST', '', { kind: 'machine' }, {
        action: 'add',
        name: `Owner ${step}`,
        board,
        recipe: `Run step ${step}.`,
      })
    } else if (roll === 1) {
      const res = await call_json(registry, 'POST', `?session=${actors.board_a}`, agent, {
        action: 'add',
        name: `Agent ${step}`,
        board: actors.board_b,
        recipe: `Scoped step ${step}.`,
      })
      if (res.status === 200) {
        const added = res.body.workflow as { board: string }
        assert(added.board === actors.board_a, 'agent add always targets its own board')
      }
    } else if (roll === 2) {
      const foreign = registry.workflows().read().workflows.find((w) => w.board === actors.board_b)
      if (foreign !== undefined) {
        const res = await call_json(registry, 'POST', `?session=${actors.board_a}`, agent, {
          action: 'remove',
          id: foreign.id,
        })
        assert(res.status === 404, 'bound agent cannot remove another board workflow')
      }
    } else if (roll === 3) {
      const own = registry.workflows().read().workflows.find((w) => w.board === actors.board_a)
      if (own !== undefined) {
        await call_json(registry, 'POST', `?session=${actors.board_a}`, agent, {
          action: 'change',
          id: own.id,
          recipe: `Updated recipe ${step}.`,
        })
      }
    } else if (roll === 4) {
      const board = prng.chance(0.5) ? actors.board_a : actors.board_b
      queue_note(registry, board, time, prng, `Step ${step} note`)
    } else {
      const delta_ms = (prng.chance(0.5) ? -1 : 1) * prng.between(1000, 3_600_000)
      time.wall_step(delta_ms)
    }
  } finally {
    grant.end()
  }
}

export async function workflows_simulate(
  prng: Prng,
  trace: (event: string) => void,
): Promise<void> {
  const time = new VirtualTime()
  const disk = new SimulatedDisk()
  const env: SimulatedRegistryEnvironment = registry_environment_simulated(time, disk)
  let registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine_key))
  const reopen = () => {
    registry.destroy()
    disk.revive()
    registry = BoardRegistry.open(env)
    registry.board(actors.board_a)
    registry.board(actors.board_b)
  }

  const actors = setup_boards(registry, time, prng)
  const add_owner = (name: string, board: string, recipe: string) =>
    call_json(registry, 'POST', '', { kind: 'machine' }, { action: 'add', name, board, recipe })

  try {
    assert((await add_owner('Seed A', actors.board_a, 'Work on A.')).status === 200, 'seed A')
    assert((await add_owner('Seed B', actors.board_b, 'Secret on B.')).status === 200, 'seed B')
    await scope_check(registry, time, actors)
    await host_access_check(registry, actors)

    for (let step = 0; step < 6; step += 1) {
      trace(`workflows step ${step}`)
      const fault = prng.chance(0.35)
      if (fault) {
        disk.dies_on_fault = prng.chance(0.5)
        disk.write_fault_armed = true
      }
      try {
        await workflows_step(registry, time, prng, actors, step)
      } catch (error) {
        if (error instanceof SimulatedCrash) reopen()
        else if (!(fault && error instanceof StorageError)) throw error
      }
      if (disk.dead) reopen()
      disk.write_fault_armed = false
      await scope_check(registry, time, actors)
      await host_access_check(registry, actors)
    }

    const added = await add_owner('Final durable', actors.board_b, 'Survives restart.')
    assert(added.status === 200, 'final owner add succeeds once faults stop')
    const before = registry.workflows().read()
    reopen()
    await scope_check(registry, time, actors)
    await host_access_check(registry, actors)
    const after = registry.workflows().read()
    assert(after.version === before.version, 'workflow version survives restart')
    assert(after.workflows.length === before.workflows.length, 'workflows survive restart')
  } finally {
    registry.destroy()
  }
}

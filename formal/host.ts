import { strict as assert } from 'node:assert'
import { BoardRegistry } from '../src/server/board_registry'
import { Devices, device_code_ms } from '../src/server/devices'
import { project_of } from '../src/shared/board_project'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { registry_environment_simulated } from '../src/simulation/simulated_registry'
import { VirtualTime } from '../src/simulation/virtual_time'
import { compare, type Machine } from './edges'

function pairing(): Machine {
  const disk = new SimulatedDisk()
  const time = new VirtualTime()
  let devices = Devices.open(disk, time)
  const code = devices.code()
  const issued: string[] = []
  const forgotten = new Set<string>()
  return {
    read() {
      const relay = devices.admitted()
      const paired = devices.list(null).length
      assert.equal(relay.devices.length, paired)
      for (const token of issued) assert.equal(devices.paired(token), !forgotten.has(token))
      const available = relay.codes.length > 0
      if (!available) assert.equal(devices.pair(code), null)
      return { paired, available, used: issued.length, revoked: forgotten.size }
    },
    actions: {
      Pair() {
        const token = devices.pair(code)
        assert(token)
        issued.push(token)
      },
      Forget() {
        const token = issued.find((one) => !forgotten.has(one))!
        assert(devices.forget_one(devices.id_of(token)))
        forgotten.add(token)
      },
      ForgetAll() {
        devices.forget_all()
        for (const token of issued) forgotten.add(token)
      },
      Expire() { time.advance(device_code_ms) },
      Restart() { devices = Devices.open(disk, time) },
    },
  }
}

function library(): Machine {
  const env = registry_environment_simulated(new VirtualTime())
  let registry = BoardRegistry.open(env)
  function project(name: string, parent: string | null = null) {
    const result = registry.project_create(name, parent)
    assert(result.kind === 'project')
    return result.project.id
  }
  const a = project('A')
  const b = project('B', a)
  const created = registry.create('Board')
  assert(created.kind === 'created')
  const id = created.session.id
  const folder = () => project_of(registry.projects(), id)?.id ?? null
  const parent = () => registry.project_find(b)?.parent ?? null
  function move(to: string | null) {
    assert.equal(registry.board_move(id, to, folder()).kind, 'moved')
  }
  const label = (key: string | null) => key === a ? 'A' : key === b ? 'B' : 'loose'
  return {
    close: () => registry.destroy(),
    read() {
      assert(registry.find('default'))
      assert(registry.projects().filter((one) => one.boards.includes(id)).length <= 1)
      return {
        a: !!registry.project_find(a), b: !!registry.project_find(b),
        live: !!registry.find(id), parent: label(parent()), filed: label(folder()),
      }
    },
    actions: {
      FileA: () => move(a),
      FileB: () => move(b),
      Unfile: () => move(null),
      Stale: () => assert.equal(registry.board_move(id, a, null).kind, 'stale'),
      Lift: () => assert.equal(registry.project_move(b, null, parent()).kind, 'project'),
      Nest: () => assert.equal(registry.project_move(b, a, parent()).kind, 'project'),
      Cycle: () => assert.equal(registry.project_move(a, b, null).kind, 'inside'),
      DropA: () => assert.equal(registry.project_remove(a, 'A'), 'removed'),
      DropB: () => assert.equal(registry.project_remove(b, 'B'), 'removed'),
      Delete: () => assert.equal(registry.remove(id), 'removed'),
      Reopen() { registry.destroy(); registry = BoardRegistry.open(env) },
    },
  }
}

await compare('Library', library)
await compare('Pairing', pairing)

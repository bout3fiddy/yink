import { expect, test } from 'bun:test'
import { time_real } from './time'

test('elapsed time runs through sleep while the monotonic clock stands still', () => {
  const performance_now = performance.now
  const monotonic_ms = performance_now()
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  performance.now = () => monotonic_ms
  try {
    const asleep_ms = 4 * 60 * 60_000
    wall_ms += asleep_ms
    const slept_ms = time_real.elapsed_ms()
    expect(slept_ms).toBeGreaterThanOrEqual(Math.floor(monotonic_ms) + asleep_ms - 1)
    wall_ms -= asleep_ms + 60_000
    expect(time_real.elapsed_ms()).toBe(slept_ms)
  } finally {
    Date.now = date_now
    performance.now = performance_now
  }
})

test('sleep still advances elapsed after a backward wall-clock step', () => {
  const date_now = Date.now
  const performance_now = performance.now
  const os = process.getBuiltinModule('node:os') as { uptime: () => number }
  const uptime = os.uptime
  const offset_ms = time_real.elapsed_ms() + 60_000
  let wall_ms = date_now() + offset_ms
  const monotonic_ms = performance_now()
  let uptime_s = uptime() + offset_ms / 1000
  Date.now = () => wall_ms
  performance.now = () => monotonic_ms
  os.uptime = () => uptime_s
  try {
    const asleep_ms = 5 * 60 * 60_000
    const clock_back_ms = 2 * 60 * 60_000
    wall_ms += asleep_ms
    uptime_s += asleep_ms / 1000
    const first_sleep_ms = time_real.elapsed_ms()
    wall_ms -= clock_back_ms
    wall_ms += asleep_ms
    uptime_s += asleep_ms / 1000
    const second_sleep_ms = time_real.elapsed_ms()
    expect(second_sleep_ms - first_sleep_ms).toBeGreaterThanOrEqual(asleep_ms - 1_000)
    wall_ms -= asleep_ms
    uptime_s -= asleep_ms / 1000
    expect(time_real.elapsed_ms()).toBe(second_sleep_ms)
  } finally {
    Date.now = date_now
    performance.now = performance_now
    os.uptime = uptime
  }
})

test('a pairing code outlives a forward wall-clock correction', async () => {
  const { Devices, device_code_ms } = await import('../server/devices')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  try {
    const devices = Devices.open(new SimulatedDisk(), time_real)
    const code = devices.code()
    wall_ms += time_real.elapsed_ms() + device_code_ms
    expect(devices.pair(code)).not.toBeNull()
    expect(devices.pair(devices.code())).not.toBeNull()
  } finally {
    Date.now = date_now
  }
})

test('a forward wall-clock correction does not cut a guest lease short', async () => {
  const { board_default_id } = await import('./board_session')
  const { Guests } = await import('../server/guests')
  const { guest_lease_holds, guests_reset } = await import('../server/http_guest_gate')
  const guests = guests_reset(new Guests(time_real))
  const invite = guests.invite_create(board_default_id)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock === 'string') throw new Error(knock)
  const admitted = guests.admit(board_default_id, knock.id)
  if (typeof admitted === 'string') throw new Error(admitted)
  const date_now = Date.now
  let wall_ms = date_now() + time_real.elapsed_ms() + 8 * 60 * 60_000
  Date.now = () => wall_ms
  try {
    expect(guest_lease_holds(admitted.id)).toBe(true)
    expect(guests.expiry(admitted.id)).not.toBeNull()
  } finally {
    Date.now = date_now
    guests_reset()
  }
})

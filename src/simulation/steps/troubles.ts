// What goes wrong around a program: it is stopped at any moment, the power goes, the disk fills,
// the network comes and goes, a device sleeps, the clock is set. Nothing saved may be lost by it.

import { assert } from '../../shared/assert'
import { pick } from '../outside/chance'
import type { Program } from '../outside/program'
import type { Kit } from '../world/run'
import type { Step } from '../world/step'

const hour_ms = 3600_000

const board_stopped: Step = {
  name: 'the board is stopped', weight: 1,
  run: (world, prng) => {
    if (!world.serving()) return
    const how = pick(prng, ['SIGTERM', 'SIGKILL', 'SIGKILL', 'SIGHUP'])
    world.note(`the board is sent ${how}`)
    world.server!.signal(how)
    // Told to stop, it ends well, and launchd leaves it so until it is started again.
    world.clock.after(prng.between(1, 5000), null, () => world.board_start_again())
  },
}

const board_stopped_saving: Step = {
  name: 'the board is stopped as it saves', weight: 3,
  run: (world, prng) => {
    if (!world.serving()) return
    let left = prng.below(prng.chance(0.5) ? 12 : 150)
    const after = prng.chance(0.5)
    const again_ms = prng.between(1, 3000)
    const stop = (program: Program, what: string, file: string) => {
      if (program !== world.server || left-- > 0) return 'go on' as const
      world.mac.trouble = null
      world.note(`the board is stopped ${after ? 'after' : 'before'} ${what} of ${file}`)
      world.clock.after(again_ms, null, () => world.board_start_again())
      return 'stop' as const
    }
    world.mac.trouble = after ? { changed: stop } : { changing: stop }
  },
}

const power_cut: Step = {
  name: 'the power goes', weight: 0.7,
  run: (world, prng) => {
    world.note('the power goes')
    world.mac.trouble = null
    world.power_cut()
    world.clock.after(prng.between(1, 60_000), null, () => {
      world.board_start_again()
      void world.stage.open('/')
    })
  },
}

const computer_restarted: Step = {
  name: 'the computer is restarted', weight: 0.7,
  run: async (world, prng) => {
    world.note('the computer is restarted')
    world.mac.trouble = null
    await world.shut_down()
    world.clock.after(prng.between(1, 60_000), null, () => {
      world.board_start_again()
      void world.stage.open('/')
    })
  },
}

// What little room is left may take a few more changes.
const disk_full: Step = {
  name: 'the disk is full for a while', weight: 0.7,
  run: (world, prng) => {
    if (world.mac.trouble !== null) return
    const for_ms = prng.between(10, 20_000)
    let left = prng.below(pick(prng, [1, 4, 100]))
    world.note(`the disk is full after ${left} more changes, for ${for_ms} ms`)
    world.trouble.disk_full = true
    world.mac.trouble = { changing: () => left-- > 0 ? 'go on' : 'full' }
    world.clock.after(for_ms, null, () => {
      world.mac.trouble = null
      world.trouble.disk_full = false
      world.note('the disk has room again')
    })
  },
}

// Now and then the disk fails to do what it is asked, as one does that is worn out.
const disk_fails: Step = {
  name: 'the disk fails now and then', weight: 0.7,
  run: (world, prng) => {
    if (world.mac.trouble !== null) return
    const for_ms = prng.between(10, 20_000)
    const one_in = pick(prng, [1, 3, 20])
    world.note(`the disk fails one time in ${one_in} for ${for_ms} ms`)
    world.trouble.disk_full = true
    world.mac.trouble = {
      changing: (program, what) => what !== 'unlink' && program.name !== '' &&
        prng.below(one_in) === 0 ? 'broken' : 'go on',
    }
    world.clock.after(for_ms, null, () => {
      world.mac.trouble = null
      world.trouble.disk_full = false
      world.note('the disk works again')
    })
  },
}

const disk_slow: Step = {
  name: 'the disk is slow for a while', weight: 1,
  run: (world, prng) => {
    world.mac.disk_ms_max = pick(prng, [50, 1000, 10_000])
    world.note(`a call to the disk takes up to ${world.mac.disk_ms_max} ms`)
    world.clock.after(prng.between(100, 60_000), null, () => world.mac.disk_ms_max = 4)
  },
}

// As when too many programs run, or a program was taken off the computer.
const programs_refused: Step = {
  name: 'no program can be started for a while', weight: 0.5,
  run: (world, prng) => {
    world.note('no program can be started')
    world.mac.start_refusal = () => true
    world.clock.after(prng.between(100, 30_000), null, () => world.mac.start_refusal = null)
  },
}

// Somebody starts the board while it runs. The second says so and goes, and the first goes on. When
// the first happens to end meanwhile, the second serves, until whoever started it stops it.
const board_twice: Step = {
  name: 'the board is started a second time', weight: 0.7, calm: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const first = world.server!
    const stop_ms = prng.between(5000, 60_000)
    const port = prng.chance(0.5) ? ['--port', '7357'] : []
    // Only this one: the person may run a board of their own beside it.
    let second: Program | null = null
    const starts = (program: Program) => void (second ??= program)
    world.starting.add(starts)
    const ends = world.command(['serve', ...port])
    world.starting.delete(starts)
    assert(second !== null, 'a command starts at once')
    world.clock.after(stop_ms, null, () => second!.signal('SIGINT'))
    const { code, err } = await ends
    world.note(`a second board ended: ${code} ${err.trim().split('\n')[0]}`)
    if (!world.calm) return
    const well = code !== 0 && !first.gone && world.server === first
    if (well) return
    world.finding('the rest keeps working', 'a second board',
      'A second board was started beside the first, and did not leave it alone.',
      `ended with ${code}: ${err}`)
  },
}

const network_gone: Step = {
  name: 'a device loses the network', weight: 2,
  run: (world, prng) => {
    const away = world.browsers.filter(({ computer }) => computer !== world.mac)
    if (away.length === 0) return
    const { computer } = pick(prng, away)
    const reach = prng.chance(0.5) ? 'hung' : 'down'
    const for_ms = prng.between(1, prng.chance(0.8) ? 10_000 : 600_000)
    world.note(`${computer.host.name} loses the network (${reach}) for ${for_ms} ms`)
    world.network.reach_set(computer.host, reach)
    world.clock.after(for_ms, null, () => world.network.reach_set(computer.host, 'up'))
  },
}

const network_poor: Step = {
  name: 'a device is on a poor network', weight: 1.5,
  run: (world, prng) => {
    const { computer } = pick(prng, world.browsers)
    computer.host.delay_ms_max = pick(prng, [1, 20, 200, 3000])
    computer.host.lost_per_thousand = pick(prng, [0, 0, 20, 200])
    computer.host.late_per_thousand = pick(prng, [0, 50, 250])
  },
}

const connection_dies: Step = {
  name: 'a live connection dies', weight: 1.5,
  run: (world, prng) => void world.network.socket_cut(prng),
}

const device_sleeps: Step = {
  name: 'a device sleeps', weight: 1,
  run: (world, prng) => {
    const { computer } = pick(prng, world.browsers)
    const for_ms = prng.between(100, prng.chance(0.7) ? 30_000 : 5 * hour_ms)
    world.note(`${computer.host.name} sleeps for ${for_ms} ms`)
    computer.sleep(for_ms)
  },
}

// A weekend, or longer than anything is kept. They wake one after another.
const nobody_there: Step = {
  name: 'nobody is there for days', weight: 0.4,
  run: (world, prng) => {
    const now_ms = world.clock.elapsed_ms()
    if (world.browsers.some(({ computer }) => computer.asleep_until_ms > now_ms)) return
    const days_ms = prng.between(1, pick(prng, [3, 45])) * 24 * hour_ms
    world.note(`nobody is there for ${days_ms / 24 / hour_ms} days`)
    for (const computer of new Set(world.browsers.map((one) => one.computer))) {
      computer.sleep(days_ms + prng.below(60_000))
    }
    world.skip_ms = days_ms + 60_000
  },
}

// Mostly a computer corrects itself by a time server, by less than a second. A clock is wrong by a
// lot only after an empty battery, or when somebody set the date by hand.
const clock_set: Step = {
  name: 'a clock is set', weight: 0.7,
  run: (world, prng) => {
    const small = prng.below(10) < 7
    const most_ms = small ? 900 : pick(prng, [61_000, 61_000, hour_ms, 40 * 24 * hour_ms])
    const by_ms = prng.between(1, most_ms) * pick(prng, [-1, 1])
    const others = world.browsers.filter(({ computer }) => computer !== world.mac)
    const computer = others.length > 0 && prng.chance(0.4) ? pick(prng, others).computer : world.mac
    computer.date_skew_ms += by_ms
    const whose = computer === world.mac ? 'the computer’s' : `${computer.host.name}’s`
    world.note(`${whose} clock is set by ${by_ms} ms`)
  },
}

const time_passes: Step = {
  name: 'time passes', weight: 1,
  run: async (world, prng) => {
    const ms = pick(prng, [2000, 60_000, 11 * 60_000, 5 * hour_ms])
    world.skip_ms = prng.between(ms / 2, ms)
  },
}

const steps: Step[] = [
  board_stopped, board_stopped_saving, power_cut, computer_restarted, disk_full,
  disk_fails, disk_slow,
  programs_refused, board_twice, network_gone, network_poor,
  connection_dies, device_sleeps, nobody_there, clock_set, time_passes,
]

export const troubles_kit: Kit = { steps }

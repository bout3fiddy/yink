// A way in asked of a home router the test holds (port_router_fixture.ts): by each of the
// three ways a router may speak, and through what a router, or anything else at home, may do.

import { expect, test } from 'bun:test'
import {
  PortMap,
  asks_per_minute_max,
  look_again_ms,
  look_rest_ms,
  way_lifetime_s,
  ways_max,
  ways_read,
} from './port_map'
import { mac_read } from './port_ask'
import { Router, type Kind } from './port_router_fixture'
import {
  address_public,
  pcp_announce_ask,
  pcp_announce_read,
  pcp_map_ask,
  pcp_map_read,
  pmp_address_read,
  pmp_map_read,
  upnp_address_read,
  upnp_control,
  upnp_found,
  upnp_order,
  upnp_services,
} from './port_words'

const seen = '8.8.4.4'
// Long enough for what was asked of the test's router, and not waited on, to be done.
const tick = () => new Promise((done) => setTimeout(done, 0))
const ways = (router: Router) => [...router.ways].map(([port, way]) => [port, way.internal])

for (const kind of ['pcp', 'nat-pmp', 'upnp'] as Kind[]) {
  test(`${kind}: a way is opened for a meeting, kept while it lives, and given back`, async () => {
    const router = new Router([kind])
    const said: string[] = []
    const map = new PortMap(router.deps(said))
    expect(map.known).toBe(false)
    expect(await map.open(50_000, seen)).toBeNull()

    await map.look()
    expect(map.known).toBe(true)
    expect(said).toEqual([`way in: the router gives one (${kind})`])
    // Looking opened nothing.
    expect(router.ways.size).toBe(0)
    expect(router.asked.every((ask) => /announce|address/.test(ask))).toBe(true)

    const way = await map.open(50_000, seen)
    expect(way).toMatchObject({ address: seen, port: 50_000, internal: 50_000 })
    expect(ways(router)).toEqual([[50_000, 50_000]])

    // Before half its life nothing is asked; after it, the same way is asked for again, and
    // the router, which knows a way by the word it was asked with, takes it for the same.
    const asked = router.asked.length
    expect(await map.renew(way!)).toBe(true)
    expect(router.asked.length).toBe(asked)
    router.now_ms += (way_lifetime_s / 2) * 1000 + 1
    expect(await map.renew(way!)).toBe(true)
    expect(router.asked.length).toBe(asked + 1)
    expect(ways(router)).toEqual([[50_000, 50_000]])

    await map.close(way!)
    expect(router.ways.size).toBe(0)
    expect(await map.renew(way!)).toBe(false)
  })

  test(`${kind}: a way is given back whatever has become of the router since`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    const first = await map.open(50_000, seen)
    const second = await map.open(50_001, seen)
    expect(router.ways.size).toBe(2)

    // An asking goes unanswered: the router is no longer taken as known.
    router.silent = true
    expect(await map.open(50_002, seen)).toBeNull()
    expect(map.known).toBe(false)
    router.silent = false

    // The ways open are still renewed and given back, as each was asked for.
    router.now_ms += (way_lifetime_s / 2) * 1000 + 1
    expect(await map.renew(first!)).toBe(true)
    await map.close(first!)
    await map.close(second!)
    expect(router.ways.size).toBe(0)
  })

  test(`${kind}: a way the router made and could not say is given back`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    // The answer is lost; so is the answer to the giving back, which the router still hears.
    router.unheard = true
    expect(await map.open(50_000, seen)).toBeNull()
    // The meeting did not wait on the giving back; a computer that stops does.
    await map.close_all()
    expect(router.ways.size).toBe(0)
  })

  test(`${kind}: ways a fallen computer left open are given back when it starts`, async () => {
    const router = new Router([kind])
    const fallen = new PortMap(router.deps())
    await fallen.look()
    await fallen.open(50_000, seen)
    await fallen.open(50_001, seen)
    expect(router.ways.size).toBe(2)
    expect(JSON.parse(router.kept!).length).toBe(2)

    const said: string[] = []
    const started = new PortMap(router.deps(said))
    await started.recover()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
    expect(said).toEqual(['way in: 2 left open are given back'])
  })

  test(`${kind}: a giving back the router did not hear is owed until it has`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    const way = await map.open(50_000, seen)
    // Written down before the router was asked, and still when it does not hear the giving back.
    router.silent = true
    await map.close(way!)
    expect(router.ways.size).toBe(1)
    expect(JSON.parse(router.kept!).length).toBe(1)

    // Offered again at a later look, and forgotten only once the router has said it is gone.
    router.silent = false
    router.now_ms += 60_000
    await map.look()
    await map.close_all()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
  })

  test(`${kind}: what was left open stays written while the router cannot be asked`, async () => {
    const router = new Router([kind])
    const fallen = new PortMap(router.deps())
    await fallen.look()
    await fallen.open(50_000, seen)

    // Started before the network is there, then on another network, where the same address
    // would be someone else's router: nothing is asked, and nothing is forgotten.
    const said: string[] = []
    router.silent = true
    await new PortMap(router.deps(said)).recover()
    expect(said[1]).toBe('way in: 1 not yet given back')
    router.silent = false
    router.moved = { gateway: '10.0.0.1', local: '10.0.0.7' }
    const asked = router.asked.length
    await new PortMap(router.deps()).recover()
    expect(router.asked.length).toBe(asked)
    expect(JSON.parse(router.kept!).length).toBe(1)

    router.moved = null
    await new PortMap(router.deps()).recover()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
  })

  test(`${kind}: a computer that has moved keeps no way to where it was`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    const way = await map.open(50_000, seen)
    expect(router.ways.size).toBe(1)

    // Another address on the same network: the way led to the old one, and is given back.
    router.moved = { gateway: router.gateway, local: '192.168.1.99', mac: router.mac }
    router.now_ms += (way_lifetime_s / 2) * 1000 + 1
    expect(await map.renew(way!)).toBe(false)
    expect(router.ways.size).toBe(0)
    // And none is asked for by what was known of the router before.
    const asked = router.asked.length
    expect(await map.open(50_001, seen)).toBeNull()
    expect(router.asked.length).toBe(asked)
    expect(map.known).toBe(false)
  })

  test(`${kind}: a way being asked for as the computer stops is not lost sight of`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    const opening = map.open(50_000, seen)
    const stopping = map.close_all()
    // The router made it; the computer, stopping, takes none, and gives it back.
    expect(await opening).toBeNull()
    await stopping
    await map.close_all()
    expect(router.ways.size).toBe(0)
    expect(await map.open(50_001, seen)).toBeNull()
  })

  test(`${kind}: a router elsewhere at the same address is not taken for ours`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    const way = await map.open(50_000, seen)
    // A cafe's router: the same address, the same address given to the computer, another box.
    const cafe = '66:77:88:99:aa:bb'
    router.moved = { gateway: router.gateway, local: router.local, mac: cafe }
    const asked = router.asked.length
    router.now_ms += (way_lifetime_s / 2) * 1000 + 1
    expect(await map.renew(way!)).toBe(false)
    await map.close(way!)
    await map.look()
    // Asked for nothing: it holds no way of this computer's, and the one at home is still owed.
    const since = router.asked.slice(asked)
    expect(since.filter((ask) => !/announce|address/.test(ask))).toEqual([])
    expect(JSON.parse(router.kept!).length).toBe(1)

    router.moved = null
    await new PortMap(router.deps()).recover()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
  })

  test(`${kind}: an old way owed is not given back over a newer at the same port`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    const old = await map.open(50_000, seen)
    router.silent = true
    await map.close(old!)
    router.silent = false
    router.now_ms += 60_000
    await map.look()
    await tick()

    // A later meeting comes to listen at the same port: its way is the one at that port now.
    const newer = await map.open(50_000, seen)
    expect(newer).not.toBeNull()
    router.now_ms += 60_000
    await map.look()
    await tick()
    expect(ways(router)).toEqual([[50_000, 50_000]])
    expect(JSON.parse(router.kept!).length).toBe(1)
    await map.close_all()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
  })

  test(`${kind}: a way renewed as its meeting ends is not left behind`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    const way = await map.open(50_000, seen)
    router.now_ms += (way_lifetime_s / 2) * 1000 + 1
    const renewing = map.renew(way!)
    const closing = map.close(way!)
    expect(await renewing).toBe(false)
    await closing
    await map.close_all()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
  })

  test(`${kind}: a computer that stops gives back every way it holds`, async () => {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    await map.open(50_000, seen)
    await map.open(50_001, seen)
    await map.close_all()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
  })
}

test('the first way a router speaks is the one used: PCP, then NAT-PMP, then UPnP', async () => {
  for (const [kinds, by] of [
    [['upnp', 'nat-pmp', 'pcp'], 'pcp'],
    [['upnp', 'nat-pmp'], 'nat-pmp'],
    [['upnp'], 'upnp'],
  ] as [Kind[], Kind][]) {
    const said: string[] = []
    await new PortMap(new Router(kinds).deps(said)).look()
    expect(said).toEqual([`way in: the router gives one (${by})`])
  }
})

test('a router with no address of its own outside is of no use, and is said to be', async () => {
  for (const address of ['192.168.0.2', '10.4.4.4', '100.64.9.9', '172.20.1.1', '0.0.0.0']) {
    for (const kind of ['nat-pmp', 'upnp'] as Kind[]) {
      const router = new Router([kind])
      router.address = address
      const said: string[] = []
      const map = new PortMap(router.deps(said))
      await map.look()
      expect(map.known).toBe(false)
      expect(await map.open(50_000, seen)).toBeNull()
      expect(said).toEqual([`way in: the router has no address of its own outside (${kind})`])
    }
    // PCP says where it is only with a way: the way is given back at once.
    const router = new Router(['pcp'])
    router.address = address
    const map = new PortMap(router.deps())
    await map.look()
    expect(await map.open(50_000, seen)).toBeNull()
    await map.close_all()
    expect(router.ways.size).toBe(0)
  }
})

test('a way is opened only where a server outside saw the computer', async () => {
  for (const kind of ['pcp', 'nat-pmp', 'upnp'] as Kind[]) {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    // Seen elsewhere than the router says it is: another router is in between, or one lies.
    expect(await map.open(50_000, '9.9.9.9')).toBeNull()
    // Seen at no address of the internet's own.
    expect(await map.open(50_000, '192.168.1.20')).toBeNull()
    expect(await map.open(50_000, 'not an address')).toBeNull()
    expect(router.ways.size).toBe(0)
    expect(await map.open(50_000, seen)).not.toBeNull()
  }
})

test('the router is looked for once at a time, and again only after a while', async () => {
  const router = new Router([])
  const deps = router.deps()
  let searches = 0
  const map = new PortMap({
    ...deps,
    search: (gateway, bytes, wait_ms) => {
      searches += 1
      return deps.search(gateway, bytes, wait_ms)
    },
  })
  await Promise.all([map.look(), map.look(), map.look()])
  expect(searches).toBe(upnp_services.length)
  await map.look()
  expect(searches).toBe(upnp_services.length)
  router.now_ms += look_rest_ms
  await map.look()
  expect(searches).toBe(2 * upnp_services.length)
  expect(await map.open(50_000, seen)).toBeNull()
})

test('a router changed for another is found at the next look', async () => {
  const router = new Router(['nat-pmp'])
  const said: string[] = []
  const map = new PortMap(router.deps(said))
  await map.look()
  const way = await map.open(50_000, seen)

  // Another router, at another address outside: no way is opened where the old one was.
  router.address = '9.9.9.9'
  router.now_ms += look_rest_ms
  await map.look()
  expect(await map.open(50_001, seen)).toBeNull()
  expect(await map.open(50_001, '9.9.9.9')).not.toBeNull()
  // The old way is still its own to give back.
  await map.close(way!)
  expect(ways(router)).toEqual([[50_001, 50_001]])
})

test('a router that gives another port than asked is taken at its word, where it may', async () => {
  for (const kind of ['pcp', 'nat-pmp'] as Kind[]) {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    router.shift = 7
    const way = await map.open(50_000, seen)
    expect(way).toMatchObject({ port: 50_007, internal: 50_000 })
    router.now_ms += way_lifetime_s * 1000
    expect(await map.renew(way!)).toBe(true)
    await map.close(way!)
    expect(router.ways.size).toBe(0)
  }
  // UPnP gives the port asked for or none.
  const router = new Router(['upnp'])
  const map = new PortMap(router.deps())
  await map.look()
  router.shift = 7
  expect(await map.open(50_000, seen)).toBeNull()
  expect(router.ways.size).toBe(0)
})

test('a short life given is renewed in half of it; none given is no way', async () => {
  const router = new Router(['nat-pmp'])
  const map = new PortMap(router.deps())
  await map.look()
  router.lifetime_s = 120
  const way = await map.open(50_000, seen)
  expect(way!.renew_at_ms).toBe(router.now_ms + 60_000)
  router.lifetime_s = 0
  expect(await map.open(50_001, seen)).toBeNull()
})

test('what comes as from the router and does not read is passed over', async () => {
  for (const kind of ['pcp', 'nat-pmp'] as Kind[]) {
    const router = new Router([kind])
    // An address answer naming somewhere else is not one to a way asked for; nor is noise.
    router.junk.push(new Uint8Array([9, 9, 9]), new Uint8Array(16), new Uint8Array(60))
    const map = new PortMap(router.deps())
    await map.look()
    expect(map.known).toBe(true)
    expect(await map.open(50_000, seen)).toMatchObject({ port: 50_000 })
  }
})

test('no more ways are held at once than the meetings there can be', async () => {
  const router = new Router(['nat-pmp'])
  const map = new PortMap(router.deps())
  await map.look()
  for (let i = 0; i < ways_max; i++) {
    // Few are asked for in a minute, so they are asked for over several.
    if (i % asks_per_minute_max === 0) router.now_ms += 60_000
    expect(await map.open(40_000 + i, seen)).not.toBeNull()
  }
  router.now_ms += 60_000
  expect(await map.open(50_000, seen)).toBeNull()
  expect(router.ways.size).toBe(ways_max)
})

test('a port the router has given another is left as it is', async () => {
  const router = new Router(['upnp'])
  const map = new PortMap(router.deps())
  await map.look()
  // Another device at home has the port: the router refuses, and nothing of that device's
  // is taken from it by a giving back.
  router.ways.set(50_000, { internal: 9, nonce: 'another' })
  expect(await map.open(50_000, seen)).toBeNull()
  await map.close_all()
  expect(ways(router)).toEqual([[50_000, 9]])
  expect(router.asked.filter((ask) => ask.endsWith(' 0'))).toEqual([])
  expect(router.kept).toBe('[]')
  expect(map.known).toBe(true)
})

// Left open by a computer that fell, a way the router has since given another is not taken
// from it, and nothing is owed for it any more (#141). Nor is it taken when the router will not
// say whose it is now, even with its fault sent as 200: then it stays owed (#148, #154).
for (const untold of [0, 500, 200]) {
  test(`a port left open and since given another is left as it is, untold: ${untold}`, async () => {
    const router = new Router(['upnp'])
    const fallen = new PortMap(router.deps())
    await fallen.look()
    expect(await fallen.open(50_000, seen)).not.toBeNull()
    router.ways.set(50_000, { internal: 9, nonce: 'another' })
    router.untold = untold
    const started = new PortMap(router.deps())
    await started.recover()
    await started.look()
    await started.close_all()
    expect(ways(router)).toEqual([[50_000, 9]])
    expect(router.asked.filter((ask) => ask.endsWith(' 0'))).toEqual([])
    expect(JSON.parse(router.kept!).length).toBe(untold === 0 ? 0 : 1)
  })
}

test('a UPnP fault said only inside an XML comment does not clear an owed way', async () => {
  const router = new Router(['upnp'])
  const fallen = new PortMap(router.deps())
  await fallen.look()
  expect(await fallen.open(50_000, seen)).not.toBeNull()

  const deps = router.deps()
  const fetch: typeof deps.fetch = async (url, init) => {
    const answer = await deps.fetch(url, init)
    if (!String(init.body).includes('GetSpecificPortMappingEntry')) return answer
    const text = await answer.text()
    return new Response(`${text}<!-- <errorCode>714</errorCode> -->`, {
      status: answer.status,
      headers: answer.headers,
    })
  }
  await new PortMap({ ...deps, fetch }).recover()
  expect(router.ways.has(50_000)).toBe(false)
  expect(JSON.parse(router.kept!)).toEqual([])
})

for (const body of [
  '<errorCode>401</errorCode>',
  '<s:Fault><faultstring>UPnPError</faultstring></s:Fault>',
]) {
  test(`a DeletePortMapping fault answered with 200 stays owed: ${body.slice(0, 12)}`, async () => {
    const router = new Router(['upnp'])
    const fallen = new PortMap(router.deps())
    await fallen.look()
    expect(await fallen.open(50_000, seen)).not.toBeNull()

    const deps = router.deps()
    const started = new PortMap({
      ...deps,
      fetch: async (url, init) =>
        String(init.body).includes('DeletePortMapping')
          ? new Response(body, { status: 200 })
          : deps.fetch(url, init),
    })
    await started.recover()
    expect(router.ways.size).toBe(1)
    expect(JSON.parse(router.kept!)).toHaveLength(1)
    await started.close_all()
  })
}

test('what is owed back does not stand in the way of new ways, nor wait for ever', async () => {
  const router = new Router(['upnp'])
  const day_ms = 24 * 60 * 60_000
  const map = new PortMap(router.deps())
  await map.look()
  const way = await map.open(50_000, seen)
  router.silent = true
  await map.close(way!)
  router.silent = false
  // Owed to a router this computer is no longer beside: started again and again within a
  // day, the day is still counted from when the way was first owed.
  router.moved = { gateway: '10.0.0.1', local: '10.0.0.7' }
  for (let start = 0; start < 3; start++) {
    router.now_ms += day_ms / 2 - 1
    await new PortMap(router.deps()).recover()
    expect(JSON.parse(router.kept!).length).toBe(start < 2 ? 1 : 0)
  }

  // And many owed elsewhere leave a router that is here free to give ways.
  const route = { gateway: '10.0.0.1', local: '10.0.0.7' }
  const left = Array.from({ length: ways_max }, (_, at) => ({
    address: seen, port: 40_000 + at, internal: 40_000 + at, nonce: 'ab'.repeat(12),
    via: { by: 'nat-pmp', route, address: seen }, renew_at_ms: 0,
  }))
  router.moved = null
  router.kept = JSON.stringify(left)
  const started = new PortMap(router.deps())
  await started.recover()
  await started.look()
  expect(await started.open(50_001, seen)).not.toBeNull()
  // What lapses by itself is not asked after for long.
  router.now_ms += 5 * 60_000
  await started.look()
  await tick()
  expect(JSON.parse(router.kept!).length).toBe(1)
})

test('a route that cannot be told for a moment costs one way, not the router', async () => {
  const router = new Router(['pcp'])
  const map = new PortMap(router.deps())
  await map.look()
  router.lost = true
  expect(await map.open(50_000, seen)).toBeNull()
  expect(map.known).toBe(true)
  expect(router.kept).toBe('[]')
  router.lost = false
  expect(await map.open(50_000, seen)).not.toBeNull()
})

test('a router is told on the wire by its address there, however a program writes it', () => {
  const mac = '0a:01:2c:3d:4e:05'
  expect(mac_read('? (192.168.68.1) at a:1:2c:3d:4e:5 on en1 ifscope [ethernet]')).toBe(mac)
  expect(mac_read('192.168.1.1 dev eth0 lladdr 0A:01:2C:3D:4E:05 REACHABLE')).toBe(mac)
  expect(mac_read('? (192.168.68.1) at (incomplete) on en1 ifscope [ethernet]')).toBeNull()
  expect(mac_read('')).toBeNull()
})

test('a way that cannot be written down is not asked for', async () => {
  const router = new Router(['pcp'])
  const deps = router.deps()
  let full = false
  const kept = {
    read: () => null,
    write: () => {
      if (full) throw new Error('no room')
    },
  }
  const map = new PortMap({ ...deps, kept })
  await map.look()
  full = true
  const asked = router.asked.length
  expect(await map.open(50_000, seen)).toBeNull()
  expect(router.asked.length).toBe(asked)
  expect(router.ways.size).toBe(0)
})

test('a way owed stays owed when the way at its port cannot be written down', async () => {
  const router = new Router(['pcp'])
  const deps = router.deps()
  let full = false
  const kept = {
    read: () => router.kept,
    write: (text: string) => {
      if (full) throw new Error('no room')
      router.kept = text
    },
  }
  const map = new PortMap({ ...deps, kept })
  await map.look()
  const old = await map.open(50_000, seen)
  router.silent = true
  await map.close(old!)
  router.silent = false

  full = true
  expect(await map.open(50_000, seen)).toBeNull()
  full = false
  router.now_ms += 60_000
  await map.look()
  await map.close_all()
  expect(router.ways.size).toBe(0)
  expect(router.kept).toBe('[]')
})

// Nor when the new way is never asked for, or the router refuses it: the old may hold the port.
for (const how of ['a route not told', 'a refusal'] as const) {
  test(`a way owed stays owed when the way at its port ends in ${how}`, async () => {
    const router = new Router(['pcp'])
    const map = new PortMap(router.deps())
    await map.look()
    const old = await map.open(50_000, seen)
    router.silent = true
    await map.close(old!)
    router.silent = false

    // PCP refuses a way at a port another word holds: here, the old way's.
    router.lost = how === 'a route not told'
    expect(await map.open(50_000, seen)).toBeNull()
    router.lost = false
    // A router that said nothing it could read is looked for again a minute on.
    router.now_ms += 120_000
    await map.look()
    await map.close_all()
    // No way is left open on the router; one it refused may stay written, to be offered again.
    expect(router.ways.size).toBe(0)
  })
}

test('a computer that stops waits on a way still being asked for', async () => {
  const router = new Router(['upnp'])
  const map = new PortMap(router.deps())
  await map.look()
  const opening = map.open(50_000, seen)
  // Stopped once, as the computer does it: the asking is heard out, and what it made given back.
  await map.close_all()
  expect(await opening).toBeNull()
  expect(router.ways.size).toBe(0)
  expect(router.kept).toBe('[]')
})

test('shutdown drains a renewal that reaches the router after its first release', async () => {
  const router = new Router(['pcp'])
  const deps = router.deps()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let delay = false
  const map = new PortMap({
    ...deps,
    udp: async (host, port, bytes, wait_ms, read) => {
      if (delay) {
        delay = false
        entered.resolve()
        await release.promise
      }
      return deps.udp(host, port, bytes, wait_ms, read)
    },
  })
  await map.look()
  const way = await map.open(50_000, seen)
  router.now_ms += (way_lifetime_s / 2) * 1000 + 1
  delay = true
  const renewal = map.renew(way!)
  await entered.promise

  let stopped = false
  const closing = map.close_all().then(() => { stopped = true })
  await tick()
  const finished_early = stopped
  release.resolve()
  expect(await renewal).toBe(false)
  await closing
  expect(finished_early).toBe(false)
  expect(router.ways.size).toBe(0)
  expect(router.kept).toBe('[]')
})

test('a device met over and over has the router asked only so often', async () => {
  const router = new Router(['pcp'])
  const map = new PortMap(router.deps())
  await map.look()
  for (let i = 0; i < asks_per_minute_max; i++) {
    const way = await map.open(40_000 + i, seen)
    expect(way).not.toBeNull()
    await map.close(way!)
  }
  // One more in the same minute is not asked of the router at all: the meeting goes without.
  const asked = router.asked.length
  expect(await map.open(41_000, seen)).toBeNull()
  expect(router.asked.length).toBe(asked)
  expect(map.known).toBe(true)
  router.now_ms += 60_000
  expect(await map.open(41_000, seen)).not.toBeNull()
  expect(ways(router)).toEqual([[41_000, 41_000]])
})

test('a router that answered nothing once is looked for again soon', async () => {
  const router = new Router(['nat-pmp'])
  const map = new PortMap(router.deps())
  await map.look()
  router.silent = true
  expect(await map.open(50_000, seen)).toBeNull()
  expect(map.known).toBe(false)
  router.silent = false

  // Not at once, which a device asking over and over would make of it, but within a minute
  // or so rather than the long while between other lookings.
  await map.look()
  expect(map.known).toBe(false)
  router.now_ms += look_again_ms
  await map.look()
  expect(map.known).toBe(true)
  expect(look_again_ms).toBeLessThan(look_rest_ms)
})

test('anything else at home that answers a search is not believed', async () => {
  const router = new Router(['upnp'])
  const elsewhere = (location: string) => `HTTP/1.1 200 OK\r\nLOCATION: ${location}\r\n\r\n`
  router.strangers.push(
    elsewhere('http://192.168.1.66:5000/root.xml'),
    elsewhere('http://evil.example/root.xml'),
    elsewhere('https://192.168.1.1/root.xml'),
    elsewhere('file:///etc/passwd'),
    'HTTP/1.1 404 Not Found\r\nLOCATION: http://192.168.1.1/x\r\n\r\n',
    'x'.repeat(5000),
  )
  const deps = router.deps()
  const read: string[] = []
  const map = new PortMap({
    ...deps,
    fetch: (url, init) => {
      read.push(new URL(url).host)
      return deps.fetch(url, init)
    },
  })
  await map.look()
  expect(map.known).toBe(true)
  expect([...new Set(read)]).toEqual(['192.168.1.1:5000'])
})

test('a router that says too much, or packs it, or never stops, is not read', async () => {
  const router = new Router(['upnp'])
  const deps = router.deps()
  const bodies: Record<string, () => Response> = {
    long: () => new Response('x'.repeat(600 * 1024)),
    packed: () => new Response('<root/>', { headers: { 'content-encoding': 'gzip' } }),
    endless: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull: (controller) => controller.enqueue(new Uint8Array(64 * 1024)),
        }),
      ),
  }
  for (const [name, body] of Object.entries(bodies)) {
    let asked = 0
    const map = new PortMap({
      ...deps,
      fetch: async (_url, init) => {
        asked += 1
        expect((init.headers as Record<string, string>)['accept-encoding']).toBe('identity')
        return body()
      },
    })
    router.now_ms += look_rest_ms
    await map.look()
    expect(`${name} ${map.known}`).toBe(`${name} false`)
    expect(asked).toBeGreaterThan(0)
  }
})

test('ways written down are read as anyone could have written them', () => {
  const route = { gateway: '192.168.1.1', local: '192.168.1.20' }
  const way = { address: seen, port: 50_000, internal: 50_000, nonce: 'ab'.repeat(12) }
  const control = 'http://192.168.1.1:5000/ctl'
  const good = [
    { ...way, via: { by: 'pcp', route, address: null } },
    { ...way, via: { by: 'upnp', route, control, service: upnp_services[1] } },
  ]
  expect(ways_read(JSON.stringify(good)).length).toBe(2)
  const bad = [
    null, 7, 'way', {}, { ...way }, { ...way, via: null },
    { ...way, port: 0, via: good[0]!.via },
    { ...way, internal: 70_000, via: good[0]!.via },
    { ...way, nonce: 'zz', via: good[0]!.via },
    { ...way, via: { by: 'other', route } },
    { ...way, via: { by: 'pcp', route: { gateway: 'evil.example', local: '1.2.3.4' } } },
    // No address at all, and a router that is not at home.
    { ...way, via: { by: 'pcp', route: { gateway: '192.168.1.999', local: '192.168.1.20' } } },
    { ...way, address: '8.8.4.444', via: good[0]!.via },
    { ...way, via: { by: 'pcp', route: { gateway: '8.8.8.8', local: '192.168.1.20' } } },
    // Orders that would go elsewhere than the router, or to no service known.
    { ...way, via: { ...good[1]!.via, control: 'http://192.168.1.66/ctl' } },
    { ...way, via: { ...good[1]!.via, control: 'https://192.168.1.1/ctl' } },
    { ...way, via: { ...good[1]!.via, control: ' http://192.168.1.1:5000/ctl' } },
    { ...way, via: { ...good[1]!.via, control: 'HTTP://192.168.1.1:5000/ctl' } },
    { ...way, via: { by: 'pcp', route: { ...route, mac: 'not one' } } },
    { ...way, via: { ...good[1]!.via, service: 'urn:x' } },
  ]
  expect(ways_read(JSON.stringify(bad))).toEqual([])
  expect(ways_read('[{"cut short')).toEqual([])
  expect(ways_read('{"not": "a list"}')).toEqual([])
  expect(ways_read(JSON.stringify(Array(500).fill(good[0]))).length).toBe(ways_max)
})

test('what a router says is read by its form, or not at all', () => {
  expect(pmp_address_read(new Uint8Array([0, 128, 0, 0, 0, 0, 0, 1, 8, 8, 4, 4]))).toBe('8.8.4.4')
  // A failure said, another answer, a short one.
  expect(pmp_address_read(new Uint8Array([0, 128, 0, 3, 0, 0, 0, 1, 8, 8, 4, 4]))).toBeNull()
  expect(pmp_address_read(new Uint8Array([0, 129, 0, 0, 0, 0, 0, 1, 8, 8, 4, 4]))).toBeNull()
  expect(pmp_address_read(new Uint8Array(11))).toBeNull()

  const mapped = new Uint8Array(16)
  mapped[1] = 129
  new DataView(mapped.buffer).setUint16(8, 50_000)
  new DataView(mapped.buffer).setUint16(10, 50_001)
  new DataView(mapped.buffer).setUint32(12, 600)
  expect(pmp_map_read(mapped, 50_000)).toEqual({ port: 50_001, lifetime_s: 600, address: null })
  // For another port than was asked of; a way with no port.
  expect(pmp_map_read(mapped, 50_002)).toBeNull()
  new DataView(mapped.buffer).setUint16(10, 0)
  expect(pmp_map_read(mapped, 50_000)).toBeNull()

  const nonce = new Uint8Array(12).fill(7)
  const answer = pcp_map_ask('192.168.1.20', nonce, 50_000, 50_000, 600)
  expect(answer.length).toBe(60)
  expect(pcp_map_read(answer, nonce, 50_000)).toBeNull()
  answer[1] = 129
  answer.set([8, 8, 4, 4], 56)
  expect(pcp_map_read(answer, nonce, 50_000)).toEqual({
    port: 50_000, lifetime_s: 600, address: '8.8.4.4',
  })
  // Another's nonce, a refusal, another port.
  expect(pcp_map_read(answer, new Uint8Array(12).fill(8), 50_000)).toBeNull()
  expect(pcp_map_read(answer, nonce, 50_001)).toBeNull()
  answer[3] = 2
  expect(pcp_map_read(answer, nonce, 50_000)).toBeNull()

  const announce = pcp_announce_ask('192.168.1.20')
  expect(announce.length).toBe(24)
  expect(pcp_announce_read(announce)).toBeNull()
  announce[1] = 128
  expect(pcp_announce_read(announce)).toBe(true)
  announce[3] = 1
  expect(pcp_announce_read(announce)).toBeNull()
})

test('an address is of use only when anyone could send to it', () => {
  const some = ['8.8.4.4', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '11.0.0.1']
  for (const address of some) {
    expect(address_public(address)).toBe(true)
  }
  const none = [
    '10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.1.1', '100.64.0.1', '100.127.0.1',
    '127.0.0.1', '169.254.1.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.1',
    '198.51.100.1', '203.0.113.1', '198.18.0.1', '1.2.3', '1.2.3.4.5', '256.1.1.1', 'a.b.c.d', '',
    '::1',
  ]
  for (const address of none) expect(address_public(address)).toBe(false)
})

test('a router describes itself, and takes orders, only at its own address', () => {
  const gateway = '192.168.1.1'
  const answer = `HTTP/1.1 200 OK\r\nLocation: http://${gateway}:80/d.xml\r\n\r\n`
  const from = upnp_found(answer, gateway)
  expect(from?.href).toBe(`http://${gateway}/d.xml`)
  const service = (kind: string, control: string) =>
    `<service><serviceType>${kind}</serviceType><controlURL>${control}</controlURL></service>`
  const wan = upnp_services[1]
  expect(upnp_control(service(wan, '/ctl'), from!)?.url.href).toBe(`http://${gateway}/ctl`)
  // Another kind of service; orders sent elsewhere; a description past all bounds.
  expect(upnp_control(service('urn:other:service:Layer3Forwarding:1', '/ctl'), from!)).toBeNull()
  expect(upnp_control(service(wan, 'http://192.168.1.66/ctl'), from!)).toBeNull()
  expect(upnp_control(service(wan, `http://${gateway}:81/ctl`), from!)).toBeNull()
  expect(upnp_control(service(wan, '/ctl') + ' '.repeat(600_000), from!)).toBeNull()
  // A place that asks something of the router is not where it describes itself, and orders
  // are taken at a short address.
  const asks = (location: string) =>
    upnp_found(`HTTP/1.1 200 OK\r\nLocation: ${location}\r\n\r\n`, gateway)
  expect(asks(`http://${gateway}/apply.cgi?action=reboot`)).toBeNull()
  expect(asks(`http://admin:admin@${gateway}/d.xml`)).toBeNull()
  expect(asks(`http://${gateway}/d.xml#x`)).toBeNull()
  expect(upnp_control(service(wan, `/${'c'.repeat(3000)}`), from!)).toBeNull()
  // The first of a kind known is taken, past one that is not.
  const both = service('urn:other:service:X:1', '/no') + service(wan, '/yes')
  expect(upnp_control(both, from!)?.url.pathname).toBe('/yes')

  const order = upnp_order(wan, 'AddPortMapping', { NewExternalPort: 50_000, NewProtocol: 'UDP' })
  expect(order.headers.soapaction).toBe(`"${wan}#AddPortMapping"`)
  expect(order.body).toContain('<NewExternalPort>50000</NewExternalPort>')
  expect(() => upnp_order(wan, 'AddPortMapping', { NewRemoteHost: '<x>' })).toThrow()

  const said = '<NewExternalIPAddress>8.8.4.4</NewExternalIPAddress>'
  expect(upnp_address_read(said)).toBe('8.8.4.4')
  expect(upnp_address_read('<NewExternalIPAddress>evil.example</NewExternalIPAddress>')).toBeNull()
  // Written with noughts before, it is said again plainly: no reader takes it for another.
  const padded = '<NewExternalIPAddress>012.034.056.078</NewExternalIPAddress>'
  expect(upnp_address_read(padded)).toBe('12.34.56.78')
  expect(upnp_address_read('<NewExternalIPAddress>1.2.3.999</NewExternalIPAddress>')).toBeNull()
})

test('a router that stops answering is looked for every minute until it answers', async () => {
  const router = new Router(['nat-pmp'])
  const map = new PortMap(router.deps())
  await map.look()
  expect(map.known).toBe(true)

  // Each lookup that finds none leaves the next to come a minute on, and the next after it
  // again, rather than only the first: a router that stopped answering is met when it is back.
  router.silent = true
  router.now_ms += look_rest_ms
  await map.look()
  expect(map.known).toBe(false)
  for (let miss = 0; miss < 2; miss++) {
    router.now_ms += look_again_ms
    await map.look()
    expect(map.known).toBe(false)
  }
  router.silent = false
  router.now_ms += look_again_ms
  await map.look()
  expect(map.known).toBe(true)
})

test('a cut short or NUL-filled UPnP answer grants no way and clears no debt', async () => {
  for (const body of ['', '<s:Envelope><s:Body>', '<s:Envelope>\0</s:Envelope>']) {
    const router = new Router(['upnp'])
    const fallen = new PortMap(router.deps())
    await fallen.look()
    expect(await fallen.open(50_000, seen)).not.toBeNull()
    const deps = router.deps()
    const started = new PortMap({
      ...deps,
      fetch: async (url, init) =>
        String(init.body).includes('DeletePortMapping')
          ? new Response(body, { status: 200 })
          : deps.fetch(url, init),
    })
    await started.recover()
    expect(router.ways.has(50_000)).toBe(true)
    expect(JSON.parse(router.kept!)).toHaveLength(1)
    await started.close_all()

    const making = new Router(['upnp'])
    const made = making.deps()
    const map = new PortMap({
      ...made,
      fetch: async (url, init) => {
        const answer = await made.fetch(url, init)
        return String(init.body).includes('AddPortMapping')
          ? new Response(body, { status: 200 })
          : answer
      },
    })
    await map.look()
    expect(await map.open(50_000, seen)).toBeNull()
    await map.close_all()
    expect(making.ways.size).toBe(0)
    expect(making.kept).toBe('[]')
  }
})

test('a UPnP place that faults under 200 is passed over for the next', async () => {
  const service = upnp_services[1]
  const gateway = '192.168.1.1'
  const first = `http://${gateway}:5000/root.xml`
  const second = `http://${gateway}:5001/root.xml`
  const control = `http://${gateway}:5000/ctl`
  const fault = '<s:Fault><detail><UPnPError>' +
    '<errorCode>401</errorCode></UPnPError></detail></s:Fault>'
  const router = new Router(['upnp'])
  const deps = router.deps()
  const search: typeof deps.search = async (_gateway, bytes) => {
    if (!new TextDecoder().decode(bytes).includes(`ST: ${service}`)) return []
    return [
      `HTTP/1.1 200 OK\r\nLOCATION: ${first}\r\nST: ${service}\r\n\r\n`,
      `HTTP/1.1 200 OK\r\nLOCATION: ${second}\r\nST: ${service}\r\n\r\n`,
    ]
  }
  const description = (port: number) => `<root><service><serviceType>${service}` +
    `</serviceType><controlURL>http://${gateway}:${port}/ctl</controlURL></service></root>`
  const fetch: typeof deps.fetch = async (url, init) => {
    const at = new URL(url)
    if (init.method === 'GET' && at.href === first) return new Response(description(5000))
    if (init.method === 'GET' && at.href === second) return new Response(description(5001))
    if (init.method === 'POST' && at.href === control) {
      return new Response(fault, { status: 200 })
    }
    return deps.fetch(url, init)
  }
  const map = new PortMap({ ...deps, search, fetch })
  await map.look()
  expect(map.known).toBe(true)
})

test('a refused port does not hide the router from other ports', async () => {
  for (const kind of ['pcp', 'nat-pmp'] as Kind[]) {
    const router = new Router([kind])
    const deps = router.deps()
    let refuse = false
    const map = new PortMap({
      ...deps,
      udp: (host, port, bytes, wait_ms, read) =>
        deps.udp(host, port, bytes, wait_ms, (answer) => {
          if (!refuse) return read(answer)
          const copy = new Uint8Array(answer)
          if (kind === 'pcp' && copy[1] === 129 && copy.length >= 60) {
            copy[3] = 2
            copy.fill(0, 24, 60)
          } else if (kind === 'nat-pmp' && copy[1] === 129 && copy.length === 16) {
            new DataView(copy.buffer).setUint16(2, 1)
            copy.fill(0, 8)
          }
          return read(copy)
        }),
    })
    await map.look()
    expect(await map.open(50_000, seen)).not.toBeNull()
    refuse = true
    expect(await map.open(50_000, seen)).toBeNull()
    expect(map.known).toBe(true)
    expect(await map.open(50_001, seen)).toBeNull()
    refuse = false
    expect(await map.open(50_002, seen)).not.toBeNull()
    expect(await map.open(50_003, seen)).not.toBeNull()
  }
})

test('a way is owed back when UPnP answers without a clean success or a fault', async () => {
  const wrong = new Router(['upnp'])
  const said = wrong.deps()
  const status = new PortMap({
    ...said,
    fetch: async (url, init) => {
      const answer = await said.fetch(url, init)
      return String(init.body).includes('AddPortMapping')
        ? new Response(await answer.text(), { status: 404 })
        : answer
    },
  })
  await status.look()
  expect(await status.open(50_000, seen)).toBeNull()
  expect(status.known).toBe(true)
  expect(wrong.ways.has(50_000)).toBe(true)
  await status.close_all()
  expect(wrong.ways.size).toBe(0)
  expect(wrong.kept).toBe('[]')

  for (const answer of [
    new Response('<errorCode>718</errorCode>', { status: 500 }),
    new Response(null, { status: 204 }),
    new Response('', { status: 200 }),
    new Response('x'.repeat(600 * 1024), { status: 200 }),
  ]) {
    const busy = new Router(['upnp'])
    busy.ways.set(50_000, { internal: 9, nonce: 'another' })
    const rough = busy.deps()
    const page = new PortMap({
      ...rough,
      fetch: async (url, init) =>
        String(init.body).includes('AddPortMapping') ? answer : rough.fetch(url, init),
    })
    await page.look()
    expect(await page.open(50_000, seen)).toBeNull()
    expect(page.known).toBe(true)
    await page.close_all()
    expect(busy.ways.has(50_000)).toBe(true)
    expect(busy.asked.filter((ask) => ask.endsWith(' 0'))).toEqual([])
    expect(busy.kept).toBe('[]')
  }
})

test('a place whose control answer cannot be read is passed over for the next', async () => {
  const service = upnp_services[1]
  const gateway = '192.168.1.1'
  const first = `http://${gateway}:5000/root.xml`
  const second = `http://${gateway}:5001/root.xml`
  const control = `http://${gateway}:5000/ctl`
  const router = new Router(['upnp'])
  const deps = router.deps()
  const search: typeof deps.search = async (_gateway, bytes) =>
    new TextDecoder().decode(bytes).includes(`ST: ${service}`)
      ? [
          `HTTP/1.1 200 OK\r\nLOCATION: ${first}\r\nST: ${service}\r\n\r\n`,
          `HTTP/1.1 200 OK\r\nLOCATION: ${second}\r\nST: ${service}\r\n\r\n`,
        ]
      : []
  const description = (port: number) => `<root><service><serviceType>${service}` +
    `</serviceType><controlURL>http://${gateway}:${port}/ctl</controlURL></service></root>`
  const fetch: typeof deps.fetch = async (url, init) => {
    const at = new URL(url)
    if (init.method === 'GET' && at.href === first) return new Response(description(5000))
    if (init.method === 'GET' && at.href === second) return new Response(description(5001))
    if (init.method === 'POST' && at.href === control) {
      return new Response('x'.repeat(600 * 1024), { status: 200 })
    }
    return deps.fetch(url, init)
  }
  const map = new PortMap({ ...deps, search, fetch })
  await map.look()
  expect(map.known).toBe(true)
})

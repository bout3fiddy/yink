// Run on demand with bun tests/fixtures/rtc_exchange.ts [binary].
// The two peers use this machine's interfaces. No board, STUN server or browser.
import { time_real } from '../../src/shared/time'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { RTCPeerConnection } from 'werift'
import { DirectPeers } from '../../src/server/direct'
import { line_ping, line_pong } from '../../src/shared/line_parts'
import { rust_binary, rust_rtc } from './rtc_trial'

type Mode = 'loopback' | 'network'
const binary = process.argv[2] ?? rust_binary
const device = 'a'.repeat(64)
const local = 'http://127.0.0.1:1'
const origin = 'https://phone.invalid'
const deadline_ms = 5000

// An Apple browser may conceal its LAN address. The home peer should still answer
// authenticated inbound checks, without needing to look up that privacy alias.
function conceal(sdp: string) {
  const pattern = /^(a=candidate:\S+ \d+ \S+ \d+ )\S+ /gm
  const hidden = sdp.replace(pattern, '$1deadbeef-0000-4444-aaaa-deadbeef0000.local ')
  assert(hidden !== sdp, 'no host candidate to conceal')
  return hidden
}

async function exchange(mode: Mode, whole: boolean) {
  let paired = true
  const checks: unknown[] = []
  const server = new DirectPeers({
    paired: (token) => paired && token === device,
    time: time_real,
    log: () => {},
    told: (event) => {
      if (event.what === 'opened') checks.push(event.checks)
    },
    stun: [],
    rtc: () => rust_rtc(binary, mode, whole),
  })
  const phone = new RTCPeerConnection({
    iceUseDefaultStunServer: false,
    iceServers: [],
    iceUseLinkLocalAddress: false,
    iceUseIpv6: false,
  })
  const board = phone.createDataChannel('board', { ordered: true })
  const pong = new Promise<Buffer>((resolve) => {
    board.onMessage.subscribe((message) => resolve(Buffer.from(message)))
  })
  board.stateChanged.subscribe((state) => {
    if (state === 'open') board.send(Buffer.from(line_ping))
  })
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    await phone.setLocalDescription(await phone.createOffer())
    const sdp = phone.localDescription!.sdp
    const offer = { type: 'offer', sdp: whole ? conceal(sdp) : sdp }
    assert(await server.meet('b'.repeat(64), local, origin, offer) === null)
    const met = await server.meet(device, local, origin, offer)
    assert(met && 'answer' in met)
    const found = await server.more(device, met.id, [], 0)
    assert(found && found.length > 0)
    const lines = met.answer.sdp.split(/\r?\n/)
    const advertised = lines.filter((line) => line.startsWith('a=candidate:'))
    assert(advertised.length === found.length)
    for (const [i, { candidate }] of found.entries()) {
      assert(advertised[i] === 'a=' + candidate, 'SDP and /more disagree')
      assert(candidate.split(' ')[1] === '1', 'RTCP in data SDP')
      assert.equal(candidate.includes(' 127.0.0.1 '), mode === 'loopback')
    }
    await phone.setRemoteDescription(met.answer)
    const timeout = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error('no pong')), deadline_ms)
    })
    assert.deepEqual(await Promise.race([pong, timeout]), Buffer.from(line_pong))
    assert.equal(server.lines(), 1)
    assert.deepEqual(checks, [{ received: true, replied: true }])
    paired = false
    server.sweep()
    assert.equal(server.size, 0)
    assert(await server.more(device, met.id, [], 0) === null)
    console.log(mode, whole ? 'frames, concealed' : 'parts', 'pong then revoked')
  } finally {
    clearTimeout(deadline)
    server.stop()
    await phone.close()
  }
}

const version = execFileSync(binary, ['--check'], { env: {}, timeout: deadline_ms })
assert(version.toString() === 'yink-rtc-1\n', 'unexpected peer version')
for (const mode of ['loopback', 'network'] as const) {
  for (const whole of [false, true]) await exchange(mode, whole)
}

// The two requests a meeting takes (direct.ts), as the handshake server's own listener answers
// them: a paired device's page asks to be met, and may then say more of where it is and ask what
// this computer has found. Asked anywhere but through the handshake server there is no one to meet:
// on this computer itself (or over plain HTTP on the local network) nothing is in the way.

import { assert } from '../shared/assert'
import { DirectPeers, direct_more_path, direct_path, type DirectDeps } from './direct'
import { time_real } from '../shared/time'
import { device_grant, device_paired, devices_serving, unpaired } from './http_agents'
import { body_admit, body_grant, body_read, body_wait, json_error } from './http_body'
import { device_token } from './http_gate'

const body_bytes_max = 64 * 1024

let peers: DirectPeers | null = null

// Every line of every device, for this process: tests give their own.
export function direct_peers(deps: Partial<DirectDeps> = {}): DirectPeers {
  assert(peers === null || Object.keys(deps).length === 0, 'the lines are made once')
  peers ??= new DirectPeers({
    now_ms: () => (deps.time ?? time_real).now_ms(),
    log: (line) => console.error(line),
    paired: (token) => device_paired(token),
    ...deps,
  })
  assert(peers.size >= 0, 'the lines are counted')
  return peers
}

export function direct_revoke(): void {
  peers?.revoke()
}

export function direct_peers_forget(): Promise<void> {
  const stopped = peers?.stop()
  assert(peers === null || peers.size === 0, 'forgotten lines are closed')
  peers = null
  return stopped ?? Promise.resolve()
}

const answered = (value: object) =>
  Response.json(value, { headers: { 'cache-control': 'no-store' } })

export const direct_paths = [direct_path, direct_more_path]

export async function direct_route(
  request: Request,
  url: URL,
  relay_origin: string | undefined,
  port: number,
): Promise<Response> {
  assert(direct_paths.includes(url.pathname), 'only a meeting is asked for here')
  assert(Number.isInteger(port) && port > 0, 'a listener answering has its port')

  if (request.method !== 'POST') {
    return json_error(405, 'method_not_allowed', 'A meeting is asked for with POST.')
  }
  if (relay_origin === undefined) {
    const words = 'A device is met only from away, through the handshake server.'
    return json_error(404, 'no_meeting_here', words)
  }

  const device = device_token(request, true, device_paired)
  if (device === null) return unpaired()

  const admitted = peers ?? direct_peers({ time: body_grant(request)?.time })
  const id = devices_serving()?.devices.id_of(device)
  if (!id) return unpaired()
  const grant = device_grant(id, admitted.worker.time)
  if (!body_grant(request)) body_admit(request, () => device_paired(device), grant)
  const body = await body_read(request, body_bytes_max, admitted.worker)
  if (!admitted.worker.live || !grant.live) {
    return url.pathname === direct_path ? not_met() : over()
  }
  if (!body.ok) return body.response

  const said = (body.value ?? {}) as Record<string, unknown>
  assert(/^[0-9a-f]{64}$/.test(device), 'a device asking is known by its token')
  const local = `http://127.0.0.1:${port}`

  if (url.pathname === direct_path) {
    if (said.saw !== undefined) admitted.saw(device, said.saw)
    const job = admitted.meet(device, local, relay_origin, said.offer, grant)
    const met = await body_wait(request, job, admitted.worker)
    if (!met) return not_met()
    if ('full' in met) {
      return json_error(429, 'pages_full', 'This device has a line for every page it may have.')
    }
    return answered({ ...met, join: 1 })
  }

  const meeting = typeof said.id === 'string' ? said.id : ''
  const job = admitted.more(device, meeting, said.candidates, said.from)
  const found = await body_wait(request, job, admitted.worker)
  if (found) return answered({ candidates: found })
  return over()
}

const over = () =>
  json_error(404, 'meeting_over', 'That meeting is over, or was never this device own.')
const not_met = () =>
  json_error(503, 'not_met', 'This computer could not take the meeting now.')

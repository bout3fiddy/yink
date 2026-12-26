// Sites elsewhere that a program asks. Each is a computer far away that answers one kind of thing.

import type { Owner } from './clock'
import { Host, type Network } from './network'

const far: Owner = { gone: false, enter: (run) => run() }

export function site_add(
  network: Network,
  name: string,
  number: number,
  fetch: (request: Request) => Response | Promise<Response>,
): Host {
  const host = network.host_add(new Host(name, `203.0.113.${number}`, [name]))
  host.lan = null
  host.delay_ms_max = 300
  network.serve({ host, owner: far }, { port: 443, fetch })
  return host
}

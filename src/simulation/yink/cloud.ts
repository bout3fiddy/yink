// What of Yink runs elsewhere, from its real source: the register that gives a computer its name,
// and the handshake server that introduces a device to it and serves the page. Both share the one
// store of names. And what a computer keeps of its name.

import { createHash } from 'node:crypto'
import { app_files, app_id, app_pack_encode } from '../../shared/app_pack'
import { Edge, Store } from '../outside/cloudflare'
import { Computer } from '../outside/computer'
import { prng_fork } from '../outside/chance'
import { Host, type Network } from '../outside/network'
import type { Prng } from '../prng'
import type { Pack } from './pack'

export const zone = 'yink.app'
const releases = 'https://github.com/bout3fiddy/yink/releases/download/app/'
const letters = 'abcdefghijkmnpqrstuvwxyz23456789'

// A build of the page as Yink publishes it, under the digest of its files.
export type AppPacked = { readonly id: string; readonly bytes: Uint8Array }
export async function app_packed(
  files: readonly (readonly [string, string])[],
): Promise<AppPacked> {
  const built = new Map(files.filter(([name]) => name.startsWith('dist/'))
    .map(([name, text]) => [name.slice('dist'.length), { bytes: Buffer.from(text) }]))
  const listed = app_files(built)
  return { id: await app_id(listed), bytes: app_pack_encode(listed) }
}

export class Cloud {
  readonly names: Edge
  readonly handshake: Edge
  readonly hosts: readonly Host[]
  private readonly register: Store

  constructor(
    network: Network,
    private readonly prng: Prng,
    packs: { readonly names: Pack; readonly handshake: Pack },
  ) {
    const place = (name: string, number: number, answers: string) => {
      const host = network.host_add(new Host(name, `203.0.113.${number}`, [answers]))
      host.lan = null
      host.delay_ms_max = 80
      return new Computer(network.clock, network, host, prng_fork(prng, name), 'cloud')
    }
    const names_place = place('names', 10, `names.${zone}`)
    const handshake_place = place('handshake', 11, `*.${zone}`)
    this.hosts = [names_place.host, handshake_place.host]
    const register = this.register = new Store(names_place)
    this.names = new Edge({
      name: 'names', computer: names_place, pack: packs.names,
      env: { NAMES: register.for('names'), ZONE_NAME: zone },
    })
    this.handshake = new Edge({
      name: 'handshake', computer: handshake_place, pack: packs.handshake,
      env: {
        NAMES: register.for('handshake'), APPS: new Store(handshake_place).for('handshake'),
        ZONE_NAME: zone, APP_RELEASES: releases,
      },
      object: { class: 'Door', binding: 'DOORS' },
    })
  }

  // A name with its secret, as the install of Yink asks for them once.
  claim(): { name: string; secret: string } {
    const letter = () => letters[this.prng.below(letters.length)]
    const label = Array.from({ length: 12 }, letter).join('')
    const bytes = Buffer.alloc(32)
    this.prng.fill_bytes(bytes)
    const secret = bytes.toString('hex')
    const secret_sha256 = createHash('sha256').update(secret).digest('hex')
    void this.register.for('names').put(`name:${label}`, JSON.stringify({
      secret_sha256, created_ms: 1,
    }))
    return { name: `${label}.${zone}`, secret }
  }

  // Whether a program is one of these.
  has(owner: unknown): boolean {
    return owner === this.names.owner || owner === this.handshake.owner
  }
}

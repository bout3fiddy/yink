import fs from 'node:fs'
import { assert } from '../shared/assert'
import { private_folder_ensure } from '../runtime/feed_fs'
import { identity_read, identity_write, type Identity, type Names } from '../server/own_name'
import { folder_use } from './context_files'
import { machine_word } from './machine_word'

export type HttpsSetup = {
  readonly directory: string
  readonly names: Names
  readonly port: number | null
  readonly handshake: () => Promise<string | null>
  readonly wait: (ms: number) => Promise<void>
  readonly say: (line: string) => void
}

export type HttpsOutcome = 'handshake' | 'later' | 'not_running' | 'no_name'

const wait_ms = 2000
const waits_max = 60
const identity_wait_ms = 100
const identity_reads_max = 3

export async function https_setup(setup: HttpsSetup): Promise<HttpsOutcome> {
  assert(setup.port === null || (setup.port > 0 && setup.port < 65536), 'a port or none')
  const identity = await identity_ensure(setup)
  if (identity === null) return 'no_name'

  if (setup.port === null) {
    setup.say(`  ✓ This ${machine_word()} is ready to connect once the board runs`)
    return 'not_running'
  }

  setup.say(`  … Connecting this ${machine_word()} to the handshake server`)

  for (let tries = 0; tries < waits_max; tries++) {
    if (await setup.handshake().catch(() => null)) {
      setup.say('  ✓ Works at home and away over HTTPS')
      return 'handshake'
    }

    await setup.wait(wait_ms)
  }

  setup.say('  ! Still connecting: pair again in a moment for HTTPS')
  return 'later'
}

async function identity_ensure(setup: HttpsSetup): Promise<Identity | null> {
  try {
    private_folder_ensure(setup.directory)
    folder_use([setup.directory], () => {})
    for (let tries = 0; tries < identity_reads_max; tries += 1) {
      const kept = identity_read(setup.directory)

      if (kept === null) {
        fs.accessSync(setup.directory, fs.constants.W_OK)
        const claimed = await setup.names.claim()
        identity_write(setup.directory, claimed)
        assert(identity_read(setup.directory) !== null, 'the identity is kept')
        return claimed
      }
      if (!('refused' in kept)) return kept
      if (tries + 1 === identity_reads_max) {
        setup.say(`  ! No remote identity: ${kept.refused}`)
        return null
      }
      await setup.wait(identity_wait_ms)
    }
    return null
  } catch (error) {
    setup.say(`  ! Not reachable over HTTPS yet (${(error as Error).message}); serving plain http`)
    return null
  }
}

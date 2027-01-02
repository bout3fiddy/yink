import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { feed_dir_ensure } from '../runtime/feed_fs'
import { https_name_file, identity_read, type Identity, type Names } from '../server/own_name'
import { file_forced, folder_forced, folder_use, temporary_remove } from './context_files'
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

function identity_claim(directory: string, identity: Identity): Identity {
  assert(/^[a-z2-9]{12}\.yink\.app$/u.test(identity.name), 'a claimed name is one of ours')
  assert(/^[0-9a-f]{64}$/u.test(identity.secret), 'a secret is 32 bytes of hex')
  const text = `${JSON.stringify(identity)}\n`

  const published = folder_use([directory], (held) => {
    const temporary = path.join(held, `${https_name_file}.${randomBytes(8).toString('hex')}.tmp`)
    try {
      fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
      file_forced(temporary)
      try {
        fs.linkSync(temporary, path.join(held, https_name_file))
        return true
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EEXIST') return false
        const name = path.join(held, https_name_file)
        const unsupported =
          ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(code ?? '')
        const staged = fs.lstatSync(temporary, { throwIfNoEntry: false }) !== undefined
        if (!unsupported || !staged) throw error
        if (fs.lstatSync(name, { throwIfNoEntry: false }) !== undefined) return false
        fs.renameSync(temporary, name)
        return true
      }
    } finally {
      temporary_remove(temporary)
    }
  })
  if (published) {
    try { folder_forced(directory) } catch {}
    return identity
  }

  const kept = identity_read(directory)
  if (kept === null || 'refused' in kept) throw new Error('the claimed identity was not kept')
  return kept
}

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
    feed_dir_ensure(setup.directory)
    for (let tries = 0; tries < identity_reads_max; tries += 1) {
      const kept = identity_read(setup.directory)

      if (kept === null) {
        fs.accessSync(setup.directory, fs.constants.W_OK)
        const claimed = await setup.names.claim()
        const kept_after = identity_claim(setup.directory, claimed)
        assert(identity_read(setup.directory) !== null, 'the identity is kept')
        return kept_after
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

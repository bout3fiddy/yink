// How a simulated AI program reads its input and prints its output, as programs do: in pieces cut
// anywhere, with a line now and then that is no message, and to nobody once its starter is gone.

import { StringDecoder } from 'node:string_decoder'
import type { Readable } from 'node:stream'
import type { Program } from '../outside/program'
import type { World } from '../world/world'
import type { Ai } from './ai'

export type Entry = Record<string, unknown>

export function lines_read(program: Program, each: (line: string) => void, ended: () => void) {
  const { stdin } = program.globals().process as { stdin: Readable }
  const decoder = new StringDecoder('utf8')
  let rest = ''
  stdin.on('data', (chunk: Buffer) => program.enter(() => {
    const lines = (rest + decoder.write(chunk)).split('\n')
    rest = lines.pop()!
    for (const line of lines) if (line.trim() !== '' && !program.gone) each(line)
  }))
  stdin.on('end', () => program.enter(ended))
}

export async function input_whole(program: Program): Promise<string> {
  const { stdin } = program.globals().process as { stdin: Readable }
  const chunks: Buffer[] = []
  stdin.on('data', (chunk: Buffer) => void chunks.push(Buffer.from(chunk)))
  await new Promise<void>((done) => stdin.on('end', () => program.enter(done)))
  return Buffer.concat(chunks).toString()
}

// The board a program works for: the one its starter was told of.
export function board_of({ parent }: Program): string | null {
  const argv = parent?.options.argv ?? []
  const at = argv.indexOf('--session')
  return at < 0 ? null : argv[at + 1] ?? null
}

export class Printer {
  private queue: Buffer = Buffer.alloc(0)

  constructor(private readonly world: World, private readonly program: Program) {}

  line(text: string): void {
    const { program } = this
    if (program.gone) return
    // Whoever read it has gone: the system ends a program that writes to nobody.
    if (program.parent === null) {
      return program.finish({ code: null, signal: 'SIGPIPE', error: null })
    }
    const bytes = Buffer.from(`${text}\n`)
    if (this.queue.length > 0) {
      this.queue = Buffer.concat([this.queue, bytes])
      return
    }
    if (!program.random.chance(0.15)) return program.output(1, bytes)
    // A pipe hands over what is there, wherever that ends.
    const at = program.random.below(bytes.length)
    program.output(1, bytes.subarray(0, at))
    this.queue = bytes.subarray(at)
    this.world.clock.after(program.random.below(20), program, () => {
      const rest = this.queue
      this.queue = Buffer.alloc(0)
      program.output(1, rest)
    })
  }

  json(message: object): void {
    this.line(JSON.stringify(message))
  }
}

// Told to end, a program needs a moment for it, and says it was told. Some take long.
export function signals_heard(world: World, ai: Ai): void {
  const { program } = ai
  program.on('SIGTERM', () => {
    ai.quit()
    const ms = program.random.chance(0.9) ? program.random.below(300) : program.random.below(20_000)
    world.clock.after(ms, program, () => ai.end({ code: 143, signal: null, error: null }))
  })
}

// Conversations a program keeps on the disk, to go on with later.
export class Conversations {
  constructor(private readonly program: Program, private readonly folder: string) {}

  read(id: string): Entry | null {
    if (!/^[\w-]+$/.test(id)) return null
    try {
      const { readFileSync } = this.program.fs.api as { readFileSync: (file: string) => Buffer }
      return JSON.parse(String(readFileSync(`${this.folder}/${id}.json`))) as Entry
    } catch {
      return null
    }
  }

  write(id: string, kept: Entry): void {
    if (this.program.gone) return
    const { mkdirSync, writeFileSync } = this.program.fs.api as {
      mkdirSync: (folder: string, options: object) => void
      writeFileSync: (file: string, text: string) => void
    }
    try {
      mkdirSync(this.folder, { recursive: true })
      writeFileSync(`${this.folder}/${id}.json`, JSON.stringify(kept))
    } catch {
      // A full disk: it goes on, and forgets.
    }
  }
}

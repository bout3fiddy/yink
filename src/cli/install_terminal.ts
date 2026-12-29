import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

export const answer_bytes_max = 1024

export type Terminal = {
  write(text: string): void
  line(): string | null
  hidden(on: boolean): void
}

export function terminal_open(): (Terminal & { close(): void }) | null {
  let fd: number

  try {
    fd = fs.openSync('/dev/tty', 'r+')
  } catch {
    return null
  }

  return {
    write: (text) => void fs.writeSync(fd, text),
    line: () => {
      const bytes = Buffer.alloc(answer_bytes_max)
      let read = 0

      try {
        read = fs.readSync(fd, bytes, 0, bytes.length, null)
      } catch {
        return null
      }

      return read === 0 ? null : bytes.subarray(0, read).toString('utf8').split('\n')[0]!
    },
    hidden: (on) => {
      spawnSync('stty', [on ? '-echo' : 'echo'], { stdio: [fd, 'ignore', 'ignore'] })
    },
    close: () => fs.closeSync(fd),
  }
}

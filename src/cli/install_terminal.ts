import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { descriptor_write_all } from './context_files'

export const answer_bytes_max = 1024

export type Terminal = {
  write(text: string): void
  line(): string | null
  hidden(on: boolean): boolean | void
}

export function terminal_open(): (Terminal & { close(): void }) | null {
  let fd: number

  try {
    fd = fs.openSync('/dev/tty', 'r+')
  } catch {
    return null
  }

  return {
    write: (text) => descriptor_write_all(fd, Buffer.from(text)),
    line: () => {
      const bytes = Buffer.alloc(answer_bytes_max + 1)
      let filled = 0

      for (;;) {
        if (filled === bytes.length) {
          const discard = Buffer.alloc(answer_bytes_max)
          for (;;) {
            let read = 0
            try {
              read = fs.readSync(fd, discard, 0, discard.length, null)
            } catch {
              return null
            }
            if (read === 0 || discard.subarray(0, read).includes(0x0a)) return null
          }
        }
        let read = 0
        try {
          read = fs.readSync(fd, bytes, filled, bytes.length - filled, null)
        } catch {
          return null
        }
        if (read === 0) {
          return filled === 0 ? null : bytes.subarray(0, filled).toString('utf8')
        }
        filled += read
        const newline = bytes.subarray(0, filled).indexOf(0x0a)
        if (newline !== -1) return bytes.subarray(0, newline).toString('utf8')
      }
    },
    hidden: (on) => {
      for (const program of ['stty', '/bin/stty', '/usr/bin/stty']) {
        const changed = spawnSync(program, [on ? '-echo' : 'echo'], {
          stdio: [fd, 'ignore', 'ignore'],
        })
        if (changed.error === undefined && changed.status === 0) return true
      }
      return false
    },
    close: () => fs.closeSync(fd),
  }
}

// A file an agent is told to open is there as it is told.

import path from 'node:path'
import type { World } from '../world/world'

const strings = (value: unknown): string[] => typeof value === 'string' ? [value]
  : typeof value === 'object' && value !== null ? Object.values(value).flatMap(strings) : []

// Files named in lines such as `rendered_png: /… (open directly to inspect)`, and in data.
export function files_named_check(world: World, text: string, raw: unknown): void {
  const { files } = world.mac
  if (world.mac.trouble !== null) return
  const lines = [...text.matchAll(/^[a-z_]+: (\/.+?)(?: \([^()]*\))?$/gm)].map(([, file]) => file!)
  const there = (file: string) => files.find(file, 0, 'look').node !== null
  for (const file of [...lines, ...strings(raw)]) {
    // Of a folder that was renamed meanwhile nothing can be said.
    if (!/^\/\S.*\.[a-z0-9]{2,5}$/.test(file) || !there(path.dirname(file)) || there(file)) continue
    world.finding('the rest keeps working', 'a file is named that is not there',
      'An agent is told to open a file that is not there.', `${file}\n${text.slice(0, 2000)}`)
  }
}

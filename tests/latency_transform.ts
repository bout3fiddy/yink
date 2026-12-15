import { readFileSync } from 'node:fs'
import config from '../vite.config'

// Execute the same pinned passage as the production build.
export function transformed(file: string, name: string, library = '@tldraw/editor') {
  type Patch = {
    name: string
    transform(code: string, id: string): { code: string }
  }
  const plugins = config.plugins as Patch[]
  const path = 'node_modules/' + library + '/dist-esm/lib/' + file + '.mjs'
  const source = readFileSync(path, 'utf8')
  return plugins.find((plugin) => plugin.name === name)!.transform(source, path).code
}

import { assert } from '../shared/assert'

export function machine_word(platform: string = process.platform): 'Mac' | 'computer' {
  assert(platform.length > 0, 'a platform has a name')
  return platform === 'darwin' ? 'Mac' : 'computer'
}

import { assert } from '../shared/assert'

export function origin_own(origin: string | null, url: URL): boolean {
  assert(url.host.length > 0, 'a request names its host')
  assert(url.protocol === 'http:' || url.protocol === 'https:', 'a request is a web request')
  return origin === url.origin || origin === `https://${url.host}`
}

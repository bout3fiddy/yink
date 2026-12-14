// The canvas library's key as a page carries it: ours, which tldraw gave for any address under
// yink.app, and how a page is bound to a key. The board (src/server/canvas_license.ts)
// and the handshake server (src/relay/worker.ts) both bind pages so.
import { assert } from './assert'

const license_bytes_max = 4096

// A hobby key, with tldraw's watermark, until 2027-12-14: canvas_license.test.ts checks it as the
// canvas does. Ask tldraw for the next one before then.
export const license_ours = [
  'tldraw-swadhin-nanda-2027-12-14/',
  'WyJhX3JHUUFpbCIsWyIqLnRhaWxiODAyMGEudHMubmV0IiwiKi55aW5rLmFwcCJd',
  'LDczLCIyMDI3LTEyLTE0Il0',
  '.hMeFvp3ziTnuDTM4RjpxpeyU4Hi3c6vipb7KBpEasTXauGDr4UXaAl/hxZlFOVzc',
  'A8PBG+g476PHvRKUobMcKw',
].join('')

export function license_valid(key: string): boolean {
  assert(typeof key === 'string', 'a key is text')
  assert(license_bytes_max > 0, 'a key has a bounded length')
  return key.length > 0 && key.length <= license_bytes_max && /^[A-Za-z0-9+/=_.-]+$/.test(key)
}

// The page with the key on its root, where the canvas reads it.
export function license_bind(page: string, license: string): string {
  assert(license_valid(license), 'only a plain key enters HTML')
  assert(page.split('<html ').length === 2, 'a page has one root')
  assert(!page.includes('data-canvas-license='), 'a page is bound once')
  return page.replace('<html ', `<html data-canvas-license="${license}" `)
}

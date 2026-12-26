// The time zone of a run. The dates of the runtime itself follow the zone of its process, so the
// whole process is put there while a run is made, and back after it.

import { assert } from '../../shared/assert'

const real = {
  toLocaleString: Date.prototype.toLocaleString,
  toLocaleDateString: Date.prototype.toLocaleDateString,
  toLocaleTimeString: Date.prototype.toLocaleTimeString,
}
let own: { readonly zone: string | undefined } | null = null

export function zone_enter(zone: string): void {
  assert(own === null, 'one run is made at a time')
  own = { zone: process.env.TZ }
  process.env.TZ = zone
  // Without a zone named, these keep the one they were first asked in.
  for (const name of Object.keys(real) as (keyof typeof real)[]) {
    Date.prototype[name] = function (this: Date, locales?: any, options?: any) {
      return real[name].call(this, locales, { timeZone: zone, ...options })
    }
  }
}

export function zone_leave(): void {
  assert(own !== null, 'a zone is left that was entered')
  if (own.zone === undefined) delete process.env.TZ
  else process.env.TZ = own.zone
  Object.assign(Date.prototype, real)
  own = null
}

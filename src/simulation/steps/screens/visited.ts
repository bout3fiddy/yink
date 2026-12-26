// The pages of the drawings that somebody turned to last on a device stand first on its Home, and
// in that order. What counts is when they turned to them in truth, whatever the clock said.

import type { Device } from '../../screen/device'
import type { Page } from '../../screen/page'
import type { World } from '../../world/world'

const kept_name = /^yink-page-visits-(.+)$/
type Kept = { readonly id: string; readonly at_ms: number; readonly name?: string }
type Visit = { readonly at_ms: number; readonly order: number; readonly name: string }

const known = new WeakMap<Device, Map<string, Visit>>()
const spoilt = new WeakMap<Device, number>()
let count = 0

// Of what was visited before this the order may be lost.
export const visits_spoilt = (device: Device): void => void spoilt.set(device, count)

// A page keeps the visits to each board newest first (src/client/page_visits.ts). It writes them
// again to tidy them, too: then nobody turned to anything.
export function visit_noted(device: Device, name: string, text: string): void {
  const board = kept_name.exec(name)?.[1]
  if (board === undefined) return
  const [first] = JSON.parse(text) as (Kept | undefined)[]
  if (first === undefined) return
  const visits = known.get(device) ?? new Map<string, Visit>()
  known.set(device, visits)
  const place = `${board} ${first.id}`
  if (visits.get(place)?.at_ms === first.at_ms) return
  visits.set(place, { at_ms: first.at_ms, order: count += 1, name: first.name ?? '' })
}

export function visits_check(world: World, page: Page): void {
  const visits = [...known.get(page.device)?.values() ?? []]
  const { document } = page.window as unknown as Window
  const shown = [...document.querySelectorAll('.lines__recent-list .lines__recent-name')]
    .map((one) => one.textContent ?? '')
  // Of two with one name nobody can tell which it is.
  const orders = shown.flatMap((name) => {
    const those = visits.filter((one) => one.name.trim() === name.trim())
    const once = those.length === 1 && shown.indexOf(name) === shown.lastIndexOf(name)
    return once ? [{ name, order: those[0]!.order }] : []
  })
  const from = spoilt.get(page.device) ?? 0
  const wrong = orders.findIndex(({ order }, at) =>
    at > 0 && order > from && order > orders[at - 1]!.order)
  if (wrong < 0) return
  world.finding('done once, in order', 'a page visited later stands below one visited before',
    'On Home, a page that was visited before another one stands above it.',
    `“${orders[wrong]!.name}” was visited after “${orders[wrong - 1]!.name}”\n${
      orders.map(({ name, order }) => `${order} ${name}`).join('\n')}\n${page.device.name}, page ${
      page.number}${page.clock_back ? ', its clock was set back' : ''}`)
}

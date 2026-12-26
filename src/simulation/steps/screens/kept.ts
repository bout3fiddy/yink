// What a page keeps on the device of what was chosen there, it goes by when it is opened again.
// Which part it keeps is seen by what changes on the device as a control is pressed, and changes
// back as that is undone.

import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import type { Try } from './conventions'
import { fresh_open, still, still_ms_max } from './fresh'
import { until } from './pages'

type Kept = ReadonlyMap<string, string>

export const kept_now = ({ device }: Page): Kept => new Map(device.local.values)

export async function kept_check(it: Try, before: Kept, pressed: Kept): Promise<void> {
  const { world, page, one, state, label } = it
  if (page.device.local.state !== 'open') return
  const after = kept_now(page)
  const names = [...new Set([...before.keys(), ...pressed.keys()])].filter((name) =>
    before.get(name) !== pressed.get(name) && before.get(name) === after.get(name))
  if (names.length === 0) return
  const was = it.says
  await it.press(one)
  if (it.gone || !it.there || it.says === was) return
  const fresh = await fresh_open(world, page)
  const other = fresh.shown?.page ?? null
  // Until then it may show the picture of itself that it was sent with.
  const there = () => other === null || other.program.gone || other.connected().size > 0
  if (other !== null && await until(world, there, still_ms_max) && !other.program.gone) {
    await still(world, other)
    const said = other.program.gone ? [] : says_there(it, other)
    // One that goes by another name there, or stands there twice, cannot be compared.
    if (said.length === 1 && said[0] === String(was) && !it.gone && it.says !== was) {
      it.find('forgets what it keeps', `${label} is ${state} “${!was}”, which the device keeps, ` +
        `and a page opened then says “${was}”.`,
      names.map((name) => `${name}: ${pressed.get(name)?.slice(0, 300)}`).join('\n'))
    }
  }
  fresh.browser.program.finish({ code: 0, signal: null, error: null })
  if (!it.gone && it.there && it.says !== was) await it.press(one)
}

const says_there = (it: Try, page: Page): (string | null)[] =>
  new Hand(it.world, page).pressables().filter((one) => it.same(one))
    .map((one) => one.getAttribute(it.state))

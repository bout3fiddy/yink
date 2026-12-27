import { expect, test } from 'bun:test'
import {
  telemetry_batch_parse,
  telemetry_batch_records_max,
  telemetry_body_bytes_max,
  type TelemetryRecord,
} from '../shared/telemetry'
import {
  control_named,
  device_kind,
  home_load_timing,
  TelemetryBuffer,
  type ControlFacts,
} from './telemetry'

const tap = (n: number): TelemetryRecord =>
  ({ t: n, ev: 'tap', page: 'a1b2c3d4', dev: 'phone', scr: 'board', name: `n${n}` })

test('past its cap the buffer drops the oldest and counts them, and tells the count once', () => {
  const buffer = new TelemetryBuffer(3)

  for (const n of [1, 2, 3, 4, 5]) buffer.push(tap(n))

  expect(buffer.records.map((one) => one.t)).toEqual([3, 4, 5])
  const batch = buffer.take()!
  expect(batch.dropped).toBe(2)
  expect(JSON.parse(batch.body)).toEqual({ records: [tap(3), tap(4), tap(5)], dropped: 2 })
  buffer.sent(batch.dropped)
  expect(buffer.dropped).toBe(0)
  expect(buffer.take()).toBeNull()
})

test('a batch is within the records and bytes the Mac takes, and the rest waits', () => {
  const buffer = new TelemetryBuffer(1000)

  for (let n = 0; n < 250; n++) buffer.push(tap(n))

  const first = buffer.take()!
  expect(first.records).toHaveLength(telemetry_batch_records_max)
  expect(buffer.records).toHaveLength(150)
  expect(telemetry_batch_parse(JSON.parse(first.body), 1)).toMatchObject({ dropped: 0 })

  const wide = new TelemetryBuffer(1000)
  for (let n = 0; n < 100; n++) wide.push({ ...tap(n), comp: 'c'.repeat(48), from: 'f'.repeat(48) })
  for (let n = 0; n < 100; n++) wide.push({ ...tap(n), name: 'w'.repeat(48), kind: 'k'.repeat(48) })
  while (wide.records.length > 0) {
    expect(new TextEncoder().encode(wide.take()!.body).byteLength)
      .toBeLessThanOrEqual(telemetry_body_bytes_max)
  }
})

test('a batch not sent waits again ahead of newer ones, the oldest dropped past the cap', () => {
  const buffer = new TelemetryBuffer(4)
  buffer.push(tap(1))
  buffer.push(tap(2))
  const batch = buffer.take()!
  for (const n of [3, 4, 5]) buffer.push(tap(n))

  buffer.returned(batch.records)
  expect(buffer.records.map((one) => one.t)).toEqual([2, 3, 4, 5])
  expect(buffer.dropped).toBe(1)
})

const facts = (over: Partial<ControlFacts>): ControlFacts => ({
  tap: null, aria: null, title: null, placeholder: null, text: '', kind: null, role: null,
  tag: 'button', classes: 'button', ...over,
})

test('a control is named by its label before any colon, never by the words of a row', () => {
  expect(control_named(facts({ aria: 'Done: Write to Sam about rent', kind: 'icon' })))
    .toEqual({ name: 'Done', kind: 'icon', comp: '' })
  const tab = facts({ text: 'To do', role: 'tab', kind: 'quiet', classes: 'button todo__tab' })
  expect(control_named(tab))
    .toEqual({ name: 'To do', kind: 'quiet', comp: 'todo__tab' })
  const row = facts({ text: 'Rent is due', kind: 'row', classes: 'button home__ask' })
  expect(control_named(row).name).toBe('')
  expect(control_named(facts({ text: 'Fix the login', tag: 'div' })).name).toBe('')
  expect(control_named(facts({ text: 'one two three four five', kind: 'action' })).name).toBe('')
  const numbered = facts({ aria: 'Agent comment 12', tag: 'span' })
  expect(control_named(numbered).name).toBe('Agent comment #')
  expect(control_named(facts({ placeholder: 'Ask', kind: 'field', tag: 'textarea' })))
    .toEqual({ name: 'Ask', kind: 'field', comp: '' })
})

test('the device is told from the browser, an iPad asking as a Mac too', () => {
  const ipad = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15'
  const desktop_ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'

  expect(device_kind(ipad, 5)).toBe('ipad')
  expect(device_kind(desktop_ipad, 5)).toBe('ipad')
  expect(device_kind(desktop_ipad, 0)).toBe('mac')
  expect(device_kind(iphone, 5)).toBe('phone')
  expect(device_kind('Mozilla/5.0 (X11; Linux x86_64)', 0)).toBe('other')
})

test('what a hidden page kept is taken up by the next, within the cap, damage passed by', () => {
  const hidden = new TelemetryBuffer(3)
  for (const n of [1, 2, 3, 4]) hidden.push(tap(n))
  const kept = hidden.kept()

  const next = new TelemetryBuffer(3)
  next.push(tap(9))
  next.restored(kept, 1)
  expect(next.records.map((one) => one.t)).toEqual([2, 3, 4])
  expect(next.dropped).toBe(2)

  const damaged = new TelemetryBuffer(3)
  damaged.restored('{"records": [', 1)
  damaged.restored(JSON.stringify({ records: [{ ev: 'tap' }, tap(5)], dropped: -4 }), 1)
  expect(damaged.records.map((one) => one.t)).toEqual([5])
  expect(damaged.dropped).toBe(1)
})

test('Home load timing only measures from page boot when the tab started on Home', () => {
  expect(home_load_timing(true, false, 480, 120)).toEqual({ name: 'first', ms: 480 })
  expect(home_load_timing(true, true, 9000, 8950)).toEqual({ name: 'again', ms: 50 })
  // Navigating to Home after 3 minutes on a board must not report 180s as a cold Home load.
  expect(home_load_timing(false, false, 181_266, 181_220)).toEqual({ name: 'again', ms: 46 })
})

test('a control label with a name somebody gave keeps none of their words', () => {
  const named = (over: Partial<ControlFacts>) => control_named(facts(over)).name

  expect(named({ aria: 'Fold Groceries', kind: 'icon' })).toBe('')
  expect(named({ aria: 'Actions for Groceries', tag: 'button' })).toBe('')
  expect(named({ aria: 'Rename Groceries', tag: 'button' })).toBe('')
  expect(named({ aria: 'Actions for Sam: rent', kind: 'icon' })).toBe('')
  expect(named({ title: 'Let Sam in', kind: 'icon' })).toBe('')
  expect(named({ placeholder: 'Groceries', kind: 'field', tag: 'textarea' })).toBe('')
  expect(named({ text: 'Add Maya', kind: 'action' })).toBe('')
  expect(named({ text: 'Send to Maya', kind: 'firm' })).toBe('')
  expect(named({ text: 'Discard', kind: 'action' })).toBe('Discard')
})

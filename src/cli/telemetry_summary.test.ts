import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TelemetryRecord } from '../shared/telemetry'
import { telemetry_day, telemetry_file } from '../server/telemetry_store'
import { days_back, telemetry_read, telemetry_summarize } from './telemetry_summary'

const noon = new Date(2026, 11, 16, 12).getTime()
const base = { page: 'a1b2c3d4', dev: 'ipad' } as const
const tap = (t: number, name: string, scr = 'home/overview'): TelemetryRecord =>
  ({ ...base, t, ev: 'tap', scr, name, kind: 'quiet' })
const screen = (t: number, scr: string, from: string, ms: number): TelemetryRecord =>
  ({ ...base, t, ev: 'screen', scr, from, ms })

test('the summary finds taps again, back and forth, time on screens and slow Homes', () => {
  const records: TelemetryRecord[] = [
    screen(noon, 'home/overview', 'opened', 0),
    { ...base, t: noon + 10, ev: 'load', scr: 'home/overview', name: 'first', ms: 3200 },
    tap(noon + 1000, 'Settings'),
    tap(noon + 1500, 'Settings'),
    tap(noon + 2000, 'Settings'),
    tap(noon + 9000, 'Settings'),
    screen(noon + 10_000, 'settings', 'home/overview', 10_000),
    screen(noon + 13_000, 'home/overview', 'settings', 3000),
    screen(noon + 60_000, 'away', 'home/overview', 47_000),
    { t: noon + 70_000, ev: 'dropped', page: '', dev: 'other', scr: '', n: 4 },
  ]
  const summary = telemetry_summarize(['2026-12-16'], records)

  expect(summary.sittings).toBe(1)
  expect(summary.devices).toEqual({ ipad: 1 })
  expect(summary.again).toEqual([{ control: 'home/overview · Settings (quiet)', times: 1 }])
  expect(summary.controls[0]).toEqual({ control: 'home/overview · Settings (quiet)', taps: 4 })
  expect(summary.back_and_forth).toEqual([{ between: 'home/overview ⇄ settings', times: 1 }])
  expect(summary.screens[0]).toMatchObject({ screen: 'home/overview', visits: 2, minutes: 0.95 })
  expect(summary.home_loads.first).toMatchObject({ count: 1, median_ms: 3200 })
  expect(summary.home_loads.slow).toBe(1)
  expect(summary.hours[12]).toBe(4)
  expect(summary.dropped).toBe(4)
})

test('the days asked are read, a damaged line passed by', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'taps-'))
  const days = days_back(noon, 2)
  expect(days).toEqual([telemetry_day(noon - 24 * 60 * 60 * 1000), telemetry_day(noon)])
  const text = `${JSON.stringify(tap(noon, 'Send'))}\n{"t":1,"ev":\n\n`
  fs.writeFileSync(path.join(directory, telemetry_file(days[1]!)), text)

  expect(telemetry_read(directory, days).map((one) => one.name)).toEqual(['Send'])
})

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
    { t: noon, ev: 'reply', page: '', dev: 'other', scr: 'board', name: 'answered', ms: 4000 },
    { t: noon, ev: 'reply', page: '', dev: 'other', scr: 'board', name: 'answered', ms: 90_000 },
    { t: noon, ev: 'reply', page: '', dev: 'other', scr: 'board', name: 'stopped', ms: 50_000 },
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
  expect(summary.replies).toMatchObject({ count: 2, over_a_minute: 1, stopped_unanswered: 1 })
})

test('the days asked are read, a damaged line passed by', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'taps-'))
  const days = days_back(noon, 2)
  expect(days).toEqual([telemetry_day(noon - 24 * 60 * 60 * 1000), telemetry_day(noon)])
  const text = `${JSON.stringify(tap(noon, 'Send'))}\n{"t":1,"ev":\n\n`
  fs.writeFileSync(path.join(directory, telemetry_file(days[1]!)), text)

  expect(telemetry_read(directory, days).map((one) => one.name)).toEqual(['Send'])
})

import type { Options } from './commands'
import { telemetry_summary } from './telemetry_summary'

const summary_said = (records: readonly object[]): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-summary-'))
  const prior = process.env.BOARD_DATA_DIR
  try {
    process.env.BOARD_DATA_DIR = directory
    const file = path.join(directory, 'telemetry', telemetry_file(telemetry_day(noon)))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${records.map((one) => JSON.stringify(one)).join('\n')}\n`)
    const options = {
      days: '1',
      port: null,
      no_open: false,
      out: null,
      file: null,
      session: null,
      name: null,
      terminal: false,
    } satisfies Options
    const outcome = telemetry_summary(options, noon)
    expect(outcome.kind).toBe('success')
    return outcome.kind === 'success' ? outcome.human : ''
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

test('the human summary says a count of one in the singular', () => {
  expect(summary_said([]).startsWith('0 records in 0 sittings, ')).toBe(true)
  expect(summary_said([tap(noon, 'Send')]).startsWith('1 record in 1 sitting, ')).toBe(true)

  const back_to_back = [tap(noon, 'Send'), tap(noon + 50, 'Send')]
  expect(summary_said(back_to_back).startsWith('2 records in 1 sitting, ')).toBe(true)

  const two_pages = [tap(noon, 'Send'), { ...tap(noon + 50, 'Send'), page: 'b2c3d4e5' }]
  expect(summary_said(two_pages).startsWith('2 records in 2 sittings, ')).toBe(true)

  const one_each = [
    tap(noon, 'Send'),
    { t: noon + 1, ev: 'dropped', n: 1 },
    { t: noon + 2, ev: 'full' },
  ]
  expect(summary_said(one_each)).toContain('Not kept: 1 record dropped, 1 day full')

  const two_each = [
    tap(noon, 'Send'),
    { t: noon + 1, ev: 'dropped', n: 2 },
    { t: noon + 2, ev: 'full' },
    { t: noon + 3, ev: 'full' },
  ]
  expect(summary_said(two_each)).toContain('Not kept: 2 records dropped, 2 days full')
})

test('a day file reached by a link or a second name is not read', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'taps-read-'))
  try {
    const folder = path.join(directory, 'telemetry')
    const outside = path.join(directory, 'outside.jsonl')
    fs.mkdirSync(folder)
    fs.writeFileSync(outside, `${JSON.stringify(tap(noon, 'Send'))}\n`)
    const file = path.join(folder, telemetry_file(telemetry_day(noon)))

    fs.writeFileSync(file, `${JSON.stringify(tap(noon, 'Send'))}\n`)
    expect(telemetry_read(folder, [telemetry_day(noon)]).map((one) => one.name)).toEqual(['Send'])

    fs.rmSync(file)
    fs.symlinkSync(outside, file)
    expect(telemetry_read(folder, [telemetry_day(noon)])).toEqual([])

    fs.rmSync(file)
    fs.linkSync(outside, file)
    expect(telemetry_read(folder, [telemetry_day(noon)])).toEqual([])
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a telemetry folder under a linked data folder is not read', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taps-linked-'))
  try {
    const outside = path.join(root, 'outside')
    const data = path.join(root, 'data')
    const plain = path.join(root, 'plain')
    for (const base of [outside, plain]) {
      fs.mkdirSync(path.join(base, 'telemetry'), { recursive: true })
    }
    const day = telemetry_day(noon)
    const line = `${JSON.stringify(tap(noon, 'Send'))}\n`
    fs.writeFileSync(path.join(outside, 'telemetry', telemetry_file(day)), line)
    fs.writeFileSync(path.join(plain, 'telemetry', telemetry_file(day)), line)
    fs.symlinkSync(outside, data)

    expect(telemetry_read(path.join(plain, 'telemetry'), [day]).map((one) => one.name))
      .toEqual(['Send'])
    expect(telemetry_read(path.join(data, 'telemetry'), [day])).toEqual([])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// Profiling belongs to a synthetic browser visit. Leave unprofiled timing runs alone.
import { writeFileSync } from 'node:fs'
import { test, type Page } from '../journey'
import { canvas_editor } from '../canvas_editor'
import { preview_costs, trace_probe } from './latency_probe'

const profiling = process.env.BOARD_PROFILE === '1'

// The functions that took longest themselves, in milliseconds, while `run` ran.
export async function profiled<T>(page: Page, label: string, run: () => Promise<T>): Promise<T> {
  if (!profiling) return run()
  if (page.context().browser()?.browserType().name() !== 'chromium') {
    // WebKit has no profiler to ask: the calls inside each stall are timed instead.
    await page.evaluate(() => {
      const trace = (window as unknown as { boardTrace?: unknown }).boardTrace
      if (trace === undefined) return false
      ;(window as unknown as { boardTraceFrom: number }).boardTraceFrom = performance.now()
      return true
    }).then((ready) => (ready ? undefined : page.evaluate(trace_probe)))
    await page.evaluate(() => {
      ;(window as unknown as { boardTraceFrom: number }).boardTraceFrom = performance.now()
    })
    const result = await run()
    const stalls = await page.evaluate(() => {
      const own = window as unknown as {
        boardTrace: { read(from: number): object[] }
        boardTraceFrom: number
      }
      return own.boardTrace.read(own.boardTraceFrom)
    })
    writeFileSync(test.info().outputPath(label + '.gaps.json'), JSON.stringify(stalls))
    console.log('trace', label, JSON.stringify(stalls))
    return result
  }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
  await cdp.send('Profiler.start')
  const result = await run()
  const { profile } = await cdp.send('Profiler.stop')
  await cdp.detach()
  const self = new Map<string, number>()
  const elapsed_ms = (profile.endTime - profile.startTime) / 1000
  const ms_each = elapsed_ms / Math.max(1, profile.samples!.length)
  const hits = new Map<number, number>()
  for (const id of profile.samples ?? []) hits.set(id, (hits.get(id) ?? 0) + 1)
  for (const node of profile.nodes) {
    const { functionName, url, lineNumber } = node.callFrame
    if (['(idle)', '(program)', '(root)'].includes(functionName)) continue
    const where = (functionName || '(anonymous)') + ' ' + url.split('/').at(-1) + ':' + lineNumber
    self.set(where, (self.get(where) ?? 0) + (hits.get(node.id) ?? 0) * ms_each)
  }
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)
  console.log('profile', label, top.map(([where, ms]) => Math.round(ms) + ' ' + where).join('\n  '))
  writeFileSync(test.info().outputPath(label + '.cpuprofile'), JSON.stringify(profile))
  return result
}

// Keep this separate from production timings. A profile counts calls inside the
// unprepared list, including things too short to show up as single slow tasks.
export async function profile_list<T>(page: Page, name: string, run: () => Promise<T>) {
  if (!profiling) return run()
  const editor = await canvas_editor(page)
  const costs = await editor.evaluateHandle(preview_costs)
  try {
    return await profiled(page, name, run)
  } finally {
    const data = await costs.evaluate((stop) => stop())
    writeFileSync(test.info().outputPath(name + '.calls.json'), JSON.stringify(data))
    console.log('calls', name, JSON.stringify(data))
    await costs.dispose()
    await editor.dispose()
  }
}

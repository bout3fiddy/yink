import { expect, test } from 'bun:test'
import { voice_report_bytes_max, voice_report_path } from '../shared/chat_voice'
import { voice_report_route } from './http_voice_report'

const url = `http://localhost${voice_report_path}`
const posted = (body: string, type = 'application/json') => {
  const length = String(new TextEncoder().encode(body).byteLength)
  const headers = { 'content-type': type, 'content-length': length }
  return new Request(url, { method: 'POST', headers, body })
}

test('a report is written to the log as one line, and nothing is kept', async () => {
  const lines: string[] = []
  const report = { track: { state: 'live', label: 'iPhone\nMicrophone' }, peak: 0 }
  const response = await voice_report_route(posted(JSON.stringify(report)), (l) => lines.push(l))

  expect(response.status).toBe(204)
  expect(lines).toHaveLength(1)
  expect(lines[0]).toStartWith('voice: a silent microphone {')
  expect(lines[0]).not.toContain('\n')
  expect(JSON.parse(lines[0]!.slice('voice: a silent microphone '.length))).toEqual(report)
})

test('anything but one bounded JSON object, posted, is refused and not written', async () => {
  const lines: string[] = []
  const log = (line: string) => lines.push(line)
  const big = JSON.stringify({ words: 'a'.repeat(voice_report_bytes_max) })
  const refusals = await Promise.all([
    voice_report_route(new Request(url), log),
    voice_report_route(posted('[1, 2]'), log),
    voice_report_route(posted('"words"'), log),
    voice_report_route(posted('{'), log),
    voice_report_route(posted('{}', 'text/plain'), log),
    voice_report_route(posted(big), log),
  ])

  expect(refusals.map((response) => response.status)).toEqual([405, 400, 400, 400, 415, 413])
  expect(lines).toHaveLength(0)
})

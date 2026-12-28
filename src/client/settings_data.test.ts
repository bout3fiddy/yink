import { expect, test } from 'bun:test'
import { board_prompt_read } from './settings_data'

async function read_with(answer: () => Response | Promise<Response>): Promise<unknown> {
  const before = globalThis.fetch
  const gone = new AbortController()
  globalThis.fetch = (async () => answer()) as unknown as typeof fetch
  try {
    return await board_prompt_read('default', gone.signal)
  } finally {
    gone.abort()
    globalThis.fetch = before
  }
}

test('an unreadable board prompt says what is wrong instead of empty', async () => {
  const refused = await read_with(() =>
    Response.json(
      { code: 'board_prompt_unplain', message: "This board's AGENTS.md is not a plain file." },
      { status: 409 },
    ),
  )
  expect(JSON.stringify(refused)).toContain('not a plain file')

  const silent = await read_with(() => {
    throw new Error('the computer did not answer')
  })
  expect(JSON.stringify(silent)).toContain('could not be read')

  expect(await read_with(() => Response.json({ text: 'Be brief.' }))).toBe('Be brief.')
})

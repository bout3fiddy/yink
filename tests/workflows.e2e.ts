// Workflows are behind a flag (src/shared/features.ts) and have no place on the page yet: on,
// a workflow is added and played on the board; switched off on the computer, its route is not
// there and nothing else moves.

import { expect, test } from './journey'
import { board_pad } from './whiteboard_board'

test('workflows run when on, and switched off their route is not there', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, cli, draw_url, session }) => {
    await ipad.goto(draw_url)
    const asked = (method: string, body?: unknown) =>
      ipad.evaluate(
        async ({ method, body }) => {
          // As the page writes: with the board's generation (client/page_generation.ts).
          const generation = document.documentElement.dataset.boardGeneration
          const answer = await fetch('/api/workflows', {
            method,
            headers: {
              'content-type': 'application/json',
              ...(generation === undefined ? {} : { 'x-board-generation': generation }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          })
          return { status: answer.status, body: await answer.json() }
        },
        { method, body },
      )

    expect(cli('feature-on', '--name', 'workflows')).toMatchObject({ code: 'feature_on' })
    const recipe = 'Say hello in one line.'
    const added = await asked('POST', { action: 'add', name: 'Hello', board: session, recipe })
    expect(added.status).toBe(200)
    const play = { action: 'play', id: added.body.workflow.id, key: 'first' }
    const played = await asked('POST', play)
    expect(played.body.run).toMatchObject({ phase: 'started' })
    expect((await asked('GET')).body.runs.length).toBe(1)

    expect(cli('feature-off', '--name', 'workflows')).toMatchObject({ code: 'feature_off' })
    expect((await asked('GET')).status).toBe(404)
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'workflows', on: false }),
    )
  })
})

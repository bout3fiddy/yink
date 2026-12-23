// bun run build && bunx playwright test tests/paired_dashboard.e2e.ts
// A live dashboard on a paired phone, over its own line: the handshake server carries nothing of a
// board, so whatever a dashboard asks for must go down the line or it never comes.
import path from 'node:path'
import { sqlite_open } from '../src/runtime/sqlite'
import { expect, test } from './journey'
import { paired } from './paired_host'

const it = test.extend(paired)
it.use({ dashboard: true, trace: 'off' })

it('a dashboard on a paired phone changes by itself, and says when it needs a newer app', async ({
  run,
}) => {
  const { host, context, root } = run
  const db = sqlite_open(path.join(root, 'feeds', 'paired.sqlite'))
  try {
    db.exec('CREATE TABLE counts (n INTEGER); INSERT INTO counts VALUES (1)')
    const board = host.boards.find((one) => one.name === 'dashboard')!
    const page = await context.newPage()
    await page.goto(`${host.handshake}/s/${board.id}?device=${host.code}`)
    await expect(page.getByRole('heading', { name: 'Count 1' })).toBeVisible({ timeout: 40_000 })

    // Nobody touches the phone from here on.
    db.exec('UPDATE counts SET n = 2')
    await expect(page.getByRole('heading', { name: 'Count 2' })).toBeVisible()
    db.exec('UPDATE counts SET n = 3')
    await expect(page.getByRole('heading', { name: 'Count 3' })).toBeVisible()

    await expect(page.getByText('Reopen Yink to see this')).toBeVisible()
  } finally {
    db.close()
  }
})

import { expect, test } from './journey'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { board_pad, chat_open } from './whiteboard_board'

function listener(root: string, binding: string, sleeping = false) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: {
      ...process.env,
      BOARD_DATA_DIR: root,
      ...(sleeping && { YINK_HOST_SLEEP: '1' }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  })
  const exited = once(child, 'close')
  const lines: Record<string, unknown>[] = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    lines.push(JSON.parse(line))
  })
  return { child, lines, exited }
}

test.describe('global chats dropdown across projects', () => {
  test.use({
    except: {
      check: 'lifetime',
      reason: 'An open chat switches across boards without moving the canvas.',
    },
  })

  test('switches chats across projects without moving canvas and delivers viewing_board', async ({
    browser,
  }) => {
    await board_pad(browser, async ({ root, cli, session: ux, ipad: pad, file: ux_file }) => {
      const yink = String(cli('project-create', '--name', 'Yink dev').project.id)
      const tech = String(cli('project-create', '--name', 'Tech').project.id)
      cli('project-move', '--project', tech, '--in', yink)
      const symbiote = String(cli('project-create', '--name', 'Symbiote').project.id)

      const arch_file = path.join(root, 'alder.json')
      const arch_sym = String(
        cli('whiteboard-link', '--protocol', '4', '--owner', 'alder', '--out', arch_file).session,
      )
      const alder_file = path.join(root, 'alder-member.json')
      cli('whiteboard-join', '--session', arch_sym, '--label', 'Alder', '--out', alder_file)
      const arch_yink_file = path.join(root, 'cedar.json')
      const arch_yink = String(
        cli('whiteboard-link', '--protocol', '4', '--owner', 'cedar', '--out', arch_yink_file)
          .session,
      )
      const cedar_file = path.join(root, 'cedar-member.json')
      cli('whiteboard-join', '--session', arch_yink, '--label', 'Cedar', '--out', cedar_file)

      cli('session-rename', '--session', ux, '--name', 'Board UX/UI Design')
      cli('session-move', '--session', ux, '--project', tech)
      cli('session-rename', '--session', arch_sym, '--name', 'Architecture')
      cli('session-move', '--session', arch_sym, '--project', symbiote)
      cli('session-rename', '--session', arch_yink, '--name', 'Architecture')
      cli('session-move', '--session', arch_yink, '--project', tech)

      const l1 = listener(root, ux_file)
      const l2 = listener(root, alder_file)
      const l3 = listener(root, cedar_file, true)

      try {
        await expect
          .poll(() => (cli('whiteboard-members', '--session', arch_sym).listening ?? []).length)
          .toBeGreaterThan(0)
        await expect
          .poll(() => (cli('whiteboard-members', '--session', arch_yink).listening ?? []).length)
          .toBeGreaterThan(0)

        await pad.reload()
        await chat_open(pad)

        // Open global Chats dropdown and see Alder (awake) and Cedar (sleeping) across projects.
        await pad.locator('[aria-controls="chat-rooms"]').click()
        const rooms = pad.locator('.chat__rooms')
        await expect(rooms).toBeVisible()
        await expect(rooms.getByText('Architecture in Symbiote')).toBeVisible({ timeout: 10_000 })
        await expect(
          rooms.locator('.chat__room').filter({ hasText: 'Alder' }).locator('.chat__disc'),
        ).toHaveAttribute('data-agent-status', 'awake')
        await expect(
          rooms.locator('.chat__room').filter({ hasText: 'Cedar' }).locator('.chat__disc'),
        ).toHaveAttribute('data-agent-status', 'sleeping')

        // Filter across projects and switch to Alder without leaving Board UX/UI Design.
        await rooms.getByRole('searchbox', { name: 'Find a chat or board' }).fill('arch')
        await rooms.locator('.chat__room').filter({ hasText: 'Alder' }).click()
        await expect(pad).toHaveURL(new RegExp(`/s/${ux}$`))
        await expect(pad.locator('.chat__origin-link')).toContainText('Architecture in Symbiote')

        // Send a message while still viewing Board UX/UI Design: host receives viewing_board silently.
        await pad.getByRole('textbox', { name: 'Message to agent' }).fill('Compare with this sketch.')
        await pad.getByRole('button', { name: 'Send', exact: true }).click()
        await expect
          .poll(() => {
            const found = l2.lines.find(
              (e) => typeof e.text === 'string' && e.text.includes('Compare with this sketch.'),
            )
            return found ? { b: found.viewing_board, n: found.viewing_board_name } : null
          })
          .toEqual({ b: ux, n: 'Board UX/UI Design' })

        // Tapping the board origin link jumps the canvas straight to Architecture in Symbiote.
        await pad.locator('.chat__origin-link').click()
        await expect(pad).toHaveURL(new RegExp(`/s/${arch_sym}$`))
        await expect(pad.locator('.chat__origin-link')).toHaveCount(0)
      } finally {
        l1.child.kill()
        l2.child.kill()
        l3.child.kill()
        await Promise.all([l1.exited, l2.exited, l3.exited])
      }
    })
  })
})

import { expect, test, type Page } from './journey'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { chat_wait_ms } from '../src/shared/constants'
import {
  action_ms,
  chat_button,
  chat_open,
  chat_pill,
  chats_open,
  navigation_ms,
  room,
  room_names,
  sketch_open,
  standing_trouble,
  type Cli,
} from './whiteboard_board'
import { shot_checked } from './layout_faults'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const told_ms = chat_wait_ms / 4

function listener(root: string, binding: string, sleeping = false) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: {
      ...process.env,
      BOARD_DATA_DIR: root,
      ...(sleeping && { YINK_HOST_SLEEP: '1' }),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const closed = once(child, 'close')
  return async () => {
    child.kill('SIGTERM')
    await closed
  }
}

const mark = (page: Page) => page.getByTestId('chat-presence')

async function listening(cli: Cli, session: string, count: number) {
  const members = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
  await expect.poll(members, { timeout: navigation_ms }).toBe(count)
}

async function shown(page: Page, present: boolean) {
  await expect(mark(page)).toHaveAttribute('data-present', String(present), { timeout: told_ms })
  const name = present ? /^Chat\W+agent connected$/ : /^Chat\W+no agent connected$/
  await expect(chat_button(page)).toHaveAccessibleName(name)
}

test('Chat says whether an agent is connected, as one comes and goes', async ({
  browser,
  shared_board,
}) => {
  await shared_board.linked(browser, async ({ root, file, cli, session, ipad, stage }) => {
    const pill = chat_pill(ipad)
    await shown(ipad, false)
    await shown(stage, false)

    const leave = listener(root, file)

    try {
      await listening(cli, session, 1)
      await shown(ipad, true)
      await shown(stage, true)
      await shot_checked(ipad, 'closed-connected.png')

      await chat_open(ipad)
      await expect(pill).toHaveAccessibleName('Agent. Chats')
      await expect(pill).toHaveAttribute('data-present', 'true')
      await expect(standing_trouble(ipad)).toHaveCount(0)
      await shot_checked(ipad, 'open-connected.png')
    } finally {
      await leave()
    }

    await listening(cli, session, 0)
    await expect(pill).toHaveAttribute('data-present', 'false', { timeout: told_ms })
    await expect(pill).toHaveAccessibleName('Agent, not connected. Chats')
    await shown(ipad, false)
    await shown(stage, false)
    await shot_checked(ipad, 'open-gone.png')
    await sketch_open(ipad)
    await shot_checked(ipad, 'closed-gone.png')
  })
})

test('on a board with several agents, the list of chats says whose agent is connected', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ root, file, cli, session, ipad }) => {
    const second = path.join(path.dirname(file), 'second.json')
    const join = ['--session', session, '--label', 'Second', '--out', second]
    expect(cli('whiteboard-join', ...join).code).toBe('joined')
    const chat = (name: string) => room(ipad, name)
    await ipad.reload()
    await chat_open(ipad)
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Agent', 'Second'])
    await expect(chat('Agent')).toHaveAttribute('data-present', 'false')
    await expect(chat('Second')).toHaveAttribute('data-present', 'false')
    await expect(standing_trouble(ipad)).toHaveCount(0)

    const leave = listener(root, second)

    try {
      await listening(cli, session, 1)
      await expect(chat('Second')).toHaveAttribute('data-present', 'true', { timeout: told_ms })
      await expect(chat('Agent')).toHaveAttribute('data-present', 'false')
      await expect(chat_pill(ipad)).toHaveAccessibleName('Agent, not connected. Chats')
      await expect(mark(ipad)).toHaveAttribute('data-present', 'true')
      await shot_checked(ipad, 'chats-one-there.png')

      const asleep = listener(root, file, true)
      try {
        await expect(chat('Agent').locator('.chat__disc'))
          .toHaveAttribute('data-agent-status', 'sleeping')
        await expect(chat('Second').locator('.chat__disc'))
          .toHaveAttribute('data-agent-status', 'awake')
        await expect(mark(ipad)).not.toHaveAttribute('data-sleeping')
        await expect(chat_pill(ipad)).toHaveAccessibleName('Agent, sleeping. Chats')
        await shot_checked(ipad, 'chats-one-sleeping.png')
      } finally {
        await asleep()
      }
    } finally {
      await leave()
    }

    await listening(cli, session, 0)
    await expect(chat('Second')).toHaveAttribute('data-present', 'false', { timeout: told_ms })
    await expect(mark(ipad)).toHaveAttribute('data-present', 'false')
    await shot_checked(ipad, 'chats-none-there.png')
  })
})

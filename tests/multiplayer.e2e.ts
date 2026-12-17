// Multiplayer, from the iPad and a phone: off by default (leaving nothing of it in Settings,
// board menus, or routes), and when switched on: owner display name in Settings, the 1-time
// invite, the door with the landing page's cast, letting a guest in, the guest's board and its
// people's chat, the people's chat as a chat of the owner's list, a guest's frozen ask reaching
// the linked agent only when sent on, and ending the room at once.
//
// Run: bun run build && bunx playwright test tests/multiplayer.e2e.ts

import { expect, test, type Page } from './journey'
import os from 'node:os'
import { board_linked, chat_open, ipad_landscape, navigation_ms, scan } from './whiteboard_board'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }

// Keep the room's real polling schedule. At the end, give any surviving timer
// one more turn and count its requests without waiting for another 1.5 seconds.
function guest_poll_watch() {
  const schedule = window.setInterval.bind(window)
  const clear = window.clearInterval.bind(window)
  const live = new Map<number, () => void>()
  // The sync adapter keeps its offline handler across socket drops and removes
  // it only on disposal. A server-initiated socket close alone proves nothing.
  const offline = new Set<EventListenerOrEventListenerObject>()
  let connected = false
  window.addEventListener = new Proxy(window.addEventListener, {
    apply(add, receiver, args) {
      if (args[0] === 'offline') {
        connected = true
        offline.add(args[1])
      }
      return Reflect.apply(add, receiver, args)
    },
  })
  window.removeEventListener = new Proxy(window.removeEventListener, {
    apply(remove, receiver, args) {
      if (args[0] === 'offline') offline.delete(args[1])
      return Reflect.apply(remove, receiver, args)
    },
  })
  let watched = false
  let reads = 0
  window.setInterval = ((task: TimerHandler, delay?: number, ...args: unknown[]) => {
    const id = schedule(task, delay, ...args)
    if (delay === 1500 && typeof task === 'function') {
      watched = true
      live.set(id, () => task(...args))
    }
    return id
  }) as typeof window.setInterval
  window.clearInterval = new Proxy(clear, {
    apply(cancel, receiver, args) {
      live.delete(args[0])
      return Reflect.apply(cancel, receiver, args)
    },
  })
  window.fetch = new Proxy(window.fetch, {
    apply(send, receiver, args) {
      if (String(args[0]).startsWith('/api/multiplayer/chat?') && !args[1]?.method) reads++
      return Reflect.apply(send, receiver, args)
    },
  })
  Object.assign(window, {
    tickRoom() {
      const before = reads
      for (const tick of live.values()) tick()
      return { watched, active: live.size, requests: reads - before, connected, hooks: offline.size }
    },
  })
}

function network_origin(scanned: URL): string {
  const address = Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)

  if (address === undefined) throw Error('This computer has no address but loopback.')

  return `${scanned.protocol}//${address.address}:${scanned.port}`
}

async function fits_page(page: Page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(wide).toBeLessThanOrEqual(0)
}

async function fits_dialog(page: Page) {
  const wide = await page.getByRole('dialog').evaluate((dialog) => {
    const inside = [...dialog.querySelectorAll('*')] as HTMLElement[]
    const edge = dialog.getBoundingClientRect().right
    return inside.filter((element) => element.getBoundingClientRect().right > edge + 0.5).length
  })
  expect(wide).toBe(0)
}

// The page may still be opening: what leads to the drawer is waited for, never only glanced at,
// or a slow page shows neither button yet and the drawer is never asked for.
async function open_boards_drawer(page: Page) {
  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  const boards = page.getByRole('button', { name: 'Boards', exact: true })
  const rail = page.getByRole('complementary', { name: 'Boards' })
  await expect(menu.or(boards).or(rail).first()).toBeVisible({ timeout: navigation_ms })
  if (await menu.isVisible()) await menu.click()
  await expect(boards.or(rail).first()).toBeVisible()
  if (await boards.isVisible()) await boards.click()
  await expect(rail).toBeVisible()
  return rail
}

test('multiplayer switched off leaves nothing of it on iPad or phone', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, cli, session }) => {
    expect(cli('feature-off', '--name', 'multiplayer')).toMatchObject({ code: 'feature_off' })
    const scanned = await scan(stage)
    const origin = network_origin(scanned)
    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)

    // Feature is switched off in feature-list and returns 404 on multiplayer routes.
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'multiplayer', on: false }),
    )
    const status = await ipad.evaluate(async () => (await fetch('/api/multiplayer/name')).status)
    expect(status).toBe(404)

    // Board menu has no Invite item.
    const rail = await open_boards_drawer(ipad)
    await rail
      .getByRole('link', { name: /Scratch pad|Board/ })
      .first()
      .click({ button: 'right' })
    await expect(ipad.getByRole('menuitem', { name: 'Invite', exact: true })).toHaveCount(0)
    await ipad.keyboard.press('Escape')

    // Settings has no Your name section on iPad or Phone.
    await ipad.goto(`${origin}/draw?at=settings`)
    await expect(ipad.getByRole('heading', { name: 'Settings' })).toBeVisible()
    await expect(ipad.getByRole('heading', { name: 'Your name' })).toHaveCount(0)
    await ipad.setViewportSize(phone)
    await expect(ipad.getByRole('heading', { name: 'Your name' })).toHaveCount(0)
    await fits_page(ipad)
  })
})

test('multiplayer switched on: name, invite, knock, admit, Draft & Approve, and End room', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, cli, bound, session }) => {
    expect(cli('feature-on', '--name', 'multiplayer')).toMatchObject({ code: 'feature_on' })
    const scanned = await scan(stage)
    const origin = network_origin(scanned)

    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)

    // Owner sets display name in Settings.
    await ipad.goto(`${origin}/draw?at=settings`)
    const name_field = ipad.getByRole('textbox', { name: 'Your name' })
    await expect(name_field).toBeVisible()
    await name_field.fill('Maya')
    await name_field.blur()
    await expect(ipad.getByText('Saved').first()).toBeVisible()
    await expect(ipad.getByText('Guests see you as')).toBeVisible()

    // Owner opens board and opens the Invite sheet from the board menu: an icon and the word the
    // sheet is called by, in line with the menu's other rows.
    await ipad.goto(`${origin}/s/${session}/draw`)
    const rail = await open_boards_drawer(ipad)
    await rail
      .getByRole('link', { name: /Scratch pad|Board/ })
      .first()
      .click({ button: 'right' })
    const invite = ipad.getByRole('menuitem', { name: 'Invite', exact: true })
    await expect(invite.locator('svg')).toHaveCount(1)
    // Both rows are read in one frame: read one after the other, a menu still opening had moved.
    const rename = ipad.getByRole('menuitem', { name: 'Rename', exact: true })
    const [invite_x, rename_x] = await invite.evaluate((row, other) => {
      return [row, other as Element].map((element) => {
        const range = document.createRange()
        range.selectNodeContents(element.lastChild!)
        return Math.round(range.getBoundingClientRect().left)
      })
    }, await rename.elementHandle())
    expect(invite_x).toBe(rename_x)
    await invite.click()

    // The sheet: its label the menu's word, one main deed (Copy link), and Done quiet.
    const dialog = ipad.getByRole('dialog')
    await expect(dialog.getByText('Invite', { exact: true })).toBeVisible()
    await expect(dialog.locator("[data-kind='main']")).toHaveText(['Copy link'])
    await expect(dialog.getByRole('img', { name: 'Guest invite QR code' })).toBeVisible()
    await expect(dialog.getByText('Works once')).toBeVisible()
    await expect(dialog.getByText('Nobody yet. Let them scan, or send the link.')).toBeVisible()
    const qr_row = dialog.locator('[data-invite-url]')
    await expect(qr_row).toBeVisible()
    await fits_dialog(ipad)
    const raw_invite = await qr_row.getAttribute('data-invite-url')
    expect(raw_invite).toContain('?guest=')
    const parsed_invite = new URL(raw_invite!)
    const guest_url = `${origin}${parsed_invite.pathname}${parsed_invite.search}`

    // Fresh unpaired browser context opens the invite link at Phone width: the door, with the
    // landing page's cast to tap.
    const guest_ctx = await browser.newContext({ viewport: phone })
    const guest = await guest_ctx.newPage()
    await guest.addInitScript(guest_poll_watch)
    // A guest has no page picker. Its editable page is the editor default, not the owner's.
    const guest_sync = guest.waitForEvent('websocket', (socket) =>
      new URL(socket.url()).pathname === '/sync',
    )
    try {
      await guest.goto(guest_url)
      await expect(guest.getByText('Maya invites you to')).toBeVisible()
      await expect(guest.getByRole('button', { name: 'Poke the bird' })).toBeVisible()
      await fits_page(guest)
      await guest.getByRole('button', { name: 'Poke the cat' }).click()
      await guest.getByRole('textbox', { name: 'Your name' }).fill('Sam')
      await guest.getByRole('button', { name: 'Ask to join' }).click()
      await expect(guest.getByText(/Knocking\. Maya lets you in/)).toBeVisible()

      // Owner lets Sam in from the open invite.
      await expect(dialog.getByText('Wants to draw with you')).toBeVisible()
      await dialog.getByRole('button', { name: 'Let Sam in' }).click()
      await expect(dialog.getByText('In the room')).toBeVisible()

      // Remove only asks, as deleting a board does, beside the invite: Cancel has the focus, and
      // Escape keeps Sam in and the invite open. Every guest step below is Sam still in.
      const kicks: string[] = []
      ipad.on('request', (request) => {
        if (request.url().includes('/api/multiplayer/kick')) kicks.push(request.postData() ?? '')
      })
      await dialog.getByRole('button', { name: 'Remove Sam' }).click()
      const removing = ipad.getByRole('dialog', { name: 'Remove Sam?' })
      await expect(removing.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await expect(removing.getByRole('button', { name: 'Remove', exact: true })).toBeVisible()
      await ipad.keyboard.press('Escape')
      await expect(removing).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: 'Remove Sam' })).toBeVisible()
      await dialog.getByRole('button', { name: 'Done' }).click()

      // Guest lands on the stripped Guest board, a guest by its bar.
      await expect(guest.locator('.mp-guest-bar__badge')).toHaveText('Guest')
      expect(new URL((await guest_sync).url()).searchParams.has('front')).toBe(false)
      await fits_page(guest)

      // Guest says something to the people; no agent hears it.
      await expect(guest.getByText('Agents don’t see this')).toBeVisible()
      await guest.getByRole('textbox', { name: 'Message to people' }).fill('Hi Maya!')
      await guest.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(guest.getByText('Hi Maya!')).toBeVisible()

      // Guest asks an agent, from the same chat: it waits for Maya.
      await guest.getByRole('button', { name: 'Ask an agent' }).click()
      await guest.getByRole('textbox', { name: 'Ask an agent' }).fill('Add a retry box')
      await guest.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(guest.getByText('Waiting for Maya')).toBeVisible()

      // Owner, at Phone width too: the guest's ask waits in the agent's chat as Sam's message.
      await ipad.setViewportSize(phone)
      await chat_open(ipad)
      await expect(ipad.locator('.mp-line').getByText('Sam is here')).toBeVisible()
      await expect(ipad.getByText(/wants to ask/)).toBeVisible()
      await expect(ipad.getByText('Add a retry box')).toBeVisible()
      await expect(ipad.getByText(/^Frozen as Sam sent it/)).toBeVisible()
      await fits_page(ipad)

      // The people's chat is a chat of the list, with no second field in the agent's chat.
      await expect(ipad.getByRole('textbox', { name: 'Message to people' })).toHaveCount(0)
      await ipad
        .getByRole('button', { name: /Chats$/ })
        .first()
        .click()
      await ipad.getByRole('group', { name: 'Chats' }).getByRole('button', { name: /^Sam/ }).click()
      await expect(ipad.getByText('Hi Maya!')).toBeVisible()
      await ipad.getByRole('textbox', { name: 'Message to people' }).fill('Welcome, Sam')
      await ipad.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(guest.getByText('Welcome, Sam')).toBeVisible()
      await ipad.getByRole('button', { name: /^People.*Chats$/ }).click()
      await ipad.getByRole('group', { name: 'Chats' }).getByRole('button').last().click()
      await expect(ipad.getByRole('textbox', { name: 'Message to people' })).toHaveCount(0)

      // Sent on, it reaches the guest as sent and queues on the linked agent.
      await ipad.getByRole('button', { name: /^Send (to|on)/ }).click()
      await expect(guest.getByText('Sent on')).toBeVisible()
      const polled = bound('poll')
      expect(JSON.stringify(polled)).toContain('Add a retry box')

      // Owner ends the room. The first press only asks, and Cancel leaves Sam in; the question's
      // own End the room ends it, and the guest sees it closed at once. Only that press sent a
      // kick: not Remove's question, nor the first End the room.
      await ipad.getByRole('button', { name: 'Manage' }).click()
      const end_room = ipad.getByRole('dialog').getByRole('button', { name: 'End the room' })
      await end_room.click()
      const ending = ipad.getByRole('dialog', { name: 'End the room?' })
      await expect(ending.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await ending.getByRole('button', { name: 'Cancel' }).click()
      await expect(ending).toHaveCount(0)
      await expect(guest.locator('.mp-guest-bar__badge')).toHaveText('Guest')
      expect(new URL((await guest_sync).url()).searchParams.has('front')).toBe(false)
      await end_room.click()
      await ending.getByRole('button', { name: 'End the room' }).click()
      await expect(guest.getByRole('heading', { name: 'The room has closed' })).toBeVisible()
      expect(kicks).toEqual([JSON.stringify({ all: true })])
      const ended = await guest.evaluate(() => {
        const room = window as typeof window & { tickRoom(): object }
        return room.tickRoom()
      })
      expect(ended).toEqual({ watched: true, active: 0, requests: 0, connected: true, hooks: 0 })
    } finally {
      await guest_ctx.close()
    }
  })
})

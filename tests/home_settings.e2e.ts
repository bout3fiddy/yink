// Home and Settings, as the person asked for them on 2026-12-09: the pen on no board is at
// Home, which shows what waits on the person (what it tracks is home_work.e2e.ts), and the list
// of boards beside it opens any board; Settings keeps the person's words to every agent, how
// each agent asks, and the paired devices; a paired device pairs another from a code it shows,
// and forgets it again; a board's menu holds the board's own prompt. On a phone Home opens the
// list of boards from its top left, as a board does: the list once sat at the foot of Home, out
// of sight, and the person found no way to it.
//
// Run: bun run build && npx playwright test tests/home_settings.e2e.ts

import { expect, test, type Page } from './journey'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { board_linked, chat_open, ipad_landscape, scan } from './whiteboard_board'
import { layout_faults, settled } from './layout_faults'

test.use({ trace: 'off' })

// Taken once whatever moves has come to rest: a page rising in, a section folding open.
async function shot(page: Page, name: string) {
  await settled(page)
  expect.soft(await layout_faults(page), name).toEqual([])
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

const agents_toml = [
  '[Claude]',
  'start = "claude"',
  'permissions = "ask"',
  'model = "opus"',
  'folder = "/tmp"',
  '',
].join('\n')

// This journey writes settings, so it has a setup of its own, apart from every other test's.
function config_own(): { home: string; restore: () => void } {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'home-settings-config-')))
  fs.mkdirSync(path.join(home, 'tldraw-sync'))
  fs.writeFileSync(path.join(home, 'tldraw-sync', 'agents.toml'), agents_toml)
  const before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = home
  const restore = () => {
    process.env.XDG_CONFIG_HOME = before
    fs.rmSync(home, { recursive: true, force: true })
  }
  return { home, restore }
}

// A newer release is out, 9.9.9, and the install line is one that takes a while: the journey
// sees an update offered, and under way, never done.
function release_own(): () => void {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'home-settings-release-'))
  fs.writeFileSync(path.join(folder, 'latest'), 'v9.9.9')
  fs.writeFileSync(path.join(folder, 'install.sh'), 'sleep 30')
  const names = ['TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL'] as const
  const before = names.map((name) => process.env[name])
  process.env.TLDRAW_SYNC_RELEASES_URL = `file://${path.join(folder, 'latest')}`
  process.env.TLDRAW_SYNC_INSTALL_URL = `file://${path.join(folder, 'install.sh')}`
  return () => {
    names.forEach((name, n) => {
      if (before[n] === undefined) delete process.env[name]
      else process.env[name] = before[n]
    })
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

// A Mac's QR names it by its Bonjour name, which only a network that carries mDNS can look up:
// a hosted Mac's cannot, and the page never loaded there. What the journey needs of the QR is
// its port and its code, and to come from elsewhere than loopback, so the iPad comes to the
// address this computer has on its network, which any computer on one can reach.
function network_origin(scanned: URL): string {
  const address = Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)

  if (address === undefined) throw Error('This computer has no address but loopback.')

  return `${scanned.protocol}//${address.address}:${scanned.port}`
}

test.describe('Home and Settings beside an open chat', () => {
  test.use({
    except: {
      check: 'lifetime',
      reason: 'An open chat stays mounted across boards, Home, and Settings until closed.',
    },
  })

  test('Home shows its lines, a board opens beside it, and Settings keeps the rest', async ({
    browser,
  }) => {
  const config = config_own()
  const release_restore = release_own()

  try {
    await board_linked(browser, async ({ ipad, stage, cli, session }) => {
      // The iPad comes by the Mac's QR, over the network: only from there is a page one of the
      // paired devices, and the code in the address pairs it.
      const scanned = await scan(stage)
      const origin = network_origin(scanned)
      expect(['localhost', '127.0.0.1']).not.toContain(scanned.hostname)
      cli('session-create', '--name', 'Tides')
      await ipad.setViewportSize(ipad_landscape)
      await ipad.goto(`${origin}/s/${session}${scanned.search}`)
      await chat_open(ipad)

      // The pen's own address, with no board, is Home: how things stand in two sentences, then
      // what waits for the person and who is at work.
      await ipad.goto(`${origin}/`)
      const home = ipad.getByRole('main', { name: 'Home' })
      await expect(home.getByRole('heading', { name: 'Home' })).toBeVisible()
      await expect(ipad.locator('.tl-canvas')).toHaveCount(0)
      await expect(home.locator('.lines__weather')).toContainText('Nobody is at work.')
      await expect(home.getByRole('region', { name: 'Waiting for you' })).toBeVisible()
      await expect(home.getByRole('region', { name: 'At work' })).toBeVisible()
      await expect(ipad).toHaveTitle('Home, Yink')
      await shot(ipad, '1-home')

      // A board opens from the list of boards beside Home; Back is Home again.
      const rail = ipad.getByRole('complementary', { name: 'Boards' })
      await rail.locator(`.rail__link[href="/s/${session}"]`).click()
      await expect(ipad).toHaveURL(`${origin}/s/${session}`)
      await expect(ipad.locator('.tl-canvas')).toBeVisible()
      await ipad.goBack()
      await expect(home).toBeVisible()
      await expect(ipad).toHaveURL(`${origin}/`)

      // Settings is a row of the list of boards, with an address of its own.
      await rail.getByRole('link', { name: 'Settings' }).click()
      await expect(ipad).toHaveURL(`${origin}/?at=settings`)
      const settings = ipad.getByRole('main', { name: 'Settings' })
      const prompt = settings.getByRole('textbox', { name: 'System prompt' })
      await prompt.fill('Answer in few words.')
      await prompt.blur()
      await expect(
        settings.getByRole('region', { name: 'System prompt' }).getByRole('status'),
      ).toHaveText('Saved')
      const kept = path.join(config.home, 'tldraw-sync', 'prompt.md')
      expect(fs.readFileSync(kept, 'utf8').trim()).toBe('Answer in few words.')

      // A newer release is out: a dot on Settings, and under This computer the version and the
      // press that updates the Mac to it (drawn on Board UX, page Updating, 2026-12-11).
      await expect(rail.getByRole('link', { name: 'Settings, an update is out' })).toBeVisible()
      const mac = settings.getByRole('region', { name: 'This computer' })
      await expect(mac).toContainText('Version')
      await expect(mac.getByRole('button', { name: /^Update to 9\.9\.9/ })).toContainText(
        'The board restarts. Agents carry on.',
      )

      // Voice messages are kept a while, until this switch says not; the computer remembers.
      const keep = mac.getByRole('switch', { name: 'Keep voice messages' })
      await expect(keep).toBeChecked()
      await expect(keep).toContainText('14 days')
      await shot(ipad, '2-settings')
      // Settings lies behind the chat, which covers its right side: put away, all is in reach.
      await ipad.locator('.chat-toggle__button').click()
      await expect(ipad.locator('#board-chat')).toHaveCount(0)

      // The canvas is squared until this device asks for plain; a board opened then has no lines.
      const paper = settings.getByRole('radiogroup', { name: 'Canvas on this device' })
      await expect(paper.getByRole('radio', { name: 'Squared' })).toBeChecked()
      await paper.getByRole('radio', { name: 'Plain' }).click()
      await expect(paper.getByRole('radio', { name: 'Plain' })).toBeChecked()
      await rail.locator(`.rail__link[href="/s/${session}"]`).click()
      await expect(ipad.locator('.tl-canvas')).toBeVisible()
      await expect(ipad.locator('.surface__dots')).toHaveCount(0)
      await shot(ipad, '2-plain-canvas')
      await ipad.goBack()
      await paper.getByRole('radio', { name: 'Squared' }).click()
      await rail.locator(`.rail__link[href="/s/${session}"]`).click()
      await expect(ipad.locator('.surface__dots')).toHaveCount(1)
      await ipad.goBack()

      const told = ipad.waitForResponse('**/api/settings/voice-keep')
      await keep.click()
      await expect(keep).not.toBeChecked()
      expect((await told).status()).toBe(200)
      await ipad.reload()
      await expect(keep).not.toBeChecked()

      // An agent's row opens how it asks before it acts; the choice is kept in agents.toml.
      await settings.getByRole('button', { name: /^Claude/ }).click()
      const agent = ipad.getByRole('main', { name: 'Claude' })
      const asks = agent.getByRole('radiogroup', { name: 'Before it acts' })
      await expect(asks.getByRole('radio', { name: 'Asks first' })).toBeChecked()
      await asks.getByRole('radio', { name: 'Never asks' }).click()
      await expect(asks.getByRole('radio', { name: 'Never asks' })).toBeChecked()
      const toml = fs.readFileSync(path.join(config.home, 'tldraw-sync', 'agents.toml'), 'utf8')
      expect(toml).toContain('permissions = "never-ask"')
      await shot(ipad, '3-agent')
      await agent.getByRole('button', { name: 'Settings' }).click()
      await expect(settings.getByRole('button', { name: /^Claude/ })).toContainText(
        'opus, never asks',
      )

      // This device is listed, and pairs another from a code it shows itself.
      const devices = settings.getByRole('region', { name: 'Devices' })
      await expect(devices.getByRole('listitem')).toHaveCount(1)
      await expect(devices.getByRole('listitem')).toContainText('This device')
      await devices.getByRole('button', { name: 'Pair a device' }).click()
      const pair = ipad.getByRole('main', { name: 'Pair a device' })
      await expect(pair.getByRole('img', { name: 'QR code for the draw page' })).toBeVisible()
      // A person can choose Settings again without a phone moving the iPad away first.
      await rail.getByRole('link', { name: /^Settings/ }).click()
      await expect(settings).toBeVisible()
      await devices.getByRole('button', { name: 'Pair a device' }).click()
      await expect(pair.getByRole('img', { name: 'QR code for the draw page' })).toBeVisible()
      await shot(ipad, '4-pair')

      // Over plain http a page has no clipboard to read back: what is copied is caught as the
      // page hands it over.
      await ipad.evaluate(() => {
        const copy = document.execCommand.bind(document)
        document.execCommand = (command: string) => {
          const field = document.activeElement as HTMLTextAreaElement
          document.documentElement.dataset.copied = field.value
          return copy(command)
        }
      })
      await pair.getByRole('button', { name: 'Copy link' }).click()
      await expect(pair.getByRole('button', { name: 'Copied' })).toBeVisible()
      const link = (await ipad.locator('html').getAttribute('data-copied'))!
      expect(link).toMatch(/\/\?device=[0-9a-f]{32}$/)

      // A phone opens the link, is paired, and lands on Home. Its top left opens the list of
      // boards over Home, as a board's does, and the list closes back to the button.
      const phone_context = await browser.newContext({
        viewport: { width: 393, height: 852 },
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
      })
      const phone = await phone_context.newPage()
      await phone.goto(`${origin}${new URL(link).pathname}${new URL(link).search}`)
      const phone_home = phone.getByRole('main', { name: 'Home' })
      await expect(phone_home.getByRole('heading', { name: 'Home' })).toBeVisible()
      const boards = phone.getByRole('complementary', { name: 'Boards' })
      await expect(boards).toHaveCount(0)
      const open = phone_home.getByRole('button', { name: 'Boards' })
      const [opens, home_name] = await Promise.all([
        open.boundingBox(),
        phone_home.getByRole('heading', { name: 'Home' }).boundingBox(),
      ])
      expect(opens!.x + opens!.width).toBeLessThanOrEqual(home_name!.x)
      expect(opens!.height).toBeGreaterThanOrEqual(44)
      await shot(phone, '5-phone-home')
      await open.click()
      await expect(boards.getByRole('link', { name: /Tides/ })).toBeVisible()
      await expect(boards.getByRole('link', { name: 'Settings' })).toBeVisible()
      await shot(phone, '5-phone-boards')
      await boards.getByRole('button', { name: 'Close the list of boards' }).click()
      await expect(boards).toHaveCount(0)
      await expect(open).toBeFocused()

      // With no board yet the list opens by itself, to make the first, and closes to Home.
      const sessions = '**/api/sessions'
      const none = { sessions: [], projects: [] }
      await phone.route(sessions, (route) => route.fulfill({ json: none }))
      await phone.reload()
      await expect(boards.getByRole('button', { name: 'New board' })).toBeVisible()
      await shot(phone, '5-phone-first-board')
      await boards.getByRole('button', { name: 'Close the list of boards' }).click()
      await expect(boards).toHaveCount(0)
      await expect(open).toBeVisible()
      await phone.unroute(sessions)
      await phone.reload()
      await phone_home.getByRole('button', { name: 'Settings' }).click()
      const phone_settings = phone.getByRole('main', { name: 'Settings' })
      await expect(phone_settings.getByRole('region', { name: 'Devices' })).toContainText('iPhone')
      await shot(phone, '6-phone-settings')

      // Pressed on the phone, the Mac updates: the row says what it is doing until the board
      // comes back on the new version.
      const phone_mac = phone_settings.getByRole('region', {
        name: 'This computer',
      })
      await phone_mac.getByRole('button', { name: /^Update to 9\.9\.9/ }).click()
      await expect(phone_mac).toContainText('Updating to 9.9.9')
      await expect(phone_mac).toContainText('Getting it, then restarting the board.')
      await phone_mac.scrollIntoViewIfNeeded()
      await shot(phone, '6-phone-updating')
      await phone_settings.getByRole('button', { name: 'Home' }).click()
      await expect(phone_home).toBeVisible()

      // The iPad sees the phone, and forgets it: the phone is let in no more.
      await rail.getByRole('link', { name: /^Settings/ }).click()
      await expect(devices.getByRole('listitem')).toHaveCount(2)
      // Asked with the phone's cookies beside its page, which loads anew once it is forgotten.
      const asked = async () => (await phone.request.get(`${origin}/api/devices`)).status()
      expect(await asked()).toBe(200)
      await devices.getByRole('button', { name: 'Forget iPhone' }).click()
      await ipad.getByRole('button', { name: 'Forget', exact: true }).click()
      await expect(devices.getByRole('listitem')).toHaveCount(1)
      expect(await asked()).toBe(403)
      await phone_context.close()

      // A board's menu holds the board's own prompt, kept in its folder on the Mac.
      const row = rail.getByRole('link', { name: /Tides/ })
      await row.click({ button: 'right' })
      await ipad.getByRole('menuitem', { name: 'Prompt' }).click()
      const words = ipad.getByRole('textbox', { name: 'Board prompt' })
      await expect(ipad.locator('.rail__menu')).toHaveCount(0)
      await words.fill('About: Tide tables for the coast.\n\nTides go on page one.')
      await words.blur()
      await expect(ipad.getByRole('dialog').getByRole('status')).toHaveText('Saved')
      await shot(ipad, '7-board-prompt')
      await ipad.getByRole('button', { name: 'Done' }).click()
      await expect(ipad.getByRole('dialog')).toHaveCount(0)
    })
  } finally {
    config.restore()
    release_restore()
  }
  })
})

import { expect, test } from './journey'
import { pairing_device, pairing_option } from '../src/server/pairing'
import { board_linked, scan } from './whiteboard_board'

test.use({ trace: 'off' })

const name_long = 'iad20-gt1017-383ccbc2-ff79-410e-809a-b41c897cafac-8e3c229f7ae0.local'
const codes_count = 60

test('the code of a Mac with a very long name is read from the stage each time', async ({
  browser,
}) => {
  expect(name_long.split('.')[0]).toHaveLength(62)

  await board_linked(browser, async ({ stage }) => {
    let shown = ''
    let requests = 0

    await stage.route('**/api/pairing?*', async (route) => {
      const code = requests.toString(16).repeat(32).slice(0, 32)
      const port = 49152 + ((requests * 1361) % 16000)
      const pairing = pairing_device(pairing_option(name_long, port, '/').url, code)
      requests += 1
      shown = pairing.url
      await route.fulfill({ json: pairing })
    })

    for (let n = 0; n < codes_count; n += 1) {
      const scanned = await scan(stage)
      expect(scanned.href).toBe(shown)
    }

    expect(requests).toBe(codes_count)
  })
})

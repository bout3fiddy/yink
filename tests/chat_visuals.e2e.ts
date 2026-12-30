import { expect, test, type Page } from './journey'
import { board_pad, chat_open, chat_send, ipad_landscape, messages, navigation_ms } from './whiteboard_board'
import { layout_faults } from './layout_faults'

test.use({ trace: 'off', deviceScaleFactor: 2 })
const phone = { width: 390, height: 844 }
const fenced = (spec: object) => `\`\`\`visual\n${JSON.stringify(spec)}\n\`\`\``

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const share = {
  root: 'all',
  state: { show: 'Share' },
  elements: {
    all: { type: 'Column', children: ['figures', 'pick', 'share', 'speed'] },
    figures: { type: 'Row', children: ['n1', 'n2', 'n3'] },
    n1: { type: 'Number', props: { label: 'Turns', value: 412, note: '38 more than last week' } },
    n2: { type: 'Number', props: { label: 'Fixed', value: 57, tone: 'green' } },
    n3: { type: 'Number', props: { label: 'Failed', value: 6, tone: 'rose' } },
    pick: {
      type: 'Choice',
      props: { label: 'Show', value: { $bindState: '/show' }, options: ['Share', 'Speed'] },
    },
    share: {
      type: 'Chart',
      visible: { $state: '/show', eq: 'Share' },
      props: {
        title: 'Who took the turns', note: 'Turns a day, by model', form: 'columns', x: days,
        series: [
          { name: 'Heron', values: [12, 19, 31, 40, 38, 22, 18] },
          { name: 'Plover', values: [22, 20, 18, 21, 16, 12, 9] },
          { name: 'Others', values: [20, 17, 15, 14, 18, 16, 14], tone: 'quiet' },
        ],
      },
    },
    speed: {
      type: 'Chart',
      visible: { $state: '/show', eq: 'Speed' },
      props: {
        title: 'How long a turn took', note: 'Seconds, middle turn of each day', form: 'line', x: days,
        series: [
          { name: 'Heron', values: [48, 44, 39, 31, 30, 28, 26] },
          { name: 'Plover', values: [35, 36, 34, 37, 35, 33, 34] },
        ],
      },
    },
  },
}

const wave = (cy: number, rx: number, ry: number) =>
  Array.from({ length: 25 }, (_, i) => {
    const turn = (i / 24) * 2 * Math.PI
    return [Math.round(205 + rx * Math.cos(turn)), Math.round(cy + ry * Math.sin(turn))]
  })
const tide = {
  root: 'all',
  elements: {
    all: { type: 'Column', children: ['spring', 'neap', 'height'] },
    spring: {
      type: 'Drawing',
      props: {
        title: 'Spring tide', note: 'Sun and moon pull along one line, so the bulge is long',
        alt: 'The sun, the moon and the earth in one line, with the water drawn out along it',
        width: 360, height: 124,
        marks: [
          { kind: 'circle', x: 30, y: 62, r: 26, fill: 'amber', tone: 'amber', label: 'Sun' },
          { kind: 'area', points: wave(62, 74, 38), curve: true, fill: 'blue' },
          { kind: 'circle', x: 205, y: 62, r: 30, fill: 'green', tone: 'green', label: 'Earth' },
          { kind: 'circle', x: 326, y: 62, r: 20, fill: 'quiet', tone: 'ink', label: 'Moon' },
          { kind: 'line', points: [[124, 62], [66, 62]], arrow: true, tone: 'amber' },
          { kind: 'line', points: [[284, 62], [302, 62]], arrow: true },
        ],
      },
    },
    neap: {
      type: 'Drawing',
      props: {
        title: 'Neap tide', note: 'They pull across each other, so the water stays nearly round',
        alt: 'The moon stands above the earth, square to the sun, and the water is nearly round',
        width: 360, height: 176,
        marks: [
          { kind: 'circle', x: 30, y: 122, r: 26, fill: 'amber', tone: 'amber', label: 'Sun' },
          { kind: 'area', points: wave(122, 46, 50), curve: true, fill: 'blue' },
          { kind: 'circle', x: 205, y: 122, r: 30, fill: 'green', tone: 'green', label: 'Earth' },
          { kind: 'circle', x: 205, y: 24, r: 20, fill: 'quiet', tone: 'ink', label: 'Moon' },
          { kind: 'line', points: [[150, 122], [66, 122]], arrow: true, tone: 'amber' },
          { kind: 'line', points: [[205, 68], [205, 50]], arrow: true },
        ],
      },
    },
    height: {
      type: 'Chart',
      props: {
        title: 'High water over two weeks', note: 'Metres above the lowest tide', form: 'line',
        x: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14'], x_label: 'Day',
        series: [{ name: 'High', tone: 'blue', values: [6.9, 7, 6.8, 6.4, 5.9, 5.4, 5, 4.9, 5, 5.4, 5.9, 6.4, 6.8, 7] }],
      },
    },
  },
}

const plan = {
  root: 'all',
  elements: {
    all: { type: 'Column', children: ['way', 'both'] },
    way: {
      type: 'Drawing',
      props: {
        title: 'Where a board is kept', alt: 'Boards go to the computer and on to the backup, and are restored from there',
        width: 360, height: 128,
        marks: [
          { kind: 'box', x: 2, y: 20, w: 88, h: 48, label: 'Boards' },
          { kind: 'box', x: 136, y: 20, w: 88, h: 48, label: 'Computer' },
          { kind: 'box', x: 270, y: 20, w: 88, h: 48, label: 'Backup', tone: 'green', fill: 'green' },
          { kind: 'line', points: [[92, 44], [132, 44]], arrow: true },
          { kind: 'line', points: [[226, 44], [266, 44]], arrow: true },
          { kind: 'line', points: [[314, 70], [280, 104], [180, 112], [80, 104], [46, 74]], arrow: true, curve: true, dashed: true, tone: 'green' },
          { kind: 'text', x: 180, y: 100, text: 'restored', align: 'middle', tone: 'green' },
        ],
      },
    },
    both: { type: 'Row', children: ['steps', 'side'] },
    steps: {
      type: 'Steps',
      props: {
        items: [
          { label: 'Read the drawing', note: 'Twelve shapes on **two pages**', state: 'done' },
          { label: 'Move the backups', note: 'About half done', state: 'now' },
          { label: 'Check every file opens' },
        ],
      },
    },
    side: { type: 'Column', children: ['m1', 'm2'] },
    m1: { type: 'Meter', props: { label: 'Copied', value: 212, max: 400, said: '212 of 400' } },
    m2: { type: 'Meter', props: { label: 'Disk used', value: 91, tone: 'rose' } },
  },
}

const broken = '```visual\n{"root": "a", "elements": {"a": {"type": "Script", "props": {}}}}\n```'

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an agent composes a visual in its answer', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound, cli }) => {
    const answer = async (asked: string, text: string) => {
      await chat_send(ipad, asked)
      let id = ''
      await expect
        .poll(() => (id = (bound('poll').events as { id: string }[])[0]?.id ?? ''), { timeout: navigation_ms })
        .not.toBe('')
      const told = (...rest: string[]) => bound('ack', '--event', id, '--state', ...rest)
      expect(told('received').status).toBe('success')
      expect(told('updated', '--message', text)).toMatchObject({ status: 'success' })
    }
    const seen = ipad.locator('.visual')
    await ipad.setViewportSize(ipad_landscape)
    await chat_open(ipad)

    expect(cli('feature-off', '--name', 'chat_visuals')).toMatchObject({ code: 'feature_off' })
    await ipad.reload()
    await chat_open(ipad)
    await answer('How did the models do this week?', `Heron did the most, and got faster.\n\n${fenced(share)}`)
    await expect(messages(ipad).locator('.chat-code')).toHaveCount(1, { timeout: navigation_ms })
    await expect(seen).toHaveCount(0)

    expect(cli('feature-on', '--name', 'chat_visuals')).toMatchObject({ code: 'feature_on' })
    await ipad.reload()
    await chat_open(ipad)
    await expect(seen).toHaveCount(1, { timeout: navigation_ms })
    await expect(messages(ipad).locator('.chat-code')).toHaveCount(0)
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '1-share')

    await ipad.getByRole('radio', { name: 'Speed' }).click()
    await expect(seen.getByText('How long a turn took')).toBeVisible()
    await expect(seen.getByText('Who took the turns')).toHaveCount(0)
    expect(bound('poll').events).toEqual([])
    await shot(ipad, '2-speed')

    await answer('Why are some tides higher?', `Because the sun and moon sometimes pull together.\n\n${fenced(tide)}`)
    await expect(seen).toHaveCount(2, { timeout: navigation_ms })
    await shot(ipad, '3-tide')
    await answer('Where are the backups?', `Half are across.\n\n${fenced(plan)}`)
    await expect(seen).toHaveCount(3, { timeout: navigation_ms })
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '4-plan')

    await answer('And a broken one?', `This one does not read.\n\n${broken}`)
    await expect(messages(ipad).locator('.chat-code')).toHaveCount(1, { timeout: navigation_ms })
    await expect(seen).toHaveCount(3)

    await ipad.setViewportSize(phone)
    for (const [index, name] of ['5-phone-share', '6-phone-tide', '7-phone-plan'].entries()) {
      await seen.nth(index).evaluate((node) => node.scrollIntoView({ block: 'center' }))
      expect(await layout_faults(ipad)).toEqual([])
      await shot(ipad, name)
    }
    for (const index of [0, 1, 2]) {
      await seen.nth(index).screenshot({ path: test.info().outputPath(`whole-phone-${index}.png`) })
    }
    await ipad.setViewportSize({ width: 1180, height: 1600 })
    for (const index of [0, 1, 2]) {
      await seen.nth(index).screenshot({ path: test.info().outputPath(`whole-ipad-${index}.png`) })
    }
  })
})

test('a picture the board no longer has says what it showed', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    const props = { hash: 'a'.repeat(64), alt: 'The dial, turned to nine' }
    const lost = fenced({ root: 'a', elements: { a: { type: 'Picture', props } } })
    const key = '00000000-0000-7000-8000-000000000009'
    const said = bound('say', '--idempotency-key', key, '--message', `Here it is.\n\n${lost}`)
    expect(said.code).toBe('message_sent')
    await chat_open(ipad)
    await expect(ipad.locator('.visual').getByText(props.alt)).toBeVisible()
    await expect(ipad.locator('.visual-picture')).toHaveCount(0)
  })
})

test('a long label wraps inside its visual on phone and iPad', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    const long = 'Keep every board on this computer and copy it each night '.repeat(2).slice(0, 113)
    const elements = {
      all: { type: 'Column', children: ['choice', 'check', 'go', 'send'] },
      choice: { type: 'Choice', props: { label: long, bind: '/way', options: [long, 'No'] } },
      check: { type: 'Check', props: { label: long, bind: '/sure' } },
      go: { type: 'Button', props: { label: long, set: { '/way': 'No' } } },
      send: { type: 'Send', props: { ask: 'Which one?', says: '${/way}', label: long } },
    }
    const key = '00000000-0000-7000-8000-000000000031'
    const spec = fenced({ root: 'all', elements })
    expect(bound('say', '--idempotency-key', key, '--message', spec).code).toBe('message_sent')
    await chat_open(ipad)
    const seen = ipad.locator('.visual')
    for (const [size, name] of [[ipad_landscape, 'ipad'], [phone, 'phone']] as const) {
      await ipad.setViewportSize(size)
      await expect(seen).toHaveCount(1, { timeout: navigation_ms })
      await expect(messages(ipad).locator('.chat-code')).toHaveCount(0)
      const past = await seen.evaluate((one) => {
        const edge = one.getBoundingClientRect().right + 0.5
        const parts = [...one.querySelectorAll('*')]
        return parts.filter((part) => !part.matches('.visual-check') && part.getBoundingClientRect().right > edge).length
      })
      expect(past).toBe(0)
      expect(await layout_faults(ipad)).toEqual([])
      await seen.screenshot({ path: test.info().outputPath(`long-labels-${name}.png`) })
    }
  })
})

test('a long address stays inside every part of a visual', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    await ipad.setViewportSize(phone)
    const address = `https://www.example.com/blog/${'studying-swarm-architectures-'.repeat(4)}end`
    const t = { type: 'Text', props: { text: `See ${address} now` } }
    const holders = [
      { type: 'Box', props: {} },
      { type: 'Box', props: { direction: 'across' } },
      { type: 'Grid', props: { columns: 2 } },
    ]
    for (const [at, holder] of holders.entries()) {
      const a = { ...holder, children: ['t', 'u'] }
      const spec = fenced({ root: 'a', elements: { a, t, u: t } })
      const key = `00000000-0000-7000-8000-00000000002${at}`
      expect(bound('say', '--idempotency-key', key, '--message', spec).code).toBe('message_sent')
    }
    await chat_open(ipad)
    const seen = ipad.locator('.visual')
    await expect(seen).toHaveCount(holders.length)
    const past = await seen.evaluateAll((all) =>
      all.map((one) => {
        const edge = one.getBoundingClientRect().right + 0.5
        const parts = [...one.querySelectorAll('.visual-text, .visual-text *')]
        return parts.filter((part) => !part.matches('.visual-check') && part.getBoundingClientRect().right > edge).length
      }),
    )
    expect(past).toEqual([0, 0, 0])
    await ipad.screenshot({ path: test.info().outputPath('addresses.png') })
  })
})

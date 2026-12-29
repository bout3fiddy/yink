import { expect, test } from './journey'
import { createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID } from '@tldraw/tlschema'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const built = fileURLToPath(new URL('../dist/', import.meta.url))

const knob_script = `
board.grab(['shape:knob'])
board.on('drag', ({ id, phase, x }) => board.label(id, phase + ' at ' + Math.round(x)))
`

type Look = { id: string; index: string; geo: string; color: string }
function geo({ id, index, geo, color }: Look, x: number, y: number, w: number, h: number) {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    parentId: 'shape:drawing',
    index,
    x,
    y,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      w,
      h,
      geo,
      dash: 'solid',
      growY: 0,
      url: '',
      scale: 1,
      flipX: false,
      flipY: false,
      color,
      labelColor: 'black',
      fill: 'fill',
      size: 's',
      font: 'draw',
      align: 'middle',
      verticalAlign: 'middle',
      richText: { type: 'doc', content: [{ type: 'paragraph', content: [] }] },
    },
  }
}

function board_write(folder: string): void {
  const document = DocumentRecordType.create({ id: TLDOCUMENT_ID })
  const page = PageRecordType.create({
    id: 'page:page' as never,
    name: 'Page',
    index: 'a1' as never,
  })
  const drawing = {
    id: 'shape:drawing',
    typeName: 'shape',
    type: 'group',
    parentId: page.id,
    index: 'a1',
    x: 200,
    y: 200,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: { script: { source: knob_script } },
    props: {},
  }
  const track = geo({ id: 'shape:track', index: 'a1', geo: 'rectangle', color: 'grey' }, 0, 52, 480, 16)
  const knob = geo({ id: 'shape:knob', index: 'a2', geo: 'ellipse', color: 'green' }, 0, 0, 120, 120)
  const store = Object.fromEntries(
    [document, page, drawing, track, knob].map((record) => [record.id, record]),
  )
  const snapshot = { store, schema: createTLSchema().serialize() }
  fs.mkdirSync(path.join(folder, 'boards', 'knob'), { recursive: true })
  fs.writeFileSync(
    path.join(folder, 'boards', 'knob', 'board.json'),
    JSON.stringify({ format: 'tldraw-sync.demo.1', snapshot }),
  )
}

const host_page = `<!doctype html><meta charset="utf-8">
<body style="margin:0"><iframe src="demo.html?board=knob" width="900" height="640"
  style="border:0;margin:40px"></iframe><input aria-label="Elsewhere on the page"></body>`

async function serve(boards: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
  }
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://host').pathname)

    if (pathname === '/host.html') {
      response.writeHead(200, { 'content-type': 'text/html' }).end(host_page)
      return
    }

    const root = pathname.startsWith('/boards/') ? boards : built
    const file = path.join(root, path.normalize(pathname))

    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end()
      return
    }

    const type = types[path.extname(file)] ?? 'application/octet-stream'
    response.writeHead(200, { 'content-type': type }).end(fs.readFileSync(file))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  assert_port(address)
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done())
        server.closeAllConnections()
      }),
  }
}

function assert_port(address: unknown): asserts address is { port: number } {
  if (typeof address !== 'object' || address === null || !('port' in address)) {
    throw new Error('the test server listens on a port')
  }
}

test('a drag on a framed board starts the drawing’s script, and the script hears it', async ({
  page,
}) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-board-'))
  board_write(folder)
  const server = await serve(folder)

  try {
    await page.goto(`${server.origin}/host.html`)
    const board = page.frameLocator('iframe')
    const knob = board.locator('.tl-shape[data-shape-id="shape:knob"]')
    await expect(knob).toBeVisible()
    const box = (await knob.boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

    const label = board.locator('.scripts__label')
    await expect(label).toHaveCount(0)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    const steps = 24
    const step_px = 8

    for (let step = 1; step <= steps; step++) {
      await page.mouse.move(at.x + step * step_px, at.y)
      await page.waitForTimeout(16)

      if (step === steps / 2) {
        await expect(label).toHaveText(/^move at \d+$/)
        await page.getByLabel('Elsewhere on the page').focus()
      }
    }

    await page.mouse.up()

    const end = 60 + (steps * step_px * 120) / box.width
    const told = async () => Number((await label.textContent())?.match(/^end at (\d+)$/)?.[1])
    await expect.poll(async () => Math.abs((await told()) - end)).toBeLessThanOrEqual(2)
  } finally {
    await server.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

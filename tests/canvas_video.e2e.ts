// A video on the board itself: an agent gives the board a recording and places it, both screens
// show the frame it names, and a touch on it on the iPad plays it from its start with its sound. The board serves
// it in parts, as Safari asks for a video it plays, and only while the canvas shows it.

import { expect, test, type Page } from './journey'
import type { TLAssetId } from 'tldraw'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { png_decode } from '../src/server/png_scale'
import { finger_hold } from './finger'
import { canvas_editor } from './canvas_editor'
import {
  chat_button, phone_after_play, phone_open, sketch_open, type Cli,
} from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg'

// Two seconds of test pattern with a tone, as H.264 and AAC in an MP4: what a phone films.
// Encode once per worker. Each disposable board gets its own read-only copy.
let encoded: Buffer | undefined
function film_made(root: string): string {
  const out = path.join(root, 'promo.mp4')
  if (encoded) {
    fs.writeFileSync(out, encoded, { flag: 'wx', mode: 0o400 })
    return out
  }
  const picture = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15']
  const sound = ['-f', 'lavfi', '-i', 'sine=frequency=440']
  const codecs = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '2']
  execFileSync(ffmpeg, ['-v', 'error', ...picture, ...sound, ...codecs, out], { stdio: 'pipe' })
  fs.chmodSync(out, 0o400)
  encoded = fs.readFileSync(out)
  return out
}

// What the screen's video of the board's own address has come to: its address, whether its
// first frame is in, and whether it plays with its sound and controls.
const film = (page: Page) =>
  page.locator('.tl-shape[data-shape-type="video"] video[src]').evaluateAll((videos) =>
    videos.map((video) => {
      const v = video as HTMLVideoElement
      return {
        src: new URL(v.src).pathname,
        still_at: new URL(v.src).hash,
        at: v.currentTime,
        framed: v.readyState >= 2,
        playing: !v.paused,
        heard: v.controls && !v.muted,
      }
    }),
  )

test('an agent places a video, both screens show it, and a touch plays it', async ({
  browser,
  browserName,
  shared_board,
}) => {
  await shared_board.linked(browser, async ({ ipad, stage, bound, file: binding, session, origin }) => {
    const work = path.dirname(binding)
    const file = film_made(work)
    const kept = bound('picture', '--file', file)
    expect(kept).toMatchObject({ code: 'video_kept', width: 320, height: 240, type: 'video/mp4' })
    expect(kept.shape).toMatchObject({ type: 'video', props: { autoplay: false } })
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(work, 'place.json')
    // It shows the frame a second in while still, as a video that opens on blank paper would.
    const adds = [{ ...kept.shape, x: 80, y: 120, props: { ...kept.shape.props, time: 1 } }]
    const body = { base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }
    fs.writeFileSync(edit, JSON.stringify(body))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    // Both screens have it from the board's own address, still, with its play mark.
    for (const page of [ipad, stage]) {
      const still = { src: '/api/video', still_at: '#t=1', playing: false }
      await expect.poll(() => film(page)).toMatchObject([still])
      await expect(page.locator('.board-video__play')).toHaveCount(1)
    }

    // Safari shows a frame only of a video it can ask for in parts. Chromium as Playwright
    // builds it has no H.264, so only WebKit is asked to show one.
    const address = `${origin}/api/video?session=${session}&hash=${kept.hash}`
    const part = await fetch(address, { headers: { range: 'bytes=0-1' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe(`bytes 0-1/${fs.statSync(file).size}`)

    if (browserName === 'webkit') {
      await expect.poll(async () => (await film(ipad))[0]?.framed).toBe(true)
    }

    await ipad.screenshot({ path: test.info().outputPath('pad.png') })

    // An agent sees the video in what it renders as the screens show it: the frame the shape
    // names, under its play mark. tldraw's own drew its first frame, which can be blank paper.
    const video_id = await canvas_editor(ipad).then((editor) =>
      editor.evaluate((editor) => editor.getCurrentPageShapes()[0]!.id),
    )
    expect(play_mark_rendered(bound, video_id, work)).toBe(true)

    // A tap on it opens the viewer and plays it with its sound: a finger beside the Pencil in
    // Chromium. Playwright's WebKit is no touch screen, so there a tap is free for the drawing
    // with the hand, as the Mac's is.
    const editor = await canvas_editor(ipad)
    // Leaving Pages can abort an export while the SDK is still building its SVG.
    // Cancel at the shape boundary and count detached native video loads.
    const cancelled = await editor.evaluate(async (editor) => {
      const video = editor.getCurrentPageShapes().find((shape) => shape.type === 'video')!
      const util = editor.getShapeUtil(video)
      const draw = util.toSvg!
      const gone = new AbortController()
      const proto = HTMLMediaElement.prototype
      const src = Object.getOwnPropertyDescriptor(proto, 'src')!
      let reads = 0
      let drawn = 0
      try {
        Object.defineProperty(proto, 'src', {
          ...src,
          set(this: HTMLMediaElement, url: string) {
            if (!this.isConnected && url.startsWith('/api/video?')) reads++
            src.set!.call(this, url)
          },
        })
        util.toSvg = (shape, context) => {
          drawn++
          gone.abort()
          return draw.call(util, shape, context)
        }
        const options = { background: true, signal: gone.signal }
        try {
          await editor.getSvgElement([video.id], options)
          return { drawn, reads, stopped: false }
        } catch (error) {
          if (error !== gone.signal.reason) throw error
          return { drawn, reads, stopped: true }
        }
      } finally {
        util.toSvg = draw
        Object.defineProperty(proto, 'src', src)
      }
    })
    expect(cancelled).toEqual({ drawn: 1, reads: 0, stopped: true })
    const hand = browserName === 'webkit'
    const at = await editor.evaluate((editor, hand) => {
      if (hand) editor.setCurrentTool('hand')

      const video = editor.getCurrentPageShapes().find((shape) => shape.type === 'video')!
      const centre = editor.pageToViewport(editor.getShapePageBounds(video)!.center)
      const frame = editor.getContainer().getBoundingClientRect()
      return { x: frame.left + centre.x, y: frame.top + centre.y }
    }, hand)
    await ipad.touchscreen.tap(at.x, at.y)
    const viewer = ipad.getByRole('dialog', { name: 'Video' })
    await expect(viewer).toBeVisible()
    const player = viewer.locator('video')
    await expect
      .poll(() => player.evaluate((v: HTMLVideoElement) => v.controls && !v.muted))
      .toBe(true)

    // A busy runner can inspect a correctly started film after the still's one-second
    // mark. Read where playback actually began. Chromium may have no H.264 decoder.
    if (browserName === 'webkit') {
      await expect
        .poll(() => player.evaluate((v: HTMLVideoElement) => !v.paused && v.played.length > 0))
        .toBe(true)
    }
    const start = await player.evaluate((v: HTMLVideoElement) => {
      const played = v.played
      const seconds = played.length > 0 ? played.start(0) : v.currentTime
      return { seconds, fragment: new URL(v.src).hash }
    })
    expect(start.fragment).toBe('')
    expect(start.seconds).toBeLessThan(1)
    expect(await ipad.evaluate(() => document.fullscreenElement)).toBeNull()

    if (browserName === 'webkit') {
      await player_return(ipad, at)
    } else {
      await viewer.getByRole('button', { name: 'Close' }).tap()
      await expect(viewer).toHaveCount(0)
    }

    // The canvas holds a video and its record, and a page may not name another.
    await editor.evaluate((editor) => {
      const id = 'asset:outside' as TLAssetId
      const props = { name: 'x', src: 'https://example.com/x.mp4', w: 10, h: 10 }
      const outside = { ...props, mimeType: 'video/mp4', isAnimated: true }
      editor.createAssets([{ id, typeName: 'asset', type: 'video', props: outside, meta: {} }])
      editor.createShape({ type: 'video', props: { assetId: id, w: 10, h: 10 } })
    })
    await expect
      .poll(() => editor.evaluate((editor) => editor.getCurrentPageShapes().length))
      .toBe(1)
    const held = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).json()
    expect((held as { type: string }[]).map((shape) => shape.type)).toEqual(['video'])
  })
})

// Closing the viewer — by Close after pausing, or naturally at the end — returns the board
// cleanly with every app button reachable and never leaves native fullscreen behind.
async function player_return(ipad: Page, at: { x: number; y: number }) {
  const viewer = ipad.getByRole('dialog', { name: 'Video' })
  const player = viewer.locator('video')
  const back = async () => {
    await expect(viewer).toHaveCount(0)
    expect(await ipad.evaluate(() => document.fullscreenElement)).toBeNull()
    await chat_button(ipad).tap()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
    await sketch_open(ipad)
  }

  await player.evaluate((v: HTMLVideoElement) => v.pause())
  await viewer.getByRole('button', { name: 'Close' }).tap({ position: { x: 6, y: 22 } })
  await back()

  // Playing to the end returns to the drawing even without pressing Close.
  await ipad.touchscreen.tap(at.x, at.y)
  await expect(viewer).toBeVisible()
  await back()
}

test('a video whose media fetch fails falls back to fetching a blob URL on tap', async ({
  browser,
  browserName,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound, file: binding }) => {
    const work = path.dirname(binding)
    const file = film_made(work)
    const kept = bound('picture', '--file', file)
    expect(kept.code).toBe('video_kept')

    // Simulate iPadOS PWA AVPlayer bypassing the service worker: direct media requests fail,
    // while window.fetch() still succeeds over the page's road.
    await ipad.route('**/api/video*', (route) => {
      if (route.request().resourceType() === 'media') {
        return route.fulfill({ status: 404, body: 'not found' })
      }
      return route.continue()
    })

    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(work, 'place_fallback.json')
    const adds = [{ ...kept.shape, x: 80, y: 120, props: { ...kept.shape.props, time: 0.5 } }]
    const body = { base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }
    fs.writeFileSync(edit, JSON.stringify(body))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    const video_el = ipad.locator('.tl-shape[data-shape-type="video"] video')
    await expect(video_el).toHaveAttribute('src', /^\/api\/video\?/)
    // A blob is already local. A second tap can open it as soon as the
    // element says it is there, even when the canvas has no free slots.
    await video_el.evaluate((film) => {
      const observer = new MutationObserver(() => {
        if (film.getAttribute('data-blob-src') !== 'yes') return
        const local = (film as HTMLVideoElement).src.startsWith('blob:')
        film.setAttribute('data-local-on-open', String(local))
        observer.disconnect()
      })
      observer.observe(film, { attributes: true, attributeFilter: ['data-blob-src'] })
    })
    // Playwright's WebKit hands media requests straight to AVFoundation, bypassing page.route,
    // so explicitly clear the element's source to simulate an unloaded iPadOS PWA video.
    if (browserName === 'webkit') {
      await video_el.evaluate((el) => {
        const video = el as HTMLVideoElement
        video.removeAttribute('src')
        video.load()
      })
    }

    const editor = await canvas_editor(ipad)
    const hand = browserName === 'webkit'
    const at = await editor.evaluate((editor, hand) => {
      if (hand) editor.setCurrentTool('hand')
      const video = editor.getCurrentPageShapes().find((shape) => shape.type === 'video')!
      const centre = editor.pageToViewport(editor.getShapePageBounds(video)!.center)
      const frame = editor.getContainer().getBoundingClientRect()
      return { x: frame.left + centre.x, y: frame.top + centre.y }
    }, hand)

    await ipad.touchscreen.tap(at.x, at.y)
    await expect(video_el).toHaveAttribute('data-blob-src', 'yes')
    expect(await video_el.getAttribute('data-local-on-open')).toBe('true')
    const blob_src = await video_el.evaluate((el) => (el as HTMLVideoElement).src)
    expect(blob_src.startsWith('blob:')).toBe(true)

    if (browserName === 'webkit') {
      await expect
        .poll(() => video_el.evaluate((el) => (el as HTMLVideoElement).readyState >= 2))
        .toBe(true)
    }
    const viewer = ipad.getByRole('dialog', { name: 'Video' })
    await viewer.locator('video').evaluate((v: HTMLVideoElement) => v.pause())
    await ipad.touchscreen.tap(155, 140)
    await expect(viewer).toHaveCount(0, { timeout: 2000 })
    await chat_button(ipad).tap()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
  })
})

// Whether a render of the video holds its green play mark, left of the white arrow in it.
function play_mark_rendered(bound: Cli, id: string, root: string): boolean {
  const out = path.join(root, 'render.png')
  const rendered = bound('render', '--shapes', id, '--out', out)
  expect(rendered.code, rendered.message).toBe('render_saved')
  const pixels = png_decode(new Uint8Array(fs.readFileSync(out)))!
  const [shape] = rendered.shapes as { x: number; y: number; w: number; h: number }[]
  const mark = Math.max(24, Math.min(shape!.w, shape!.h) * 0.16)
  const x = Math.round((shape!.x + shape!.w / 2 - mark * 0.5 - rendered.bounds.x) * rendered.scale)
  const y = Math.round((shape!.y + shape!.h / 2 - rendered.bounds.y) * rendered.scale)
  const at = (y * pixels.width + x) * 4
  const [r, g, b] = [pixels.rgba[at]!, pixels.rgba[at + 1]!, pixels.rgba[at + 2]!]
  return Math.abs(r - 0x2f) < 12 && Math.abs(g - 0x5d) < 12 && Math.abs(b - 0x46) < 12
}

test('hold a board file to save the complete original on the paired screen', async ({
  browser,
  browserName,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound, file: binding, origin, session }) => {
    const work = path.dirname(binding)
    const { screen_quarters } = await import('./picture_file')
    const pdf = path.join(work, 'SurveyResultsNorthernNetherlandsForTheDecemberReview2026.pdf')
    const png = path.join(work, 'Diagram.png')
    fs.writeFileSync(png, screen_quarters(240, 160))
    const bytes = Buffer.alloc((browserName === 'chromium' ? 32 : 10) * 1024 * 1024, 32)
    bytes.write('%PDF-1.6\n')
    bytes.write('%%EOF', bytes.length - 5)
    fs.writeFileSync(pdf, bytes)
    const files = [pdf, png, film_made(work)]
    const kept = files.map((name) => bound('picture', '--file', name))
    expect(kept[0]).toMatchObject({ code: 'pdf_kept' })
    const url = origin + '/api/pdf?session=' + session + '&hash=' + kept[0]!.hash
    expect((await fetch(url)).status).toBe(404)
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(work, 'place.json')
    const adds = kept.map(({ shape }, i) => ({ ...shape, x: 40, y: 120 + 200 * i }))
    fs.writeFileSync(edit, JSON.stringify({ base_sequence: scene.base_sequence, adds }))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')
    const editor = await canvas_editor(ipad)
    if (browserName === 'webkit') await editor.evaluate((e) => e.setCurrentTool('select'))
    const dialog = ipad.getByRole('dialog', { name: 'Download file' })
    for (const [i, file] of files.entries()) {
      const shown = ipad.locator('.tl-shape[data-shape-type="' + adds[i].type + '"]').first()
      await expect(shown).toBeVisible()
      const box = (await shown.boundingBox())!
      if (browserName === 'chromium') await finger_hold(ipad, shown, 650)
      else {
        await ipad.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await ipad.mouse.down()
        await expect(dialog).toBeVisible({ timeout: 3000 })
        await ipad.mouse.up()
      }
      await expect(dialog).toBeVisible({ timeout: 3000 })
      if (i === 0) {
        for (const [width, height] of [[1180, 820], [390, 844], [820, 1180]] as const) {
          await ipad.setViewportSize({ width, height })
          await ipad.screenshot({ path: test.info().outputPath('size-' + width + '.png') })
        }
      }
      expect((await film(ipad))[0]?.playing).toBe(false)
      await ipad.screenshot({ path: test.info().outputPath('save-' + i + '.png') })
      const saved = ipad.waitForEvent('download', { timeout: 8000 })
      await dialog.getByRole('button', { name: 'Download' }).click()
      await expect.poll(async () => !(await dialog.isVisible()) ||
        await dialog.getByRole('button', { name: 'Save' }).isVisible()).toBe(true)
      if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Save' }).click()
      const result = await saved
      expect(result.suggestedFilename()).toBe(path.basename(file))
      expect(fs.readFileSync(await result.path()).equals(fs.readFileSync(file))).toBe(true)
      await expect(dialog).toHaveCount(0)
    }
  })
})

// A tap at the centre hits the SVG cross. The rest of the button and the ground beside the
// movie are HTML: the canvas used to cancel touchend there, preventing the click that closes it.
test('a canvas video can be exited cleanly on a phone and leaves app buttons working', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ draw_url, bound, file: binding }) => {
    const work = path.dirname(binding)
    const file = film_made(work)
    const kept = bound('picture', '--file', file)
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(work, 'place_exit.json')
    const adds = [{ ...kept.shape, x: 80, y: 120, props: { ...kept.shape.props, time: 0.5 } }]
    fs.writeFileSync(edit, JSON.stringify({ base_sequence: scene.base_sequence, adds }))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    const { context, page: phone } = await phone_open(browser, draw_url)
    try {
      const video = phone.locator('video[data-board-video]')
      await expect(video).toHaveCount(1)
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 1)).toBe(true)
      const box = (await phone.locator('.tl-shape[data-shape-type="video"]').boundingBox())!

      await phone.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
      const viewer = phone.getByRole('dialog', { name: 'Video' })
      await expect(viewer).toBeVisible()
      const player = viewer.locator('video')
      await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.controls)).toBe(true)
      await player.evaluate((v: HTMLVideoElement) => v.pause())

      const close = viewer.getByRole('button', { name: 'Close' })
      await expect(close).toBeVisible({ timeout: 2000 })
      await close.tap({ position: { x: 6, y: 22 } })
      await expect(viewer).toHaveCount(0, { timeout: 2000 })

      // The player lies over the video shape. Touching it must not select that shape.
      const editor = await canvas_editor(phone)
      await phone.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
      await expect(viewer).toBeVisible()
      await player.evaluate((v: HTMLVideoElement) => v.pause())
      await player.tap({ position: { x: 120, y: 64 } })
      await phone.touchscreen.tap(155, 140)
      await expect(viewer).toHaveCount(0, { timeout: 2000 })
      expect(await editor.evaluate((e) => e.getSelectedShapeIds())).toEqual([])
      await expect(phone.evaluate(() => document.fullscreenElement)).resolves.toBeNull()

      await phone_after_play(phone)
    } finally {
      await context.close()
    }
  })
})

// Reproduces Bug 1b: if video.play() rejects on open, the board must never leave the user stuck
// in fullscreen with hidden controls — the in-app viewer stays out of native fullscreen with
// controls and Close working, and closing restores every app button.
test('a failed video play exits fullscreen instead of hiding controls while stuck fullscreen', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ draw_url, bound, file: binding }) => {
    const work = path.dirname(binding)
    const file = film_made(work)
    const kept = bound('picture', '--file', file)
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(work, 'place_fail.json')
    const adds = [{ ...kept.shape, x: 80, y: 120, props: { ...kept.shape.props, time: 0.5 } }]
    fs.writeFileSync(edit, JSON.stringify({ base_sequence: scene.base_sequence, adds }))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    const { context, page: phone } = await phone_open(browser, draw_url)
    try {
      const video = phone.locator('video[data-board-video]')
      await expect(video).toHaveCount(1)
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 1)).toBe(true)
      await phone.evaluate(() => {
        HTMLMediaElement.prototype.play = () =>
          Promise.reject(new DOMException('blocked', 'NotAllowedError'))
      })
      const box = (await phone.locator('.tl-shape[data-shape-type="video"]').boundingBox())!
      await phone.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)

      // Must stay out of native fullscreen and keep Close + native controls usable.
      const viewer = phone.getByRole('dialog', { name: 'Video' })
      await expect(viewer).toBeVisible()
      expect(await phone.evaluate(() => document.fullscreenElement)).toBeNull()
      await expect(viewer.locator('video')).toHaveJSProperty('controls', true)
      await viewer.getByRole('button', { name: 'Close' }).tap()
      await expect(viewer).toHaveCount(0)
      await chat_button(phone).tap({ timeout: 3000 })
      await expect(chat_button(phone)).toHaveAttribute('aria-expanded', 'true')
    } finally {
      await context.close()
    }
  })
})

// Reproduces Bug 1c: when a touch on the canvas loses its lift during a window blur / hide
// transition (as when iOS native fullscreen or an app switch interrupts a press), FingerBoard
// keeps the stale pointer ID in `kept` forever and swallows every later touch on the canvas.
test('canvas touch recovers after a press is interrupted by blur or visibility change', async ({
  browser,
  shared_board,
}) => {
  await shared_board.host(async ({ draw_url }) => {
    const { context, page: phone } = await phone_open(browser, draw_url)
    try {
      const editor = await canvas_editor(phone)
      // Simulate a primary touch down on the canvas whose pointerup is lost to a native overlay.
      await phone.evaluate(() => {
        const canvas = document.querySelector('.tl-canvas')!
        canvas.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            pointerId: 41,
            pointerType: 'touch',
            isPrimary: true,
            button: 0,
            clientX: 180,
            clientY: 320,
          }),
        )
        // The pinch recognizer uses touch events on phones and gesture events on desktop Safari.
        const first = { clientX: 180, clientY: 320 }
        const touches = [first, { clientX: 260, clientY: 320 }]
        canvas.dispatchEvent(Object.assign(new Event('touchstart'), { touches }))
        canvas.dispatchEvent(Object.assign(new Event('gesturestart'), first, { scale: 1 }))
      })
      const pinching = () => editor.evaluate((e) => e.inputs.getIsPinching())
      await expect.poll(pinching).toBe(true)
      await phone.evaluate(() => {
        window.dispatchEvent(new Event('blur'))
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await expect.poll(pinching).toBe(false)

      const before = await editor.evaluate((e) => ({ x: e.getCamera().x, y: e.getCamera().y }))
      // A subsequent normal finger pan on the canvas must move the camera, not be swallowed.
      await phone.evaluate(() => {
        const canvas = document.querySelector('.tl-canvas')!
        const init = (type: string, x: number, y: number) =>
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 42,
            pointerType: 'touch',
            isPrimary: true,
            button: 0,
            clientX: x,
            clientY: y,
          })
        canvas.dispatchEvent(init('pointerdown', 180, 320))
        canvas.dispatchEvent(init('pointermove', 260, 320))
        canvas.dispatchEvent(init('pointerup', 260, 320))
      })
      const after = await editor.evaluate((e) => ({ x: e.getCamera().x, y: e.getCamera().y }))
      expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(20)
    } finally {
      await context.close()
    }
  })
})

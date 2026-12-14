// A video on the board itself: an agent gives the board a recording and places it, both screens
// show the frame it names, and a touch on it on the iPad plays it from its start with its sound. The board serves
// it in parts, as Safari asks for a video it plays, and only while the canvas shows it.

import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { png_decode } from '../src/server/png_scale'
import { finger_hold } from './finger'
import { canvas_editor } from './canvas_editor'
import { board_linked, chat_button, sketch_open, type Cli } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg'

// Two seconds of test pattern with a tone, as H.264 and AAC in an MP4: what a phone films.
function film_made(root: string): string {
  const out = path.join(root, 'promo.mp4')
  const picture = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15']
  const sound = ['-f', 'lavfi', '-i', 'sine=frequency=440']
  const codecs = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '2']
  execFileSync(ffmpeg, ['-v', 'error', ...picture, ...sound, ...codecs, out], { stdio: 'pipe' })
  return out
}

// What the screen's video of the board's own address has come to: its address, whether its
// first frame is in, and whether it plays with its sound and controls.
const film = (page: Page) =>
  page.locator('.tl-shape[data-shape-type="video"] video').evaluateAll((videos) =>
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
}) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, session, origin }) => {
    const file = film_made(root)
    const kept = bound('picture', '--file', file)
    expect(kept).toMatchObject({ code: 'video_kept', width: 320, height: 240, type: 'video/mp4' })
    expect(kept.shape).toMatchObject({ type: 'video', props: { autoplay: false } })
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(root, 'place.json')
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
    expect(play_mark_rendered(bound, video_id, root)).toBe(true)

    // A tap on it plays it with its sound: a finger beside the Pencil in Chromium. Playwright's
    // WebKit is no touch screen, so there a tap is free for the drawing with the hand, as the
    // Mac's is.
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
    await expect.poll(async () => (await film(ipad))[0]?.heard).toBe(true)
    expect((await film(ipad))[0]?.at).toBeLessThan(1)

    if (browserName === 'webkit') {
      await expect.poll(async () => (await film(ipad))[0]?.playing).toBe(true)
      await player_return(ipad, at)
    }

    // The canvas holds a video and its record, and a page may not name another.
    await editor.evaluate((editor) => {
      const id = 'asset:outside' as Parameters<typeof editor.getAsset>[0]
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

// WebKit can enter through webkitEnterFullscreen but report leaving only by fullscreenchange.
// The canvas used to take even the player's own taps and leave the board behind a stuck video.
async function player_return(ipad: Page, at: { x: number; y: number }) {
  const video = ipad.locator('video[data-board-video]')
  const full = () => video.evaluate((v) => document.fullscreenElement === v)
  const back = async () => {
    await expect.poll(full).toBe(false)
    await expect(video).toHaveJSProperty('paused', true)
    await expect(video).toHaveJSProperty('controls', false)
    await chat_button(ipad).tap()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
    await sketch_open(ipad)
  }

  await expect.poll(full).toBe(true)
  // A real tap must reach the native controls without the canvas swallowing the click.
  // Their positions vary by OS, so check the click and drive Pause and Exit by their API.
  await video.evaluate((v) => {
    v.addEventListener('click', () => v.setAttribute('data-tapped', 'yes'), { once: true })
  })
  await ipad.touchscreen.tap(at.x, at.y)
  await expect(video).toHaveAttribute('data-tapped', 'yes')
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  await ipad.evaluate(() => document.exitFullscreen())
  await back()

  // Playing to the end returns to the drawing even without an explicit Exit.
  await ipad.touchscreen.tap(at.x, at.y)
  await expect.poll(full).toBe(true)
  await expect(video).toHaveJSProperty('ended', true)
  await back()
}

test('a video whose media fetch fails falls back to fetching a blob URL on tap', async ({
  browser,
  browserName,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    const file = film_made(root)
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
    const edit = path.join(root, 'place_fallback.json')
    const adds = [{ ...kept.shape, x: 80, y: 120, props: { ...kept.shape.props, time: 0.5 } }]
    const body = { base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }
    fs.writeFileSync(edit, JSON.stringify(body))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    const video_el = ipad.locator('.tl-shape[data-shape-type="video"] video')
    await expect(video_el).toHaveCount(1)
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
    const blob_src = await video_el.evaluate((el) => (el as HTMLVideoElement).src)
    expect(blob_src.startsWith('blob:')).toBe(true)

    if (browserName === 'webkit') {
      await expect
        .poll(() => video_el.evaluate((el) => (el as HTMLVideoElement).readyState >= 2))
        .toBe(true)
    }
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

test('hold a board file to save the complete original on the paired screen', async ({ browser, browserName }) => {
  await board_linked(browser, async ({ ipad, bound, root, origin, session }) => {
    const { screen_quarters } = await import('./picture_file')
    const pdf = path.join(root, 'SurveyResultsNorthernNetherlandsForTheDecemberReview2026.pdf')
    const png = path.join(root, 'Diagram.png')
    fs.writeFileSync(png, screen_quarters(240, 160))
    const bytes = Buffer.alloc((browserName === 'chromium' ? 32 : 10) * 1024 * 1024, 32)
    bytes.write('%PDF-1.6\n')
    bytes.write('%%EOF', bytes.length - 5)
    fs.writeFileSync(pdf, bytes)
    const files = [pdf, png, film_made(root)]
    const kept = files.map((name) => bound('picture', '--file', name))
    expect(kept[0]).toMatchObject({ code: 'pdf_kept' })
    const url = origin + '/api/pdf?session=' + session + '&hash=' + kept[0]!.hash
    expect((await fetch(url)).status).toBe(404)
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(root, 'place.json')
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

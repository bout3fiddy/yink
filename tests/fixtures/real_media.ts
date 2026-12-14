// Add generated media to Moss's disposable archive before any browser opens it. The
// latency host opens only 'history' while seeding. Never read a board from the checkout.
import { toRichText } from '@tldraw/tlschema'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BoardPictures, sha256 } from '../../src/server/board_pictures'
import { envelope_decode, envelope_encode, session_storage } from '../../src/server/storage'
import { picture_asset } from '../../src/shared/board_picture'
import { canvas_video_asset } from '../../src/shared/canvas_video'

function media(root: string) {
  const film = join(root, 'field.mp4')
  const stills = join(root, 'field-%d.png')
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=8:duration=1',
    '-frames:v', '2', '-threads', '1', stills,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', film,
  ])
  return {
    photos: [1, 2].map((n) => readFileSync(join(root, `field-${n}.png`))),
    film: readFileSync(film),
  }
}

// The latency fixture repeats one sentence. Vary observations reproducibly so
// compressing a board still has a cost proportional to the number of hidden pages.
function note(day: number) {
  const plants = ['foxgloves', 'daisies', 'thistles', 'primroses', 'bluebells', 'mallows', 'irises']
  let seed = day + 1
  const next = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 8) % max
  }
  const lines = Array.from({ length: 18 }, (_, i) => {
    const plant = plants[next(plants.length)]
    return `At plot ${i + 1} we counted ${next(120)} ${plant} in bloom. ` +
      `The nearest stream was ${next(300)} m away at ${next(28)} degrees.`
  })
  return toRichText('Field day ' + (day + 1) + '. ' + lines.join(' '))
}

export async function archive_illustrate(root: string, session: string) {
  const disk = session_storage(join(root, 'boards')).disk_board(session)
  const saved = envelope_decode(disk.read('board.snapshot')!, 'board')
  if (!saved.ok) throw new Error(saved.reason)
  const board = JSON.parse(new TextDecoder().decode(saved.envelope.payload))
  const { photos, film } = media(root)
  const pictures = BoardPictures.open(disk)
  const assets = photos.map((photo) => {
    const held = pictures.put(photo)
    if (typeof held === 'string') throw new Error(held)
    return picture_asset(session, held)
  })
  const hash = sha256(film)
  const upload = await disk.video_upload(Date.now())
  await upload.write(film)
  await upload.keep(hash, Date.now())
  const clip = canvas_video_asset(session, {
    type: 'video/mp4', bytes: film.length, width: 320, height: 240, sha256: hash,
  })

  // Leave the opening label where the latency probe expects it and insert a row of
  // pictures below it. The other nine pages keep their 1,080 long notes.
  const parentId = 'page:9'
  let day = 0
  for (const { state } of board.documents) {
    if (state.type !== 'text') continue
    if (state.parentId === parentId) {
      if (state.y > 0) state.y += 120
    } else {
      state.props.richText = note(day++)
      state.props.w = 1400
      state.x *= 6
      state.y *= 10
    }
  }
  if (day !== 1080) throw new Error('Expected nine pages of 120 notes')
  for (const [i, asset] of [...assets, clip].entries()) {
    const playback = asset.type === 'video'
      ? { playing: false, time: 0, autoplay: false }
      : { playing: true, crop: null, flipX: false, flipY: false }
    const shape = {
      typeName: 'shape', type: asset.type, id: 'shape:field-' + i, index: 'b3' + i, parentId,
      x: 8 + i * 126, y: 82, rotation: 0, isLocked: false, opacity: 1, meta: {},
      props: { assetId: asset.id, w: 112, h: 84, url: '', altText: '', ...playback },
    }
    for (const state of [asset, shape]) board.documents.push({ state, lastChangedClock: 1 })
  }
  const payload = Buffer.from(JSON.stringify(board))
  disk.write_atomic('board.snapshot', envelope_encode({ ...saved.envelope, payload }))
}

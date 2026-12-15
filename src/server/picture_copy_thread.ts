// The thread a board makes its pictures' copies on (`picture_copies.ts`): one job at a time,
// each answered by its number. Bundled beside the command line in an installation.

import { parentPort } from 'node:worker_threads'
import { assert } from '../shared/assert'
import type { PictureJob } from './picture_copies'
import { picture_native } from './picture_native'
import { png_scale } from './png_scale'

const parent = parentPort
assert(parent !== null, 'the picture worker belongs to a board')

parent.on('message', (data: PictureJob) => {
  assert(Number.isInteger(data.id) && data.id >= 1, 'a job has a number')
  assert(data.png instanceof Uint8Array, 'a job carries the picture')
  const scale = data.binary ? picture_native(data.binary) : undefined
  parent.postMessage({ id: data.id, copy: png_scale(data.png, data.width, scale) })
})

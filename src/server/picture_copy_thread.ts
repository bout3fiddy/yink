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

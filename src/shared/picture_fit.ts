import { assert } from './assert'
import { crop_dimensions_valid, crop_edge_max, crop_pixels_max } from './chat_crop'

const aspect_max = 64

export type PictureSize = { readonly width: number; readonly height: number }

export function picture_size(width: number, height: number, shrink = 1): PictureSize | null {
  assert(shrink > 0 && shrink <= 1, 'a picture is only ever made smaller')

  if (![width, height].every((edge) => Number.isSafeInteger(edge) && edge > 0)) return null

  if (Math.max(width, height) / Math.min(width, height) > aspect_max) return null

  const by_edge = crop_edge_max / Math.max(width, height)
  const by_area = Math.sqrt(crop_pixels_max / (width * height))
  const scale = Math.min(1, by_edge, by_area) * shrink
  const size = {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  }
  assert(crop_dimensions_valid(size.width, size.height), 'a fitted picture is within the limits')
  assert(size.width <= width && size.height <= height, 'a picture is never enlarged')
  return size
}

export function picture_shrink(shrink: number, bytes: number, bytes_max: number): number {
  assert(bytes > bytes_max && bytes_max > 0, 'only a picture that did not fit is shrunk')

  const next = shrink * Math.min(0.9, Math.sqrt(bytes_max / bytes) * 0.95)
  assert(next > 0 && next < shrink, 'each attempt is smaller than the last')
  return next
}

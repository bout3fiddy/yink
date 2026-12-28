// GIFs looked for on Giphy: what the page asks this computer for, and what it is told.

export const gifs_path = '/api/gifs'
export const gifs_found_max = 30

// Giphy takes no more.
export const gif_query_chars_max = 50
export const gif_id_pattern = /^[A-Za-z0-9]{1,40}$/

export type GifFound = {
  readonly id: string
  readonly width: number
  readonly height: number
  readonly title: string
}

// How a GIF from Giphy was found, for the agent it is sent to: the words looked for, and what
// Giphy calls it. They come with the message, and wait here under the picture sent in the GIF's
// place. Nothing is written down: words lost to a restart leave the picture, which says itself
// what it is.

import { assert } from '../shared/assert'
import { pictures_count_max } from '../shared/chat_crop'
import type { GifFrom } from '../shared/gif_giphy'
import { gif_words_clean, gifs_told_valid, type GifTold } from '../shared/gifs'
import { event_pictures, type BoardEvent } from '../shared/whiteboard'

const kept_max = 64

export class GifWords {
  // By the sha256 of the picture, the newest last.
  private readonly kept = new Map<string, GifFrom>()

  keep(sha256: string, from: GifFrom): void {
    assert(/^[0-9a-f]{64}$/.test(sha256), 'a picture taken has its sha256')
    this.kept.delete(sha256)
    this.kept.set(sha256, {
      searched: gif_words_clean(from.searched, 'searched'),
      title: gif_words_clean(from.title, 'title'),
    })
    for (const old of [...this.kept.keys()].slice(0, -kept_max)) this.kept.delete(old)
    assert(this.kept.size <= kept_max, 'only the newest are kept')
  }

  // What is known of the GIFs a request carries, or undefined when nothing is.
  told(event: Pick<BoardEvent, 'crop' | 'crops'>): readonly GifTold[] | undefined {
    const told = event_pictures(event).flatMap(({ sha256 }, index) => {
      const { searched, title } = this.kept.get(sha256) ?? {}
      if (!searched && !title) return []

      return [{ picture: index + 1, ...(searched && { searched }), ...(title && { title }) }]
    })
    assert(told.length <= pictures_count_max, 'a picture is told of once')
    assert(told.length === 0 || gifs_told_valid(told), 'a host is told only what it can read')
    return told.length === 0 ? undefined : told
  }
}

export const gif_words = new GifWords()

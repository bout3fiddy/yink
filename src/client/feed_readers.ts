// A feed of the computer's that pages read while they show it: the to-dos, the workflows. It is
// read while at least one page shows it and the page is in sight, woken when the page comes back
// into sight, and let go when the last page that showed it goes. Each feed says how it reads
// (`wake`), how it stops (`rest`), and what it does when the page goes out of sight (`hidden`,
// nothing unless it says); this counts its readers, once for all.

import { use_visit } from './visit'

export type FeedReaders = {
  readonly count: () => number
  readonly join: () => () => void
}

type FeedWays = { wake: () => void; rest: () => void; hidden?: () => void }

export function feed_readers({ wake, rest, hidden }: FeedWays): FeedReaders {
  let readers = 0
  const on_visible = () => {
    if (readers === 0) return

    if (document.visibilityState === 'visible') wake()
    else hidden?.()
  }
  return {
    count: () => readers,
    join: () => {
      readers += 1

      if (readers === 1) {
        document.addEventListener('visibilitychange', on_visible)
        if (document.visibilityState === 'visible') wake()
      }

      return () => {
        readers -= 1

        if (readers > 0) return

        document.removeEventListener('visibilitychange', on_visible)
        rest()
      }
    },
  }
}

// A page reads the feed while it is on screen and the feed's flag is on.
export function use_feed(feed: FeedReaders, enabled: boolean): void {
  use_visit(() => (enabled ? feed.join() : undefined), [enabled])
}

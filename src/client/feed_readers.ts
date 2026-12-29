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

export function use_feed(feed: FeedReaders, enabled: boolean): void {
  use_visit(() => (enabled ? feed.join() : undefined), [enabled])
}

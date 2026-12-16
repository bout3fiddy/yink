// Whether the screen matches a media query, kept up to date as the window turns or is resized.

import { useEffect, useState } from 'react'

// From this width a page's sheet stands at the right, the whole height, and the page beside it
// makes room for it (home_work.css).
export const ask_side_query = '(min-width: 760px)'

export function use_media(query: string): boolean {
  const [matches, matches_set] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const change = () => matches_set(media.matches)
    media.addEventListener('change', change)
    change()
    return () => media.removeEventListener('change', change)
  }, [query])
  return matches
}

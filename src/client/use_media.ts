import { useEffect, useState } from 'react'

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

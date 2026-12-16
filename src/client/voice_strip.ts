// How a recording that waits was drawn while it was made, kept with its chat's draft so it
// looks the same when it is shown again.

import { voice_seconds_max } from '../shared/chat_voice'

// The strip as it was drawn while recording, kept so it looks the same when it is shown again.
// It is for the screen only and is never sent. `seconds` says which recording it is of, and
// its levels are in hundredths, the steps a bar is drawn in.
export const strip_level_max = 100

export type VoiceStrip = { seconds: number; levels: number[]; pauses: number[] }

const strip_levels_max = (voice_seconds_max + 8) * 20

export function voice_strip_valid(value: unknown): value is VoiceStrip {
  const v = value as VoiceStrip | null
  const numbers = (list: unknown, most: number) =>
    Array.isArray(list) &&
    list.length <= strip_levels_max &&
    list.every((one) => Number.isSafeInteger(one) && one >= 0 && one <= most)
  return (
    !!v &&
    typeof v.seconds === 'number' &&
    numbers(v.levels, strip_level_max) &&
    numbers(v.pauses, strip_levels_max)
  )
}

import { voice_seconds_max } from '../shared/chat_voice'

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

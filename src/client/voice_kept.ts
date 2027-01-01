import { assert, AssertionError } from '../shared/assert'
import {
  voice_bits_per_second,
  voice_bytes_max,
  voice_draft_valid,
  voice_peak_max,
  voice_peaks,
  voice_seconds_max,
  type VoiceDraft,
} from '../shared/chat_voice'
import { draft_chat_load, draft_load } from './chat_delivery'
import {
  draft_voiced,
  slot_get,
  slot_keep,
  slot_release,
  slot_set,
  slot_store,
  stores,
} from './composer_slots'
import { base64_bytes, bytes_base64 } from './picture_attach'
import { strip_level_max, type VoiceStrip } from './voice_strip'
import type { VoiceSpent } from './voice_record'
import { webm_join } from './webm_join'

export function voice_strip(voice: VoiceDraft, strip: VoiceStrip | undefined): VoiceStrip {
  if (strip?.seconds === voice.seconds) return strip

  const peaks = voice.peaks ?? []
  const levels = voice_levels(peaks.map((peak) => peak / voice_peak_max))
  return { seconds: voice.seconds, levels, pauses: [] }
}

const spare_bytes = 4 * (voice_bits_per_second / 8)

export function voice_continuable(voice: VoiceDraft) {
  const bytes = Math.floor((voice.audio.length * 3) / 4)
  return (
    voice.type === 'audio/webm' &&
    voice.seconds < voice_seconds_max - 1 &&
    bytes < voice_bytes_max - spare_bytes
  )
}

export function voice_spent(voice: VoiceDraft | undefined): VoiceSpent {
  if (voice === undefined) return { seconds: 0, bytes: 0 }

  const { seconds, audio } = voice
  return { seconds, bytes: Math.floor((audio.length * 3) / 4), audio }
}

export function voice_joined(
  prior: VoiceDraft,
  piece: VoiceDraft,
  levels: readonly number[],
  after?: string,
): VoiceDraft | null {
  assert(prior.session === piece.session, 'a recording stays on its board')
  if (prior.type !== 'audio/webm' || piece.type !== 'audio/webm') return null

  const whole = webm_join([base64_bytes(prior.audio), base64_bytes(piece.audio)])

  if (whole === null || whole.length > voice_bytes_max) return null

  const sum = Math.min(prior.seconds + piece.seconds, voice_seconds_max)
  const seconds = Math.round(sum * 10) / 10
  const drawn = levels.length > 0 && {
    peaks: voice_peaks(levels.map((level) => level / strip_level_max)),
  }
  const { session, type } = prior
  const held = prior.raw === true || piece.raw === true
  const heard =
    !held && piece.early !== undefined && after === prior.audio && { early: piece.early }
  const raw = held && { raw: true as const }
  const draft = { session, type, seconds, audio: bytes_base64(whole), ...drawn, ...heard, ...raw }
  return voice_draft_valid(draft, session) ? draft : null
}

export const voice_levels = (levels: readonly number[]) =>
  levels.map((level) => Math.floor(Math.min(1, Math.max(0, level)) * strip_level_max))

export function voice_keep(
  session: string,
  chat: string | undefined,
  piece: VoiceDraft,
  heard: { levels: readonly number[]; pauses: readonly number[]; after?: string | undefined },
): boolean {
  const slot = slot_get(session, chat)

  if (!slot.view.readable) return false

  const { voice: prior, strip } = slot.view.draft
  const before = prior && voice_strip(prior, strip)
  const at = before?.levels.length ?? 0
  const levels = [...(before?.levels ?? []), ...voice_levels(heard.levels)]
  const gaps = before ? [...before.pauses, at] : []
  const pauses = [...gaps, ...heard.pauses.map((pause) => pause + at)]
  const { early: _, ...unheard } = piece
  const alone = heard.after === undefined ? piece : unheard
  const voice = prior ? voice_joined(prior, piece, levels, heard.after) : alone

  if (voice !== null) {
    const strip = { seconds: voice.seconds, levels, pauses }
    const next = { ...draft_voiced(slot.view.draft, voice), strip }
    if (!slot.view.busy) slot_keep(slot, next)
    else {
      try {
        const base =
          chat === undefined ? draft_load(session, stores) : draft_chat_load(session, stores, chat)
        slot_store(slot, { ...draft_voiced(base, voice), strip })
        slot_set(slot, { draft: next, stored: true })
      } catch (error) {
        if (error instanceof AssertionError) throw error
        slot_set(slot, { draft: next, stored: false })
      }
    }
  }

  slot_release(slot)
  return voice !== null
}

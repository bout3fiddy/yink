// A recording that has not been sent is its chat's, as the words in its field are: a pause
// ends what the recorder was making and puts it with the chat's draft, on this device, and
// going on records another piece, joined to it (`webm_join.ts`). So it is there after the chat
// or a sheet is closed, the chat turned to another, or the app put away, and goes on from
// where it was.

import { assert } from '../shared/assert'
import {
  voice_bits_per_second,
  voice_bytes_max,
  voice_draft_valid,
  voice_peak_max,
  voice_peaks,
  voice_seconds_max,
  type VoiceDraft,
} from '../shared/chat_voice'
import { draft_voiced, slot_get, slot_keep, slot_release } from './composer_slots'
import { base64_bytes, bytes_base64 } from './picture_attach'
import { strip_level_max, type VoiceStrip } from './voice_strip'
import type { VoiceSpent } from './voice_record'
import { webm_join } from './webm_join'

// The strip of a kept recording. One that came without it, handed back from a message that was
// not sent, is drawn from the few steps the message carries.
export function voice_strip(voice: VoiceDraft, strip: VoiceStrip | undefined): VoiceStrip {
  if (strip?.seconds === voice.seconds) return strip

  const peaks = voice.peaks ?? []
  const levels = voice_levels(peaks.map((peak) => peak / voice_peak_max))
  return { seconds: voice.seconds, levels, pauses: [] }
}

// Room for a second or two more, or going on would only end at once.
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

// Two pieces as one recording, or null when they cannot be joined. The board has heard the whole
// as it was made where the second piece was recorded as going on from the first, `after`; else
// none is named.
export function voice_joined(
  prior: VoiceDraft,
  piece: VoiceDraft,
  levels: readonly number[],
  after?: string,
): VoiceDraft | null {
  assert(prior.session === piece.session, 'a recording stays on its board')
  // Only WebM is joined: the pieces of another kind would be written as what they are not.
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

// Rounded down, so a bar drawn quiet is not loud when it is shown again.
export const voice_levels = (levels: readonly number[]) =>
  levels.map((level) => Math.floor(Math.min(1, Math.max(0, level)) * strip_level_max))

// A piece just recorded, put with the draft of the chat it was recorded for, after what that
// chat holds. False when it could not be added; what was held stays.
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
  // A piece that went on from what is no longer here was heard as more than it is.
  const { early: _, ...unheard } = piece
  const alone = heard.after === undefined ? piece : unheard
  const voice = prior ? voice_joined(prior, piece, levels, heard.after) : alone

  if (voice !== null) {
    const next = draft_voiced(slot.view.draft, voice)
    slot_keep(slot, { ...next, strip: { seconds: voice.seconds, levels, pauses } })
  }

  slot_release(slot)
  return voice !== null
}

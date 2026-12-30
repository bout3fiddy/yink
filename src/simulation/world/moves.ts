export const of_the_program = [
  /^\/api\/update (from|latest|state|words)$/,
  /^\/api\/gifs( found\b|$)/,
  /^\/api\/workflows (version|cursor|runs\b.*|workflows \S+ schedule due_ms)$/,
  /^\/api\/workflows workflows \S+ thinking$/,
  /^\/api\/status document_hash$/,
  /^\/api\/page-shots pages\b/,
  /^\/api\/devices devices \S+ seen_ms$/,
  /^\/api\/status pid$/, /^\/api\/whiteboard\/take\/now rev$/,
  /^\/api\/whiteboard\/take\/now take\b/,
  /^\/api\/sessions (version|open_count)$/, /^\/api\/status (pen|stage)_connected$/,
  /^\/api\/whiteboard\/agent\/models\b/,
  /^\/api\/sessions (listening|sleeping|working|presence)\b/,
  /^\/api\/whiteboard\/chat (listening|sleeping|started|starting|helpers)\b/,
  /^\/api\/latest (version|agents)\b/,
  /^\/api\/whiteboard\/chat thinking\b/,
  /^\/api\/whiteboard\/chat gauges \S+ (plan|memory|model)\b/,
]
export const written_by_agents = [/^\/api\/board\/prompt text$/]
export const gone_with_program = [...of_the_program, /^\/api\/multiplayer\/chat /]

export const place_key = (place: string) =>
  place.replace(/\?session=\S*/, '').replace(/ (\w+):\S+/g, ' $1')
    .replace(/ \d+(?= |$)/g, ' #').replace(/[0-9a-f-]{12,}/g, '…')

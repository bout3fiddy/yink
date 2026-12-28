// What Yink tells that may change without anybody's doing, and the name a place in it goes by.

// Said of the running program itself, or moving on with the time.
export const of_the_program = [
  // The newest release is asked for anew, and how an update ended is said for a while only.
  /^\/api\/update (from|latest|state|words)$/,
  // What Giphy finds is Giphy's to say, and is asked for anew when it was not asked lately.
  /^\/api\/gifs found\b/,
  // A workflow that is due runs by itself meanwhile. steps/requests looks at what is kept of it.
  /^\/api\/workflows (version|cursor|runs\b.*|workflows \S+ schedule due_ms)$/,
  // One without an agent is given the default as the workflows open (`thinking_fill` in
  // `workflow_host.ts`).
  /^\/api\/workflows workflows \S+ thinking$/,
  // A picture no shape uses any more is dropped as a board opens, and it is counted in this.
  /^\/api\/status document_hash$/,
  // Pictures of pages are drawn again when they are not there, as src/server/page_shots.ts says.
  /^\/api\/page-shots pages\b/,
  // A device that is there now is seen all the time.
  /^\/api\/devices devices \S+ seen_ms$/,
  /^\/api\/status pid$/, /^\/api\/whiteboard\/take\/now rev$/,
  // What is being talked: none is after a restart, until the page sends again (board_takes.ts).
  /^\/api\/whiteboard\/take\/now take\b/,
  /^\/api\/sessions (version|open_count)$/, /^\/api\/status (pen|stage)_connected$/,
  // Asked of the agents' own programs, anew each time the board starts.
  /^\/api\/whiteboard\/agent\/models\b/,
  // Which agents are there now: they come back by themselves, and steps/agents asks them for work.
  /^\/api\/sessions (listening|sleeping|working|presence)\b/,
  /^\/api\/whiteboard\/chat (listening|sleeping|started|starting|helpers)\b/,
  /^\/api\/latest (version|agents)\b/,
  // Its levels are asked of the agents' programs, and a level chosen but not yet taken up is not
  // kept, as src/server/agents_kept.ts says.
  /^\/api\/whiteboard\/chat thinking\b/,
  // What an agent's program last said of itself: it says it anew when it is back.
  /^\/api\/whiteboard\/chat gauges \S+ (plan|memory|model)\b/,
]
// Agents write in a board's notes when they like, and make them shorter once nobody asks anything.
// steps/requests/settings.ts looks at what these hold.
export const written_by_agents = [/^\/api\/board\/prompt text$/]
// Kept in memory only, so gone when the program ends: guests, their links, and what people said.
export const gone_with_program = [...of_the_program, /^\/api\/multiplayer\/chat /]

// A place in a view, without which board or thing it is about.
export const place_key = (place: string) =>
  place.replace(/\?session=\S*/, '').replace(/ (\w+):\S+/g, ' $1')
    .replace(/ \d+(?= |$)/g, ' #').replace(/[0-9a-f-]{12,}/g, '…')

// Assign whole files to machines. Within one, a few long files with independent
// tests can share Chromium workers. The heaviest files take a hundred times
// as long as the shortest. Use rounded medians in worker seconds (49702140931,
// 49706207225, 49708544856 and Mac runs through 49710536596), adjusted for
// the early controls, shorter waits and the new workflow case. A file without
// a measurement is still always assigned.
import { readdirSync } from 'node:fs'
import { basename, resolve } from 'node:path'

type Engine = 'chromium' | 'webkit'
export const controls = '**/tests/components.e2e.ts'
const seconds: Record<Engine, Record<string, number>> = {
  chromium: {
    agent_ask: 8, agent_drawer: 9, agent_host: 29, agent_idle: 36, agent_marks: 7,
    agent_presence: 9, agent_sheet: 5, ask_reply: 10, attach: 5, block_scroll: 38, board_block: 4,
    board_files: 5, board_latency: 2, board_open: 4, board_pose: 70, board_script: 23,
    brief_drop: 9, canvas_editor: 2, canvas_picture: 4, canvas_video: 19, card_geo: 3, chat: 83,
    chat_ink: 18, chat_latency: 23, chat_newest: 7, chat_return: 3, chat_track: 6,
    chat_typography: 12, chat_video: 12, components: 15, crop: 8, demo_board: 2, direct: 27,
    drawer_timing: 1, eraser_ink_first: 4, faults: 15, field_hint: 2, finger_draws: 12,
    finger_hold: 8, focus_ring: 4, follow: 11, generation: 6, guest_sketch: 7, home_icon: 3,
    home_settings: 12, home_work: 42, hung_reconnect: 25, ink: 7, ink_cadence: 24,
    ink_contact: 14, ink_pace: 4, interactive_authoring: 9, link_chat: 14, living_sketch: 59,
    motion: 18, multi_member: 26, multiplayer: 16, native_board: 28, native_scene: 5,
    native_tab_ink: 90, native_view_edit: 20, native_views: 17, one_canvas: 3, packs: 13,
    pages: 39, paired_open: 6, pairing_long_name: 13, pairing_networks: 3, pencil_selection: 11,
    phone: 47, phone_agents: 26, picture: 18, picture_copies: 5, place_go: 17,
    projects_nested: 17, real_setup: 9, remove_attachment: 3, render: 39, scenes: 3,
    script_look: 5, sessions: 69, showcase: 5, site: 13, stage_camera: 31, stage_open: 18,
    stage_takeover: 4, staged_open: 8, talk: 111, todos: 6, toolbar_paste: 4, tools: 11,
    top_bar: 9, tray_steering: 4, view_kept: 4, voice: 76, voice_recovery: 25,
    waiting_message: 14, webkit_board: 6, whiteboard: 14, workflows: 84,
  },
  webkit: {
    agent_ask: 21, agent_host: 36, agent_presence: 16, board_latency: 5, board_pose: 37,
    board_script: 1, canvas_editor: 5, canvas_video: 43, chat_latency: 41, chat_return: 4,
    chat_video: 19, components: 6, direct: 34, field_hint: 4, home_settings: 16, home_work: 54,
    hung_reconnect: 28, living_sketch: 74, motion: 24, multiplayer: 23, packs: 19, paired_open: 7,
    pairing_long_name: 14, phone: 48, phone_agents: 31, picture: 31, picture_copies: 8,
    projects_nested: 25, real_setup: 12, render: 51, site: 25, tray_steering: 6,
    voice_recovery: 34, waiting_message: 23, webkit_board: 11, workflows: 79,
  },
}

export const webkit_journeys = [
  '**/components.e2e.ts',
  '**/direct.e2e.ts',
  '**/paired_open.e2e.ts',
  '**/picture.e2e.ts',
  '**/picture_copies.e2e.ts',
  '**/webkit_board.e2e.ts',
  '**/board_script.e2e.ts',
  '**/board_pose.e2e.ts',
  '**/board_latency.e2e.ts',
  '**/real_setup.e2e.ts',
  '**/living_sketch.e2e.ts',
  '**/hung_reconnect.e2e.ts',
  '**/agent_presence.e2e.ts',
  '**/site.e2e.ts',
  '**/agent_ask.e2e.ts',
  '**/agent_host.e2e.ts',
  '**/field_hint.e2e.ts',
  '**/projects_nested.e2e.ts',
  '**/chat_latency.e2e.ts',
  '**/chat_video.e2e.ts',
  '**/voice_recovery.e2e.ts',
  '**/chat_return.e2e.ts',
  '**/canvas_video.e2e.ts',
  '**/canvas_editor.e2e.ts',
  '**/motion.e2e.ts',
  '**/render.e2e.ts',
  '**/phone.e2e.ts',
  '**/tray_steering.e2e.ts',
  '**/phone_agents.e2e.ts',
  '**/home_settings.e2e.ts',
  '**/packs.e2e.ts',
  '**/home_work.e2e.ts',
  '**/workflows.e2e.ts',
  '**/pairing_long_name.e2e.ts',
  '**/multiplayer.e2e.ts',
  '**/waiting_message.e2e.ts',
]

// The startup cost of ffmpeg belongs to the machine, once, in worker seconds.
// Group these files before filling the remaining space with the other journeys.
const media = new Set([
  'canvas_video', 'chat_video', 'direct', 'real_setup', 'talk', 'voice', 'voice_recovery',
])

export function needs_ffmpeg(file: string) {
  return media.has(basename(file).toLowerCase().replace(/\.e2e\.ts$/, ''))
}

// On four Linux cores, a third worker cut the median journey step from 164s
// to 115s, but picture's frame gap grew from 380ms to 716ms (49762986131,
// 49763790509). Keep long frames and timing checks together at the old width.
const sensitive = new Set([
  'block_scroll', 'board_latency', 'board_pose', 'chat_latency', 'ink_cadence',
  'ink_pace', 'motion', 'paired_open', 'picture', 'todos',
])

function needs_room(file: string) {
  return sensitive.has(basename(file).toLowerCase().replace(/\.e2e\.ts$/, ''))
}

export function chromium_workers(files: string[]) {
  return files.some(needs_room) ? 2 : 3
}

export function shard_plan(files: string[], engine: Engine, count: number) {
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }))
  const cost = (file: string) => seconds[engine][file.replace(/\.e2e\.ts$/, '')] ?? 20
  // Break ties identically even if two runners list their directories in different orders.
  const longest_first = files.slice().sort().sort((a, b) => cost(b) - cost(a))
  const video = shards.slice(0, engine === 'webkit' ? 1 : 2)
  for (const file of longest_first.filter(needs_ffmpeg)) {
    const next = video.reduce((a, b) => a.seconds <= b.seconds ? a : b)
    if (!next.files.length) next.seconds += engine === 'webkit' ? 23 : 3 * 13
    next.files.push(file)
    next.seconds += cost(file)
  }
  const rest = longest_first.filter((file) => !needs_ffmpeg(file))
  const quiet = engine === 'chromium' && rest.some(needs_room) ? shards[video.length] : undefined
  // Compare loads in the same units. Two workers need 3/2 as long as three.
  const scale = 3 / 2
  if (quiet) {
    quiet.files.push(...rest.filter(needs_room))
    for (const file of quiet.files) quiet.seconds += cost(file) * scale
  }
  for (const file of rest) {
    if (quiet && needs_room(file)) continue
    // The early Chromium step shouldn't wait on a mirror for video packages.
    const first = engine === 'chromium' && file === 'components.e2e.ts' && count > video.length
    const pool = first ? shards.slice(video.length) : shards
    const next = pool.reduce((a, b) => a.seconds <= b.seconds ? a : b)
    next.files.push(file)
    next.seconds += cost(file) * (next === quiet ? scale : 1)
  }
  return shards
}

export function gate_match(
  engine: Engine, patterns: string[], group = process.env.YINK_JOURNEY_SHARD,
  controls_ran = process.env.YINK_CONTROLS_RAN === 'true',
  paths = readdirSync('tests', { recursive: true, encoding: 'utf8' }),
) {
  if (!group) return patterns
  const [index, count] = group.split('/').map(Number)
  if (!index || !count || index > count || count > 32 || !/^\d+\/\d+$/.test(group)) {
    throw new Error('Invalid journey shard ' + group)
  }
  // Playwright matches the project's globs case-insensitively at every depth.
  const files = paths.filter((file) =>
    /\.e2e\.ts$/i.test(file) &&
    (engine === 'chromium' || patterns.includes('**/' + basename(file).toLowerCase())),
  )
  const shard = shard_plan(files, engine, count)[index - 1]
  if (!shard?.files.length) throw new Error('No journeys for ' + group)
  const match = shard.files.map((file) => '**/tests/' + file)
  if (engine !== 'chromium' || !controls_ran) return match
  if (!match.includes(controls)) throw new Error('Controls ran on the wrong machine')
  return match.filter((pattern) => pattern !== controls)
}

// Once assigned, a file is a literal path. A bracket in a filename must not
// turn into a glob, or one shard's file match a second time on another shard.
export function project_match(
  engine: Engine, patterns: string[], group = process.env.YINK_JOURNEY_SHARD, paths?: string[],
): (string | RegExp)[] {
  if (!group) return patterns
  const files = gate_match(engine, patterns, group, undefined, paths)
  return files.map((name) => {
    const file = resolve(name.slice('**/'.length))
    return new RegExp('^' + file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')
  })
}

// CI asks the same planner as Playwright, so moving a file moves its dependencies.
if (import.meta.main) {
  const engine = process.argv[2]
  if (engine !== 'chromium' && engine !== 'webkit') throw new Error('Missing engine')
  if (!process.env.YINK_JOURNEY_SHARD) throw new Error('Missing shard')
  const files = gate_match(engine, webkit_journeys)
  if (engine === 'chromium') console.log('workers=' + chromium_workers(files))
  console.log('ffmpeg=' + files.some(needs_ffmpeg))
  console.log('controls=' + files.includes(controls))
}

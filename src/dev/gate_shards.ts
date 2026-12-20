// Assign whole files to machines. Within one, a few long files with independent
// tests can use both Chromium workers. The heaviest files take a hundred times
// as long as the shortest. These are rounded worker seconds on 49815314396, from
// its second attempt where a machine ran twice: one Linux machine there took three
// times as long as it did again. They are weights, never timeouts. A file without a
// measurement is still always assigned.
import { readdirSync } from 'node:fs'
import { basename, resolve } from 'node:path'

type Engine = 'chromium' | 'webkit'
export const controls = '**/tests/components.e2e.ts'
const seconds: Record<Engine, Record<string, number>> = {
  chromium: {
    agent_ask: 10, agent_drawer: 8, agent_host: 31, agent_idle: 31, agent_marks: 6,
    agent_presence: 7, agent_sheet: 7, ask_reply: 8, attach: 4, auto_send: 56, block_scroll: 35,
    board_block: 3, board_files: 6, board_home: 10, board_latency: 1, board_open: 4,
    board_pose: 67, board_script: 19, brief_drop: 9, canvas_editor: 2, canvas_picture: 5,
    canvas_video: 23, card_geo: 3, chat: 56, chat_edge_hold: 18, chat_ink: 16, chat_latency: 24,
    chat_newest: 8, chat_return: 2, chat_track: 6, chat_typography: 12, chat_video: 14,
    components: 7, crop: 10, demo_board: 2, direct: 42, eraser_ink_first: 2, faults: 14,
    field_hint: 3, finger_draws: 9, finger_hold: 8, focus_ring: 4, follow: 9, generation: 7,
    guest_sketch: 7, home_icon: 2, home_open: 19, home_settings: 12, home_work: 26,
    hung_reconnect: 28, ink: 6, ink_cadence: 18, ink_contact: 14, ink_pace: 4,
    interactive_authoring: 10, link_chat: 12, live_components: 10, living_sketch: 70, motion: 16,
    multi_member: 23, multiplayer: 14, native_board: 29, native_scene: 7, native_tab_ink: 85,
    native_view_edit: 17, native_views: 16, one_canvas: 2, pages: 62, paired_open: 6,
    pairing_long_name: 23, pairing_networks: 4, pencil_selection: 8, phone: 35, phone_agents: 26,
    picture: 22, picture_copies: 7, place_go: 20, projects_nested: 19, real_setup: 9,
    remove_attachment: 4, render: 26, scenes: 3, script_look: 5, sessions: 51, showcase: 5,
    site: 12, stage_camera: 31, stage_open: 15, stage_takeover: 6, staged_open: 6, talk: 109,
    todos: 8, toolbar_paste: 2, tools: 13, top_bar: 7, tray_steering: 7, view_kept: 2, voice: 96,
    voice_kept: 26, voice_recovery: 66, waiting_message: 13, webkit_board: 6, whiteboard: 14,
    workflows: 62,
  },
  webkit: {
    agent_ask: 15, agent_host: 37, agent_presence: 9, auto_send: 35, board_latency: 10,
    board_pose: 29, canvas_editor: 2, canvas_video: 26, chat_latency: 27, chat_return: 8,
    chat_video: 13, components: 10, direct: 53, field_hint: 3, home_open: 20, home_settings: 13,
    home_work: 40, hung_reconnect: 34, live_components: 21, living_sketch: 64, motion: 19,
    multiplayer: 22, paired_open: 7, pairing_long_name: 32, phone: 35, phone_agents: 32,
    picture: 29, picture_copies: 4, projects_nested: 30, real_setup: 8, render: 39, site: 21,
    tray_steering: 5, voice_kept: 27, voice_recovery: 72, waiting_message: 18, webkit_board: 8,
    workflows: 74,
  },
}

export const webkit_journeys = [
  '**/components.e2e.ts',
  '**/direct.e2e.ts',
  '**/paired_open.e2e.ts',
  '**/home_open.e2e.ts',
  '**/picture.e2e.ts',
  '**/picture_copies.e2e.ts',
  '**/webkit_board.e2e.ts',
  '**/board_script.e2e.ts',
  '**/board_pose.e2e.ts',
  '**/board_latency.e2e.ts',
  '**/real_setup.e2e.ts',
  '**/living_sketch.e2e.ts',
  '**/live_components.e2e.ts',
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
  '**/voice_kept.e2e.ts',
  '**/auto_send.e2e.ts',
  '**/chat_return.e2e.ts',
  '**/canvas_video.e2e.ts',
  '**/canvas_editor.e2e.ts',
  '**/motion.e2e.ts',
  '**/render.e2e.ts',
  '**/phone.e2e.ts',
  '**/tray_steering.e2e.ts',
  '**/phone_agents.e2e.ts',
  '**/home_settings.e2e.ts',
  '**/home_work.e2e.ts',
  '**/workflows.e2e.ts',
  '**/pairing_long_name.e2e.ts',
  '**/multiplayer.e2e.ts',
  '**/waiting_message.e2e.ts',
]

// The startup cost of ffmpeg belongs to the machine, once, in worker seconds.
// Group these files before filling the remaining space with the other journeys.
const media = new Set([
  'canvas_video', 'chat_video', 'direct', 'real_setup', 'talk', 'voice', 'voice_kept',
  'voice_recovery',
])

export function needs_ffmpeg(file: string) {
  return media.has(basename(file).toLowerCase().replace(/\.e2e\.ts$/, ''))
}

export function shard_plan(files: string[], engine: Engine, count: number) {
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }))
  const cost = (file: string) => seconds[engine][file.replace(/\.e2e\.ts$/, '')] ?? 20
  // Break ties identically even if two runners list their directories in different orders.
  const longest_first = files.slice().sort().sort((a, b) => cost(b) - cost(a))
  // Past ten machines two with ffmpeg would carry more than any other.
  const video = shards.slice(0, engine === 'webkit' ? 1 : count > 10 ? 3 : 2)
  for (const file of longest_first.filter(needs_ffmpeg)) {
    const next = video.reduce((a, b) => a.seconds <= b.seconds ? a : b)
    if (!next.files.length) next.seconds += engine === 'webkit' ? 23 : 26
    next.files.push(file)
    next.seconds += cost(file)
  }
  for (const file of longest_first) {
    if (needs_ffmpeg(file)) continue
    // The early Chromium step shouldn't wait on a mirror for video packages.
    const first = engine === 'chromium' && file === 'components.e2e.ts' && count > video.length
    const pool = first ? shards.slice(video.length) : shards
    const next = pool.reduce((a, b) => a.seconds <= b.seconds ? a : b)
    next.files.push(file)
    next.seconds += cost(file)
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
  console.log('ffmpeg=' + files.some(needs_ffmpeg))
  console.log('controls=' + files.includes(controls))
}

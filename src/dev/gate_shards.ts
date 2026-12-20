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
    agent_ask: 7, agent_drawer: 8, agent_host: 33, agent_idle: 27, agent_marks: 4,
    agent_presence: 5, agent_sheet: 7, ask_reply: 7, attach: 2, auto_send: 53, block_scroll: 41,
    board_block: 4, board_files: 3, board_home: 7, board_latency: 2, board_open: 4, board_pose: 68,
    board_script: 22, brief_drop: 8, canvas_editor: 2, canvas_picture: 5, canvas_video: 20,
    card_geo: 3, chat: 39, chat_edge_hold: 16, chat_ink: 12, chat_latency: 30, chat_newest: 7,
    chat_return: 2, chat_track: 4, chat_typography: 10, chat_video: 12, components: 3, crop: 6,
    demo_board: 1, direct: 41, eraser_ink_first: 2, faults: 12, field_hint: 3, finger_draws: 10,
    finger_hold: 7, focus_ring: 4, follow: 9, generation: 9, guest_sketch: 8, home_icon: 4,
    home_open: 20, home_settings: 6, home_work: 23, hung_reconnect: 29, ink: 6, ink_cadence: 22,
    ink_contact: 19, ink_pace: 5, interactive_authoring: 10, link_chat: 14, live_components: 12,
    living_sketch: 59, motion: 16, multi_member: 22, multiplayer: 11, native_board: 32,
    native_scene: 6, native_tab_ink: 72, native_view_edit: 19, native_views: 10, one_canvas: 3,
    pages: 37, paired_open: 5, pairing_long_name: 10, pairing_networks: 4, pencil_selection: 10,
    phone: 32, phone_agents: 11, picture: 16, picture_copies: 5, place_go: 20, projects_nested: 17,
    real_setup: 5, remove_attachment: 3, render: 26, scenes: 3, script_look: 5, sessions: 59,
    showcase: 4, site: 13, stage_camera: 29, stage_open: 14, stage_takeover: 5, staged_open: 7,
    talk: 108, todos: 4, toolbar_paste: 3, tools: 9, top_bar: 7, tray_steering: 4, view_kept: 2,
    voice: 83, voice_kept: 19, voice_recovery: 63, waiting_message: 14, webkit_board: 4,
    whiteboard: 7, workflows: 34,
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

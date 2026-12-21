// Assign whole files to machines. Within one, a few long files with independent
// tests can use both Chromium workers. The heaviest files take a hundred times
// as long as the shortest. These are rounded worker seconds from runs 50695784606
// (Chromium) and 50691846621 (WebKit). They are weights, never timeouts. A file
// without a measurement is still always assigned.
import { readdirSync } from 'node:fs'
import { basename, resolve } from 'node:path'

type Engine = 'chromium' | 'webkit'
export const controls = '**/tests/components.e2e.ts'
const seconds: Record<Engine, Record<string, number>> = {
  chromium: {
    agent_ask: 9, agent_drawer: 9, agent_host: 34, agent_idle: 23, agent_marks: 5,
    agent_presence: 6, agent_sheet: 7, ask_reply: 8, attach: 5, auto_send: 55, block_scroll: 32,
    board_block: 3, board_files: 4, board_home: 4, board_latency: 2, board_open: 6,
    board_pose: 62, board_script: 18, brief_drop: 8, canvas_editor: 2, canvas_picture: 6,
    canvas_video: 10, card_geo: 4, chat: 53, chat_edge_hold: 9, chat_ink: 17, chat_latency: 18,
    chat_newest: 9, chat_return: 2, chat_track: 6, chat_typography: 12, chat_video: 6,
    components: 3, crop: 7, demo_board: 2, direct: 45, eraser_ink_first: 2, faults: 8,
    field_hint: 2, finger_draws: 11, finger_hold: 9, focus_ring: 4, follow: 8, generation: 9,
    guest_sketch: 7, home_icon: 4, home_open: 19, home_settings: 6, home_work: 27,
    hung_reconnect: 22, ink: 9, ink_cadence: 30, ink_contact: 15, ink_pace: 5,
    interactive_authoring: 14, link_chat: 12, live_components: 9, living_sketch: 32, motion: 12,
    multi_member: 26, multiplayer: 16, native_board: 46, native_scene: 9, native_tab_ink: 85,
    native_view_edit: 18, native_views: 11, one_canvas: 2, pages: 50, paired_open: 4,
    pairing_long_name: 10, pairing_networks: 3, pencil_selection: 9, phone: 29, phone_agents: 14,
    picture: 14, picture_copies: 6, place_go: 25, projects_nested: 16, real_setup: 6,
    remove_attachment: 4, render: 24, scenes: 4, script_look: 6, sessions: 62, showcase: 3,
    site: 13, stage_camera: 32, stage_open: 21, stage_takeover: 7, staged_open: 9, talk: 94,
    todos: 6, toolbar_paste: 4, tools: 11, top_bar: 9, tray_steering: 4, view_kept: 4, voice: 68,
    voice_kept: 18, voice_recovery: 52, waiting_message: 10, webkit_board: 8, whiteboard: 11,
    workflows: 31,
  },
  webkit: {
    agent_ask: 12, agent_host: 35, agent_presence: 5, auto_send: 34, board_latency: 6,
    board_pose: 22, board_script: 1, canvas_editor: 2, canvas_video: 20, chat_latency: 16,
    chat_return: 1, chat_video: 9, components: 4, direct: 49, field_hint: 2, home_open: 20,
    home_settings: 11, home_work: 23, hung_reconnect: 20, live_components: 11, living_sketch: 26,
    motion: 12, multiplayer: 18, paired_open: 5, pairing_long_name: 10, phone: 19,
    phone_agents: 10, picture: 10, picture_copies: 5, projects_nested: 13, real_setup: 8,
    render: 24, site: 17, tray_steering: 4, voice_kept: 20, voice_recovery: 60,
    waiting_message: 12, webkit_board: 8, workflows: 30,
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
  // Split media journeys across two WebKit shards (cached Homebrew ffmpeg) and three Chromium
  // shards at ten or more machines so media shards never become the sole straggler.
  const video = shards.slice(0, engine === 'webkit' ? Math.min(2, count) : count >= 10 ? 3 : 2)
  for (const file of longest_first.filter(needs_ffmpeg)) {
    const next = video.reduce((a, b) => a.seconds <= b.seconds ? a : b)
    if (!next.files.length) next.seconds += engine === 'webkit' ? 15 : 26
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

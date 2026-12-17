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
    agent_ask: 8, agent_drawer: 8, agent_host: 21, agent_idle: 31, agent_marks: 6,
    agent_presence: 7, agent_sheet: 4, ask_reply: 10, attach: 4, block_scroll: 34,
    board_block: 4, board_files: 5, board_latency: 1, board_open: 4, board_pose: 69,
    board_script: 22, brief_drop: 9, canvas_editor: 2, canvas_picture: 6, canvas_video: 17,
    card_geo: 3, chat: 60, chat_ink: 16, chat_latency: 29, chat_newest: 6, chat_return: 2,
    chat_track: 5, chat_typography: 11, chat_video: 15, components: 3, crop: 8, demo_board: 2,
    direct: 25, drawer_timing: 1, eraser_ink_first: 2, faults: 21, field_hint: 2,
    finger_draws: 9, finger_hold: 7, focus_ring: 5, follow: 9, generation: 6, guest_sketch: 5,
    home_icon: 3, home_open: 12, home_settings: 7, home_work: 27,
    hung_reconnect: 21, ink: 6, ink_cadence: 16,
    ink_contact: 13, ink_pace: 5, interactive_authoring: 10, link_chat: 18, living_sketch: 41,
    motion: 16, multi_member: 22, multiplayer: 12, native_board: 24, native_scene: 8,
    native_tab_ink: 84, native_view_edit: 13, native_views: 11, one_canvas: 2, packs: 14,
    pages: 35, paired_open: 6, pairing_long_name: 8, pairing_networks: 4, pencil_selection: 8,
    phone: 38, phone_agents: 21, picture: 19, picture_copies: 5, place_go: 15,
    projects_nested: 16, real_setup: 9, remove_attachment: 3, render: 20, scenes: 2,
    script_look: 4, sessions: 44, showcase: 4, site: 12, stage_camera: 31, stage_open: 13,
    stage_takeover: 2, staged_open: 7, talk: 95, todos: 7, toolbar_paste: 2, tools: 13,
    top_bar: 6, tray_steering: 4, view_kept: 3, voice: 65, voice_kept: 25, voice_recovery: 24,
    waiting_message: 16, webkit_board: 6, whiteboard: 10, workflows: 65,
  },
  webkit: {
    agent_ask: 15, agent_host: 52, agent_presence: 14, board_latency: 6, board_pose: 42,
    board_script: 1, canvas_editor: 10, canvas_video: 28, chat_latency: 32, chat_return: 3,
    chat_video: 20, components: 6, direct: 30, field_hint: 4, home_open: 14,
    home_settings: 13, home_work: 32,
    hung_reconnect: 26, living_sketch: 61, motion: 14, multiplayer: 30, packs: 17,
    paired_open: 7, pairing_long_name: 13, phone: 39, phone_agents: 24, picture: 32,
    picture_copies: 7, projects_nested: 33, real_setup: 8, render: 30, site: 26,
    tray_steering: 4, voice_kept: 30, voice_recovery: 30, waiting_message: 23,
    webkit_board: 10, workflows: 62,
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

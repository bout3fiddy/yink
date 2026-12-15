// Whole files keep their shared setup. The gate's longest files cost a hundred times
// as much as the shortest, so splitting by test count strands workers. These rounded
// seconds from 49475544501, less the waits removed from render and talk, are hints.
// Include every new file regardless of whether it has a measurement.
import { readdirSync } from 'node:fs'

type Engine = 'chromium' | 'webkit'
export const controls = '**/tests/components.e2e.ts'
const seconds: Record<Engine, Record<string, number>> = {
  chromium: {
    agent_ask: 17, agent_drawer: 19, agent_host: 37, agent_idle: 35, agent_marks: 6,
    agent_presence: 11, ask_reply: 11, attach: 6, block_scroll: 45, board_block: 5, board_files: 6,
    board_latency: 2, board_open: 5, board_pose: 98, board_script: 34, brief_drop: 10,
    canvas_editor: 3, canvas_picture: 6, canvas_video: 34, card_geo: 4, chat: 95, chat_ink: 20,
    components: 8,
    chat_latency: 31, chat_newest: 13, chat_return: 5, chat_track: 6, chat_typography: 14,
    chat_video: 17, crop: 9, demo_board: 2, direct: 26, eraser_ink_first: 4, faults: 16,
    field_hint: 5, finger_draws: 10, finger_hold: 8, focus_ring: 5, follow: 12, generation: 7,
    guest_sketch: 11, home_icon: 6, home_settings: 14, home_work: 45, hung_reconnect: 32, ink: 7,
    ink_cadence: 23, ink_contact: 17, ink_pace: 5, interactive_authoring: 10, link_chat: 19,
    living_sketch: 73, motion: 16, multi_member: 28, multiplayer: 15, native_board: 37,
    native_scene: 6, native_tab_ink: 68, native_view_edit: 24, native_views: 19, one_canvas: 3,
    packs: 13, pages: 45, paired_open: 3, pairing_long_name: 14, pairing_networks: 6,
    pencil_selection: 11, phone: 66, phone_agents: 30, picture: 26, picture_copies: 8,
    place_go: 21, projects_nested: 20, real_setup: 12, remove_attachment: 5, render: 41, scenes: 5,
    script_look: 6, sessions: 57, showcase: 7, site: 13, stage_camera: 38, stage_open: 16,
    stage_takeover: 7, staged_open: 8, talk: 118, todos: 8, toolbar_paste: 3, tools: 18,
    top_bar: 8, tray_steering: 5, view_kept: 5, voice: 89, voice_recovery: 32, waiting_message: 17,
    webkit_board: 8, whiteboard: 15,
  },
  webkit: {
    agent_ask: 30, agent_host: 50, agent_presence: 17, board_latency: 5, board_pose: 50,
    board_script: 1, canvas_editor: 4, canvas_video: 61, chat_latency: 56, chat_return: 6,
    chat_video: 27, components: 5,
    direct: 32, field_hint: 7, home_settings: 16, home_work: 54, hung_reconnect: 44,
    living_sketch: 108, motion: 28, multiplayer: 30, packs: 25, paired_open: 4,
    pairing_long_name: 15, phone: 64, phone_agents: 36, picture: 43, picture_copies: 10,
    projects_nested: 22, real_setup: 14, render: 51, site: 17, tray_steering: 8,
    voice_recovery: 42, waiting_message: 23, webkit_board: 11,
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
  return media.has(file.replace(/^.*\//, '').replace(/\.e2e\.ts$/, ''))
}

export function shard_plan(files: string[], engine: Engine, count: number) {
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }))
  const cost = (file: string) => seconds[engine][file.replace(/\.e2e\.ts$/, '')] ?? 20
  // Break ties identically even if two runners list their directories in different orders.
  const longest_first = files.slice().sort().sort((a, b) => cost(b) - cost(a))
  const video = shards.slice(0, engine === 'webkit' ? 1 : 2)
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
) {
  if (!group) return patterns
  const [index, count] = group.split('/').map(Number)
  if (!index || !count || index > count || count > 32 || !Number.isInteger(count)) {
    throw new Error('Invalid journey shard ' + group)
  }
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.e2e.ts') &&
    (engine === 'chromium' || patterns.includes('**/' + file)),
  )
  const shard = shard_plan(files, engine, count)[index - 1]
  if (!shard?.files.length) throw new Error('No journeys for ' + group)
  const match = shard.files.map((file) => '**/tests/' + file)
  if (engine !== 'chromium' || !controls_ran) return match
  if (!match.includes(controls)) throw new Error('Controls ran on the wrong machine')
  return match.filter((pattern) => pattern !== controls)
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

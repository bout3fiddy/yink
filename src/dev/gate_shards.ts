// Whole files keep their shared setup. The gate's longest files cost a hundred times
// as much as the shortest, so splitting by test count strands workers. These rounded
// seconds are medians from 49544199604, 49554522214, 49555985856 and 49568827439.
// Include every new file regardless of whether it has a measurement.
import { readdirSync } from 'node:fs'

type Engine = 'chromium' | 'webkit'
export const controls = '**/tests/components.e2e.ts'
const seconds: Record<Engine, Record<string, number>> = {
  chromium: {
    agent_ask: 17, agent_drawer: 19, agent_host: 39, agent_idle: 34, agent_marks: 7,
    agent_presence: 8, ask_reply: 12, attach: 7, block_scroll: 38, board_block: 5, board_files: 5,
    board_latency: 1, board_open: 4, board_pose: 93, board_script: 29, brief_drop: 10,
    canvas_editor: 2, canvas_picture: 4, canvas_video: 27, card_geo: 4, chat: 89, chat_ink: 21,
    chat_latency: 29, chat_newest: 10, chat_return: 4, chat_track: 6, chat_typography: 14,
    chat_video: 15, components: 12, crop: 12, demo_board: 2, direct: 27, drawer_timing: 1,
    eraser_ink_first: 5, faults: 15, field_hint: 4, finger_draws: 10, finger_hold: 9, focus_ring: 5,
    follow: 12, generation: 7, guest_sketch: 9, home_icon: 4, home_settings: 12, home_work: 43,
    hung_reconnect: 26, ink: 7, ink_cadence: 30, ink_contact: 15, ink_pace: 6,
    interactive_authoring: 12, link_chat: 18, living_sketch: 94, motion: 18, multi_member: 19,
    multiplayer: 19, native_board: 52, native_scene: 7, native_tab_ink: 67, native_view_edit: 21,
    native_views: 18, one_canvas: 4, packs: 18, pages: 60, paired_open: 3, pairing_long_name: 13,
    pairing_networks: 3, pencil_selection: 11, phone: 45, phone_agents: 32, picture: 22,
    picture_copies: 6, place_go: 18, projects_nested: 15, real_setup: 9, remove_attachment: 4,
    render: 40, scenes: 5, script_look: 8, sessions: 66, showcase: 5, site: 13, stage_camera: 32,
    stage_open: 16, stage_takeover: 7, staged_open: 12, talk: 115, todos: 8, toolbar_paste: 3,
    tools: 15, top_bar: 7, tray_steering: 6, view_kept: 4, voice: 80, voice_recovery: 27,
    waiting_message: 17, webkit_board: 8, whiteboard: 13,
  },
  webkit: {
    agent_ask: 22, agent_host: 52, agent_presence: 15, board_latency: 5, board_pose: 54,
    board_script: 1, canvas_editor: 5, canvas_video: 44, chat_latency: 44, chat_return: 5,
    chat_video: 21, components: 6, direct: 35, field_hint: 4, home_settings: 22, home_work: 47,
    hung_reconnect: 31, living_sketch: 96, motion: 21, multiplayer: 29, packs: 23, paired_open: 5,
    pairing_long_name: 14, phone: 48, phone_agents: 32, picture: 39, picture_copies: 8,
    projects_nested: 25, real_setup: 14, render: 53, site: 22, tray_steering: 6, voice_recovery: 39,
    waiting_message: 23, webkit_board: 11,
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

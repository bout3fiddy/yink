// Assign whole files to machines. Within one, a few long files with independent
// tests can use both Chromium workers. The heaviest files take a hundred times
// as long as the shortest. These are rounded worker seconds from run 50710851706
// (Chromium and WebKit). They are weights, never timeouts. A file without a
// measurement is still always assigned.
import { readdirSync } from 'node:fs'
import { basename, resolve } from 'node:path'

type Engine = 'chromium' | 'webkit'
export const controls = '**/tests/components.e2e.ts'
const seconds: Record<Engine, Record<string, number>> = {
  chromium: {
    agent_ask: 10,
    agent_drawer: 7,
    agent_host: 29,
    agent_idle: 23,
    agent_marks: 4,
    agent_presence: 6,
    agent_sheet: 7,
    ask_reply: 8,
    attach: 6,
    auto_send: 55,
    block_scroll: 32,
    board_block: 5,
    board_files: 5,
    board_home: 7,
    board_latency: 2,
    board_open: 3,
    board_pose: 56,
    board_script: 26,
    brief_drop: 8,
    canvas_editor: 2,
    canvas_picture: 4,
    canvas_video: 19,
    card_geo: 3,
    chat: 45,
    chat_edge_hold: 9,
    chat_ink: 13,
    chat_latency: 20,
    chat_newest: 7,
    chat_return: 2,
    chat_track: 4,
    chat_typography: 9,
    chat_video: 12,
    components: 3,
    crop: 6,
    demo_board: 2,
    direct: 40,
    eraser_ink_first: 3,
    faults: 9,
    field_hint: 1,
    finger_draws: 9,
    finger_hold: 8,
    focus_ring: 4,
    follow: 8,
    generation: 6,
    gifs: 6,
    guest_sketch: 6,
    home_icon: 3,
    home_open: 27,
    home_settings: 4,
    home_work: 25,
    hung_reconnect: 21,
    ink: 8,
    ink_cadence: 22,
    ink_contact: 17,
    ink_pace: 4,
    interactive_authoring: 10,
    link_chat: 11,
    live_components: 10,
    living_sketch: 44,
    motion: 13,
    multi_member: 26,
    multiplayer: 13,
    native_board: 32,
    native_scene: 6,
    native_tab_ink: 94,
    native_view_edit: 16,
    native_views: 11,
    one_canvas: 2,
    pages: 38,
    paired_open: 4,
    paired_dashboard: 5,
    pairing_long_name: 13,
    pairing_networks: 3,
    pencil_selection: 11,
    phone: 23,
    phone_agents: 14,
    picture: 16,
    picture_copies: 5,
    place_go: 21,
    projects_nested: 20,
    real_setup: 9,
    remove_attachment: 3,
    render: 30,
    scenes: 3,
    script_look: 5,
    sessions: 52,
    showcase: 3,
    send_press: 5,
    site: 12,
    stage_camera: 32,
    stage_open: 13,
    stage_takeover: 4,
    staged_open: 7,
    talk: 101,
    todos: 5,
    toolbar_paste: 3,
    tools: 9,
    top_bar: 8,
    tray_steering: 5,
    view_kept: 2,
    voice: 83,
    voice_flick: 14,
    voice_kept: 20,
    voice_recovery: 60,
    waiting_message: 11,
    webkit_board: 7,
    whiteboard: 11,
    workflows: 28,
  },
  webkit: {
    agent_ask: 13,
    agent_host: 31,
    agent_presence: 16,
    auto_send: 34,
    board_latency: 8,
    board_pose: 26,
    board_script: 1,
    canvas_editor: 5,
    canvas_video: 31,
    chat_latency: 30,
    chat_return: 3,
    chat_video: 14,
    components: 8,
    direct: 55,
    field_hint: 2,
    gifs: 8,
    home_open: 36,
    home_settings: 8,
    home_work: 29,
    hung_reconnect: 27,
    live_components: 13,
    living_sketch: 45,
    motion: 23,
    multiplayer: 20,
    paired_open: 9,
    pairing_long_name: 15,
    phone: 25,
    paired_dashboard: 5,
    phone_agents: 12,
    picture: 17,
    picture_copies: 7,
    projects_nested: 18,
    real_setup: 10,
    render: 36,
    site: 26,
    tray_steering: 5,
    voice_flick: 16,
    voice_kept: 24,
    voice_recovery: 70,
    waiting_message: 14,
    webkit_board: 8,
    workflows: 32,
  },
}

export const webkit_journeys = [
  '**/components.e2e.ts',
  '**/direct.e2e.ts',
  '**/paired_open.e2e.ts',
  '**/home_open.e2e.ts',
  '**/paired_dashboard.e2e.ts',
  '**/gifs.e2e.ts',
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
  '**/voice_flick.e2e.ts',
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

// Mac shard 5 also runs OS-sensitive Mac unit tests (~120s on 3 CPUs including
// quick checks) so all five concurrent GitHub Mac runners finish together.
const mac_unit_reserve_seconds = 120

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
    if (!next.files.length) next.seconds += engine === 'webkit' ? 18 : 26
    next.files.push(file)
    next.seconds += cost(file)
  }
  if (engine === 'webkit' && count === 5 && files.length > count) {
    shards[count - 1]!.seconds += mac_unit_reserve_seconds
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

// Whole files keep their shared setup. The gate's longest files cost a hundred times
// as much as the shortest, so splitting by test count strands workers. These rounded
// seconds from 49347769048 are hints, never a list of what to run. Include every new file.
import { readdirSync } from 'node:fs'

type Engine = 'chromium' | 'webkit'
const seconds: Record<Engine, Record<string, number>> = {
  chromium: {
    agent_ask: 16, agent_drawer: 18, agent_host: 41, agent_idle: 38, agent_marks: 8,
    agent_presence: 11, ask_reply: 12, attach: 6, block_scroll: 41, board_block: 5,
    board_open: 7, board_pose: 111, board_script: 36, brief_drop: 11, canvas_picture: 6,
    canvas_video: 31, card_geo: 4, chat_ink: 20, chat_latency: 35, chat_newest: 9,
    chat_return: 4, chat_track: 7, chat_typography: 8, chat_video: 13, chat: 94, crop: 8,
    eraser_ink_first: 4, field_hint: 4, follow: 12, guest_sketch: 9, home_icon: 3,
    home_settings: 12, home_work: 43, hung_reconnect: 34, living_sketch: 82, motion: 22,
    multi_member: 24, multiplayer: 16, packs: 14, pairing_long_name: 13, pairing_networks: 5,
    phone_agents: 30, phone: 55, picture_copies: 7, picture: 30, place_go: 22,
    remove_attachment: 7, render: 66, scenes: 6, script_look: 8, showcase: 8, stage_camera: 37,
    stage_open: 31, stage_takeover: 8, staged_open: 12, talk: 143, todos: 11, tools: 17,
    tray_steering: 4, view_kept: 6, voice_recovery: 26, voice: 98, demo_board: 1,
    finger_draws: 9, finger_hold: 8, focus_ring: 6, generation: 6, ink_cadence: 18,
    ink_contact: 15, ink_pace: 4, ink: 6, interactive_authoring: 12, native_board: 44,
    native_scene: 5, native_tab_ink: 64, native_view_edit: 21, webkit_board: 6,
    whiteboard: 12, direct: 26, link_chat: 17, native_views: 17, one_canvas: 2, pages: 56,
    pencil_selection: 8, projects_nested: 16, sessions: 56, site: 11, toolbar_paste: 3, top_bar: 7,
  },
  webkit: {
    agent_ask: 46, agent_host: 59, agent_presence: 28, board_pose: 81, canvas_video: 96,
    chat_latency: 72, chat_return: 22, chat_video: 32, field_hint: 11, home_settings: 23,
    home_work: 63, hung_reconnect: 62, living_sketch: 136, motion: 42, multiplayer: 30,
    packs: 24, pairing_long_name: 15, phone_agents: 32, direct: 69, phone: 110,
    picture_copies: 20, picture: 72, render: 78, tray_steering: 8, voice_recovery: 37,
    webkit_board: 12, projects_nested: 31, site: 23,
  },
}

export const webkit_journeys = [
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

export function shard_plan(files: string[], engine: Engine, count: number) {
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }))
  const cost = (file: string) => seconds[engine][file.replace(/\.e2e\.ts$/, '')] ?? 20
  // Break ties identically even if two runners list their directories in different orders.
  const longest_first = files.slice().sort().sort((a, b) => cost(b) - cost(a))
  for (const file of longest_first) {
    const next = shards.reduce((a, b) => a.seconds <= b.seconds ? a : b)
    next.files.push(file)
    next.seconds += cost(file)
  }
  return shards
}

export function gate_match(
  engine: Engine, patterns: string[], group = process.env.YINK_JOURNEY_SHARD,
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
  return shard.files.map((file) => '**/tests/' + file)
}

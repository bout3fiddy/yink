import { assert } from './assert'

export const port_default = 7357

export const path_draw = '/'
export const path_sync = '/sync'
export const path_drawing_png = '/api/drawing.png'
export const path_stage_preview = '/api/stage-preview.png'

export const preview_size_bytes_max = 2 * 1024 * 1024
export const path_drawing_json = '/api/drawing.json'
export const path_pairing = '/api/pairing'
export const path_status = '/api/status'

export const path_sessions = '/api/sessions'
export const path_sessions_rename = '/api/sessions/rename'
export const path_sessions_delete = '/api/sessions/delete'
export const path_sessions_move = '/api/sessions/move'

export const path_projects = '/api/projects'
export const path_projects_rename = '/api/projects/rename'
export const path_sessions_order = '/api/sessions/order'
export const path_projects_delete = '/api/projects/delete'
export const path_projects_move = '/api/projects/move'

export const header_document_hash = 'x-document-hash'

export const roles = ['draw', 'stage'] as const
export type Role = (typeof roles)[number]

export const sessions_count_max = 16
export const sessions_guests_max = sessions_count_max - 4

export const board_sessions_count_max = 64
export const board_name_length_max = 80

export const board_projects_count_max = 32

export const project_depth_max = 4

export const board_title_length_max = 60

export const session_request_size_bytes_max = 1024

export const board_order_request_size_bytes_max = 1300

export const board_sessions_poll_interval_ms = 3000

export const sync_message_size_bytes_max = 16 * 1024 * 1024

export const image_size_bytes_max = 32 * 1024 * 1024
export const image_edge_pixels_max = 3072
export const image_scale_max = 2

export const image_padding_px = 32

export const image_bounds_units_max = 10_000_000

export const render_delay_ms = 300
export const upload_attempts_count_max = 5
export const upload_retry_delay_ms = 1000

export const hidden_frame_interval_ms = 50

export const hidden_frames_count_max = 1000

export const fetch_wait_ms_max = 3000
export const fetch_waiters_count_max = 16

export const save_delay_ms = 1000
export const save_delay_ms_max = 5000

export const restart_clock_jump = 1_000_000_000

export const status_timeout_ms = 1000

export const start_wait_ms_max = 15_000

export const stop_wait_ms_max = 10_000

export const stage_open_wait_ms_max = 20_000

export const poll_interval_ms = 100

export const fetch_attempts_count_max = 4

export const proposal_size_bytes_max = 1024 * 1024
export const proposal_shapes_count_max = 800
export const proposal_text_length_max = 2000
export const proposal_summary_length_max = 280
export const proposal_coordinate_units_max = 1_000_000
export const proposal_extent_units_max = 100_000

export const scene_path_points_count_max = 400
export const scene_depth_max = 8

export const scene_stroke_ids_count_max = 2000

export const scene_record_bytes_max = 256 * 1024
export const native_view_controls_bytes_max = 48 * 1024
export const native_view_mark_bytes_max =
  native_view_controls_bytes_max + JSON.stringify({ visible_when: [] }).length - '[]'.length
assert(native_view_mark_bytes_max < scene_record_bytes_max, 'ink retains room for shape data')

export const scene_controls_count_max = 8
export const scene_control_options_count_max = 12
export const scene_control_label_length_max = 60
export const scene_conditions_count_max = 4

export const interactive_scene_size_bytes_max = 8 * 1024 * 1024
export const interactive_view_size_bytes_max = 16 * 1024 * 1024

export const ink_points_count_max = 64_000

export const canvas_records_count_max = proposal_shapes_count_max * 3 + scene_stroke_ids_count_max

export const chat_poll_interval_ms = 1500
export const chat_wait_ms = 8000

export const chat_waiters_max = 32

export const document_hash_length = 16
export const document_hash_pattern = /^[0-9a-f]{16}$/

assert(save_delay_ms < save_delay_ms_max, 'save_delay_ms < save_delay_ms_max')
assert(render_delay_ms < fetch_wait_ms_max, 'render_delay_ms < fetch_wait_ms_max')
assert(poll_interval_ms < status_timeout_ms, 'poll_interval_ms < status_timeout_ms')
assert(image_size_bytes_max <= 64 * 1024 * 1024, 'image fits comfortably in memory')
assert(proposal_size_bytes_max < image_size_bytes_max, 'a proposal fits the request limit')
assert(scene_depth_max < proposal_shapes_count_max, 'nesting is bounded by the elements')
assert(scene_path_points_count_max >= 2, 'a path joins at least two points')
assert(ink_points_count_max > 0, 'a canvas keeps some pen samples')
assert(canvas_records_count_max <= 8192, 'one canvas stays quick to validate and save')
assert(chat_poll_interval_ms >= poll_interval_ms, 'pages poll no faster than the command')
assert(chat_wait_ms > chat_poll_interval_ms, 'a held question outlasts a plain poll')
assert(chat_wait_ms < 10_000, 'a held question ends before its idle connection is closed')
assert(board_title_length_max <= board_name_length_max, 'a title fits a name')
assert(scene_control_options_count_max >= 2, 'a control chooses between at least two values')
assert(
  Number.isSafeInteger(scene_control_options_count_max ** scene_controls_count_max),
  'the number of views is an exact count',
)
assert(
  interactive_scene_size_bytes_max < interactive_view_size_bytes_max,
  'a view response holds its scene',
)
assert(
  board_sessions_count_max * sessions_count_max <= 1024,
  'connections across every board stay a personal handful',
)
assert(Number.isSafeInteger(restart_clock_jump * 1_000_000), 'a million restarts stay exact')
assert(
  board_order_request_size_bytes_max >= board_sessions_count_max * 19 + 40,
  'an order request names a full place',
)

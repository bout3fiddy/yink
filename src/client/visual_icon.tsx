// The icons an agent may name in a visual: Yink's own, by what they show.

import {
  icon_agent, icon_boards, icon_computer, icon_copy, icon_delete, icon_done, icon_download,
  icon_failed, icon_home, icon_lock, icon_microphone, icon_offline, icon_pages,
  icon_pause, icon_pen, icon_people, icon_phone, icon_pin, icon_play, icon_plus, icon_retry,
  icon_search, icon_settings, icon_tablet, icon_thumb,
} from './icons'
import type { ReactNode } from 'react'
import type { VisualIcon } from '../shared/visual_icon_names'

const icons: Readonly<Record<VisualIcon, ReactNode>> = {
  agent: icon_agent, board: icon_boards, check: icon_done, computer: icon_computer,
  copy: icon_copy, cross: icon_failed, delete: icon_delete, download: icon_download,
  home: icon_home, lock: icon_lock, microphone: icon_microphone,
  offline: icon_offline, page: icon_pages, pause: icon_pause, pen: icon_pen,
  people: icon_people, phone: icon_phone, pin: icon_pin, play: icon_play, plus: icon_plus,
  retry: icon_retry, search: icon_search, settings: icon_settings, tablet: icon_tablet,
  thumb: icon_thumb,
}

export const visual_icon = (name: VisualIcon) => icons[name]

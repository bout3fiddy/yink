import { assert } from '../shared/assert'
import { stage_lent_idle_ms, stage_lent_mark } from '../shared/board_render'

let used: (() => void) | null = null

export function stage_lent_used(): void {
  used?.()
}

export function stage_lent_install(): void {
  const query = new URLSearchParams(location.search)

  if (query.get(stage_lent_mark.name) !== stage_lent_mark.value) return

  query.delete(stage_lent_mark.name)
  const search = query.toString()
  history.replaceState(history.state, '', location.pathname + (search === '' ? '' : `?${search}`))

  type Lease = { phase: 'lent'; timer: ReturnType<typeof setTimeout> } | { phase: 'kept' }
  let lease: Lease
  const wait = () => {
    if (lease?.phase === 'lent') clearTimeout(lease.timer)
    const timer = setTimeout(() => {
      if (lease.phase === 'lent' && lease.timer === timer) window.close()
    }, stage_lent_idle_ms)
    lease = { phase: 'lent', timer }
  }
  const kept = (event: Event) => {
    if (!event.isTrusted || lease.phase === 'kept') return
    clearTimeout(lease.timer)
    lease = { phase: 'kept' }
    used = null
    window.removeEventListener('pointerdown', kept, true)
    window.removeEventListener('keydown', kept, true)
  }
  assert(used === null, 'a page is lent once')
  used = wait
  wait()
  window.addEventListener('pointerdown', kept, true)
  window.addEventListener('keydown', kept, true)
}

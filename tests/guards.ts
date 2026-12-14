// The transport matters. The Mac gives two windows six HTTP/1.1 connections between them.
// Leave two free for a write and an answer. Count bursts separately from sustained demand.
// A local WebSocket reports *inflated* messages (stage_open has a 1.7 MB single page).
// A paired phone reports actual channel bytes. Moss measured 51 KB for one page and over
// 500 KB for ten with exactly the same drawing in sight.
export const limits = {
  burst: 16,
  held: 2,
  held_ms: 750,
  cleanup_ms: 250,
  freeze_ms: 900,
  local_bytes: 3 * 1024 * 1024,
  paired_bytes: 384 * 1024,
}

export type Check = 'requests' | 'lifetime' | 'freeze' | 'bytes'
export type Report = (check: Check, detail: string) => void
export type Exception = { check: Check; reason: string }

export function exception_check(exception: Exception | undefined) {
  if (exception === undefined) return
  const checks: Check[] = ['requests', 'lifetime', 'freeze', 'bytes']
  if (!checks.includes(exception.check) || !exception.reason?.trim()) {
    throw new Error('A journey may set aside one named check with a written reason.')
  }
}

// Used in the runner for HTTP and in the page for requests multiplexed over WebRTC.
// Sample before removing a request too: even one that eventually completes can have
// starved a foreground read. Never include a pairing code, credentials or body in output.
export function requests(limit: typeof limits, report: Report, direct = false) {
  type Open = { path: string; start: number; owned: boolean; left?: number }
  const open = new Map<unknown, Open>()
  let place = ''

  function sample(now: number) {
    let held = 0
    for (const item of open.values()) {
      if (now - item.start >= limit.held_ms) held++
      if (item.left !== undefined && now - item.left > limit.cleanup_ms) {
        report('lifetime', item.path + ' still open ' + Math.round(now - item.left) + ' ms after leaving')
      }
    }
    if (open.size > limit.burst || (!direct && held > limit.held)) {
      report('requests', open.size + ' open, ' + held + ' held: ' +
        Array.from(open.values(), (item) => item.path).join(', '))
    }
  }

  return {
    visit(url: URL, now: number) {
      const next = url.pathname + '?' + (url.searchParams.get('at') ?? '')
      if (place !== '' && place !== next) {
        for (const item of open.values()) if (item.owned) item.left ??= now
      }
      place = next
    },
    start(key: unknown, url: URL, method: string, now: number) {
      const path = url.pathname
      if (!path.startsWith('/api/')) return
      // Writes have to finish. Follow, device identity and the rail live across screens.
      const owned = method === 'GET' && (url.searchParams.has('session') ||
        /^\/api\/(latest|todos|packs|settings)(\/|$)/.test(path))
      open.set(key, { path, start: now, owned })
      sample(now)
    },
    finish(key: unknown, now: number) {
      if (!open.has(key)) return
      sample(now)
      open.delete(key)
    },
    clear: () => open.clear(),
    sample,
  }
}

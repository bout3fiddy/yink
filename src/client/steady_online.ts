import { useEffect, useState } from 'react'

export const offline_settle_ms = 1200

export function use_steady_online(connected: boolean): boolean {
  const [shown, show] = useState<'online' | 'offline'>(connected ? 'online' : 'offline')
  useEffect(() => {
    if (connected) return show('online')

    const timer = window.setTimeout(() => show('offline'), offline_settle_ms)
    return () => window.clearTimeout(timer)
  }, [connected])
  const phase = connected ? 'online' : shown === 'online' ? 'grace' : 'offline'
  return phase !== 'offline'
}

import { useCallback, useEffect, useState, type ReactNode } from 'react'

const notice_ms = 4000

export function use_notice(): [string, (text: string) => void] {
  const [notice, notice_set] = useState<{ text: string } | null>(null)
  const show = useCallback((text: string) => {
    notice_set((now) => now?.text === text ? now : text ? { text } : null)
  }, [])
  useEffect(() => {
    if (notice === null) return

    const expire = () => notice_set((now) => now === notice ? null : now)
    const timer = window.setTimeout(expire, notice_ms)
    return () => window.clearTimeout(timer)
  }, [notice])
  return [notice?.text ?? '', show]
}

type NoticeProps = { text: string; floating?: boolean; icon?: ReactNode }

// A floating notice may lead with an icon on a disc of its own; the words carry the meaning.
export function Notice({ text, floating = false, icon }: NoticeProps) {
  return (
    <p className={floating ? 'notice notice--floating' : 'notice'} role="status">
      {icon && <span className="notice__icon">{icon}</span>}
      {text}
    </p>
  )
}

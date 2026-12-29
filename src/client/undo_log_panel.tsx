import { useEffect, useState } from 'react'
import { useValue, type Editor } from 'tldraw'
import { undo_log_enabled, type UndoLog } from './undo_log'
import { Button } from './button'

export function use_undo_log(log: UndoLog, editor: Editor | null, online: boolean): boolean {
  const [enabled, enabled_set] = useState(() => undo_log_enabled(window.location.hash))
  useEffect(() => {
    const read = () => enabled_set(undo_log_enabled(window.location.hash))
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])
  useEffect(() => {
    log.attach(editor)
    log.enabled = enabled
    return () => {
      log.enabled = false
      log.attach(null)
    }
  }, [log, editor, enabled])
  useEffect(() => {
    log.connection(online)
  }, [log, online, enabled])
  return enabled
}

export function UndoLogPanel({ log }: { log: UndoLog }) {
  const lines = useValue('undo log lines', () => log.lines.get(), [log])
  return (
    <aside className="undo-log" aria-label="Undo log">
      <textarea
        className="undo-log__lines"
        aria-label="Undo log lines"
        readOnly
        rows={8}
        value={lines.join('\n')}
      />
      <Button kind="pill" className="undo-log__redraw" onClick={() => log.redraw()}>
        Redraw
      </Button>
    </aside>
  )
}

import { useEffect, useState } from 'react'
import { atom, useValue, type Editor, type TLShape } from 'tldraw'
import { Button } from './button'
import { use_dialog } from './confirm_delete'
import { contacts_listen, contact_still, tap_duration_ms_max } from './contacts'
import {
  download_cancel, download_for, download_press, type Download, type Transfer,
} from './download'
import { contact_for_drawings } from './finger'

export function Downloads({ editor, session }: { editor: Editor; session: string }) {
  const [file, show] = useState<Download | null>(null)
  useEffect(() => {
    const canvas = editor.getContainer()
    const at = (point: { x: number; y: number }) =>
      editor.getShapeAtPoint(editor.screenToPage(point), { hitInside: true, renderingOnly: true })
    const open = (shape?: TLShape) => {
      if (!shape || editor.isShapeHidden(shape) || editor.getEditingShapeId()) return
      const found = download_for(editor, session, shape)
      if (found) show(found)
    }
    const keys = (event: KeyboardEvent) => {
      if (event.shiftKey && event.key === 'F10') open(editor.getOnlySelectedShape() ?? undefined)
    }
    const right = (event: MouseEvent) => {
      if (event.button === 2) open(at(event))
    }
    canvas.addEventListener('keydown', keys)
    canvas.addEventListener('contextmenu', right)
    let timer = 0
    const stop = contacts_listen({
      began(contact) {
        clearTimeout(timer)
        const { target, serial, type } = contact
        if (!contact.alone || !contact.primary || contact.button !== 0) return
        if (!(target instanceof Element) || !canvas.contains(target)) return
        if (!target.closest('.tl-canvas') || type === 'pen') return
        if (editor.getCurrentToolId() !== 'select' && !contact_for_drawings(editor, type)) return
        const shape = at(contact)
        if (!shape) return
        // Outlast a tap, so lifting after a hold can never also play the video.
        timer = window.setTimeout(() => {
          if (contact_still(serial) && at(contact)?.id === shape.id) open(at(contact))
        }, tap_duration_ms_max + 20)
      },
    })
    return () => {
      clearTimeout(timer)
      stop()
      canvas.removeEventListener('keydown', keys)
      canvas.removeEventListener('contextmenu', right)
    }
  }, [editor, session])
  return file && <DownloadSheet file={file} close={() => show(null)} />
}

// What a held file is, and its Download. It goes as it came, Downloaded, cancelled or put away,
// and its transfer stops with it.
function DownloadSheet({ file, close }: { file: Download; close(): void }) {
  const [owner] = useState(() => atom<Transfer>('download sheet', { kind: 'idle' }))
  const state = useValue(owner)
  const { dialog, leave } = use_dialog(close, false)
  useEffect(() => () => download_cancel(owner.get()), [owner])

  const save = () => download_press(file, owner.get(), (next) => {
    owner.set(next)
    if (next.kind === 'done') leave(close)
  })
  const percent = state.kind === 'loading' ? state.percent : null
  const error = state.kind !== 'failed' ? '' : state.storage
    ? 'This file needs storage. Open the board outside private browsing and check free space.'
    : 'Download stopped. Check the connection and free space, then try again.'
  const size = file.bytes < 1024 * 1024 ? Math.ceil(file.bytes / 1024) + ' KB' :
    (file.bytes / 1024 / 1024).toFixed(1) + ' MB'
  return (
    <dialog className="rail__confirm" aria-label="Download file" {...dialog}>
      <h3>{file.name}</h3>
      <p role="status">{error || (percent === null ? size : 'Downloading ' + percent + '%')}</p>
      <div className="sheet-foot">
        <Button kind="quiet" onClick={() => leave(close)}>Cancel</Button>
        <Button kind="main" disabled={percent !== null} onClick={save}>
          {state.kind === 'waiting' ? 'Save' : 'Download'}
        </Button>
      </div>
    </dialog>
  )
}

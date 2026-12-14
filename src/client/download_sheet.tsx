import { useEffect, useRef, useState } from 'react'
import type { Editor, TLShape } from 'tldraw'
import { Button } from './button'
import { contacts_listen, contact_still, tap_duration_ms_max } from './contacts'
import { download_for, prepare, StorageUnavailable, type Download } from './download'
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

type Ready = Awaited<ReturnType<typeof prepare>>

function deliver(ready: Ready, name: string) {
  const link = document.createElement('a')
  link.download = name
  link.href = URL.createObjectURL(ready.blob)
  link.click()
  // The browser opens the file asynchronously, after this sheet has closed.
  window.setTimeout(() => {
    URL.revokeObjectURL(link.href)
    void ready.discard()
  }, 60_000)
}

function DownloadSheet({ file, close }: { file: Download; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const waiting = useRef<Ready | null>(null)
  const [percent, progress] = useState<number | null>(null)
  const [error, fail] = useState('')
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => {
      active.current?.abort()
      void waiting.current?.discard()
      element.close()
    }
  }, [])

  async function save() {
    if (waiting.current) {
      deliver(waiting.current, file.name)
      waiting.current = null
      return close()
    }
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    fail('')
    progress(0)
    try {
      const ready = await prepare(file, { signal, progress })
      if (signal.aborted) return await ready.discard()
      // A slow transfer can outlast the browser's permission from the first press.
      if (navigator.userActivation?.isActive === false) {
        waiting.current = ready
        return progress(null)
      }
      deliver(ready, file.name)
      close()
    } catch (error) {
      if (signal.aborted) return
      active.current = null
      progress(null)
      fail(error instanceof StorageUnavailable
        ? 'This file needs storage. Open the board outside private browsing and check free space.'
        : 'Download stopped. Check the connection and free space, then try again.')
    }
  }

  const size = file.bytes < 1024 * 1024 ? Math.ceil(file.bytes / 1024) + ' KB' :
    (file.bytes / 1024 / 1024).toFixed(1) + ' MB'
  return (
    <dialog ref={dialog} className="rail__confirm" aria-label="Download file"
      onCancel={close} onKeyDown={(event) => event.stopPropagation()}>
      <h3>{file.name}</h3>
      <p role="status">{error || (percent === null ? size : 'Downloading ' + percent + '%')}</p>
      <div className="sheet-foot">
        <Button kind="quiet" onClick={close}>Cancel</Button>
        <Button kind="main" disabled={percent !== null} onClick={save}>
          {waiting.current ? 'Save' : 'Download'}
        </Button>
      </div>
    </dialog>
  )
}

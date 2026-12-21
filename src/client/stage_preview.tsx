// A preview is the room's existing hash-checked image at rest, not a second editor. Keep at
// most one decoded image in this page, only during this open. Nothing enters browser storage.
import { useEffect, useState, type MutableRefObject } from 'react'
import type { Editor } from 'tldraw'
import { board_query } from '../shared/board_session'
import {
  document_hash_pattern,
  header_document_hash,
  path_stage_preview,
} from '../shared/constants'
import { Notice } from './notice'
import { preview_request } from './preview_request'
import { preview_cache } from './stage_preview_cache'
import { Button } from './button'

function use_first_paint(editor: Editor | null) {
  const [painted, set_painted] = useState(false)
  useEffect(() => {
    if (!editor) return

    const watch = () => {
      if (editor.getContainer().querySelector('.surface__pending')) {
        frame = requestAnimationFrame(watch)
        return
      }
      frame = requestAnimationFrame(() => set_painted(true))
    }
    let frame = requestAnimationFrame(watch)
    return () => cancelAnimationFrame(frame)
  }, [editor])

  return painted
}

export function use_stage_preview(
  session: string,
  editor: Editor | null,
  hash: MutableRefObject<string | undefined>,
  failed: (reason: string) => void,
  enabled: boolean,
) {
  const painted = use_first_paint(editor)
  type Preview = { phase: 'opening' } | { phase: 'showing'; session: string; url: string }
  const [preview, show] = useState<Preview>({ phase: 'opening' })

  useEffect(() => {
    if (!enabled || painted) return

    const abort = new AbortController()
    const deadline = window.setTimeout(() => abort.abort(), 5000)
    let object_url = ''
    const cached = preview_cache.candidate(session)
    const read = async (response: Response) => {
      if (abort.signal.aborted) return

      if (response.status === 412) return failed('The board server changed. Reload to reconnect.')

      const current = response.headers.get(header_document_hash)

      const reuse = response.status === 304 && current === cached?.hash

      if (!reuse) preview_cache.forget(session)

      if ((!reuse && !response.ok) || !current || !document_hash_pattern.test(current)) return

      hash.current = current

      if (response.status === 204) return

      const image = reuse && cached ? cached.png : await response.blob()

      if (abort.signal.aborted || image.type !== 'image/png') return

      preview_cache.remember(session, current, image)
      object_url = URL.createObjectURL(image)
      show({ phase: 'showing', session, url: object_url })
    }

    // A missing preview never delays or restarts the authoritative socket.
    const init = {
      headers: cached ? { 'if-none-match': `W/"${cached.hash}"` } : undefined,
      cache: 'no-store' as const,
      signal: abort.signal,
    }
    void preview_request(`${path_stage_preview}?${board_query(session)}`, init, read)
      .catch(() => {
        // Offline, aborted or unavailable: the bounded sync attempt owns recovery.
      })
      .finally(() => window.clearTimeout(deadline))
    return () => {
      window.clearTimeout(deadline)
      abort.abort()

      if (object_url) URL.revokeObjectURL(object_url)
    }
  }, [session, painted, hash, failed, enabled])

  if (painted || preview.phase === 'opening' || preview.session !== session) return ''
  return preview.url
}

export function OpenFailure({ text }: { text: string }) {
  return (
    <div className="notice" role="status">
      {text}
      <Button kind="action" className="notice__reload" onClick={() => window.location.reload()}>
        Reload board
      </Button>
    </div>
  )
}

export function StageOpening({ url, failed }: { url: string; failed: (text: string) => void }) {
  useEffect(() => {

    // An initial connection gets one bounded window for the SDK's automatic reconnects.
    // On failure the parent releases it. Never time out a board that has already opened.
    const timer = window.setTimeout(
      () => failed('Could not sync. Check the connection to the computer.'),
      30_000,
    )
    return () => window.clearTimeout(timer)
  }, [failed])

  return url ? <StagePreview url={url} /> : <Notice text="Opening the board" />
}

export function StagePreview({ url }: { url: string }) {
  return (
    <div className="stage-preview">
      <img alt="Drawing preview" src={url} />
      <span role="status">Connecting to live board…</span>
    </div>
  )
}

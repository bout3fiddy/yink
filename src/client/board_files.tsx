// Every file on the board, one press away: a button in the corner, beside Chat, with a count of
// the files this screen has not yet seen, opening the list. Each row says what the file is and
// which page it is on; pressing its name goes there, its icon downloads it. Where a file is seen
// is this screen's own, kept in its storage.

import './board_files.css'
import { useContext, useEffect, useRef, useState } from 'react'
import { useValue, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { download_for, downloadable, type Download } from './download'
import { FileGlyph, FileIconAction, FileLineSaid, file_title } from './file_card'
import { icon_file_down } from './icons'
import { PlaceGo } from './place_go'
import { Button } from './button'

type BoardFile = {
  readonly id: TLShapeId
  readonly file: Download
  readonly page: string
}

// A board holds at most 1,024 pictures; the seen list keeps no more than that.
const seen_max = 1024

function files_of(editor: Editor, session: string): BoardFile[] {
  const files: BoardFile[] = []

  for (const page of editor.getPages()) {
    for (const id of editor.getPageShapeIds(page.id)) {
      const shape = editor.getShape(id) as TLShape | undefined

      if (!downloadable(shape) || editor.isShapeHidden(shape!)) continue

      const file = download_for(editor, session, shape!)

      if (file !== null) files.push({ id, file, page: page.name })
    }
  }

  return files
}

const seen_key = (session: string) => 'yink-files-seen-' + session

function seen_read(session: string): Set<string> | null {
  try {
    const kept = JSON.parse(localStorage.getItem(seen_key(session)) ?? 'null')
    return Array.isArray(kept) ? new Set(kept.filter((src) => typeof src === 'string')) : null
  } catch {
    return null
  }
}

function seen_write(session: string, files: readonly BoardFile[]) {
  const srcs = files.slice(-seen_max).map(({ file }) => file.src)
  assert(srcs.length <= seen_max, 'the seen list is bounded')

  try {
    localStorage.setItem(seen_key(session), JSON.stringify(srcs))
  } catch {
    // Storage refused: every file stays new until it is allowed.
  }
}

export function BoardFiles({ editor, session }: { editor: Editor; session: string }) {
  const files = useValue('board files', () => files_of(editor, session), [editor, session])
  const [seen, seen_set] = useState<Set<string> | null>(() => seen_read(session))
  const [open, open_set] = useState(false)
  // The first time a screen opens a board, what is there already is not news.
  useEffect(() => {
    if (seen !== null || files.length === 0) return

    seen_write(session, files)
    seen_set(new Set(files.map(({ file }) => file.src)))
  }, [seen, files, session])
  useEffect(() => {
    if (!open) return

    seen_write(session, files)
    seen_set(new Set(files.map(({ file }) => file.src)))
  }, [open, files, session])

  if (files.length === 0) return null

  const unseen = seen === null ? 0 : files.filter(({ file }) => !seen.has(file.src)).length
  return (
    <div className="board-files">
      <button
        type="button"
        className="board-files__button"
        aria-expanded={open}
        aria-label={'Files on this board' + (unseen > 0 ? ', ' + unseen + ' new' : '')}
        onClick={() => open_set(!open)}
      >
        {icon_file_down}
        {unseen > 0 && (
          <span className="board-files__count" aria-hidden="true">
            {unseen > 9 ? '9+' : unseen}
          </span>
        )}
      </button>
      {open && <FilesList files={files} close={() => open_set(false)} />}
    </div>
  )
}

function FilesList({ files, close }: { files: readonly BoardFile[]; close: () => void }) {
  const list = useRef<HTMLDivElement>(null)
  const go = useContext(PlaceGo)
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target?.closest('.board-files')) close()
    }
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', keys)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', keys)
    }
  }, [close])
  return (
    <div ref={list} className="board-files__list" role="dialog" aria-label="Files on this board">
      <div className="board-files__head">
        <h2>Files on this board</h2>
        <span>{files.length}</span>
      </div>
      <ul>
        {files.map(({ id, file, page }) => (
          <li key={id} className="file-line">
            <Button
              kind="row"
              className="board-files__go"
              aria-label={'Show on the board: ' + file_title(file)}
              onClick={() => {
                if (go?.({ ids: [id] })) close()
              }}
            >
              <FileGlyph type={file.type} small />
              <span className="file-line__words">
                <span className="file-line__name">{file_title(file)}</span>
                <FileLineSaid file={file} where={'on ' + page} />
              </span>
            </Button>
            <FileIconAction file={file} />
          </li>
        ))}
      </ul>
    </div>
  )
}

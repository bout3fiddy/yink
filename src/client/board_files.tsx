// The files shared on the board: its PDFs and videos, never the pictures pasted or drawn in. A
// row in the list of boards opens them (`session_rail.tsx`), on every board so it is found
// before the first file comes, with a count of those this screen has not yet seen; they lie in
// a sheet, grouped by page, each a likeness, a name, a size and Download. Pressing a name goes
// to the file on the board. Where a file is seen is this screen's own, kept in its storage.

import './board_files.css'
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { atom, useValue, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { pdf_hash } from '../shared/artifact'
import { download_for, type Download } from './download'
import { FileGlyph, FileIconAction, FileLineSaid, file_title } from './file_card'
import { PlaceGo } from './place_go'
import { Button } from './button'

type BoardFile = { readonly id: TLShapeId; readonly file: Download }
type PageFiles = { readonly page: string; readonly files: readonly BoardFile[] }

// What the open board holds, for the row in the list of boards, and whether the sheet is open.
export type FilesNow = { readonly count: number; readonly unseen: number }
const files_now = atom<FilesNow | null>('board files now', null)
const files_open = atom<boolean>('board files open', false)

export const use_board_files = () => useValue('board files', () => files_now.get(), [])
export const board_files_show = () => files_open.set(true)

// A board holds at most 1,024 pictures and videos; the seen list keeps no more than that.
const seen_max = 1024

// A file shared on the board: a PDF or a video. A picture is drawing, not a file.
export const shared_file = (shape: TLShape | undefined) =>
  shape !== undefined && (shape.type === 'video' || pdf_hash(shape) !== null)

function files_of(editor: Editor, session: string): PageFiles[] {
  const pages: PageFiles[] = []

  for (const page of editor.getPages()) {
    const files: BoardFile[] = []

    for (const id of editor.getPageShapeIds(page.id)) {
      const shape = editor.getShape(id)

      if (!shared_file(shape) || editor.isShapeHidden(shape!)) continue

      const file = download_for(editor, session, shape!)

      if (file !== null) files.push({ id, file })
    }

    if (files.length > 0) pages.push({ page: page.name, files })
  }

  return pages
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

function seen_write(session: string, srcs: readonly string[]): Set<string> {
  const kept = srcs.slice(-seen_max)
  assert(kept.length <= seen_max, 'the seen list is bounded')

  try {
    localStorage.setItem(seen_key(session), JSON.stringify(kept))
  } catch {
    // Storage refused: every file stays new until it is allowed.
  }

  return new Set(kept)
}

// The open board's files: told to the list of boards, and shown in a sheet when asked for.
export function BoardFiles({ editor, session }: { editor: Editor; session: string }) {
  const pages = useValue('board files', () => files_of(editor, session), [editor, session])
  const open = useValue('board files open', () => files_open.get(), [])
  const [seen, seen_set] = useState<Set<string> | null>(() => seen_read(session))
  const srcs = pages.flatMap(({ files }) => files.map(({ file }) => file.src))
  const key = srcs.join(' ')
  // The first time a screen opens a board, what is there already is not news; once the sheet
  // has been open, nothing in it is.
  useEffect(() => {
    if ((seen === null && srcs.length > 0) || open) seen_set(seen_write(session, srcs))
  }, [seen === null, open, key, session])
  const unseen = seen === null ? 0 : srcs.filter((src) => !seen.has(src)).length
  useEffect(() => {
    files_now.set({ count: srcs.length, unseen })
  }, [srcs.length, unseen])
  useEffect(
    () => () => {
      files_now.set(null)
      files_open.set(false)
    },
    [],
  )

  if (!open) return null

  return <FilesSheet pages={pages} close={() => files_open.set(false)} />
}

function FilesSheet({ pages, close }: { pages: readonly PageFiles[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const go = useContext(PlaceGo)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  const named = pages.length > 1
  return (
    <dialog
      ref={dialog}
      className="rail__confirm board-files"
      aria-label="Files on this board"
      onCancel={close}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h3>Files on this board</h3>
      {pages.length === 0 && <p className="board-files__none">No files here now.</p>}
      {pages.map(({ page, files }) => (
        <section key={page} aria-label={named ? page : undefined}>
          {named && <h4>{page}</h4>}
          <ul>
            {files.map(({ id, file }) => (
              <li key={id} className="file-line">
                <Button
                  kind="row"
                  className="board-files__go"
                  aria-label={'Show on the board: ' + file_title(file)}
                  onClick={() => {
                    close()
                    go?.({ ids: [id] })
                  }}
                >
                  <FileGlyph type={file.type} small />
                  <span className="file-line__words">
                    <span className="file-line__name">{file_title(file)}</span>
                    <FileLineSaid file={file} />
                  </span>
                </Button>
                <FileIconAction file={file} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      <div className="sheet-foot">
        <span />
        <Button kind="quiet" onClick={close}>
          Done
        </Button>
      </div>
    </dialog>
  )
}

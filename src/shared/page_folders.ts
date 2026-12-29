// A board's pages in folders, as a file system one level deep: a folder is a name over some of
// the board's pages, and a page is in one folder or in none. It is the board's, so every screen
// and every device sees the same folders. A folder is a label only: deleting it never deletes a
// page, whose pages then stand at the top, with those in no folder.
//
// Kept in the board's own document, where tldraw syncs it: the folders in their order on the
// document's meta, and each page's folder, with its place among that folder's pages, on the
// page's own meta. Two devices moving two pages at once each keep their move, as each page is
// its own record. A page that names a folder no longer listed, as one moved in on one device
// while the folder was deleted on another, stands at the top: what a screen shows is derived
// from both, never kept as a second copy (formal/PageFolders.tla).

import { assert } from './assert'
import { page_name_clean, pages_max } from './page_name'

// A board holds no more folders than pages: a folder holds at least one, or is about to.
export const folders_max = pages_max
export const folder_id_pattern = /^[0-9a-f]{16}$/

// Where they are kept: the document's meta, and each page's.
export const folders_key = 'folders'
export const page_folder_key = 'folder'
export const page_place_key = 'folder_place'

export type PageFolder = { readonly id: string; readonly name: string }

// A page as the folders read it: tldraw's own record, oldest first.
export type FolderPage = {
  readonly id: string
  readonly meta?: Readonly<Record<string, unknown>>
}

export type FolderShown = PageFolder & { readonly pages: readonly string[] }

// What a screen shows: the folders in their order, each with its pages, then the pages in no
// folder. Every page of the board is in it exactly once.
export type FolderTree = {
  readonly folders: readonly FolderShown[]
  readonly loose: readonly string[]
}

// Where one page is filed: its folder, or none, and its place there.
export type PageFiling = {
  readonly id: string
  readonly folder: string | null
  readonly place: number
}

// The folders as the document keeps them. It is synced data, and may be damaged or written by
// an older build: anything that is not a folder is passed by, and a folder listed twice is
// listed once.
export function folders_read(meta: unknown): readonly PageFolder[] {
  const listed = (meta as Record<string, unknown> | null | undefined)?.[folders_key]

  if (!Array.isArray(listed)) return []

  const folders: PageFolder[] = []

  for (const value of listed.slice(0, folders_max)) {
    const folder = value as Partial<PageFolder> | null
    const id = folder?.id
    const name = typeof folder?.name === 'string' ? page_name_clean(folder.name) : null

    if (typeof id !== 'string' || !folder_id_pattern.test(id) || name === null) continue

    if (!folders.some((one) => one.id === id)) folders.push({ id, name })
  }

  assert(folders.length <= folders_max, 'the folders read are bounded')
  assert(new Set(folders.map((one) => one.id)).size === folders.length, 'each folder once')
  return folders
}

// The folder a page names, if it is one listed, and its place there.
function page_filed(page: FolderPage, listed: ReadonlySet<string>) {
  const named = page.meta?.[page_folder_key]
  const place = page.meta?.[page_place_key]
  const folder = typeof named === 'string' && listed.has(named) ? named : null
  const placed = typeof place === 'number' && Number.isSafeInteger(place) && place >= 0
  assert(folder === null || folder_id_pattern.test(folder), 'a page is filed in a listed folder')
  assert(!placed || (place as number) >= 0, 'a place is counted from the top')
  return { folder, place: placed ? (place as number) : null }
}

// The tree a screen shows. Within a folder, and at the top, pages with a place come in its
// order; those without, as pages new or filed by an older build, follow in the board's order.
export function folders_tree(
  folders: readonly PageFolder[],
  pages: readonly FolderPage[],
): FolderTree {
  assert(pages.length <= pages_max, 'a board holds a bounded number of pages')
  const listed = new Set(folders.map((one) => one.id))
  const filed = pages.map((page, order) => ({ id: page.id, order, ...page_filed(page, listed) }))
  const ordered = (folder: string | null) =>
    filed
      .filter((page) => page.folder === folder)
      .sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity) || a.order - b.order)
      .map((page) => page.id)
  const tree: FolderTree = {
    folders: folders.map((folder) => ({ ...folder, pages: ordered(folder.id) })),
    loose: ordered(null),
  }
  const shown = tree.loose.length + tree.folders.reduce((n, one) => n + one.pages.length, 0)
  assert(shown === pages.length, 'every page is shown once')
  return tree
}

// The folder a page is in, or null for one at the top.
export function folder_of(tree: FolderTree, page: string): string | null {
  const found = tree.folders.filter((folder) => folder.pages.includes(page))
  assert(found.length <= 1, 'a page is in one folder at most')
  const folder = found[0]?.id ?? null
  assert(folder !== null || tree.loose.includes(page) || !tree_has(tree, page), 'filed or loose')
  return folder
}

// A new folder, last of the folders.
export function folder_added(folders: readonly PageFolder[], folder: PageFolder) {
  assert(folder_id_pattern.test(folder.id), 'a folder has an id')
  assert(!folders.some((one) => one.id === folder.id), 'a new folder is new')
  assert(page_name_clean(folder.name) === folder.name, 'a folder is named as a page is')
  return folders.length >= folders_max ? null : [...folders, folder]
}

export function folder_renamed(folders: readonly PageFolder[], id: string, name: string) {
  assert(page_name_clean(name) === name, 'a folder is named as a page is')
  assert(folder_id_pattern.test(id), 'a folder is renamed by its id')
  const renamed = folders.map((one) => (one.id === id ? { id, name } : one))
  assert(renamed.length === folders.length, 'renaming adds or removes no folder')
  return renamed
}

// The folders without one. Its pages are not touched here: named by a folder no longer
// listed, they stand at the top, and `folder_unfiled` says which to file there.
export function folder_removed(folders: readonly PageFolder[], id: string) {
  const kept = folders.filter((one) => one.id !== id)
  assert(kept.length >= folders.length - 1, 'one folder goes at most')
  assert(!kept.some((one) => one.id === id), 'the folder removed is gone')
  return kept
}

// Whether the tree shows the page anywhere.
function tree_has(tree: FolderTree, page: string): boolean {
  assert(page.length > 0, 'a page has an id')
  const loose = tree.loose.includes(page)
  const filed = tree.folders.some((one) => one.pages.includes(page))
  assert(!(loose && filed), 'a page is at the top or in a folder, not both')
  return loose || filed
}

// Where each page of the tree is filed, top first in each list.
export function tree_filings(tree: FolderTree): PageFiling[] {
  const filings = [
    ...tree.folders.flatMap((folder) =>
      folder.pages.map((id, place) => ({ id, folder: folder.id, place })),
    ),
    ...tree.loose.map((id, place) => ({ id, folder: null, place })),
  ]
  assert(new Set(filings.map((one) => one.id)).size === filings.length, 'a page is filed once')
  return filings
}

// The pages whose filing differs between two trees: what a move writes.
export function filings_changed(before: FolderTree, after: FolderTree): PageFiling[] {
  const was = new Map(tree_filings(before).map((one) => [one.id, one]))
  const changed = tree_filings(after).filter((one) => {
    const old = was.get(one.id)
    return old === undefined || old.folder !== one.folder || old.place !== one.place
  })
  assert(changed.length <= was.size || was.size === 0, 'only pages of the board change')
  return changed
}

// A page's meta with its filing, keeping whatever else it holds.
export function page_meta_filed(
  meta: Readonly<Record<string, unknown>> | undefined,
  filing: Pick<PageFiling, 'folder' | 'place'>,
): Record<string, unknown> {
  assert(filing.folder === null || folder_id_pattern.test(filing.folder), 'a folder by its id')
  assert(Number.isSafeInteger(filing.place) && filing.place >= 0, 'a place is counted')
  const next: Record<string, unknown> = { ...meta, [page_place_key]: filing.place }

  if (filing.folder === null) delete next[page_folder_key]
  else next[page_folder_key] = filing.folder

  assert((page_folder_key in next) === (filing.folder !== null), 'the top names no folder')
  return next
}

// The document's meta with these folders, keeping whatever else it holds.
export function document_meta_with(
  meta: Readonly<Record<string, unknown>> | undefined,
  folders: readonly PageFolder[],
): Record<string, unknown> {
  assert(folders.length <= folders_max, 'the folders kept are bounded')
  assert(folders.every((one) => folder_id_pattern.test(one.id)), 'each folder has an id')
  return { ...meta, [folders_key]: folders.map(({ id, name }) => ({ id, name })) }
}

// The pages of a removed folder, filed at the top after those already there, in its order.
export function folder_unfiled(tree: FolderTree, id: string): PageFiling[] {
  const folder = tree.folders.find((one) => one.id === id)
  assert(folder !== undefined, 'a folder removed was listed')
  const after = tree.loose.length
  const unfiled = folder.pages.map((page, n) => ({ id: page, folder: null, place: after + n }))
  assert(unfiled.length === folder.pages.length, 'every page of the folder is kept')
  return unfiled
}

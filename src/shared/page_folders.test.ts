import { describe, expect, test } from 'bun:test'
import {
  document_meta_with,
  filings_changed,
  folder_added,
  folder_of,
  folder_removed,
  folder_renamed,
  folder_unfiled,
  folders_max,
  folders_read,
  folders_tree,
  page_meta_filed,
  type FolderPage,
} from './page_folders'

const home = { id: 'a'.repeat(16), name: 'Home' }
const chat = { id: 'b'.repeat(16), name: 'Chat' }
const page = (id: string, folder?: string, place?: number): FolderPage => ({
  id,
  meta: {
    ...(folder !== undefined && { folder }),
    ...(place !== undefined && { folder_place: place }),
  },
})

describe('page folders', () => {
  test('every page shows once: in its folder, or at the top with no heading', () => {
    const pages = [page('page:1', home.id), page('page:2'), page('page:3')]
    const tree = folders_tree([home, chat], pages)
    expect(tree.folders.map((one) => one.pages)).toEqual([['page:1'], []])
    expect(tree.loose).toEqual(['page:2', 'page:3'])
    expect(folder_of(tree, 'page:1')).toBe(home.id)
    expect(folder_of(tree, 'page:2')).toBeNull()
  })

  test('a page moved into a folder another device deleted stands at the top', () => {
    const tree = folders_tree([chat], [page('page:1', home.id, 0), page('page:2', chat.id)])
    expect(tree.loose).toEqual(['page:1'])
    expect(tree.folders[0]!.pages).toEqual(['page:2'])
  })

  test('pages come in their places, then the rest in the board’s order', () => {
    const pages = [page('page:1', home.id), page('page:2', home.id, 1), page('page:3', home.id, 0)]
    expect(folders_tree([home], pages).folders[0]!.pages).toEqual(['page:3', 'page:2', 'page:1'])
  })

  test('damaged folders are passed by, and one listed twice is listed once', () => {
    const meta = { folders: [home, home, { id: 'x', name: 'Bad' }, { id: chat.id }, 7, null] }
    expect(folders_read(meta)).toEqual([home])
    expect(folders_read({ folders: 'nope' })).toEqual([])
    expect(folders_read(undefined)).toEqual([])
  })

  test('a board holds no more folders than pages', () => {
    let folders = [home]
    for (let n = 1; n < folders_max; n++) {
      folders = folder_added(folders, { id: n.toString(16).padStart(16, '0'), name: `F ${n}` })!
    }
    expect(folders.length).toBe(folders_max)
    expect(folder_added(folders, { id: 'c'.repeat(16), name: 'One more' })).toBeNull()
  })

  test('deleting a folder keeps its pages, at the top after those there', () => {
    const pages = [page('page:1', home.id), page('page:2'), page('page:3', home.id)]
    const tree = folders_tree([home], pages)
    expect(folder_unfiled(tree, home.id)).toEqual([
      { id: 'page:1', folder: null, place: 1 },
      { id: 'page:3', folder: null, place: 2 },
    ])
    expect(folder_removed([home, chat], home.id)).toEqual([chat])
  })

  test('a move writes only the pages it changed, keeping what else the meta holds', () => {
    const pages = [page('page:1'), page('page:2')]
    const before = folders_tree([home], pages)
    const after = { folders: [{ ...home, pages: ['page:2'] }], loose: ['page:1'] }
    expect(filings_changed(before, after)).toEqual([{ id: 'page:2', folder: home.id, place: 0 }])
    const meta = page_meta_filed({ started_ms: 5, folder: home.id }, { folder: null, place: 3 })
    expect(meta).toEqual({ started_ms: 5, folder_place: 3 })
  })

  test('the document keeps its other meta beside the folders', () => {
    const meta = document_meta_with({ controls: [1] }, folder_renamed([home], home.id, 'Start'))
    expect(meta).toEqual({ controls: [1], folders: [{ id: home.id, name: 'Start' }] })
  })
})

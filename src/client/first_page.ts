import { TLINSTANCE_ID, type TLPageId, type TLStore } from 'tldraw'
import type { Role } from '../shared/constants'
import { board_loading } from './board_loading'
import { kept_page, page_opening, pages_listed } from './board_pages'

type StorageRead = () => Pick<Storage, 'getItem'> | null
const prepared = new WeakSet<TLStore>()

export function pen_page(store: TLStore, session: string, storage: StorageRead) {
  return board_loading(store)?.front() ?? kept_page(storage, session)
}

// The SDK starts on the oldest page. Its first geometry pass precedes onMount,
// so even a page that never appears could lay out hundreds of long notes.
// Change only this store's local instance, once. A reconnect keeps the current
// page. The editor still checks the opening against the live pages on mount.
export function prepare_page(
  store: TLStore,
  screen: Role | 'guest',
  session: string,
  storage: StorageRead = () => window.localStorage,
) {
  if (screen === 'guest' || prepared.has(store)) return
  const instance = store.get(TLINSTANCE_ID)
  if (!instance) return

  prepared.add(store)
  const pages = store.query.records('page').get()
  if (pages.length <= 1) return
  const front = screen === 'draw' ? pen_page(store, session, storage) : null
  const opening = page_opening(pages_listed(pages, null), front) as TLPageId
  if (opening === instance.currentPageId) return
  store.put([{ ...instance, currentPageId: opening }])
}

import { expect, test } from 'bun:test'
import {
  atom, createTLSchema, createTLStore, PageRecordType, TLINSTANCE_ID, type IndexKey,
} from 'tldraw'
import { loadings } from './board_loading'
import { prepare_page } from './first_page'

const first = PageRecordType.createId('first')
const last = PageRecordType.createId('last')
const gone = PageRecordType.createId('gone')

for (const role of ['stage', 'draw', 'guest'] as const) {
  test(role + ' starts on the page it will show before any layout', () => {
    for (const front of [null, first, last]) {
      for (const kept of [null, first, last, gone]) {
        const store = createTLStore({ schema: createTLSchema() })
        const page = (id: typeof first, index: string) =>
          PageRecordType.create({ id, index: index as IndexKey, name: 'Page' })
        store.put([page(last, 'a2'), page(first, 'a1')])
        // The pinned sync client runs this hook on every initial connection.
        ;(store as unknown as { ensureStoreIsUsable(): void }).ensureStoreIsUsable()
        const current = () => store.get(TLINSTANCE_ID)!.currentPageId
        expect(current()).toBe(first)
        const before = store.getStoreSnapshot('document')
        const storage = () => ({ getItem: () => kept })
        loadings.set(store, { front: () => front, whole: atom('whole', !front), finish() {} })

        prepare_page(store, role, 'test', storage)
        const pen = front ?? (kept === first ? first : last)
        const opening = role === 'guest' ? first : role === 'stage' ? last : pen
        expect(current()).toBe(opening)
        expect(store.getStoreSnapshot('document')).toEqual(before)

        // Reconnecting this store cannot turn back from a manual choice.
        const other = opening === first ? last : first
        store.update(TLINSTANCE_ID, (instance) => ({ ...instance, currentPageId: other }))
        prepare_page(store, role, 'test', storage)
        expect(current()).toBe(other)
        store.dispose()
      }
    }
  })
}

import { strict as assert } from 'node:assert'
import { send_prepare } from '../src/client/chat_delivery'
import {
  draft_remote_apply,
  request_returned,
  slot_get,
  slot_keep,
  slot_release,
  slot_text_append,
} from '../src/client/composer_slots'
import { compare, type Machine } from './edges'

// This adapter runs in its own Bun process. The backing storage is private to
// one replay. Reload releases both slots and forces the production decoder.
function composers(words: string): Machine {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  const page = { localStorage: storage, sessionStorage: storage }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page })
  const board = 'default'
  let lane = 1
  const get = (index: number) => slot_get(board, index === 1 ? 'Moss' : 'Pip')
  function reload() {
    slot_release(get(1))
    slot_release(get(2))
  }
  function type(index: number, text: string) {
    const slot = get(index)
    slot_keep(slot, { ...slot.view.draft, text })
  }
  function send() {
    const slot = get(lane)
    const draft = slot.view.draft
    assert(!draft.pending)
    slot_keep(slot, { ...draft, text: '', pending: send_prepare(lane === 1 ? '@Moss ' + draft.text : draft.text) })
  }
  function confirm(index: number) {
    const slot = get(index)
    slot_keep(slot, { ...slot.view.draft, pending: null })
  }
  type(1, 'draw first')
  type(2, 'second')
  return {
    close() {
      reload()
      Reflect.deleteProperty(globalThis, 'window')
    },
    read() {
      const first = get(1).view.draft
      const other = get(2).view.draft
      if (first.pending) assert.equal(first.pending.text, '@Moss draw first')
      if (other.pending) assert.equal(other.pending.text, 'second')
      const field = first.text === 'draw first\n\n' + words ? 'both'
        : first.text === words ? 'later' : first.text === 'draw first' ? 'first' : first.text
      return { lane, field, pending: !!first.pending, sibling: other.text, second: !!other.pending }
    },
    actions: {
      Switch() { lane = 3 - lane },
      Send: send,
      SendOther: send,
      Later: () => type(1, words),
      QuickFail: () => slot_text_append(board, 'Moss', words),
      Remote: () => draft_remote_apply(board, 'Moss', 'remote'),
      Confirm: () => confirm(1),
      ConfirmOther: () => confirm(2),
      Return() {
        const slot = get(lane)
        const field = slot.view.draft
        slot_keep(slot, request_returned(field, field.pending!, 'draw first'))
      },
      Reload: reload,
    },
  }
}

// Replay every transition with distinct words and a suffix of the sent message.
for (const words of ['later', 'first']) {
  await compare('Composers', () => composers(words))
}

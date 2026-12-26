// The keyboard of a person at a page, and what they paste. Words arrive as a browser brings them:
// key by key, by dictation all at once, or first as a guess that is then settled.

import type { PageWindow } from './dom'
import type { Hand, Held } from './hand'

type Field = HTMLInputElement | HTMLTextAreaElement

const by_key = 'button,a[href],summary,[type="checkbox"],[type="radio"]'
// Inputs into which nobody writes words.
const wordless = /^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/
const field_is = (element: Element): element is Field => element.tagName === 'TEXTAREA' ||
  (element.tagName === 'INPUT' && !wordless.test((element as HTMLInputElement).type))

export class Keys {
  constructor(private readonly hand: Hand) {}

  private get window(): PageWindow {
    return this.hand.page.window
  }

  private get active(): HTMLElement | null {
    return this.hand.document.activeElement as HTMLElement | null
  }

  private key_event(
    name: string, key: string, more: object = {}, coded: number | null = null,
  ): Event {
    const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key === ' ' ? 'Space' : key
    const { window } = this
    const event = new window.KeyboardEvent(name, {
      key, code, bubbles: true, cancelable: true, composed: true, ...more,
    }) as unknown as Event
    const number = coded ?? { Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ' ': 32 }[key] ??
      (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0)
    for (const at of ['keyCode', 'which']) Object.defineProperty(event, at, { value: number })
    if (name === 'keypress') {
      Object.defineProperty(event, 'charCode', { value: key.charCodeAt(0) })
    }
    return event
  }

  // One key, with what a browser does for it when the page does not.
  async key(key: string, held: Held = {}): Promise<boolean> {
    if (key === 'Enter' || (key === ' ' && this.active !== null && !field_is(this.active))) {
      const { page, document } = this.hand
      page.device.screens.on_act?.(page, document.activeElement)
    }
    return this.hand.act(() => {
      const target = this.active ?? this.hand.document.body
      const apart = held.metaKey || held.ctrlKey || held.altKey
      const plain = !apart && !held.shiftKey
      const press = this.presses(target, key) ? this.hand.page.taps.begins(target, 'key') : null
      const work = () => this.hand.page.taps.by_browser(press, () => target.click())
      const free = target.dispatchEvent(this.key_event('keydown', key, held))
      const native = free && !apart && target.matches(by_key)
      if (native && key === 'Enter' && target.tagName !== 'INPUT') work()
      else if (free && !apart) this.done_by_browser(target, key, held.shiftKey ?? false)
      const to = target.isConnected ? target : this.active ?? this.hand.document.body
      const lifted = to.dispatchEvent(this.key_event('keyup', key, held))
      // Space works a button as it comes up.
      if (native && key === ' ' && lifted && to === target && !target.matches('a')) work()
      // What is no button of the browser's does its work for a key by itself, and says it did.
      const own = !free && !target.matches(by_key)
      press?.ends(plain && !own ? 1 : null, plain ? '' : 'with another key')
    })
  }

  // What the keyboard is on is pressed by these keys, a link by Enter alone.
  private presses(target: HTMLElement, key: string): boolean {
    if (target.matches(':disabled,[aria-disabled="true"]')) return false
    return key === 'Enter' && target.matches(`${by_key},[role="button"]`) ||
      key === ' ' && target.matches('button,summary,[role="button"]:not(a)')
  }

  // The browser itself closes what lies over the whole page, unless the page wants to do it.
  private dialog_left(): void {
    const { window } = this
    const dialog = [...this.hand.document.querySelectorAll('dialog[open]')].at(-1) as
      HTMLDialogElement | undefined
    if (dialog === undefined) return
    const event = new window.Event('cancel', { cancelable: true }) as unknown as Event
    if (dialog.dispatchEvent(event)) dialog.close()
  }

  private done_by_browser(target: HTMLElement, key: string, shift: boolean): void {
    if (key === 'Escape') return this.dialog_left()
    if (target.matches(by_key)) {
      if (key === 'Tab') this.next(shift)
      return
    }
    if (key === 'Enter' && target.tagName === 'INPUT') {
      const { form } = target as HTMLInputElement
      if (form !== null) form.requestSubmit()
      return
    }
    if (key === 'Tab') return this.next(shift)
    if (key === 'Enter') return this.insert('\n', 'insertLineBreak')
    if (key === 'Backspace') return this.remove()
    if (key.length === 1) this.insert(key, 'insertText', true)
  }

  private next(back: boolean): void {
    const all = [...this.hand.document.querySelectorAll('input,textarea,[tabindex="0"],button')]
      .filter((one) => this.hand.look().drawn(one)) as HTMLElement[]
    const at = all.indexOf(this.active as HTMLElement)
    all.at((at + (back ? -1 : 1)) % Math.max(1, all.length))?.focus()
  }

  // Puts words where the keyboard is.
  private insert(text: string, how: string, pressed = false, composing = false): void {
    const { active, window } = this
    if (active === null) return
    if (pressed && !active.dispatchEvent(this.key_event('keypress', text))) return
    const given = { data: text, inputType: how, bubbles: true, cancelable: true, composed: true,
      isComposing: composing }
    const before = new window.InputEvent('beforeinput', given) as unknown as Event
    if (!active.dispatchEvent(before) && !composing) return
    if (field_is(active)) this.field_write(active, text)
    else if (active.isContentEditable) this.words_write(active, text)
    else return
    active.dispatchEvent(new window.InputEvent('input', { ...given, cancelable: false }) as
      unknown as Event)
  }

  // As a browser does it, past what a library lays over the field's value.
  private value_set(field: Field, value: string): void {
    const { HTMLInputElement, HTMLTextAreaElement } = this.window
    const { prototype } = field.tagName === 'INPUT' ? HTMLInputElement : HTMLTextAreaElement
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value)
  }

  private field_write(field: Field, text: string): void {
    const start = field.selectionStart ?? field.value.length
    const end = field.selectionEnd ?? start
    const room = field.maxLength >= 0
      ? Math.max(0, field.maxLength - field.value.length + end - start) : Infinity
    const line = field.tagName === 'INPUT' ? text.replace(/[\r\n]+/g, ' ') : text
    const put = line.slice(0, room)
    this.value_set(field, field.value.slice(0, start) + put + field.value.slice(end))
    try {
      field.setSelectionRange(start + put.length, start + put.length)
    } catch {
      // A field of another kind, such as a date, has no place in it.
    }
  }

  private words_write(at: HTMLElement, text: string): void {
    const { document } = this.hand
    const selection = document.getSelection()!
    if (selection.rangeCount === 0 || !at.contains(selection.anchorNode)) {
      const range = document.createRange()
      range.selectNodeContents(at.querySelector('p:last-of-type') ?? at)
      range.collapse(false)
      selection.removeAllRanges()
      selection.addRange(range)
    }
    const range = selection.getRangeAt(0)
    range.deleteContents()
    const { startContainer: node, startOffset } = range
    if (node.nodeType === 3) {
      const held = node as Text
      held.data = held.data.slice(0, startOffset) + text + held.data.slice(startOffset)
      selection.collapse(held, startOffset + text.length)
      return
    }
    const made = document.createTextNode(text)
    const blank = (node as Element).querySelector?.('br')
    if (blank?.parentNode === node) blank.remove()
    node.insertBefore(made, node.childNodes[startOffset] ?? null)
    selection.collapse(made, text.length)
  }

  private remove(): void {
    const { active, window } = this
    if (active === null) return
    const given = { inputType: 'deleteContentBackward', bubbles: true, cancelable: true, data: '' }
    const before = new window.InputEvent('beforeinput', given) as unknown as Event
    if (!active.dispatchEvent(before)) return
    if (field_is(active)) {
      const end = active.selectionEnd ?? active.value.length
      const start = active.selectionStart === end ? Math.max(0, end - 1)
        : active.selectionStart ?? 0
      this.value_set(active, active.value.slice(0, start) + active.value.slice(end))
      active.dispatchEvent(new window.InputEvent('input', given) as unknown as Event)
    }
  }

  // Writes words, in one of the ways a device brings them.
  async write(text: string, how: 'keys' | 'whole' | 'guessed', pace_ms: number): Promise<boolean> {
    if (how === 'whole') return this.hand.act(() => this.insert(text, 'insertText'))
    if (how === 'guessed') return this.guessed(text, pace_ms)
    // Letters by the few: what matters is that there are many turns, not that there are all.
    const step = Math.max(1, Math.ceil(text.length / 8))
    for (let at = 0; at < text.length; at += step) {
      const part = text.slice(at, at + step)
      const done = part.length === 1 ? await this.key(part)
        : await this.hand.act(() => this.insert(part, 'insertText'))
      if (!done) return false
      await this.hand.wait(pace_ms)
    }
    return true
  }

  // As a keyboard for Japanese does, and a voice: a guess stands there first.
  private async guessed(text: string, pace_ms: number): Promise<boolean> {
    const tell = (name: string, data: string) => {
      const { window } = this
      const given = { data, bubbles: true } as object
      this.active?.dispatchEvent(new window.CompositionEvent(name, given) as unknown as Event)
    }
    await this.hand.act(() => tell('compositionstart', ''))
    await this.hand.wait(pace_ms)
    // Whoever has such a keyboard settles the guess with Enter, which is not meant for the page.
    // Safari tells of it only after the end, and by its number alone.
    const { faults: { prng } } = this.hand.page
    const [settles, after] = [prng.chance(0.5), prng.chance(0.7)]
    const enter = (name: string, isComposing: boolean) => {
      this.active?.dispatchEvent(this.key_event(name, 'Enter', { isComposing }, 229))
    }
    return this.hand.act(() => {
      tell('compositionupdate', text)
      this.insert(text, 'insertCompositionText', false, true)
      if (settles && !after) enter('keydown', true)
      tell('compositionend', text)
      if (settles && after) enter('keydown', false)
      if (settles) enter('keyup', false)
    })
  }

  // Pastes words, or a picture, where the keyboard is.
  async paste(text: string, file: File | null = null): Promise<boolean> {
    const { window } = this
    return this.hand.act(() => {
      const target = this.active ?? this.hand.document.body
      const files = file === null ? [] : [file]
      const items = [
        ...(text === '' ? [] : [{ kind: 'string', type: 'text/plain',
          getAsString: (told: (text: string) => void) => told(text), getAsFile: () => null }]),
        ...files.map((one) => ({ kind: 'file', type: one.type, getAsFile: () => one,
          getAsString: () => {} })),
      ]
      const clipboardData = {
        files, items, types: [...(text === '' ? [] : ['text/plain']), ...(file ? ['Files'] : [])],
        getData: (type: string) => /^text(\/plain)?$/i.test(type) ? text : '', setData: () => {},
      }
      const event = new window.Event('paste', { bubbles: true, cancelable: true, composed: true })
      Object.assign(event, { clipboardData })
      if (target.dispatchEvent(event as unknown as Event) && text !== '') {
        this.insert(text, 'insertFromPaste')
      }
    })
  }
}

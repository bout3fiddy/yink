import { useEffect, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent } from 'react'
import { keyboard_drawn } from './screen_keyboard'

export function plain_text_read(element: Pick<Node, 'childNodes'>): string {
  let words = ''
  const walk = (node: Pick<Node, 'childNodes'>) => {
    for (const child of node.childNodes) {
      if (child.nodeName === '#text') {
        words += child.nodeValue ?? ''
      } else if (child.nodeName === 'BR') {
        words += '\n'
      } else {
        const block = child.nodeName === 'DIV' || child.nodeName === 'P'

        if (block && words !== '' && !words.endsWith('\n')) words += '\n'

        walk(child)
      }
    }
  }
  walk(element)
  return words.endsWith('\n') ? words.slice(0, -1) : words
}

function plain_text_write(element: HTMLElement, words: string): void {
  element.textContent = words.endsWith('\n') ? `${words}\n` : words

  if (document.activeElement !== element) return

  caret_end(element, words.length)
}

function caret_end(element: HTMLElement, offset: number): void {
  const range = document.createRange()
  const text = element.firstChild

  if (text?.nodeType === Node.TEXT_NODE) {
    range.setStart(text, Math.min(offset, text.nodeValue?.length ?? 0))
  } else {
    range.selectNodeContents(element)
    range.collapse(false)
  }

  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

export function plain_text_focus(element: HTMLElement): void {
  element.focus({ preventScroll: true })
  const selection = window.getSelection()

  if (selection !== null && selection.rangeCount > 0) {
    if (element.contains(selection.getRangeAt(0).startContainer)) return
  }

  caret_end(element, plain_text_read(element).length)
}

export function plain_text_line_break(event: KeyboardEvent, held: boolean): boolean {
  const breaks = event.shiftKey || event.altKey || keyboard_drawn()

  if (event.key !== 'Enter' || !breaks) return false

  event.preventDefault()

  if (!held) document.execCommand('insertLineBreak')

  return true
}

export function use_plain_text(words: string, change: (words: string) => void, held: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const shown = useRef(words)
  const phase = useRef<'editing' | 'composing' | 'offered'>('editing')
  const sync = () => {
    const element = ref.current

    if (element === null || phase.current === 'composing') return
    phase.current = 'editing'

    if (plain_text_read(element) !== shown.current) plain_text_write(element, shown.current)
  }
  useLayoutEffect(() => {
    shown.current = words
    sync()
  }, [words])
  useEffect(() => {
    const element = ref.current

    if (element === null || !held) return

    const refuse = (event: InputEvent) => event.preventDefault()
    element.addEventListener('beforeinput', refuse)
    return () => element.removeEventListener('beforeinput', refuse)
  }, [held])
  const offer = (event: FormEvent<HTMLDivElement>) => {
    if (phase.current !== 'composing') phase.current = 'offered'
    change(plain_text_read(event.currentTarget))
    queueMicrotask(() => {
      if (phase.current === 'offered') sync()
    })
  }
  const events = {
    onInput: offer,
    onCompositionStart: () => (phase.current = 'composing'),
    onCompositionEnd: (event: FormEvent<HTMLDivElement>) => {
      phase.current = 'editing'
      offer(event)
    },
  }
  return { ref, ...events }
}

import { assert } from '../shared/assert'

export function text_copy(text: string): Promise<boolean> {
  assert(typeof text === 'string', 'what is copied is words')

  if (typeof navigator.clipboard?.writeText === 'function') {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    )
  }

  return Promise.resolve(text_copy_selected(text))
}

function text_copy_selected(text: string): boolean {
  const kept = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.setAttribute('aria-hidden', 'true')
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px;pointer-events:none'
  document.body.append(field)
  field.select()
  field.setSelectionRange(0, text.length)
  let copied = false

  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }

  field.remove()

  if (kept instanceof HTMLElement) kept.focus({ preventScroll: true })

  return copied
}

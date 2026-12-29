const keys_move = new Set(['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp'])

export function focus_press_install(page: Document): void {
  const root = page.documentElement
  const focus = (source: 'pointer' | 'keyboard') => {
    if (source === 'pointer') root.dataset.pressed = ''
    else delete root.dataset.pressed
  }
  page.addEventListener('pointerdown', () => focus('pointer'), { capture: true })
  page.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Tab' || (keys_move.has(event.key) && !typing_in(event.target))) {
        focus('keyboard')
      }
    },
    { capture: true },
  )
}

function typing_in(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea, select'))
  )
}

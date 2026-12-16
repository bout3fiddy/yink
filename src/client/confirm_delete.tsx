// The board asks once before what cannot be undone, as deleting a board, forgetting a device,
// ending a room or an agent, or removing a guest: what goes, by name, what becomes of it, and
// the press that does it, a rose word. Cancel has the focus, and Escape is Cancel. Keys pressed
// here go no further, so nothing under the question hears them. Asked over another dialog, it
// stands beside that dialog, not in it, so the dialog under it hears neither its Escape nor
// its presses.
//
// Cancel is focused once the question is open: React's autoFocus came while the dialog was still
// shut, and the open dialog then held the focus itself.
//
// Every sheet the board opens over everything is a dialog of this kind (`use_dialog`): it comes
// in as it is put on the page and goes as it came, and what its press asked for is done once it
// has gone, as a phone's own question does it.

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react'
import { assert } from '../shared/assert'
import { Button } from './button'
import { use_presence } from './motion'

type Props = {
  title: string
  said: string

  // The words on the press that does it, such as "Delete board" or "End the room".
  action: string
  onCancel(): void
  onConfirm(): void

  // What stands over the question on the same sheet, such as an agent's thinking tuner. With
  // it there is no Cancel, which would read as undoing what was set above: a press anywhere
  // outside the sheet, or Escape, puts it away.
  above?: ReactNode
}

export function ConfirmDelete({ title, said, action, onCancel, onConfirm, above }: Props) {
  const keep = useRef<HTMLButtonElement>(null)
  const id = useId()
  const { dialog, leave } = use_dialog(onCancel, above != null, keep)

  return (
    <dialog
      className="rail__confirm"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-said`}
      {...dialog}
    >
      {above}
      <Question
        id={id}
        title={title}
        said={said}
        action={action}
        keep={above == null ? keep : null}
        cancel={() => leave(onCancel)}
        confirm={() => leave(onConfirm)}
      />
    </dialog>
  )
}

type QuestionProps = {
  // What the dialog it stands in names it and describes it by: `${id}-title` and `${id}-said`.
  id: string
  title: string
  said: string
  action: string

  // Cancel, focused as the question opens; null where there is none.
  keep: RefObject<HTMLButtonElement> | null
  cancel(): void
  confirm(): void
}

// The question itself, wherever it is asked: on a sheet of its own, or turned to on another.
export function Question({ id, title, said, action, keep, cancel, confirm }: QuestionProps) {
  return (
    <>
      <h3 id={`${id}-title`}>{title}</h3>
      <p id={`${id}-said`}>{said}</p>
      <div className="sheet-foot">
        {keep !== null && (
          <Button ref={keep} kind="quiet" onClick={cancel}>
            Cancel
          </Button>
        )}
        <Button kind="danger" onClick={confirm}>
          {action}
        </Button>
      </div>
    </>
  )
}

// What a sheet over everything puts on its dialog.
type DialogProps = {
  ref: RefObject<HTMLDialogElement>
  onCancel(event: SyntheticEvent): void
  onClick(event: MouseEvent<HTMLDialogElement>): void
  onClose(): void
  onKeyDown(event: SyntheticEvent): void
}

// A sheet over everything: a modal dialog, open from the moment it is put on the page, with the
// focus on `focus` (the dialog itself, a control in it, or else what the browser chooses). It
// comes in from the foot of a phone and pops in at the middle elsewhere, over a shade that fades
// (`.rail__confirm` in styles.css; the viewer fades in whole, `.viewer`). `leave` sends it back
// the same way, and only once it has gone does what the press asked for: the parent takes it off
// the page, and the deed is done. Taken off the page while it leaves, the deed is still done.
// Escape is `away`, and so is a press beside it where `beside` holds. Keys pressed in it go no
// further.
export function use_dialog(
  away: () => void,
  beside: boolean,
  focus?: RefObject<HTMLElement> | 'dialog',
) {
  const [shown, shown_set] = useState(true)
  const presence = use_presence<HTMLDialogElement>(shown)
  const then = useRef<(() => void) | null>(null)
  const { ref, mounted } = presence
  useEffect(() => {
    const element = ref.current
    assert(element !== null, 'a dialog is on the page')
    element.showModal()
    ;(focus === 'dialog' ? element : focus?.current)?.focus()
    return () => {
      element.close()
      done(then)
    }
    // Opened once, as it is put on the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Gone, it is out of the way at once, before the parent hears of it.
  useLayoutEffect(() => {
    if (mounted) return

    ref.current?.close()
    done(then)
  }, [mounted, ref])
  const leave = (deed: () => void) => {
    if (!shown || then.current !== null) return

    // The focus lets go of it as it starts to go, so a field in it keeps what was typed.
    const focused = document.activeElement
    if (focused instanceof HTMLElement && ref.current?.contains(focused)) focused.blur()
    then.current = deed
    shown_set(false)
  }
  const dialog: DialogProps = {
    ref,
    onCancel: (event) => {
      event.preventDefault()
      leave(away)
    },
    onClick: (event) => {
      if (beside && pressed_beside(event)) leave(away)
    },
    // Shut by the browser itself, as a second Escape may, it is put away as it stands.
    onClose: () => {
      if (shown) leave(away)
    },
    onKeyDown: (event) => event.stopPropagation(),
  }
  // Leaving, it takes no touch or focus, and its styles send it back as it came.
  const leaving = shown ? {} : ({ 'data-leaving': true, inert: '' } as object)
  return { dialog: { ...dialog, ...leaving }, leave }
}

// Does what was asked, once.
function done(then: MutableRefObject<(() => void) | null>) {
  const deed = then.current
  then.current = null
  deed?.()
}

// A press on the backdrop lands on the dialog itself, outside the box it draws.
function pressed_beside(event: MouseEvent<HTMLDialogElement>): boolean {
  const box = event.currentTarget.getBoundingClientRect()
  const { clientX: x, clientY: y } = event
  const away = x < box.left || x > box.right || y < box.top || y > box.bottom
  return event.target === event.currentTarget && away
}

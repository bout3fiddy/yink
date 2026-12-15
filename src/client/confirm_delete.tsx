// The board asks once before what cannot be undone, as deleting a board, forgetting a device,
// ending a room or an agent, or removing a guest: what goes, by name, what becomes of it, and
// the press that does it, a rose word. Cancel has the focus, and Escape is Cancel. Keys pressed
// here go no further, so nothing under the question hears them. Asked over another dialog, it
// stands beside that dialog, not in it, so the dialog under it hears neither its Escape nor
// its presses.
//
// Cancel is focused once the question is open: React's autoFocus came while the dialog was still
// shut, and the open dialog then held the focus itself.

import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button } from './button'

type Props = {
  title: string
  said: string

  // The words on the press that does it, such as "Delete board" or "End the room".
  action: string
  onCancel(): void
  onConfirm(): void

  // What stands over the question on the same sheet, such as an agent's thinking tuner.
  above?: ReactNode
}

export function ConfirmDelete({ title, said, action, onCancel, onConfirm, above }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    keep.current?.focus()
    return () => element?.close()
  }, [])

  const cancel = () => {
    dialog.current?.close()
    onCancel()
  }

  return (
    <dialog
      ref={dialog}
      className="rail__confirm"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-said`}
      onCancel={cancel}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {above}
      <h3 id={`${id}-title`}>{title}</h3>
      <p id={`${id}-said`}>{said}</p>
      <div className="sheet-foot">
        <Button ref={keep} kind="quiet" onClick={cancel}>
          Cancel
        </Button>
        <Button kind="danger" onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </dialog>
  )
}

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

  action: string
  onCancel(): void
  onConfirm(): void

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
  id: string
  title: string
  said: string
  action: string

  keep: RefObject<HTMLButtonElement> | null
  cancel(): void
  confirm(): void
}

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

type DialogProps = {
  ref: RefObject<HTMLDialogElement>
  onCancel(event: SyntheticEvent): void
  onClick(event: MouseEvent<HTMLDialogElement>): void
  onClose(): void
  onKeyDown(event: SyntheticEvent): void
}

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
  }, [])
  useLayoutEffect(() => {
    if (mounted) return

    ref.current?.close()
    done(then)
  }, [mounted, ref])
  const leave = (deed: () => void) => {
    if (!shown || then.current !== null) return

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
    onClose: () => {
      if (shown) leave(away)
    },
    onKeyDown: (event) => event.stopPropagation(),
  }
  const leaving = shown ? {} : ({ 'data-leaving': true, inert: '' } as object)
  return { dialog: { ...dialog, ...leaving }, leave }
}

function done(then: MutableRefObject<(() => void) | null>) {
  const deed = then.current
  then.current = null
  deed?.()
}

function pressed_beside(event: MouseEvent<HTMLDialogElement>): boolean {
  const box = event.currentTarget.getBoundingClientRect()
  const { clientX: x, clientY: y } = event
  const away = x < box.left || x > box.right || y < box.top || y > box.bottom
  return event.target === event.currentTarget && away
}

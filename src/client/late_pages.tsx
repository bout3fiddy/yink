// The pages that draw a board. They bring the canvas, most of the app by far, so each is fetched
// apart from Home, which would otherwise wait for it: at once when the address names a board, and
// once Home is up to date otherwise, so that a board pressed there opens as it did.
// src/client/home_first.test.ts holds Home to it.

import { useEffect, useState, type ComponentProps, type ComponentType } from 'react'
import { Button } from './button'
import { canvas_css } from './canvas_css'

type Late<P> = {
  (props: P): JSX.Element
  fetch: () => Promise<void>
  readonly here: Promise<void>
}

function late_part<P extends object>(load: () => Promise<ComponentType<P>>): Late<P> {
  let found: ComponentType<P> | null = null
  let arrived = () => {}
  const here = new Promise<void>((done) => (arrived = done))
  let pending: Promise<ComponentType<P>> | null = null
  const loading = () => {
    if (found !== null) return Promise.resolve(found)
    pending ??= Promise.resolve().then(load).then(
      (page) => {
        found = page
        pending = null
        arrived()
        return page
      },
      (error) => {
        pending = null
        throw error
      },
    )
    return pending
  }
  const Shown = (props: P) => {
    const [Page, page_set] = useState<ComponentType<P> | null>(() => found)
    const [failed, failed_set] = useState(false)
    const [tries, tries_set] = useState(0)
    useEffect(() => {
      if (Page !== null) return
      let left = false
      void loading().then(
        (page) => {
          if (!left) page_set(() => page)
        },
        () => {
          if (!left) failed_set(true)
        },
      )
      return () => {
        left = true
      }
    }, [Page, tries])
    if (Page !== null) return <Page {...props} />
    if (!failed) return <></>
    return (
      <div className="notice" role="status" data-live-control="">
        This part of the page could not load.
        <Button
          kind="action"
          className="notice__reload"
          onClick={() => {
            failed_set(false)
            tries_set((tries) => tries + 1)
          }}
        >
          Try again
        </Button>
      </div>
    )
  }
  const fetch = () => loading().then(() => undefined, () => undefined)
  return Object.assign(Shown, { fetch, here })
}

// A page already fetched is drawn in the same turn, with no empty frame before it.
function late<P extends object>(load: () => Promise<ComponentType<P>>): Late<P> {
  return late_part(() => Promise.all([load(), canvas_css()]).then(([page]) => page))
}

type Draw = typeof import('./draw_page')
type Guest = typeof import('./guest_page')
type Project = typeof import('./project_page')
type Sheets = typeof import('./page_sheets')

// The canvas by itself, ahead of a page that stands on it: two shorter holds of the screen, with a
// frame between them, in place of a long one.
const canvas_first = () => import('tldraw').then(() => undefined)

export const DrawPage = late<ComponentProps<Draw['DrawPage']>>(() =>
  import('./draw_page').then((all) => all.DrawPage),
)
export const DrawChatHost = late<ComponentProps<Draw['DrawChatHost']>>(() =>
  import('./draw_page').then((all) => all.DrawChatHost),
)
export const GuestBoardPage = late<ComponentProps<Guest['GuestBoardPage']>>(() =>
  import('./guest_page').then((all) => all.GuestBoardPage),
)
export const GuestEndedPage = late<object>(() =>
  import('./guest_page').then((all) => all.GuestEndedPage),
)
export const GuestKnockPage = late<ComponentProps<Guest['GuestKnockPage']>>(() =>
  import('./guest_page').then((all) => all.GuestKnockPage),
)
export const ProjectPage = late<ComponentProps<Project['ProjectPage']>>(() =>
  canvas_first().then(() => import('./project_page')).then((all) => all.ProjectPage),
)
const Sheets = late<ComponentProps<Sheets['PageSheets']>>(() =>
  canvas_first().then(() => import('./page_sheets')).then((all) => all.PageSheets),
)

// Home's sheets, shut as Home opens: they are put there once fetched, or at once for a press that
// opens one sooner.
export function PageSheets(props: ComponentProps<Sheets['PageSheets']>) {
  const [ready, ready_set] = useState(false)
  useEffect(() => {
    let left = false
    void Sheets.here.then(() => left || ready_set(true))
    return () => {
      left = true
    }
  }, [])
  const { ask, todo, flow } = props.views
  const pressed = ask !== null || todo.selected !== null || flow.selected !== null
  return ready || pressed ? <Sheets {...props} /> : null
}

export function canvas_fetch(): void {
  void DrawPage.fetch()
}

// What a press on Home can open next, the canvas before what stands on it. Running a script holds
// the screen, the canvas's a twentieth of a second on a Mac and a whole one on a slow machine, so
// each has a turn of its own, and waits while a hand is at work: a press that needs one sooner
// fetches it itself.
const next_steps = [
  () => canvas_first().catch(() => undefined),
  () => Sheets.fetch(),
  () => ProjectPage.fetch(),
  () => DrawPage.fetch(),
]
const quiet_ms = 1500
const step_ms = 120
let steps_done = 0

export function home_next_fetch(): () => void {
  let timer = 0
  let stopped = false
  let touched_ms = performance.now()
  const touch = () => (touched_ms = performance.now())
  const kinds = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll'] as const
  for (const kind of kinds) window.addEventListener(kind, touch, { capture: true, passive: true })

  const stop = () => {
    stopped = true
    window.clearTimeout(timer)
    for (const kind of kinds) window.removeEventListener(kind, touch, { capture: true })
  }
  const turn = () => {
    const step = next_steps[steps_done]
    if (stopped || step === undefined) return stop()

    const rest_ms = touched_ms + quiet_ms - performance.now()
    if (rest_ms > 0) {
      timer = window.setTimeout(turn, rest_ms)
      return
    }
    steps_done += 1
    void step().then(() => {
      if (!stopped) timer = window.setTimeout(turn, step_ms)
    })
  }
  turn()
  return stop
}

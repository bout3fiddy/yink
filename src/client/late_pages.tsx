// The pages that draw a board. They bring the canvas, most of the app by far, so each is fetched
// apart from Home, which would otherwise wait for it: at once when the address names a board, and
// once Home is up to date otherwise, so that a board pressed there opens as it did.
// src/client/home_first.test.ts holds Home to it.

import { lazy, Suspense, useEffect, useState, type ComponentProps, type ComponentType } from 'react'
import { canvas_css } from './canvas_css'
import type { Role } from '../shared/constants'

type Late<P> = {
  (props: P): JSX.Element
  fetch: () => Promise<void>
  // Settles when the page is first here, whoever fetched it.
  readonly here: Promise<void>
}

// A page already fetched is drawn in the same turn, with no empty frame before it.
function late<P extends object>(load: () => Promise<ComponentType<P>>): Late<P> {
  let found: ComponentType<P> | null = null
  let arrived = () => {}
  const here = new Promise<void>((done) => (arrived = done))
  const loading = () =>
    Promise.all([load(), canvas_css()]).then(([page]) => {
      found = page
      arrived()
      return page
    })
  const waited = lazy(() => loading().then((page) => ({ default: page })))
  const Waited = waited as unknown as ComponentType<P>
  const Shown = (props: P) => {
    const [Page] = useState<ComponentType<P>>(() => found ?? Waited)
    return (
      <Suspense fallback={null}>
        <Page {...props} />
      </Suspense>
    )
  }
  // A fetch that failed is tried again by the page that needs it.
  const fetch = () => loading().then(() => undefined, () => undefined)
  return Object.assign(Shown, { fetch, here })
}

type Draw = typeof import('./draw_page')
type Stage = typeof import('./stage_page')
type Guest = typeof import('./guest_page')
type Project = typeof import('./project_page')
type Sheets = typeof import('./page_sheets')

// The canvas by itself, ahead of a page that stands on it: two shorter holds of the screen, with a
// frame between them, in place of a long one.
const canvas_first = () => import('tldraw').then(() => undefined)

export const DrawPage = late<ComponentProps<Draw['DrawPage']>>(() =>
  import('./draw_page').then((all) => all.DrawPage),
)
export const StagePage = late<ComponentProps<Stage['StagePage']>>(() =>
  import('./stage_page').then((all) => all.StagePage),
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

export function canvas_fetch(role: Role): void {
  void (role === 'draw' ? DrawPage : StagePage).fetch()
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

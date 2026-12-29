import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { assert } from '../shared/assert'

export type MotionToken = 'quick' | 'standard' | 'open' | 'linger'

export function motion_ms(token: MotionToken): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim()
  const value = parseFloat(raw)

  if (!Number.isFinite(value) || value <= 0) return 0

  return raw.endsWith('ms') ? value : value * 1000
}

export function motion_ease(away = false): string {
  const name = away ? '--ease-away' : '--ease'
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'ease'
}

export function motion_curve(away = false): (t: number) => number {
  const timing = { duration: 1000, easing: motion_ease(away), fill: 'both' as const }
  const curve = new KeyframeEffect(null, null, timing)
  const clock = new Animation(curve)
  return (t) => {
    clock.currentTime = 1000 * Math.min(1, Math.max(0, t))
    return curve.getComputedTiming().progress ?? t
  }
}

const leave_ms_max = 1200

const ends = (motion: Animation) => {
  const end = Number(motion.effect?.getComputedTiming().endTime ?? 0)
  return end > 0 && end !== Infinity
}

export function use_presence<T extends HTMLElement>(
  shown: boolean,
  leave?: (node: T) => void,
  subtree = false,
) {
  const ref = useRef<T | null>(null)
  const [mounted, mounted_set] = useState(shown)

  if (shown && !mounted) mounted_set(true)

  const phase = shown ? 'shown' : mounted ? 'leaving' : 'absent'
  const leaving = phase === 'leaving'
  useLayoutEffect(() => {
    if (!leaving) return

    const node = ref.current
    let exit: 'running' | 'finished' | 'cancelled' = 'running'
    const gone = () => {
      if (exit !== 'running') return

      exit = 'finished'
      mounted_set(false)
    }

    if (node === null) return gone()

    leave?.(node)
    const motions = node.getAnimations({ subtree }).filter(ends)

    if (motions.length === 0) return gone()

    const timer = window.setTimeout(gone, leave_ms_max)
    void Promise.allSettled(motions.map((motion) => motion.finished)).then(gone)
    return () => {
      exit = 'cancelled'
      window.clearTimeout(timer)
    }
  }, [leaving])
  const props = leaving ? ({ 'data-leaving': true, inert: '' } as object) : {}
  return { ref, mounted, leaving, props }
}

const glides = (node: Element, id: string) =>
  node.getAnimations().filter((motion) => motion.id === id)
const gliding = (node: HTMLElement) => glides(node, 'height').length > 0
const riding = (node: HTMLElement) => glides(held_of(node), 'ride').length > 0

type Way = { readonly up: boolean; readonly ride: boolean }

const clear = '-100vmax'

function height_glide(
  node: HTMLElement,
  from: number,
  to: number,
  token: MotionToken,
  away: boolean,
  way: Way,
) {
  const held = held_of(node)

  if (gliding(node)) from = node.getBoundingClientRect().height

  if (riding(node)) way = { ...way, ride: true }

  for (const motion of [...glides(node, 'height'), ...glides(held, 'ride')]) motion.cancel()

  const ms = motion_ms(token)

  if (ms === 0 || Math.abs(from - to) < 1) return

  const under_top = way.up !== way.ride
  node.style.clipPath = under_top ? `inset(0 ${clear} ${clear})` : `inset(${clear} ${clear} 0)`
  const timing: KeyframeAnimationOptions = {
    duration: ms,
    easing: motion_ease(away),
    fill: to === 0 && node.hasAttribute('data-leaving') ? 'forwards' : 'none',
  }
  const motion = node.animate([{ height: `${from}px` }, { height: `${to}px` }], timing)
  motion.id = 'height'

  if (way.ride) {
    const tall = held.getBoundingClientRect().height
    const at = (height: number) => `0 ${way.up ? tall - height : height - tall}px`
    const ride = held.animate([{ translate: at(from) }, { translate: at(to) }], timing)
    ride.id = 'ride'
  }

  const restore = () => {
    if (!gliding(node)) node.style.clipPath = ''
  }
  motion.addEventListener('finish', restore)
  motion.addEventListener('cancel', restore)
}

function held_of(node: HTMLElement): HTMLElement {
  const held = node.firstElementChild
  assert(held instanceof HTMLElement, 'a moving region holds one block')
  return held
}

const held_height = (node: HTMLElement) => held_of(node).getBoundingClientRect().height

const drawer: Way = { up: false, ride: true }

type PresenceProps = { show: boolean; children: ReactNode }

export function Presence({ show, children }: PresenceProps) {
  const presence = use_presence<HTMLDivElement>(show, undefined, true)
  const kept = useRef<ReactNode>(children)
  const [showing, showing_set] = useState({ count: 0, shown: show })

  if (show !== showing.shown) showing_set({ count: showing.count + (show ? 1 : 0), shown: show })

  if (show) kept.current = children

  if (!presence.mounted) return null

  return (
    <div key={showing.count} ref={presence.ref} className="presence" {...presence.props}>
      {show ? children : kept.current}
    </div>
  )
}

type FoldProps = { open: boolean; className?: string; children: ReactNode }

export function Fold({ open, className, children }: FoldProps) {
  const presence = use_presence<HTMLDivElement>(open, (node) => {
    height_glide(node, node.getBoundingClientRect().height, 0, 'standard', true, drawer)
  })
  const kept = useRef<ReactNode>(children)
  const was = useRef(open)
  const to = useRef(0)

  if (open) kept.current = children

  useLayoutEffect(() => {
    const opened = open && !was.current
    was.current = open
    const node = presence.ref.current

    if (!opened || node === null) return

    to.current = held_height(node)
    height_glide(node, 0, to.current, 'open', false, drawer)
  }, [open, presence.ref])
  useLayoutEffect(() => {
    const node = presence.ref.current

    if (!open || node === null) return

    const watch = new ResizeObserver(() => {
      const height = held_height(node)

      if (!gliding(node) || Math.abs(height - to.current) < 1) return

      to.current = height
      height_glide(node, 0, height, 'open', false, drawer)
    })
    watch.observe(held_of(node))
    return () => watch.disconnect()
  }, [open, presence.ref])

  if (!presence.mounted) return null

  return (
    <div
      ref={presence.ref}
      className={className === undefined ? 'fold' : `fold ${className}`}
      data-open={open}
      {...presence.props}
    >
      <div className="fold__in">{open ? children : kept.current}</div>
    </div>
  )
}

type GrowProps = {
  className?: string

  stands?: boolean
  children: ReactNode
}

export function Grow({ className, stands = false, children }: GrowProps) {
  const ref = useRef<HTMLDivElement>(null)
  const target = useRef<number | null>(null)

  useLayoutEffect(() => {
    const node = ref.current
    assert(node !== null, 'a growing region is on the page')
    const watch = new ResizeObserver(() => {
      target.current = held_height(node)
    })
    watch.observe(node.firstElementChild!)
    return () => watch.disconnect()
  }, [])
  useLayoutEffect(() => {
    const node = ref.current
    assert(node !== null, 'a growing region is on the page')
    const to = held_height(node)
    const from = target.current
    target.current = to

    if (from === null || Math.abs(from - to) < 1) return

    height_glide(node, from, to, 'standard', to < from, { up: stands, ride: stands && to > from })
  })
  const classes = ['grow', stands && 'grow--from-foot', className].filter(Boolean).join(' ')
  return (
    <div ref={ref} className={classes}>
      <div className="grow__in">{children}</div>
    </div>
  )
}

export function glide_from(node: HTMLElement, from: DOMRect) {
  const ms = motion_ms('standard')

  if (ms === 0) return

  const to = node.getBoundingClientRect()
  const dx = from.left - to.left
  const dy = from.top - to.top

  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return

  node.animate(
    [
      { transform: `translate(${dx}px, ${dy}px)`, opacity: 0.2 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: ms, easing: motion_ease() },
  )
}

export function rise_in(node: HTMLElement) {
  const ms = motion_ms('standard')

  if (ms === 0) return

  node.animate(
    [
      { transform: 'translateY(10px)', opacity: 0 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: ms, easing: motion_ease() },
  )
}

export function use_turn<T extends HTMLElement = HTMLDivElement>(on: unknown): RefObject<T> {
  const shown = useRef<T>(null)
  const was = useRef(on)
  useLayoutEffect(() => {
    const turned = !Object.is(was.current, on)
    was.current = on

    if (turned && shown.current !== null) rise_in(shown.current)
  }, [on])
  return shown
}

const reflowing = new WeakMap<HTMLElement, { motion: Animation; dy: number }>()

export function reflow(
  within: HTMLElement,
  rows: () => ReadonlyMap<string, HTMLElement>,
  change: () => void,
) {
  const ms = motion_ms('standard')

  if (ms === 0) return change()

  const before = new Map<string, { node: HTMLElement; seen: number; stands: number }>()

  for (const [key, node] of rows()) {
    const stands = laid_top(node, within)
    before.set(key, { node, seen: stands + reflow_offset(node), stands })
  }

  change()

  const after = [...rows()].map(([key, node]) => {
    return { was: before.get(key), node, stands: laid_top(node, within) }
  })

  for (const { was, node, stands } of after) {
    if (was === undefined) {
      if (before.size > 0) {
        node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: motion_ease() })
      }

      continue
    }

    if (was.node === node && Math.abs(was.stands - stands) < 1) continue

    reflowing.get(node)?.motion.cancel()
    reflowing.delete(node)
    const dy = was.seen - stands

    if (Math.abs(dy) < 1) continue

    const keyframes = [{ translate: `0 ${dy}px` }, { translate: '0 0' }]
    const motion = node.animate(keyframes, { duration: ms, easing: motion_ease() })
    reflowing.set(node, { motion, dy })
    motion.onfinish = () => reflowing.get(node)?.motion === motion && reflowing.delete(node)
  }
}

export function use_relisted<T>(told: T, order: string, list: RefObject<HTMLElement>): T {
  const shown = useRef({ told, order })
  const [, drawn] = useState(0)
  const moved = order !== shown.current.order

  if (!moved) shown.current = { told, order }

  useLayoutEffect(() => {
    if (!moved) return

    let live = true
    const show = () => {
      shown.current = { told, order }
      drawn((count) => count + 1)
    }
    queueMicrotask(() => {
      const node = list.current
      const within = node?.offsetParent

      if (!live) return

      if (!node?.isConnected || !(within instanceof HTMLElement)) return show()

      reflow(within, () => rows_marked(node, within), () => flushSync(show))
    })
    return () => {
      live = false
    }
  }, [moved, told, order, list])
  return shown.current.told
}

function rows_marked(list: HTMLElement, within: HTMLElement): Map<string, HTMLElement> {
  const rows = new Map<string, HTMLElement>()
  if (list.offsetParent !== within) return rows

  for (const row of list.querySelectorAll<HTMLElement>('[data-reflow]')) {
    if (row.closest('.fold[data-open="false"]') === null) rows.set(row.dataset.reflow!, row)
  }

  return rows
}

export function reflow_offset(node: HTMLElement): number {
  const glide = reflowing.get(node)
  const progress = glide?.motion.effect?.getComputedTiming().progress
  return glide === undefined || progress === null || progress === undefined
    ? 0
    : glide.dy * (1 - progress)
}

export function laid_top(node: HTMLElement, within: HTMLElement): number {
  let top = 0

  for (let at: Element | null = node; at !== within; at = (at as HTMLElement).offsetParent) {
    assert(at instanceof HTMLElement && within.contains(at), 'a row is laid out within its list')
    top += at.offsetTop
  }

  return within.getBoundingClientRect().top + within.clientTop - within.scrollTop + top
}

export function open_into_view(node: HTMLElement): void {
  const scroller = scroller_of(node)

  const until = performance.now() + motion_ms('open') + 1000
  const follow = () => {
    if (!node.isConnected) return

    const room = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
    const box = node.getBoundingClientRect()
    const by = Math.min(box.bottom - room.bottom, box.top - room.top)

    if (by > 0) {
      if (scroller === null) window.scrollBy(0, by)
      else scroller.scrollTop += by
    }

    const growing = node.getAnimations({ subtree: true }).some((one) => one.id === 'height')

    if (growing && performance.now() < until) requestAnimationFrame(follow)
  }

  requestAnimationFrame(follow)
}

type FoldHold = {
  restore: string
  natural: number
  extra: number
  entries: { top: number; short: number }[]
  on_scroll: () => void
}

const fold_holds = new WeakMap<HTMLElement, FoldHold>()

function fold_padding_set(scroller: HTMLElement, held: FoldHold, next: number): void {
  if (next <= 0) {
    held.extra = 0
    scroller.style.paddingBottom = held.restore
    scroller.removeEventListener('scroll', held.on_scroll)
    fold_holds.delete(scroller)
    return
  }
  if (next === held.extra) return
  held.extra = next
  scroller.style.paddingBottom = `${held.natural + next}px`
}

function fold_padding_needed(scroller: HTMLElement, held: FoldHold): number {
  if (scroller.scrollTop <= 0) return 0
  const natural_height = scroller.scrollHeight - held.extra
  const needed = Math.ceil(scroller.scrollTop - (natural_height - scroller.clientHeight))
  return Number.isFinite(needed) && needed > 0 ? needed : 0
}

export function fold_in_place(node: HTMLElement, losing: number): void {
  const scroller = scroller_of(node)

  if (scroller === null || scroller.scrollTop <= 0) return

  const below = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
  const short = Math.ceil(losing - below)

  if (!Number.isFinite(short) || short <= 0) return

  let held = fold_holds.get(scroller)
  if (held === undefined) {
    const created: FoldHold = {
      restore: scroller.style.paddingBottom,
      natural: parseFloat(getComputedStyle(scroller).paddingBottom) || 0,
      extra: 0,
      entries: [],
      on_scroll: () => {
        if (scroller.scrollTop <= 0) {
          created.entries = []
          fold_padding_set(scroller, created, 0)
          return
        }
        created.entries = created.entries.filter(
          (entry) => entry.top - scroller.scrollTop < entry.short,
        )
        let pending = 0
        for (const entry of created.entries) pending += entry.short
        const floor = Math.max(pending, fold_padding_needed(scroller, created))
        fold_padding_set(scroller, created, Math.min(created.extra, floor))
      },
    }
    held = created
    fold_holds.set(scroller, held)
    scroller.addEventListener('scroll', held.on_scroll, { passive: true })
  }
  held.entries.push({ top: scroller.scrollTop, short })
  fold_padding_set(scroller, held, held.extra + short)
}

function scroller_of(node: HTMLElement): HTMLElement | null {
  for (let at = node.parentElement; at !== null; at = at.parentElement) {
    if (at === document.body || at === document.documentElement) return null

    if (/^(auto|scroll)$/.test(getComputedStyle(at).overflowY)) return at
  }

  return null
}

export function GifMoving({ url, still }: { url: string; still: string }) {
  return (
    <picture className="gif-moving">
      <source media="(prefers-reduced-motion: reduce)" srcSet={still} />
      <img
        src={url}
        alt=""
        draggable={false}
        onError={({ currentTarget: image }) => {
          if (image.getAttribute('src') !== still) image.src = still
        }}
      />
    </picture>
  )
}

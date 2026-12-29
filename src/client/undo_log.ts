import { atom, type Atom, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import type { HistoryEvent, HistoryProbe, HistoryState } from './native_history'

export const undo_log_hash = '#undo-log'
export const undo_log_lines_max = 32

export type SurfaceEvent = 'online' | 'offline' | 'painted' | 'redraw' | 'redrawn'

export type SurfaceCounts = {
  readonly store_shapes: number
  readonly nodes: number
  readonly nodes_hidden: number
}

export function undo_log_enabled(hash: string): boolean {
  return hash === undo_log_hash
}

const flag = (value: boolean) => (value ? 1 : 0)
const depth = (value: number | null) => (value === null ? 'limit' : value)

export function undo_log_line(
  index: number,
  event: HistoryEvent | SurfaceEvent,
  state: HistoryState | null,
  surface: SurfaceCounts | null,
  online: boolean,
): string {
  assert(Number.isSafeInteger(index) && index >= 1, 'lines are counted from one')

  const parts: string[] = [`#${index}`, event]

  if (state !== null) {
    parts.push(
      `next=${state.undo_next}/${state.redo_next}`,
      `depth=${depth(state.undo_depth)}/${depth(state.redo_depth)}`,
      `floor=${state.undo_floor}/${state.redo_floor}`,
      `count=${state.undo_count}/${state.redo_count}`,
      `agent=${state.undo_steps}/${state.redo_steps}`,
      `queued=${state.queued}`,
      `waiting=${flag(state.waiting)}`,
    )
  }

  if (surface !== null) {
    parts.push(
      `store=${surface.store_shapes}`,
      `nodes=${surface.nodes}`,
      `hidden=${surface.nodes_hidden}`,
    )
  }

  parts.push(`online=${flag(online)}`)
  const line = parts.join(' ')
  assert(/^#\d+ [a-z_]+( [a-z]+=[a-z0-9/]+)+$/.test(line), 'a line holds names and counts only')
  return line
}

function surface_counts(editor: Editor): SurfaceCounts {
  const nodes = editor
    .getContainer()
    .querySelectorAll<HTMLElement>('.tl-shape:not(.tl-shape-background)')
  let nodes_hidden = 0

  for (const node of nodes) {
    if (node.style.display === 'none') nodes_hidden += 1
  }

  assert(nodes_hidden <= nodes.length, 'culled nodes are among the nodes')
  return { store_shapes: editor.getCurrentPageShapeIds().size, nodes: nodes.length, nodes_hidden }
}

export type Frame = (run: () => void) => void

export class UndoLog implements HistoryProbe {
  readonly lines: Atom<readonly string[]> = atom<readonly string[]>('undo log', [])
  private editor: Editor | null = null
  private online = false
  private written = 0
  private watch: { settling: SurfaceEvent | null } | null = null
  private redrawing = false

  get enabled(): boolean {
    return this.watch !== null
  }

  set enabled(on: boolean) {
    if (on !== this.enabled) this.watch = on ? { settling: null } : null
  }

  constructor(private readonly frame: Frame = (run) => void requestAnimationFrame(run)) {}

  attach(editor: Editor | null): void {
    if (editor !== this.editor && this.enabled) this.watch = { settling: null }
    this.editor = editor
  }

  connection(online: boolean): void {
    if (this.online === online) return

    this.online = online
    this.write(online ? 'online' : 'offline', null)
  }

  record(event: HistoryEvent, state: HistoryState): void {
    if (!this.enabled) return

    this.write(event, state)
    this.settled('painted')
  }

  private write(event: HistoryEvent | SurfaceEvent, state: HistoryState | null): void {
    if (!this.enabled) return

    this.written += 1
    const surface = this.editor === null ? null : surface_counts(this.editor)
    const line = undo_log_line(this.written, event, state, surface, this.online)
    const kept = [...this.lines.get(), line].slice(-undo_log_lines_max)
    assert(kept.length <= undo_log_lines_max, 'the log is bounded')
    this.lines.set(kept)
  }

  private settled(event: SurfaceEvent): void {
    const watch = this.watch
    if (watch === null) return

    const waiting = watch.settling !== null
    watch.settling = event

    if (waiting) return

    this.frame(() => {
      this.frame(() => {
        if (this.watch !== watch) return

        const settled = watch.settling
        watch.settling = null
        assert(settled !== null, 'a wait names what it is for')
        this.write(settled, null)
      })
    })
  }

  redraw(): void {
    const watch = this.watch
    if (watch === null || this.redrawing) return
    const layer = this.editor?.getContainer().querySelector<HTMLElement>('.tl-shapes') ?? null

    if (layer === null) return

    this.redrawing = true
    this.write('redraw', null)
    const display = layer.style.display
    layer.style.display = 'none'
    void layer.offsetHeight
    this.frame(() => {
      layer.style.display = display
      this.redrawing = false
      if (this.watch === watch) this.settled('redrawn')
    })
  }
}

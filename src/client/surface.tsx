// Both screens show the same native scene; only visibility and camera are local.
import {
  cloneElement,
  forwardRef,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import {
  defaultShapeUtils,
  DefaultCanvas,
  DefaultShapeWrapper,
  DrawShapeUtil,
  react,
  ShapeUtil,
  Tldraw,
  tlenv,
  useEditor,
  useValue,
  type Editor,
  type TLComponents,
  type TLGridProps,
  type TLAnyShapeUtilConstructor,
  type TLDrawShape,
  type TLShape,
  type TLShapeId,
  type TLShapeWrapperProps,
  type TLStore,
} from 'tldraw'
import { SurfaceText } from './board_block'
import { FileGeoShapeUtil } from './file_card'
import { BoardVideoShapeUtil, video_taps_install } from './canvas_video'
import { block_scroll_install } from './block_scroll'
import { dot_gap_px, grid_tile } from './dot_grid'
import { local_editor } from './board_store'
import { asset_urls, board_loading, components_quiet, overlays_quiet } from './board_store'
import type { NativeViewChoice } from './native_view_choice'
import { pose_holds } from './script_poses'

type SurfaceProps = {
  store: TLStore
  initial_tool?: 'select' | 'draw'
  onMount: (editor: Editor) => void | (() => void)
  visibility: NativeViewChoice['visibility']
  tools?: React.ComponentProps<typeof Tldraw>['tools']
  children?: ReactNode
}

// The key the board's keeper holds, bound into the page by the Mac. Absent, the canvas draws
// wherever the page is not https.
const canvas_license =
  typeof document === 'undefined' ? undefined : document.documentElement.dataset.canvasLicense

export function Surface({
  store,
  initial_tool = 'select',
  onMount,
  visibility,
  tools,
  children,
}: SurfaceProps) {
  // Busy while views the board is not showing are still on their way in.
  // A long block scrolls on both screens, so its listeners are the surface's own.
  const mount = useCallback(
    (editor: Editor) => {
      const stop_scroll = block_scroll_install(editor)
      const stop_videos = video_taps_install(editor)
      const stop = onMount(editor)
      return () => {
        stop?.()
        stop_videos()
        stop_scroll()
      }
    },
    [onMount],
  )
  const busy = useValue('board arriving', () => board_loading(store)?.whole.get() === false, [
    store,
  ])
  return (
    <section className="surface" aria-label="Canvas" aria-busy={busy} onContextMenu={menu_refuse}>
      <Tldraw
        store={store}
        licenseKey={canvas_license}
        shapeUtils={surface_shapes}
        overlayUtils={overlays_quiet}
        initialState={initial_tool}
        hideUi
        assetUrls={asset_urls}
        components={local_editor ? local_components : surface_components}
        tools={tools}
        onMount={mount}
        getShapeVisibility={visibility}
      >
        {children}
      </Tldraw>
    </section>
  )
}

let dot_grids_count = 0

function DotGrid({ x, y, z }: TLGridProps) {
  const id = useMemo(() => `surface-dots-${(dot_grids_count += 1)}`, [])
  // Lines a pixel wide (styles.css), on the screen's pixels.
  const { size, minor, major } = grid_tile(dot_gap_px(z), 1)
  const offset = (value: number) => (((value * z) % size) + size) % size
  return (
    <svg className="tl-grid surface__dots" aria-hidden="true">
      <defs>
        <pattern
          id={id}
          width={size}
          height={size}
          x={offset(x)}
          y={offset(y)}
          patternUnits="userSpaceOnUse"
        >
          <path className="surface__line" d={minor} />
          <path className="surface__line surface__line--major" d={major} />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  )
}

// A growing pen path can extend far outside its first-point wrapper. Painting successive
// partial bounds into the sheet's tiles can damage ink underneath, visible after Undo. Give
// only the unfinished pen record its own compositing hint; release it on split or pen-up.
class SurfaceDraw extends DrawShapeUtil {
  override component(shape: TLDrawShape) {
    const svg = super.component(shape)

    if (!shape.props.isPen || shape.props.isComplete) return svg

    return cloneElement(svg, { style: writing_layer })
  }
}

const writing_layer = { willChange: 'transform' }
// The pinned SDK decides what is off screen by measuring every shape on the page, and a text
// shape is measured by laying its words out in the document. A shape this view hides is never
// drawn, hit or selected, so it is left out of that question unmeasured: a board opens, and a
// tab changes, at the cost of what it shows, not of everything it holds. A shape a script shows
// elsewhere than the drawing has it is painted wherever its own place is.
// The pen page starts on its pen for the same reason: the selection tool, entered, asks what
// lies under the pointer, and that question is answered by measuring the whole page.
function unmeasured_while_hidden<Util extends TLAnyShapeUtilConstructor>(Base: Util): Util {
  const Stock = Base as unknown as typeof ShapeUtil<TLShape>

  // @ts-expect-error A default shape util is concrete; only its declared type is abstract.
  class Shown extends Stock {
    override canCull(shape: TLShape) {
      const { editor } = this
      return !editor.isShapeHidden(shape) && !pose_holds(editor, shape.id) && super.canCull(shape)
    }
  }

  return Shown as unknown as Util
}

const surface_own: TLAnyShapeUtilConstructor[] = [
  SurfaceDraw,
  SurfaceText,
  FileGeoShapeUtil,
  BoardVideoShapeUtil,
]
const stock_shapes = defaultShapeUtils.filter(
  (util) => !surface_own.some((own) => own.type === util.type),
)
const surface_shapes = [...stock_shapes, ...surface_own].map(unmeasured_while_hidden)

// The canvas mounts the contents of every shape, even one whose wrapper it immediately
// hides off screen. On a dense sheet most of that first paint is for words nobody can see.
// Keep the wrapper, geometry, fonts and stacking as they are. Draw its contents the first
// time the canvas would show them, and keep them mounted from then on.
type Waiting = { pending: Map<() => void, TLShapeId>; stop: () => void }
const waiting = new WeakMap<Editor, Waiting>()

// One watch per editor, only while shapes still await their first paint. The canvas already
// exempts editing, selection, blocks and shapes moved into view by a script from culling.
function wait_for_view(editor: Editor, id: TLShapeId, show: () => void) {
  if (!editor.getCulledShapes().has(id)) return show()

  let watch = waiting.get(editor)
  if (!watch) {
    const pending = new Map<() => void, TLShapeId>()
    const stop = react('first paint', () => {
      const outside = editor.getCulledShapes()
      for (const [paint, shape] of pending) {
        if (outside.has(shape)) continue
        pending.delete(paint)
        paint()
      }
    })
    watch = { pending, stop }
    waiting.set(editor, watch)
  }
  watch.pending.set(show, id)
  return () => {
    watch.pending.delete(show)
    if (watch.pending.size === 0 && waiting.get(editor) === watch) {
      waiting.delete(editor)
      watch.stop()
    }
  }
}

function FirstPaint({ id, children }: { id: TLShapeId; children: ReactNode }) {
  const editor = useEditor()
  const [shown, show] = useState(() => !editor.getCulledShapes().has(id))
  useLayoutEffect(() => {
    if (!shown) return wait_for_view(editor, id, () => show(true))
  }, [editor, id, shown])
  return shown ? children : null
}

const SurfaceShape = forwardRef<HTMLDivElement, TLShapeWrapperProps>(function SurfaceShape(
  { children, ...props }, ref,
) {
  const { type, id } = props.shape
  const defer = type === 'text' || type === 'geo' || type === 'arrow'
  return (
    <DefaultShapeWrapper {...props} ref={ref}>
      {defer ? <FirstPaint id={id}>{children}</FirstPaint> : children}
    </DefaultShapeWrapper>
  )
})

// tldraw wraps its canvas in a context menu even with its interface hidden, and a touch held
// still opens it: a resting or lingering finger put a menu over the drawing. The board has no
// use for one, so the canvas is mounted bare, and the browser's own menu is refused there too.
const surface_components: TLComponents = {
  ...components_quiet,
  Grid: DotGrid,
  ShapeWrapper: SurfaceShape,
  ContextMenu: null,
}

// A local editor can open a dense overview. Mounting thousands of React components
// in the editor's synchronous first commit froze input. Give React a chance to
// yield between shapes and commit the drawing whole. Later edits stay immediate.
function LocalCanvas(props: React.ComponentProps<typeof DefaultCanvas>) {
  const editor = useEditor()
  const [ready, set_ready] = useState(() => editor.getCurrentPageShapeIds().size < 1000)
  useEffect(() => {
    if (!ready) startTransition(() => set_ready(true))
  }, [ready])
  const dense = useValue(
    'dense overview',
    () =>
      tlenv.isSafari && editor.getCurrentPageShapeIds().size >= 400 && editor.getZoomLevel() < 0.3,
    [editor],
  )
  const pending = ready ? {} : { hold: true }
  const state = !ready ? ' surface__pending' : dense ? ' surface__dense' : ''
  return <DefaultCanvas {...props} {...pending} className={(props.className ?? '') + state} />
}

const local_components: TLComponents = { ...surface_components, Canvas: LocalCanvas }

function menu_refuse(event: MouseEvent<HTMLElement>): void {
  event.preventDefault()
}

import './demo_page.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  createTLStore,
  defaultBindingUtils,
  defaultShapeUtils,
  DefaultSizeStyle,
  loadSnapshot,
  type Editor,
  type TLStore,
} from 'tldraw'
import { assert } from '../shared/assert'
import { BoardScripts } from './board_scripts'
import { demo_assets, demo_board_fetch, demo_folder, type DemoBoard } from './demo_board'
import { finger_board_install } from './finger_board'
import { native_ink_scope_install } from './native_ink_scope'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { Notice } from './notice'
import { pencil_contact_install } from './pencil_contact'
import { pencil_tools } from './pencil_selection'
import { PlaceWash } from './place_go'
import { removal_repaint_install } from './removal_repaint'
import { ScriptsLayer } from './scripts_layer'
import { LiveReader } from './live_board'
import { Surface } from './surface'
import { pen_ink_set } from './tool_strip'
import { view_render_expect, view_render_install } from './view_render_batches'

const fit_margin_px = 40
const fit_margin_width_px = 1180

type Demo = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; store: TLStore }

export function DemoPage({ name }: { name: string }) {
  const [opened, opened_set] = useState<Demo>({ phase: 'loading' })
  useEffect(() => {
    let current = true
    const open = (board: DemoBoard | null) => {
      if (!current) return
      const store = board && demo_store(board)
      opened_set(store ? { phase: 'ready', store } : { phase: 'failed' })
    }
    demo_board_fetch(name, window.location.href).then(open, () => open(null))
    return () => {
      current = false
    }
  }, [name])

  if (opened.phase === 'loading') return <Notice text="Opening the board" />

  if (opened.phase === 'failed') return <Notice text="This board could not be opened." />

  return <DemoBoardView name={name} store={opened.store} />
}

function demo_store(board: DemoBoard): TLStore | null {
  const folder = demo_folder(board.name, window.location.href)
  const store = createTLStore({
    shapeUtils: defaultShapeUtils,
    bindingUtils: defaultBindingUtils,
    assets: demo_assets(folder),
  })

  try {
    loadSnapshot(store, board.snapshot)
  } catch {
    return null
  }

  assert(store.allRecords().length > 0, 'an opened board holds its drawing')
  return store
}

function DemoBoardView({ name, store }: { name: string; store: TLStore }) {
  const views = useMemo(() => new NativeViewChoice(), [store])

  const scripts = useMemo(() => new BoardScripts(name, 'draw', views, () => null), [name, views])
  const mount = useCallback((editor: Editor) => demo_mount(editor, views), [views])
  view_render_expect(store, views)
  return (
    <main className="board board--demo">
      <LiveReader.Provider value={false}>
        <Surface
          store={store}
          initial_tool="draw"
          onMount={mount}
          visibility={scripts.visibility}
          tools={pencil_tools}
        >
          <NativeViews choice={views} />
          <PlaceWash />
          <ScriptsLayer store={scripts} />
        </Surface>
      </LiveReader.Provider>
    </main>
  )
}

function demo_mount(editor: Editor, views: NativeViewChoice): () => void {
  editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
  pen_ink_set(editor)
  editor.setCurrentTool('draw')
  editor.setStyleForNextShapes(DefaultSizeStyle, 's')

  editor.updateInstanceState({ isGridMode: true, isPenMode: true })
  const stops = [
    pencil_contact_install(editor),
    finger_board_install(editor),
    view_render_install(editor, views),
    native_ink_scope_install(editor, views),
    removal_repaint_install(editor),
    framed_install(),
    demo_fit_follow(editor),
  ]
  framed_tell({ kind: 'ready' })
  return () => {
    for (const stop of stops.reverse()) stop()
  }
}

function demo_fit_follow(editor: Editor): () => void {
  const fit = () => demo_fit(editor) ?? ('detached' as const)
  let fitted = fit()
  const resize = () => {
    if (fitted === 'detached') return
    const camera = editor.getCamera()
    const kept = camera.x === fitted.x && camera.y === fitted.y && camera.z === fitted.z
    fitted = kept ? fit() : 'detached'
  }
  window.addEventListener('resize', resize)
  return () => window.removeEventListener('resize', resize)
}

function demo_fit(editor: Editor): { x: number; y: number; z: number } | null {
  const box = editor.getCurrentPageBounds()

  if (box === undefined) return null

  editor.updateViewportScreenBounds(editor.getContainer())
  const view = editor.getViewportScreenBounds()
  const margin = fit_margin_px * Math.min(1, view.w / fit_margin_width_px)
  const zoom = Math.min(
    (view.w - 2 * margin) / Math.max(1, box.w),
    (view.h - 2 * margin) / Math.max(1, box.h),
  )

  if (!(zoom > 0)) return null

  const x = -box.x + (view.w / zoom - box.w) / 2
  const y = -box.y + (view.h / zoom - box.h) / 2
  editor.setCamera({ x, y, z: zoom }, { immediate: true, force: true })
  return { ...editor.getCamera() }
}

const framed = () => window.parent !== window

function framed_tell(message: { kind: string } & Record<string, number | string>): void {
  if (framed()) window.parent.postMessage({ source: 'tldraw-sync.demo', ...message }, '*')
}

function framed_install(): () => void {
  if (!framed()) return () => {}

  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') framed_tell({ kind: 'escape' })
  }
  window.addEventListener('keydown', key)
  return () => window.removeEventListener('keydown', key)
}

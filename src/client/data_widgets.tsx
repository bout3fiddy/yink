// Generic, domain-agnostic boxless canvas widgets and live bound stones.
// Zero domain logic: every title, figure, row, bar, and action comes from declarative shape
// metadata and read-only SQLite queries evaluated through DataFeedStore.

import './data_widgets.css'
import { useEffect, type CSSProperties, type ReactNode } from 'react'
import { HTMLContainer, useEditor, useValue, type TLGeoShape } from 'tldraw'
import type { ControlDef, DataBoundMeta, DataWidgetMeta, SqlValue } from '../shared/data_feed'
import { FeedProblem, use_data_feed, use_feed_query, type DataFeedStore } from './data_feed'
import { DialsWidget } from './data_dials'
import { LeafWidget } from './data_leaf'
import { CodeWidget, TrackWidget } from './data_live'
import { PlotWidget } from './data_plot'
import { kept_look } from './kept_page'
import { keep_click, num, row_patch, str, use_board_tap } from './data_widget_parts'

function dot_class(tone: string): string {
  if (tone === 'green') return 'dw-dot dw-dot--green'
  if (tone === 'rose') return 'dw-dot dw-dot--rose'
  if (tone === 'blue') return 'dw-dot dw-dot--blue'
  return 'dw-dot dw-dot--grey'
}

function mark_class(tone: string): string {
  const known = tone === 'green' || tone === 'rose' ? tone : 'muted'
  return `dw-row__mark dw-row__mark--${known}`
}

// What is inside is laid out in the room its scale leaves, then drawn that many times larger.
function scaled(shape: TLGeoShape, scale = 1): CSSProperties | undefined {
  if (scale === 1) return undefined
  const { w, h } = shape.props
  return { width: w / scale, height: h / scale, transform: `scale(${scale})` }
}

// In the place of a block this app cannot draw, which would else be blank paper. A newer app is
// fetched meanwhile, so the next opening is that one.
export function WidgetNewer({ shape }: { shape: TLGeoShape }) {
  useEffect(kept_look, [])
  const { w: width, h: height } = shape.props
  return (
    <HTMLContainer style={{ width, height }}>
      <p className="dw-newer">Reopen Yink to see this</p>
    </HTMLContainer>
  )
}

export function DamagedBlock({ shape, problem }: { shape: TLGeoShape; problem: string }) {
  const { w: width, h: height } = shape.props
  const end = /[.!?]$/.test(problem) ? '' : '.'
  const said = `This block could not be shown: ${problem}${end} Check the block.`
  return (
    <HTMLContainer style={{ width, height }}>
      <p className="dw-newer" style={{ overflowWrap: 'anywhere' }}>
        {said}
      </p>
    </HTMLContainer>
  )
}

export function DataWidgetShape(props: {
  shape: TLGeoShape
  meta: DataWidgetMeta
  drawn: ReactNode
}) {
  const store = use_data_feed()
  if (!store) return props.drawn

  const scale = props.meta.scale ?? 1
  const w = props.shape.props.w / scale
  const h = props.shape.props.h / scale
  return (
    <HTMLContainer
      style={{
        width: props.shape.props.w,
        height: props.shape.props.h,
        pointerEvents: props.meta.passive ? 'none' : 'all',
      }}
    >
      <div className="dw-scale" style={scaled(props.shape, scale)}>
        <WidgetDispatch store={store} meta={props.meta} shape_w={w} shape_h={h} />
      </div>
    </HTMLContainer>
  )
}

function WidgetDispatch(props: {
  store: DataFeedStore
  meta: DataWidgetMeta
  shape_w: number
  shape_h: number
}) {
  const { store, meta, shape_w } = props
  switch (meta.kind) {
    case 'header':
      return <HeaderWidget store={store} meta={meta} />
    case 'callout':
      return <CalloutWidget store={store} meta={meta} />
    case 'metrics':
      return <MetricsWidget store={store} meta={meta} />
    case 'meters':
      return <MetersWidget store={store} meta={meta} />
    case 'list':
      return <ListWidget store={store} meta={meta} />
    case 'detail':
      return <DetailWidget store={store} meta={meta} />
    case 'bars':
      return <BarsWidget store={store} meta={meta} shape_w={shape_w} />
    case 'table':
      return <TableWidget store={store} meta={meta} />
    case 'plot':
      return <PlotWidget store={store} meta={meta} w={shape_w} h={props.shape_h} />
    case 'dials':
      return <DialsWidget store={store} meta={meta} />
    case 'track':
      return <TrackWidget store={store} meta={meta} />
    case 'code':
      return <CodeWidget store={store} meta={meta} />
    case 'leaf':
      return <LeafWidget store={store} meta={meta} w={shape_w} h={props.shape_h} />
  }
}

function ControlWords(props: {
  store: DataFeedStore
  feed: string
  control: ControlDef
  params: Readonly<Record<string, SqlValue>> | undefined
}) {
  const { store, feed, control, params } = props
  const editor = useEditor()
  const click = keep_click(editor)
  const current = useValue('control val', () => store.state.get()[control.key] ?? '', [
    store,
    control.key,
  ])
  const dyn = use_feed_query(store, feed, control.options_sql, params)

  const items = control.options
    ? control.options.map((o) => ({
        value: o.value,
        label: o.label,
        disabled: false,
        reset: o.reset ?? control.reset,
      }))
    : dyn?.ok
      ? dyn.rows.map((r) => ({
          value: str(r.value),
          label: str(r.label),
          disabled: num(r.disabled) === 1 || str(r.value) === '',
          reset: control.reset,
        }))
      : []

  return (
    <div className="dw-words dw-hit" role="group" {...click}>
      {items.map((item, i) => (
        <button
          key={`${item.label}-${i}`}
          type="button"
          className="dw-word"
          disabled={item.disabled}
          data-active={!item.disabled && current === item.value && item.value !== ''}
          onClick={() => {
            if (item.disabled) return
            store.patch({ ...(item.reset ?? {}), [control.key]: item.value })
          }}
        >
          {item.label}
        </button>
      ))}
      {!control.options && <FeedProblem result={dyn} />}
    </div>
  )
}

function HeaderWidget(props: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const { store, meta } = props
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const row = res?.ok ? res.rows[0] : undefined
  const title = str(row?.title) || meta.title || ''
  const subtitle = str(row?.subtitle) || meta.subtitle || ''
  const tone = str(row?.tone)
  const mono = num(row?.mono) === 1
  const compact = num(row?.compact) === 1

  return (
    <div className={meta.passive ? 'dw-open dw-open--passive' : 'dw-open'}>
      <div className="dw-top">
        <div style={{ minWidth: 0 }}>
          {compact ? (
            <h3 className="dw-heading">{title}</h3>
          ) : (
            <h2 className="dw-title">{title}</h2>
          )}
          {subtitle && (
            <div className={mono ? 'dw-sub dw-sub--mono' : 'dw-sub'}>
              {tone && <span className={dot_class(tone)} />}
              <span>{subtitle}</span>
            </div>
          )}
        </div>
        {meta.controls && meta.controls.length > 0 && (
          <div className="dw-words dw-words--groups dw-hit">
            {meta.controls.map((c, idx) => (
              <ControlWords
                key={`${c.key}-${idx}`}
                store={store}
                feed={meta.feed}
                control={c}
                params={meta.params}
              />
            ))}
          </div>
        )}
      </div>
      <FeedProblem result={res} />
    </div>
  )
}

function CalloutWidget(props: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const { store, meta } = props
  const editor = useEditor()
  const click = keep_click(editor)
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const row = res?.ok ? res.rows[0] : undefined
  if (res && !res.ok) {
    return (
      <div className="dw-open">
        <FeedProblem result={res} />
      </div>
    )
  }
  if (!row || !str(row.text)) return null

  const tone = str(row.tone)
  const sub = str(row.sub)
  const action = str(row.action_label)
  const go_view = str(row.go_view)
  const patch = row_patch(row)

  return (
    <div className="dw-open">
      <div className="dw-callout">
        <div style={{ minWidth: 0 }}>
          <p className={tone === 'rose' ? 'dw-waits dw-waits--rose' : 'dw-waits'}>
            {tone && <span className={dot_class(tone)} />}
            <span>{str(row.text)}</span>
          </p>
          {sub && <div className="dw-callout__sub">{sub}</div>}
        </div>
        {action && (
          <button
            type="button"
            className="dw-action"
            {...click}
            onClick={() => {
              if (go_view) store.go(go_view, patch)
              else if (patch) store.patch(patch)
            }}
          >
            {action}
          </button>
        )}
      </div>
    </div>
  )
}

function MetricsWidget(props: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const { store, meta } = props
  const editor = useEditor()
  const click = keep_click(editor)
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const rows = res?.ok ? res.rows : []

  return (
    <div className="dw-open">
      {res && !res.ok ? (
        <FeedProblem result={res} />
      ) : (
      <div className="dw-metrics">
        {rows.map((row, idx) => {
          const go_view = str(row.go_view)
          const patch = row_patch(row)
          const clickable = Boolean(go_view || patch)
          return (
            <button
              key={idx}
              type="button"
              className={clickable ? 'dw-metric dw-metric--tap' : 'dw-metric'}
              {...(clickable ? click : {})}
              onClick={() => {
                if (go_view) store.go(go_view, patch)
                else if (patch) store.patch(patch)
              }}
            >
              <span className="dw-metric__val">{str(row.value)}</span>
              <span className="dw-metric__label">{str(row.label)}</span>
            </button>
          )
        })}
      </div>
      )}
    </div>
  )
}

function MetersWidget(props: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const { store, meta } = props
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const rows = res?.ok ? res.rows : []

  return (
    <div className="dw-open">
      {res && !res.ok ? (
        <FeedProblem result={res} />
      ) : (
      <div className="dw-meters">
        {rows.map((row, idx) => {
          const pct = Math.max(0, Math.min(100, num(row.ratio) * 100))
          const tone = str(row.tone) || 'green'
          const fill =
            tone === 'blue'
              ? 'dw-fill dw-fill--blue'
              : tone === 'rose'
                ? 'dw-fill dw-fill--rose'
                : 'dw-fill dw-fill--green'
          return (
            <div key={idx}>
              <div className="dw-meter__row">
                <span className="dw-meter__label">{str(row.label)}</span>
                <span className="dw-meter__val">{str(row.value_text)}</span>
              </div>
              <span className="dw-track">
                <span className={fill} style={{ width: `${Math.max(pct > 0 ? 2 : 0, pct)}%` }} />
              </span>
            </div>
          )
        })}
      </div>
      )}
    </div>
  )
}

function ListWidget(props: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const { store, meta } = props
  const editor = useEditor()
  const click = keep_click(editor)
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const rows = res?.ok ? res.rows : []
  const selected_val = useValue(
    'list selected',
    () => (meta.select_key ? (store.state.get()[meta.select_key] ?? '') : ''),
    [store, meta.select_key],
  )

  return (
    <div className="dw-open">
      {res && !res.ok ? (
        <FeedProblem result={res} />
      ) : (
      <div className="dw-list" {...click}>
        {rows.map((row, idx) => {
          const compact = num(row.compact) === 1
          const disabled = num(row.disabled) === 1
          const tone = str(row.tone)
          const mark = str(row.mark)
          const go_view = str(row.go_view)
          const patch = row_patch(row)
          const sel_val = str(row.select_val)
          const is_selected =
            num(row.selected) === 1 ||
            (Boolean(meta.select_key) && sel_val !== '' && selected_val === sel_val)

          return (
            <button
              key={str(row.id) || idx}
              type="button"
              className={compact ? 'dw-row dw-row--compact' : 'dw-row'}
              disabled={disabled}
              data-selected={is_selected}
              data-tone={tone}
              onClick={() => {
                if (disabled) return
                if (go_view) store.go(go_view, patch)
                else if (patch) store.patch(patch)
              }}
            >
              {compact ? (
                <span className={dot_class(tone)} />
              ) : (
                <span className={mark_class(tone)}>{mark}</span>
              )}
              <span className="dw-row__label">
                {str(row.label)}
                {str(row.sub) && <span className="dw-row__sub">{str(row.sub)}</span>}
              </span>
              <span
                className={tone === 'rose' ? 'dw-row__meta dw-row__meta--rose' : 'dw-row__meta'}
              >
                {str(row.meta)}
              </span>
            </button>
          )
        })}
      </div>
      )}
    </div>
  )
}

function DetailWidget(props: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const { store, meta } = props
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const row = res?.ok ? res.rows[0] : undefined
  if (res && !res.ok) {
    return (
      <div className="dw-open">
        <FeedProblem result={res} />
      </div>
    )
  }
  if (!row) return null

  const kicker = str(row.kicker)
  const title = str(row.title)
  const body = str(row.body)
  const tone = str(row.tone)
  const has_ratio = row.ratio !== null && row.ratio !== undefined
  const ratio = has_ratio ? Math.max(0, Math.min(1, num(row.ratio))) : null
  const foot_bar = str(row.foot_bar)
  const foot_note = str(row.foot_note)

  return (
    <div className="dw-open">
      <div className="dw-detail">
        <div>
          {kicker && (
            <div className="dw-sub" style={{ marginTop: 0, marginBottom: 4 }}>
              {kicker}
            </div>
          )}
          <p className={tone === 'rose' ? 'dw-waits dw-waits--rose' : 'dw-waits'}>{title}</p>
        </div>
        {body && <p className="dw-detail__body">{body}</p>}
        {ratio !== null && (
          <div>
            <span className="dw-track">
              <span
                className={tone === 'rose' ? 'dw-fill dw-fill--rose' : 'dw-fill dw-fill--green'}
                style={{ width: `${Math.max(ratio > 0 ? 4 : 0, ratio * 100)}%` }}
              />
            </span>
            {foot_bar && (
              <div
                className={
                  tone === 'rose' ? 'dw-detail__nums dw-detail__nums--rose' : 'dw-detail__nums'
                }
              >
                {foot_bar}
              </div>
            )}
          </div>
        )}
        {foot_note && (
          <div className="dw-sub" style={{ marginTop: 'auto' }}>
            {foot_note}
          </div>
        )}
      </div>
    </div>
  )
}

function BarsWidget(props: { store: DataFeedStore; meta: DataWidgetMeta; shape_w: number }) {
  const { store, meta, shape_w } = props
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const rows = res?.ok ? res.rows : []
  const max_y = Math.max(3, ...rows.map((r) => Math.max(num(r.total), num(r.active))))
  const chart_h = 94
  const count = Math.max(1, rows.length)
  const avail_w = Math.max(266, Math.round(shape_w - 4))
  const slot_w = Math.max(38, Math.min(84, Math.floor((avail_w - 8) / count)))
  const bar_w = Math.max(20, Math.min(36, Math.round(slot_w * 0.56)))
  const content_w = 8 + count * slot_w
  const width = Math.max(avail_w, content_w)

  return (
    <div className="dw-open">
      {res && !res.ok ? (
        <FeedProblem result={res} />
      ) : (
      <svg
        className="dw-chart"
        viewBox={`0 0 ${width} 120`}
        preserveAspectRatio="xMinYMid meet"
        aria-label="Activity bars"
      >
        {rows.map((r, i) => {
          const total = num(r.total)
          const active = num(r.active)
          const slot_x = 4 + i * slot_w
          const x = slot_x + Math.round((slot_w - bar_w) / 2)
          const h_total = (total / max_y) * chart_h
          const h_active = (active / max_y) * chart_h
          return (
            <g key={i}>
              <rect
                x={x}
                y={6 + chart_h - h_total}
                width={bar_w}
                height={Math.max(total > 0 ? 3 : 0, h_total)}
                rx={4}
                fill="color-mix(in srgb, var(--ink) 11%, transparent)"
              />
              <rect
                x={x}
                y={6 + chart_h - h_active}
                width={bar_w}
                height={Math.max(active > 0 ? 3 : 0, h_active)}
                rx={4}
                fill="var(--rose)"
              />
              <text
                x={x + bar_w / 2}
                y={116}
                textAnchor="middle"
                fontSize={10}
                fill="var(--lead)"
                fontFamily="var(--face-mono)"
              >
                {str(r.label)}
              </text>
            </g>
          )
        })}
      </svg>
      )}
    </div>
  )
}

function TableWidget(props: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const { store, meta } = props
  const res = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const foot_res = use_feed_query(store, meta.feed, meta.footer_sql, meta.params)
  const rows = res?.ok ? res.rows : []
  const foot = foot_res?.ok ? foot_res.rows[0] : undefined

  return (
    <div className="dw-open" style={{ gap: 22 }}>
      {res && !res.ok ? (
        <FeedProblem result={res} />
      ) : (
      <div className="dw-table">
        {rows.map((row, idx) => {
          const ratio = Math.max(0, Math.min(1, num(row.ratio)))
          return (
            <div key={idx} className="dw-table__row">
              <span className="dw-table__name">{str(row.label)}</span>
              <span className="dw-table__num">{str(row.count)}</span>
              <span className="dw-track" style={{ marginTop: 0 }}>
                <span
                  className="dw-fill dw-fill--green"
                  style={{ width: `${Math.max(ratio > 0 ? 4 : 0, ratio * 100)}%` }}
                />
              </span>
              <span className="dw-table__pct">{str(row.pct)}</span>
              <span className="dw-table__num">{str(row.col1)}</span>
              <span className="dw-table__num" style={{ textAlign: 'right' }}>
                {str(row.col2)}
              </span>
            </div>
          )
        })}
      </div>
      )}

      <FeedProblem result={foot_res} />

      {foot && (
        <div className="dw-table__foot">
          <div>
            <div className="dw-big">{str(foot.big_val)}</div>
            <div className="dw-sub" style={{ marginTop: 2 }}>
              {str(foot.big_label)}
            </div>
          </div>
          {str(foot.note) && (
            <p className="dw-waits" style={{ maxWidth: 420 }}>
              {str(foot.note)}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// Generic live bound stone (`meta.bind`): ordinary, movable, arrow-connected tldraw shape
// painted with live label, sublabel, and heat tint directly from a SQLite query.
export function DataBoundShape(props: {
  shape: TLGeoShape
  meta: DataBoundMeta
  drawn: ReactNode
}) {
  const store = use_data_feed()
  const tap = use_board_tap<HTMLDivElement>(() => {
    if (props.meta.go_view) store?.go(props.meta.go_view, props.meta.tap_set)
    else if (props.meta.tap_set) store?.patch(props.meta.tap_set)
  })
  const res = use_feed_query(store, props.meta.feed, props.meta.sql, props.meta.params)
  const selected = useValue(
    'bound selected',
    () => {
      if (!store || !props.meta.select_key || props.meta.select_value === undefined) return false
      return store.state.get()[props.meta.select_key] === props.meta.select_value
    },
    [store, props.meta.select_key, props.meta.select_value],
  )

  if (!store) return props.drawn
  const failed = Boolean(res && !res.ok)
  const row = res?.ok ? res.rows[0] : undefined
  const label = str(row?.label) || props.meta.select_value || ''
  const sub = str(row?.sub)
  const unseen = num(row?.muted) === 1 || num(row?.unseen) === 1
  const heat = unseen ? 0 : Math.max(0, Math.min(1, num(row?.heat)))
  const hot = heat >= 0.72 ? 'high' : heat > 0 ? 'mid' : 'none'

  const mix_pct = Math.round(10 + heat * 72)
  const bg_style: CSSProperties = unseen
    ? {}
    : heat === 0
      ? { background: 'var(--sheet)' }
      : { background: `color-mix(in srgb, var(--rose) ${mix_pct}%, var(--sheet))` }

  return (
    <HTMLContainer
      style={{ width: props.shape.props.w, height: props.shape.props.h, pointerEvents: 'all' }}
    >
      <div
        ref={tap}
        className="dw-stone"
        style={{ ...bg_style, ...scaled(props.shape, props.meta.scale), transformOrigin: '0 0' }}
        data-selected={selected}
        data-unseen={unseen}
        data-hot={hot}
        data-now={num(row?.now) === 1}
      >
        <span className="dw-stone__name">{label}</span>
        {failed ? (
          <FeedProblem result={res} />
        ) : (
          sub && <span className="dw-stone__sub">{sub}</span>
        )}
      </div>
    </HTMLContainer>
  )
}

// Dynamic floating navigation stone built strictly from `meta.view_anchor` shapes on the page.
export function DataNavOverlay() {
  const editor = useEditor()
  const store = use_data_feed()
  const views = useValue('data nav views', () => store?.views(editor) ?? [], [editor, store])
  const active = useValue('data nav active', () => store?.active_view.get() ?? 'all', [store])
  const history = useValue('data nav history', () => store?.history.get() ?? [], [store])

  if (!store || views.length === 0) return null
  const home = views.find((v) => v.home)
  // The way back to the home view is that view's own word.
  const last = history.at(-1)
  const back = home && last?.view === 'all' ? undefined : last

  const click = keep_click(editor)
  return (
    <nav className="dw-nav" aria-label="Canvas views" {...click}>
      {back && (
        <button type="button" className="dw-nav__word dw-nav__back" onClick={() => store.back()}>
          ← {back.label}
        </button>
      )}
      <button
        type="button"
        className="dw-nav__word"
        data-active={active === 'all'}
        onClick={() => store.go('all')}
      >
        {home?.label ?? 'All'}
      </button>
      {views
        .filter((v) => !v.home)
        .map((v) => (
          <button
            key={v.id}
            type="button"
            className="dw-nav__word"
            data-active={active === v.id}
            onClick={() => store.go(v.id)}
          >
            {v.label}
          </button>
        ))}
    </nav>
  )
}

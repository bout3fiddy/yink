// Download the packaged editor only on Code. Its own history is per editing session.
// Source changes use the same shape, history and board sync as any edit.
import { useLayoutEffect, useRef } from 'react'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, placeholder } from '@codemirror/view'
import { javascript } from '@codemirror/lang-javascript'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { source_fits } from './live_session'

const colors = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--code-keyword)' },
  { tag: tags.string, color: 'var(--code-string)' },
  { tag: [tags.bool, tags.number], color: 'var(--code-literal)' },
  { tag: tags.comment, color: 'var(--lead)' },
])

type Props = {
  source: string
  change(source: string, before: string): void
  too_big(): void
  play(): void
  done(): void
}

export default function LiveEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView>()
  const latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: latest.current.source,
      extensions: [
        lineNumbers(), EditorView.lineWrapping, javascript({ jsx: true, typescript: true }),
        syntaxHighlighting(colors), history(),
        placeholder('Type code or import a Paper export.'),
        EditorView.contentAttributes.of({
          'aria-label': 'Component source', autocorrect: 'off', autocapitalize: 'off',
          spellcheck: 'false',
        }),
        keymap.of([
          { key: 'Mod-Enter', run: () => { latest.current.play(); return true } },
          { key: 'Escape', run: () => { latest.current.done(); return true } },
          indentWithTab, ...defaultKeymap, ...historyKeymap,
        ]),
        EditorState.transactionFilter.of(tr => {
          if (!tr.docChanged || source_fits(tr.newDoc.toString())) return tr
          latest.current.too_big()
          return []
        }),
        EditorView.updateListener.of(change => {
          const remote = change.transactions.some(t => t.annotation(Transaction.remote))
          if (change.docChanged && !remote) {
            latest.current.change(change.state.doc.toString(), change.startState.doc.toString())
          }
        }),
      ],
    })
    editor.current = view
    // Native wheel listeners on the canvas pan the board before React gets the event.
    const keep = (event: Event) => event.stopPropagation()
    view.dom.addEventListener('wheel', keep, { passive: true })
    view.dom.addEventListener('contextmenu', keep)
    return () => {
      view.dom.removeEventListener('wheel', keep)
      view.dom.removeEventListener('contextmenu', keep)
      editor.current = undefined
      view.destroy()
    }
  }, [])
  useLayoutEffect(() => {
    const view = editor.current
    if (!view || view.state.doc.toString() === props.source) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: props.source },
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    })
  }, [props.source])
  return <div className="live-source" ref={host} data-live-control="" />
}

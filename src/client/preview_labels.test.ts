import { expect, test } from 'bun:test'
import { PreviewLabels, safe_declarations } from './preview_labels'

test('only plain computed declarations can enter a shared rule', () => {
  expect(safe_declarations('color: rgb(29, 29, 29); width: 112.5px;')).toBe(true)
  for (const value of [
    'background: URL(x);', 'font: "quoted";', 'x: a} p {color:red;', '</style>',
    '/*', '@import', 'x: important !important;', 'x: a\\21;', 'x: var(--foreign);',
  ]) expect(safe_declarations(value)).toBe(false)
})

test('cancelled copies and live documents cannot receive an export sheet', async () => {
  const labels = new PreviewLabels()
  const cancel = new AbortController()
  cancel.abort(new Error('left board'))
  const svg = { isConnected: true } as SVGSVGElement
  await expect(labels.apply(svg, cancel.signal)).rejects.toThrow('left board')
  await expect(labels.apply(svg)).rejects.toThrow('detached')
})

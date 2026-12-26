import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { block_read } from '../../shared/board_block'
import { script_api, script_read } from '../../shared/board_script'
import {
  compile_readonly_sql, data_meta_problem, plot_form_list, widget_kind_list,
} from '../../shared/data_feed'
import { sketch_check } from '../../shared/living_sketch'
import { read_source } from '../../client/live_session'
import { canvas_video_playable, mp4_picture_size } from '../../shared/canvas_video'
import { video_container } from '../../shared/chat_video'
import { pdf_head } from '../../shared/artifact'
import { prng_named } from '../outside/chance'
import { document_pdf, film, film_read } from './files'
import { kinds, type Making } from './kinds'
import {
  choices_sql, components, plot_rows, scripts, sketches, stone_rows, widget_rows,
} from './kinds_text'

const readers: Record<string, (meta: any) => boolean> = {
  widget: (meta) => data_meta_problem(meta) === null,
  bind: (meta) => data_meta_problem(meta) === null,
  script: (meta) => script_read(meta) !== null,
  sketch: (meta) => sketch_check(meta).ok,
  live: ({ live }) => read_source(live) !== null,
  block: (meta) => block_read(meta) !== null,
}

test('Yink reads each of its own kinds as they are made here', () => {
  const read = new Set<string>()
  for (const [name, [, make]] of Object.entries(kinds)) {
    for (let at = 0; at < 60; at += 1) {
      const making: Making = { prng: prng_named(at, name), words: () => 'words', controls: [],
        id: (one) => `shape:new-${one}` }
      for (const { meta } of make(making).shapes) {
        for (const key of Object.keys(meta)) {
          expect([name, key, readers[key]?.(meta) ?? true]).toEqual([name, key, true])
          read.add(key)
        }
      }
    }
  }
  expect(Object.keys(readers).filter((key) => !read.has(key))).toEqual([])
})

test('every question to the feed is answered', () => {
  const db = new Database(':memory:')
  db.run('CREATE TABLE spent (day TEXT, what TEXT, usd REAL)')
  db.run("INSERT INTO spent VALUES ('mon', 'tea', 3.5), ('tue', 'paper', 12), ('wed', NULL, 0)")
  const rows = [...Object.values(widget_rows), ...Object.values(plot_rows), stone_rows].flat()
  for (const sql of [...rows, choices_sql]) {
    const compiled = compile_readonly_sql(sql, { day: '' })
    if (!compiled.ok) throw new Error(`${compiled.error} ${sql}`)
    expect(db.query(compiled.sql).all(...compiled.args as string[]).length).toBeGreaterThan(0)
  }
})

test('no widget, plot, verb or kind of file of Yink’s is left out', () => {
  expect(widget_kind_list.filter((kind) => kind !== 'plot' && !(kind in widget_rows))).toEqual([])
  expect(plot_form_list.filter((form) => !(form in plot_rows))).toEqual([])
  const source = [...scripts, ...sketches.map((one) => one.source)].join('\n')
  const said = (name: string) => name.startsWith('on:') ? `board.on('${name.slice(3)}'`
    : `board.${name}(`
  const verbs = script_api.flatMap(({ names }) => names)
  expect(verbs.filter((name) => !source.includes(said(name)))).toEqual([])
  expect(components.length).toBeGreaterThan(0)
})

test('a film and a document are taken as such', async () => {
  const bytes = film({ width: 320, height: 200, seconds: 4 }, 7)
  const type = video_container(bytes)
  expect(type !== null && canvas_video_playable(type)).toBe(true)
  expect(film_read(bytes)).toEqual({ width: 320, height: 200, seconds: 4 })
  const read = async (from: number, size: number) => bytes.subarray(from, from + size)
  expect(await mp4_picture_size(read, bytes.length)).toEqual({ width: 320, height: 200 })
  expect(pdf_head(document_pdf(1))).toBe(true)
})

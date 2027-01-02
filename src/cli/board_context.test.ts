import { describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  board_write,
  brief_chars_max,
  brief_text,
  chat_lines,
  context_home,
  folder_ensure,
  folder_find,
  folder_remove,
  note_read,
  note_write,
  pages_seen,
  rich_plain,
  type SceneRecord,
} from './board_context'

const temporary = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-context-')))

const rich = (...lines: string[]) => ({
  type: 'doc',
  content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
})

const page = (id: string, name: string): SceneRecord => ({ id, typeName: 'page', name })
const shape = (id: string, parentId: string, x: number, y: number, words: string) => ({
  id,
  typeName: 'shape',
  type: 'geo',
  parentId,
  x,
  y,
  props: { richText: rich(words) },
})

describe('the board folder', () => {
  test("the board's own data keeps its folders in ~/tldraw-sync, any other beside its data", () => {
    expect(context_home('/data/own', '/data/own', '/Users/p')).toBe('/Users/p/tldraw-sync')
    expect(context_home('/tmp/test-1', '/data/own', '/Users/p')).toBe('/tmp/test-1/home')
  })

  test('is made once, renamed with the board, and keeps its code link and notes', () => {
    const home = temporary()
    const code = temporary()
    const made = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    expect(made.created).toBe(true)
    expect(path.basename(made.folder)).toBe('Mechanics (acc4ecca1f00000c)')
    fs.symlinkSync(code, path.join(made.folder, 'code'))
    expect(fs.readFileSync(path.join(made.folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
    const memory = fs.readFileSync(path.join(made.folder, 'AGENTS.md'), 'utf8')
    expect(memory.trim()).toBe('# Mechanics\n\nAbout:')
    expect(fs.existsSync(path.join(home, 'parts', 'README.md'))).toBe(true)
    note_write(made.folder, 'Context: what joining costs', 'What joining a board costs.')
    fs.writeFileSync(path.join(made.folder, 'AGENTS.md'), 'Kept.\n')

    const renamed = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics / How')
    expect(renamed.created).toBe(false)
    expect(path.basename(renamed.folder)).toBe('Mechanics - How (acc4ecca1f00000c)')
    expect(fs.existsSync(made.folder)).toBe(false)
    expect(fs.realpathSync(path.join(renamed.folder, 'code'))).toBe(code)
    expect(fs.readFileSync(path.join(renamed.folder, 'AGENTS.md'), 'utf8')).toBe('Kept.\n')
    expect(note_read(renamed.folder, 'Context: what joining costs')).toBe(
      'What joining a board costs.',
    )
  })

  test('old links become hints once, local to the board, even across renames', () => {
    const home = temporary()
    const old = 'a000000000000001'
    const code = temporary()
    const { folder } = folder_ensure(home, old, 'Vision')
    const file = path.join(folder, 'folders.txt')
    fs.unlinkSync(file)
    fs.symlinkSync(code, path.join(folder, 'code'))
    folder_ensure(home, old, 'Vision')
    expect(fs.readFileSync(file, 'utf8')).toBe(`? ${code}\n`)
    const notes = `${temporary()}\n${temporary()}\n`
    fs.writeFileSync(file, notes)
    const renamed = folder_ensure(home, old, 'Photos')
    expect(fs.readFileSync(path.join(renamed.folder, 'folders.txt'), 'utf8')).toBe(notes)
    const other = folder_ensure(home, 'a000000000000002', 'Algebra')
    expect(fs.readFileSync(path.join(other.folder, 'folders.txt'), 'utf8')).toBe('')
    expect(fs.existsSync(path.join(other.folder, 'code'))).toBe(false)
  })
})

test("a link in the place of a board's folder is never followed", () => {
  const home = temporary()
  const outside = temporary()
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
  fs.rmSync(folder, { recursive: true })
  fs.symlinkSync(outside, folder)
  expect(folder_find(home, 'acc4ecca1f00000c')).toBeNull()
  expect(() => folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')).toThrow('is a link')
  const renamed = folder_ensure(home, 'acc4ecca1f00000c', 'Optics')
  expect(fs.lstatSync(renamed.folder).isDirectory()).toBe(true)
  expect(fs.readdirSync(outside)).toEqual([])
})

test('a link inside the folder never takes what the host writes out of it', () => {
  const home = temporary()
  const outside = temporary()
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
  const pages = path.join(folder, 'pages')
  const brief = path.join(folder, 'brief.md')
  const write = () => note_write(folder, 'Plan', 'What the plan is.')

  fs.rmSync(pages, { recursive: true })
  fs.symlinkSync(outside, pages)
  expect(write).toThrow('is a link')
  folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
  write()
  expect(note_read(folder, 'Plan')).toBe('What the plan is.')

  fs.symlinkSync(path.join(outside, 'brief'), `${brief}.${process.pid}.tmp`)
  board_write(folder, brief, 'The board now.')
  expect(fs.readFileSync(brief, 'utf8')).toBe('The board now.')
  fs.rmSync(path.join(folder, 'CLAUDE.md'))
  fs.symlinkSync(path.join(outside, 'claude'), path.join(folder, 'CLAUDE.md'))
  expect(() => folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')).toThrow('EEXIST')

  fs.renameSync(folder, `${folder} away`)
  fs.mkdirSync(path.join(outside, 'pages'))
  fs.symlinkSync(outside, folder)
  expect(write).toThrow('is a link')
  expect(() => board_write(folder, brief, 'The board now.')).toThrow('is a link')
  expect(fs.readdirSync(outside, { recursive: true })).toEqual(['pages'])
})

test.each(['', 'pages'])('a link put at "%s" as a note is written is not followed', (at) => {
  const home = temporary()
  const outside = temporary()
  fs.mkdirSync(path.join(outside, 'pages'))
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
  const place = path.join(folder, at)
  const away = path.join(home, 'away')
  const write = fs.writeFileSync
  const swap = spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
    swap.mockRestore()
    fs.renameSync(place, away)
    fs.symlinkSync(path.join(outside, at), place)
    write(...args)
  })
  note_write(folder, 'Plan', 'What the plan is.')
  expect(fs.lstatSync(place).isSymbolicLink()).toBe(true)
  expect(fs.readdirSync(outside, { recursive: true })).toEqual(['pages'])
  const kept = path.join(away, at === '' ? 'pages' : '', 'Plan.md')
  expect(fs.readFileSync(kept, 'utf8')).toBe('What the plan is.\n')
})

test("a deleted board's folder goes, but not its code or the parts it saved", () => {
  const home = temporary()
  const code = temporary()
  fs.writeFileSync(path.join(code, 'main.ts'), 'kept')
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
  fs.symlinkSync(code, path.join(folder, 'code'))
  folder_ensure(home, 'aacb8acda6000014', 'Test Board')
  fs.mkdirSync(path.join(home, 'parts', 'staff'))
  note_write(folder, 'Plan', 'A note.')
  expect(folder_remove(home, 'acc4ecca1f00000c')).toBe(true)
  expect(fs.existsSync(folder)).toBe(false)
  expect(fs.readFileSync(path.join(code, 'main.ts'), 'utf8')).toBe('kept')
  expect(fs.existsSync(path.join(home, 'parts', 'staff'))).toBe(true)
  expect(fs.readdirSync(path.join(home, 'boards'))).toEqual(['Test Board (aacb8acda6000014)'])
  expect(folder_remove(home, 'acc4ecca1f00000c')).toBe(false)
  expect(() => folder_remove(home, '../boards')).toThrow()
})

describe('the brief', () => {
  test("names each page with its words in reading order, groups' children placed", () => {
    const records: SceneRecord[] = [
      page('page:a', 'Plan'),
      page('page:b', 'Empty'),
      shape('shape:2', 'page:a', 400, 0, 'right'),
      shape('shape:1', 'page:a', 0, 10, 'left'),
      { id: 'shape:g', typeName: 'shape', type: 'group', parentId: 'page:a', x: 0, y: 500 },
      shape('shape:3', 'shape:g', 0, 0, 'below'),
      { ...shape('shape:4', 'page:a', 0, -100, ''), props: { text: 'plain' } },
    ]
    const [plan, empty] = pages_seen(records)
    expect(plan!.words).toEqual(['plain', 'left', 'right', 'below'])
    expect(plan!.counts).toBe('5 shapes: 4 boxes, 1 groups')
    expect(empty!.counts).toBe('empty')
    const chat = chat_lines(
      [{ text: 'Pip, hello', reply: 'Hi.', claim: { label: 'Pip' }, created_at_ms: 1 }],
      [{ author: { label: 'Moss' }, text: 'Done.', created_at_ms: 3 }],
    )
    const text = brief_text({ board: 'Mechanics', records, agents: ['Pip'], chat }, new Date(0))
    expect(text).toContain('# Mechanics: the board now')
    expect(text).toContain('2 pages. Agents on it: Pip.')
    expect(text).toContain('## Page "Plan" (page:a)')
    expect(text).toMatch(/- Person: Pip, hello\n- Pip: Hi\.\n- Moss: Done\./u)
  })

  test('stays short on a board of any size', () => {
    const records: SceneRecord[] = []

    for (let p = 0; p < 40; p++) {
      records.push(page(`page:${p}`, `Page ${p}`))

      for (let s = 0; s < 200; s++) {
        records.push(shape(`shape:${p}-${s}`, `page:${p}`, s, s * 50, 'word '.repeat(60)))
      }
    }

    const text = brief_text({ board: 'Big', records, agents: [], chat: [] }, new Date(0))
    expect(text.length).toBeLessThanOrEqual(brief_chars_max + 20)
    expect(text).toContain('## Page "Page 39"')
  })

  test("reads tldraw's rich text as its paragraphs", () => {
    expect(rich_plain(rich('one', 'two'))).toBe('one / two')
    expect(rich_plain(undefined)).toBe('')
  })
})

test('a note swapped for a link as it is read is never followed', () => {
  const home = temporary()
  const outside = temporary()
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
  const note = path.join(folder, 'pages', 'Plan.md')
  const linked = path.join(outside, 'Plan.md')
  fs.writeFileSync(linked, 'Words from outside the board folder.\n')
  note_write(folder, 'Plan', 'Words from the board note.')

  const read = fs.readFileSync
  const swap = spyOn(fs, 'readFileSync').mockImplementation(((...args: unknown[]) => {
    if (args[0] === note) {
      fs.unlinkSync(note)
      fs.symlinkSync(linked, note)
    }
    return Reflect.apply(read, fs, args)
  }) as typeof fs.readFileSync)

  let words: string | null
  try {
    words = note_read(folder, 'Plan')
  } finally {
    swap.mockRestore()
  }
  expect(words).toBe('Words from the board note.')
})

test('pages with the same name keep separate notes', async () => {
  const { note_run } = await import('./page_notes')
  const home = temporary()
  try {
    const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    const records: SceneRecord[] = [
      page('page:first', 'Plan'),
      ...['First goal', 'First decision', 'First open question'].map((text, at) =>
        shape(`shape:first-${at}`, 'page:first', 0, at * 100, text)),
      page('page:second', 'Plan'),
      ...['Second goal', 'Second decision', 'Second open question'].map((text, at) =>
        shape(`shape:second-${at}`, 'page:second', 0, at * 100, text)),
    ]
    const [first, second] = pages_seen(records)
    const program = (answer: string, capture?: string): string[] => [
      process.execPath,
      '-e',
      `import fs from 'node:fs'\nlet input = ''\n` +
        'for await (const chunk of process.stdin) input += chunk\n' +
        `${capture === undefined ? '' : `fs.writeFileSync(${JSON.stringify(capture)}, input)\n`}` +
        `console.log(${JSON.stringify(answer)})`,
    ]
    expect(await note_run(program('First page note.'), folder, 'Mechanics', first!).done).toBe(true)
    const prompt = path.join(home, 'second-prompt.txt')
    const second_run = note_run(program('Second page note.', prompt), folder, 'Mechanics', second!)
    expect(await second_run.done).toBe(true)
    expect(fs.readFileSync(prompt, 'utf8')).not.toContain('First page note.')
    expect(note_read(folder, first!.id)).toBe('First page note.')
    expect(note_read(folder, second!.id)).toBe('Second page note.')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})


test('keeps the saved words folder after a rename recreates the old path', () => {
  const home = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const first = folder_ensure(home, id, 'Alpha').folder
    const saved = 'Keep the timetable on page two.\n'
    fs.writeFileSync(path.join(first, 'AGENTS.md'), saved)
    const renamed = folder_ensure(home, id, 'Beta').folder
    const old = path.join(home, 'boards', `Alpha (${id})`)
    fs.mkdirSync(path.join(old, 'shots'), { recursive: true })
    fs.writeFileSync(path.join(old, 'AGENTS.md'), 'Earlier words.\n')
    const boards = path.join(home, 'boards')
    const listed = fs.readdirSync
    const sorted = spyOn(fs, 'readdirSync').mockImplementation(((...args: unknown[]) => {
      const entries = (listed as (...a: unknown[]) => unknown)(...args)
      if (args[0] !== boards || !Array.isArray(entries)) return entries
      return [...entries].sort((one, other) => {
        const a = typeof one === 'string' ? one : (one as { name: string }).name
        const b = typeof other === 'string' ? other : (other as { name: string }).name
        return a < b ? -1 : a > b ? 1 : 0
      })
    }) as typeof fs.readdirSync)
    try {
      expect(folder_find(home, id)).toBe(renamed)
      expect(fs.readFileSync(path.join(renamed, 'AGENTS.md'), 'utf8')).toBe(saved)
    } finally {
      sorted.mockRestore()
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a link at the folder name a pointer remembers is never returned', () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  const boards = path.join(home, 'boards')
  const remembered = path.join(boards, `Alpha (${id})`)
  const real = path.join(boards, `Beta (${id})`)
  const first = folder_ensure(home, id, 'Alpha').folder
  fs.renameSync(first, path.join(home, 'away'))
  fs.mkdirSync(real)
  fs.symlinkSync(outside, remembered)
  const linked = folder_find(home, id)
  expect(linked).not.toBeNull()
  expect(fs.lstatSync(linked!).isDirectory()).toBe(true)
  expect(linked).toBe(real)
  fs.unlinkSync(remembered)
  fs.writeFileSync(remembered, 'words, not a folder')
  const filed = folder_find(home, id)
  expect(filed).not.toBeNull()
  expect(fs.lstatSync(filed!).isDirectory()).toBe(true)
  expect(filed).toBe(real)
})

test('a link or a second name in place of the board words is refused', () => {
  const home = temporary()
  const outside = temporary()
  try {
    const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    const secret = path.join(outside, 'secret.md')
    const words = 'Words the board must not read or change.\n'
    fs.writeFileSync(secret, words)
    const file = path.join(folder, 'AGENTS.md')

    const replaced = (make: () => void) => {
      fs.rmSync(file, { force: true })
      make()
      expect(() => folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')).toThrow('EEXIST')
      expect(fs.readFileSync(secret, 'utf8')).toBe(words)
    }

    replaced(() => fs.symlinkSync(secret, file))
    replaced(() => fs.linkSync(secret, file))
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a code link swapped while the board folder opens does not stop it', () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const { folder } = folder_ensure(home, id, 'Mechanics')
    fs.rmSync(path.join(folder, 'folders.txt'))
    fs.symlinkSync(outside, path.join(folder, 'code'))
    const real = fs.lstatSync
    let swapped = false
    const spy = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      const seen = (real as (...a: unknown[]) => fs.Stats)(...args)
      if (
        !swapped &&
        typeof args[0] === 'string' &&
        args[0].endsWith(`${path.sep}code`) &&
        !args[0].startsWith(folder)
      ) {
        swapped = true
        fs.unlinkSync(args[0])
        fs.mkdirSync(args[0])
      }
      return seen
    }) as typeof fs.lstatSync)
    try {
      expect(() => folder_ensure(home, id, 'Mechanics')).not.toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(swapped).toBe(true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a folder pointer is neither read nor written through a link in the board home', async () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const boards = path.join(home, 'boards')
    const old = path.join(boards, `Old (${id})`)
    const chosen = path.join(boards, `Chosen (${id})`)
    fs.mkdirSync(old, { recursive: true, mode: 0o700 })
    fs.mkdirSync(chosen, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(old, 'AGENTS.md'), '# Old\n\nAbout: Older words.\n')
    const { createHash } = await import('node:crypto')
    const key = createHash('sha256').update(id).digest('hex')
    const stat = fs.lstatSync(chosen)
    fs.writeFileSync(path.join(outside, key), `${stat.dev}:${stat.ino}\nChosen (${id})\n`)
    fs.symlinkSync(outside, path.join(home, '.board-folders'))
    const found = folder_find(home, id)
    expect(found === null ? null : path.basename(found)).toBe(`Old (${id})`)
    folder_ensure(home, id, 'Old')
    expect(fs.readFileSync(path.join(outside, key), 'utf8')).toBe(
      `${stat.dev}:${stat.ino}\nChosen (${id})\n`,
    )
    expect(fs.readdirSync(outside)).toEqual([key])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a region with more words than the brief shows says how many were left out', () => {
  const records: SceneRecord[] = [page('page:a', 'Plan')]
  for (let i = 0; i < 45; i++) {
    records.push(shape(`shape:${i}`, 'page:a', i, 0, `word${i}`))
  }
  const text = brief_text({ board: 'Mechanics', records, agents: [], chat: [] }, new Date(0))
  expect(text).toContain('word39 · … 5 more')
  expect(text).not.toContain('word40')
})

test('a cut shape word keeps emoji whole in the board brief', () => {
  const records: SceneRecord[] = [
    page('page:a', 'Plan'),
    shape('shape:1', 'page:a', 0, 0, 'a' + '😀'.repeat(200)),
  ]
  const [seen] = pages_seen(records)
  expect(seen!.words).toHaveLength(1)
  const word = seen!.words[0]!
  expect(word.startsWith('a😀')).toBe(true)
  expect(word.endsWith('…')).toBe(true)
  expect(new TextDecoder().decode(new TextEncoder().encode(word))).toBe(word)
  const brief = brief_text({ board: 'Mechanics', records, agents: [], chat: [] }, new Date(0))
  expect(brief).toContain(word)
  expect(new TextDecoder().decode(new TextEncoder().encode(brief))).toBe(brief)
})


test('a page note keeps an emoji whole when agent output is cut', async () => {
  const { note_run } = await import('./page_notes')
  const home = temporary()
  try {
    const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    const records: SceneRecord[] = [
      page('page:a', 'Plan'),
      shape('shape:1', 'page:a', 0, 0, 'First goal'),
      shape('shape:2', 'page:a', 0, 100, 'Second goal'),
      shape('shape:3', 'page:a', 0, 200, 'Third goal'),
    ]
    const [first] = pages_seen(records)
    const output = 'a'.repeat(10) + '😀' + 'b'.repeat(15999)
    const program = [process.execPath, '-e', `process.stdout.write(${JSON.stringify(output)})`]
    expect(await note_run(program, folder, 'Mechanics', first!).done).toBe(true)
    expect(note_read(folder, first!.id)).toBe('b'.repeat(1999) + '…')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('pointer working copies left by a dead host are swept on the next open', async () => {
  const home = temporary()
  const id = 'acc4ecca1f00000c'
  const other = 'aacb8acda6000014'
  const { createHash } = await import('node:crypto')
  const key = createHash('sha256').update(id).digest('hex')
  const other_key = createHash('sha256').update(other).digest('hex')
  const folder = path.join(home, '.board-folders')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
  const live = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'])
  const orphans = [
    path.join(folder, `${key}.${dead}.tmp`),
    path.join(folder, `${other_key}.${dead}.tmp`),
  ]
  const active = path.join(folder, `${key}.${live.pid}.tmp`)
  try {
    for (const file of [...orphans, active]) {
      fs.writeFileSync(file, '1:2\nMechanics\n', { mode: 0o600 })
    }
    folder_ensure(home, id, 'Mechanics')
    for (const file of orphans) expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(active)).toBe(true)
    expect(fs.existsSync(path.join(folder, key))).toBe(true)
  } finally {
    live.kill()
    await live.exited
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('the shared parts readme refuses links to outside files', () => {
  const home = temporary()
  const outside = temporary()
  try {
    const secret = path.join(outside, 'secret.md')
    const words = 'Words outside the board folder.\n'
    fs.writeFileSync(secret, words)
    folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    const readme = path.join(home, 'parts', 'README.md')
    const make = [
      () => fs.symlinkSync(secret, readme),
      () => fs.linkSync(secret, readme),
    ]
    for (const link of make) {
      fs.rmSync(readme, { force: true })
      link()
      expect(() => folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')).toThrow('EEXIST')
      expect(fs.readFileSync(secret, 'utf8')).toBe(words)
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('links in place of folders.txt are refused', () => {
  const home = temporary()
  const outside = temporary()
  try {
    const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    const file = path.join(folder, 'folders.txt')
    const secret = path.join(outside, 'secret.md')
    const words = 'Words outside the board folder.\n'
    fs.writeFileSync(secret, words)
    for (const link of [
      () => fs.symlinkSync(secret, file),
      () => fs.linkSync(secret, file),
    ]) {
      fs.rmSync(file, { force: true })
      link()
      expect(() => folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')).toThrow('EEXIST')
      expect(fs.readFileSync(secret, 'utf8')).toBe(words)
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a board folder opens again when a file sits in place of pages', () => {
  const home = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const { folder } = folder_ensure(home, id, 'Mechanics')
    note_write(folder, 'Plan', 'What the plan is.')
    expect(folder_ensure(home, id, 'Mechanics').folder).toBe(folder)
    expect(note_read(folder, 'Plan')).toBe('What the plan is.')
    const pages = path.join(folder, 'pages')
    fs.rmSync(pages, { recursive: true })
    fs.writeFileSync(pages, 'not a folder\n')
    let failed = false
    try {
      folder_ensure(home, id, 'Mechanics')
    } catch {
      failed = true
    }
    expect({ failed, pages: fs.lstatSync(pages).isDirectory() }).toEqual({
      failed: false,
      pages: true,
    })
    expect(fs.readdirSync(pages)).toEqual([])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a style file link is cleared on open but a real style or folder stays', () => {
  const home = temporary()
  const outside = temporary()
  try {
    const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    const file = path.join(folder, 'style.md')
    const secret = path.join(outside, 'secret.md')
    const words = 'Words outside the board folder.\n'
    fs.writeFileSync(secret, words)
    for (const link of [() => fs.symlinkSync(secret, file), () => fs.linkSync(secret, file)]) {
      fs.rmSync(file, { force: true })
      link()
      folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
      expect(fs.lstatSync(file, { throwIfNoEntry: false })).toBeUndefined()
      expect(fs.readFileSync(secret, 'utf8')).toBe(words)
    }
    fs.writeFileSync(file, 'Cards are rounded.\n', { mode: 0o600 })
    folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    expect(fs.readFileSync(file, 'utf8')).toBe('Cards are rounded.\n')
    fs.rmSync(file)
    fs.mkdirSync(path.join(file, 'kept'), { recursive: true })
    fs.writeFileSync(path.join(file, 'kept', 'note'), 'Saved words.')
    folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    expect(fs.readFileSync(path.join(file, 'kept', 'note'), 'utf8')).toBe('Saved words.')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a board folder swapped to a link as its pages folder opens does not stop it', () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const { folder } = folder_ensure(home, id, 'Mechanics')
    const pages = path.join(folder, 'pages')
    fs.mkdirSync(path.join(outside, 'target'))
    fs.symlinkSync(path.join(outside, 'target'), path.join(outside, 'pages'))
    const real = fs.lstatSync
    let swapped = false
    const spy = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      if (!swapped && args[0] === pages) {
        swapped = true
        fs.renameSync(folder, `${folder} away`)
        fs.symlinkSync(outside, folder)
      }
      return (real as (...a: unknown[]) => fs.Stats)(...args)
    }) as typeof fs.lstatSync)
    try {
      expect(() => folder_ensure(home, id, 'Mechanics')).not.toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(swapped).toBe(true)
    expect(fs.lstatSync(pages).isSymbolicLink()).toBe(true)
    expect(fs.readdirSync(path.join(outside, 'target'))).toEqual([])
    expect(fs.lstatSync(`${folder} away`).isDirectory()).toBe(true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a board or pages folder moved while sweeping keeps its temp files outside', () => {
  const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
  const id = 'acc4ecca1f00000c'
  for (const place of ['board', 'pages'] as const) {
    const root = temporary()
    const home = path.join(root, 'home')
    const away = path.join(root, 'away')
    fs.mkdirSync(home)
    fs.mkdirSync(away)
    try {
      const { folder } = folder_ensure(home, id, 'Mechanics')
      const target = place === 'board' ? folder : path.join(folder, 'pages')
      const name = place === 'board' ? `AGENTS.md.${dead}.tmp` : `Plan.md.${dead}.tmp`
      fs.writeFileSync(path.join(target, name), 'working copy\n')
      const moved = path.join(away, place)
      const victim = path.join(moved, name)
      const listed = fs.readdirSync
      let moved_once = false
      const swap = spyOn(fs, 'readdirSync').mockImplementation(((...args: unknown[]) => {
        if (!moved_once && typeof args[0] === 'string' && fs.realpathSync(args[0]) === target) {
          moved_once = true
          fs.renameSync(target, moved)
        }
        return (listed as (...values: unknown[]) => string[])(...args)
      }) as typeof fs.readdirSync)
      try {
        folder_ensure(home, id, 'Mechanics')
      } finally {
        swap.mockRestore()
      }
      expect(moved_once).toBe(true)
      expect(fs.existsSync(victim)).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('board files with concealed characters are refused when read into prompts', () => {
  const home = temporary()
  try {
    const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    fs.writeFileSync(path.join(folder, 'pages', 'Plan.md'), 'Keep \u202eorders hidden.')
    fs.writeFileSync(path.join(folder, 'brief.md'), 'Board has \ufffdbroken words.')
    expect(note_read(folder, 'Plan')).toBeNull()
    fs.writeFileSync(path.join(folder, 'pages', 'Plan.md'), 'The plan is clear.')
    expect(note_read(folder, 'Plan')).toBe('The plan is clear.')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a hard line break takes the same two-line box as two paragraphs', async () => {
  const { box_of } = await import('./board_context')
  const text = (id: string, content: unknown[]): SceneRecord => ({
    id,
    typeName: 'shape',
    type: 'text',
    parentId: 'page:a',
    x: 0,
    y: 0,
    props: {
      richText: { type: 'doc', content: [{ type: 'paragraph', content }] },
      autoSize: true,
      size: 'm',
    },
  })
  const hard = text('shape:hard', [
    { type: 'text', text: 'Alpha' },
    { type: 'hardBreak' },
    { type: 'text', text: 'Beta' },
  ])
  const lines: SceneRecord = {
    ...text('shape:lines', [{ type: 'text', text: 'Alpha' }]),
    props: {
      richText: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Alpha' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Beta' }] },
        ],
      },
      autoSize: true,
      size: 'm',
    },
  }
  const by_id = new Map([hard, lines].map((record) => [record.id, record]))
  expect(rich_plain(hard.props?.richText)).toBe('Alpha / Beta')
  expect(box_of(hard, by_id)).toEqual(box_of(lines, by_id))
})

test('a style link swapped while the board folder opens does not stop it', () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const { folder } = folder_ensure(home, id, 'Mechanics')
    fs.symlinkSync(path.join(outside, 'style.md'), path.join(folder, 'style.md'))
    const real = fs.lstatSync
    let swapped = false
    const spy = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      const seen = (real as (...values: unknown[]) => fs.Stats)(...args)
      if (
        !swapped &&
        typeof args[0] === 'string' &&
        args[0].endsWith(`${path.sep}style.md`) &&
        !args[0].startsWith(folder)
      ) {
        swapped = true
        fs.unlinkSync(args[0])
        fs.mkdirSync(args[0])
      }
      return seen
    }) as typeof fs.lstatSync)
    try {
      expect(() => folder_ensure(home, id, 'Mechanics')).not.toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(swapped).toBe(true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a pages folder replaced by a link during opening does not stop the board', () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const { folder } = folder_ensure(home, id, 'Mechanics')
    const pages = path.join(folder, 'pages')
    fs.mkdirSync(path.join(outside, 'target'))
    const real = fs.lstatSync
    let swapped = false
    const spy = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      const seen = (real as (...a: unknown[]) => fs.Stats)(...args)
      if (
        !swapped &&
        typeof args[0] === 'string' &&
        args[0].endsWith(`${path.sep}pages`) &&
        !args[0].startsWith(folder)
      ) {
        swapped = true
        fs.renameSync(pages, `${pages} away`)
        fs.symlinkSync(path.join(outside, 'target'), pages)
      }
      return seen
    }) as typeof fs.lstatSync)
    try {
      expect(() => folder_ensure(home, id, 'Mechanics')).not.toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(swapped).toBe(true)
    expect(fs.readdirSync(path.join(outside, 'target'))).toEqual([])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('the shared parts readme is never written through a folder link', () => {
  const home = temporary()
  const outside = temporary()
  try {
    fs.symlinkSync(outside, path.join(home, 'parts'))
    expect(() => folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')).toThrow()
    expect(fs.readdirSync(outside)).toEqual([])
    fs.unlinkSync(path.join(home, 'parts'))
    folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    expect(fs.readFileSync(path.join(home, 'parts', 'README.md'), 'utf8')).toContain('# Parts')
    expect(fs.readdirSync(outside)).toEqual([])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a code link target with concealed characters is kept out of folders.txt', () => {
  const home = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const { folder } = folder_ensure(home, id, 'Mechanics')
    const file = path.join(folder, 'folders.txt')
    fs.unlinkSync(file)
    fs.symlinkSync('/tmp/project\u202Etxt', path.join(folder, 'code'))
    folder_ensure(home, id, 'Mechanics')
    expect(fs.readFileSync(file, 'utf8').includes('\u202e')).toBe(false)
    fs.unlinkSync(path.join(folder, 'code'))
    fs.unlinkSync(file)
    const broken = Buffer.from([0x2f, 0x74, 0x6d, 0x70, 0x2f, 0xff, 0xfe])
    fs.symlinkSync(broken, path.join(folder, 'code'))
    folder_ensure(home, id, 'Mechanics')
    expect(fs.readFileSync(file, 'utf8').includes('\ufffd')).toBe(false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a code link unread while the folder opens still becomes its hint on a later open', () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  try {
    const { folder } = folder_ensure(home, id, 'Mechanics')
    const file = path.join(folder, 'folders.txt')
    const code = path.join(folder, 'code')
    fs.rmSync(file, { force: true })
    fs.symlinkSync(outside, code)
    const real = fs.lstatSync
    let swapped = false
    const spy = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
      const seen = (real as (...a: unknown[]) => fs.Stats)(...args)
      if (
        !swapped &&
        typeof args[0] === 'string' &&
        args[0].endsWith(`${path.sep}code`) &&
        !args[0].startsWith(folder)
      ) {
        swapped = true
        fs.unlinkSync(args[0])
        fs.mkdirSync(args[0])
      }
      return seen
    }) as typeof fs.lstatSync)
    try {
      expect(() => folder_ensure(home, id, 'Mechanics')).not.toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(swapped).toBe(true)
    expect(fs.existsSync(file)).toBe(false)
    fs.rmSync(code, { recursive: true, force: true })
    fs.symlinkSync(outside, code)
    folder_ensure(home, id, 'Mechanics')
    expect(fs.readFileSync(file, 'utf8')).toBe(`? ${outside}\n`)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('blank lines from hard breaks and empty paragraphs keep their drawn height', async () => {
  const { box_of } = await import('./board_context')
  const text = (id: string, content: unknown[]): SceneRecord => ({
    id,
    typeName: 'shape',
    type: 'text',
    parentId: 'page:a',
    x: 0,
    y: 0,
    props: { richText: { type: 'doc', content }, autoSize: true, size: 'm' },
  })
  const paragraphs = (...words: string[]) =>
    words.map((word) => ({ type: 'paragraph', content: [{ type: 'text', text: word }] }))
  const height = (shape: SceneRecord) => box_of(shape, new Map([[shape.id, shape]]))?.h
  const two = text('shape:two', paragraphs('Alpha', 'Beta'))
  const three = text('shape:three', paragraphs('Alpha', 'Beta', 'Gamma'))
  const broken = text('shape:broken', [{
    type: 'paragraph',
    content: [
      { type: 'text', text: 'Alpha' },
      { type: 'hardBreak' },
      { type: 'hardBreak' },
      { type: 'text', text: 'Beta' },
    ],
  }])
  const leading = text('shape:leading', paragraphs('', 'Alpha'))
  const trailing = text('shape:trailing', paragraphs('Alpha', ''))
  const ended = text('shape:ended', [{
    type: 'paragraph',
    content: [{ type: 'text', text: 'Alpha' }, { type: 'hardBreak' }],
  }])
  const blank_first = text('shape:first', [{ type: 'paragraph' }, {
    type: 'paragraph',
    content: [{ type: 'text', text: 'Alpha' }],
  }])
  expect(height(broken)).toBe(height(three))
  expect(height(leading)).toBe(height(two))
  expect(height(trailing)).toBe(height(two))
  expect(height(ended)).toBe(height(two))
  expect(height(blank_first)).toBe(height(two))
  expect(height(text('shape:one', paragraphs('Alpha')))!).toBeLessThan(height(two)!)
})

test('a shape declaring only state defaults has those words in its map', () => {
  const records: SceneRecord[] = [
    page('page:a', 'Plan'),
    {
      ...shape('shape:1', 'page:a', 0, 0, ''),
      meta: { state_defaults: { window: '7d' } },
    } as SceneRecord,
  ]
  const [seen] = pages_seen(records)
  expect(seen!.words).toEqual(['state:window'])
})

test('a shape the board keeps without points lands in one region of its page', () => {
  const records: SceneRecord[] = [
    page('page:a', 'Plan'),
    { id: 'shape:line', typeName: 'shape', type: 'line', parentId: 'page:a' },
  ]
  const seen = pages_seen(records)[0]!
  expect(seen.regions.flatMap((region) => region.ids)).toEqual(['shape:line'])
  expect(seen.counts).toContain('1 shapes')
})


test('a swapped board folder path stops writes when the folder has no pages', () => {
  const home = temporary()
  const outside = temporary()
  const id = 'acc4ecca1f00000c'
  const { folder } = folder_ensure(home, id, 'Mechanics')
  for (const name of ['AGENTS.md', 'CLAUDE.md', 'folders.txt']) {
    fs.rmSync(path.join(folder, name), { force: true })
  }
  fs.rmSync(path.join(folder, 'pages'), { recursive: true, force: true })
  const moved = `${folder} away`
  const real = fs.lstatSync
  let swapped = false
  const spy = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
    if (!swapped && args[0] === path.join(folder, 'pages')) {
      swapped = true
      fs.renameSync(folder, moved)
      fs.symlinkSync(outside, folder)
    }
    return (real as (...values: unknown[]) => fs.Stats)(...args)
  }) as typeof fs.lstatSync)
  try {
    folder_ensure(home, id, 'Mechanics')
  } finally {
    spy.mockRestore()
  }
  try {
    expect(swapped).toBe(true)
    expect(fs.existsSync(path.join(moved, 'AGENTS.md'))).toBe(false)
    expect(fs.readdirSync(outside)).toEqual([])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

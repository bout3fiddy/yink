// The links, pipes and second names an agent may put in its folder, as a program meets them.

import { expect, test } from 'bun:test'
import { Clock } from './clock'
import { Files } from './files'
import { FilesApi, type Caller } from './files_api'

const owner = { gone: false, enter: (run: () => void) => run() }

function made() {
  const files = new Files(() => 0)
  const waited: string[] = []
  const caller: Caller = {
    uid: 501, gone: false, umask: 0, cwd: '/', check: () => {}, changing: () => {},
    changed: () => {}, output: () => {}, waits_for_ever: (file) => void waited.push(file),
  }
  const clock = new Clock(Date.UTC(2026, 0, 1))
  const api = new FilesApi(files, caller, clock, () => 'a', () => 0, owner).api
  const seen: string[] = []
  files.on_astray = (what, file, at) => void seen.push(`${what} ${file} ${at}`)
  files.make_file('/mine/words', 'theirs')
  files.make_folder('/own')
  const fs = api as unknown as typeof import('node:fs')
  return { files, fs, seen, waited }
}

test('what is read and changed by a link is told of, and what is refused is not', () => {
  const { files, fs, seen } = made()
  for (const [name, target] of [['file', '/mine/words'], ['folder', '/mine']] as const) {
    files.make_link(`/own/${name}`, target)
    files.find(`/own/${name}`, 0, 'look', false).node!.astray = true
  }
  expect(fs.lstatSync('/own/file').isSymbolicLink()).toBe(true)
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW
  expect(() => fs.openSync('/own/file', flags)).toThrow('ELOOP')
  expect(seen).toEqual([])
  expect(fs.readFileSync('/own/file', 'utf8')).toBe('theirs')
  fs.writeFileSync('/own/folder/more', 'x')
  fs.unlinkSync('/own/folder/more')
  fs.unlinkSync('/own/file')
  expect(seen).toEqual(['read /own/file /mine/words', 'create /own/folder/more /mine/more',
    'write /own/folder/more /mine/more', 'unlink /own/folder/more /mine/more'])
})

test('a second name reads as a file, and is told of', () => {
  const { files, fs, seen } = made()
  files.make_second_name('/own/words', '/mine/words')
  expect(fs.statSync('/own/words').nlink).toBe(2)
  const fd = fs.openSync('/own/words', fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  expect(seen).toEqual([])
  fs.readSync(fd, Buffer.alloc(3))
  expect(seen).toEqual(['read /own/words /mine/words'])
  fs.unlinkSync('/own/words')
  expect(fs.readFileSync('/mine/words', 'utf8')).toBe('theirs')
  expect(seen).toHaveLength(1)
})

test('a pipe is opened at once only when the program does not wait', () => {
  const { files, fs, waited } = made()
  files.make_file('/own/pipe', '').pipe = true
  const { O_RDONLY, O_WRONLY, O_NONBLOCK } = fs.constants
  const fd = fs.openSync('/own/pipe', O_RDONLY | O_NONBLOCK)
  expect(fs.fstatSync(fd).isFIFO()).toBe(true)
  expect(fs.fstatSync(fd).isFile()).toBe(false)
  expect(() => fs.openSync('/own/pipe', O_WRONLY | O_NONBLOCK)).toThrow('ENXIO')
  expect(waited).toEqual([])
  expect(() => fs.readFileSync('/own/pipe')).toThrow()
  expect(waited).toEqual(['/own/pipe'])
})

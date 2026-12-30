import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../../shared/assert'
import type { Computer } from '../outside/computer'
import type { Program } from '../outside/program'
import { page_names as pen_names, pen_text } from '../pen/pack'
import { page_pack, page_texts, type PagePack, type PageTexts } from '../screen/pack_page'
import { names_far } from '../outside/cloudflare'
import { app_packed, type AppPacked } from './cloud'
import {
  Pack, pack_text, root, type Instrument, type Overlay, type PackName,
} from './pack'
import { Releases } from './releases'
import { rtc_stand } from './rtc_program'
import { version, older, version_after } from './version'

export type Packs = {
  readonly command: Pack
  readonly picture_thread: Pack
  readonly releases: Releases
  readonly pen: Pack
  readonly page: PagePack
  readonly handshake: Pack
  readonly names: Pack
  readonly roads: Pack
  readonly apps: readonly AppPacked[]
}

const page_names = [
  'window', 'document', 'navigator', 'RTCPeerConnection', 'localStorage', 'sessionStorage',
] as const

export type Texts = {
  readonly programs: Readonly<Record<PackName, string>>
  readonly pen: string
  readonly page: PageTexts
}

export async function texts_make(overlay?: Overlay, instrument?: Instrument): Promise<Texts> {
  const text = (name: PackName) => pack_text(name, overlay, instrument)
  const [command, picture_thread, handshake, names, roads, pen, page] = await Promise.all([
    text('command'), text('picture_thread'), text('handshake'), text('names'), text('roads'),
    pen_text(overlay, instrument), page_texts(overlay, instrument),
  ])
  return { programs: { command, picture_thread, handshake, names, roads }, pen, page }
}

export async function packs_of({ programs, pen, page }: Texts): Promise<Packs> {
  const now = {
    version, command: new Pack('command', programs.command),
    picture_thread: new Pack('picture_thread', programs.picture_thread),
    page: fs.readFileSync(path.join(root, 'index.html'), 'utf8'),
    worker: fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8'),
  }
  const releases = new Releases(now)
  await releases.old_find()
  return {
    command: now.command, picture_thread: now.picture_thread, releases,
    pen: new Pack('pen', pen, pen_names), page: page_pack(page),
    handshake: new Pack('handshake', programs.handshake, names_far),
    names: new Pack('names', programs.names, names_far),
    roads: new Pack('roads', programs.roads, page_names),
    apps: await Promise.all([version, ...releases.old, ...numbers_next()].map((number) =>
      app_packed(page_files(releases, number)))),
  }
}

export const packs_make = async (overlay?: Overlay, instrument?: Instrument): Promise<Packs> =>
  packs_of(await texts_make(overlay, instrument))

export const port = 7357
const runtimes = { node: '/opt/homebrew/bin/node', bun: '/opt/homebrew/bin/bun' } as const

export function runtime_install(
  computer: Computer, packs: Packs, runtime: keyof typeof runtimes,
): void {
  computer.install(runtimes[runtime], {
    live: (program) => yink_run(program, packs),
    script: (program, source) => void script_pack(source).start(program, '[eval]'),
  })
}

const scripts = new Map<string, Pack>()
const scripts_max = 20

function script_pack(source: string): Pack {
  const made = scripts.get(source) ?? new Pack('script', source)
  assert(scripts.size < scripts_max, 'Yink has a few scripts of its own')
  scripts.set(source, made)
  return made
}

export function runtime_file(computer: Computer): string {
  const file = Object.values(runtimes).find((one) => computer.stand_at(one) !== undefined)
  assert(file !== undefined, 'a computer with Yink has what runs it')
  return file
}

export function yink_run(program: Program, packs: Packs): void {
  const { computer, options } = program
  const file = options.argv[1]
  assert(file !== undefined, 'the runtime is given a file to run')
  if (!computer.files.find_quietly(file, 0, 'open', true)?.node) {
    program.output(2, Buffer.from(`Error: Cannot find module '${file}'\n`))
    return program.finish({ code: 1, signal: null, error: null })
  }
  const real = computer.real_path(file)
  assert(real.endsWith('/lib/yink.mjs'), 'the runtime runs only Yink here')
  const number = version_in(computer, path.resolve(real, '../..'))
  assert(number !== null, 'a release says its number')
  const { command, picture_thread } = packs.releases.get(number)
  const exported = command.start(program, `file://${real}`, {}, null, (beside, script, port) => {
    assert(script.endsWith('/picture_copy_thread.mjs'), 'Yink has one kind of thread')
    picture_thread.start(beside, `file://${computer.real_path(script)}`, {}, port)
  })
  void (exported.finished as Promise<void>).catch((error) =>
    program.failed(error, 'uncaughtException'))
}

export type Install = {
  readonly home: string
  readonly data: string
  readonly entry: string
}

export function version_in(computer: Computer, folder: string): string | null {
  const text = computer.files.text(`${folder}/package.json`)
  return text === null ? null : (JSON.parse(text) as { version: string }).version
}

const helper = 'yink-rtc'

const nexts_max = 20
function numbers_next(): string[] {
  const found = [version_after(version)]
  while (found.length < nexts_max) found.push(version_after(found.at(-1)!))
  return found
}

function page_files(releases: Releases, number: string): [string, string][] {
  const [app, styles] = [`assets/index-${number}.js`, `assets/index-${number}.css`]
  const own = older(version, number) ? version : number
  const { page: written, worker } = releases.get(own)
  const page = written.replace('/src/client/main.ts', `/${app}`)
    .replace('</head>', `<link rel="stylesheet" crossorigin data-app href="/${styles}">
    <meta name="yink-files" content="/${app} /${styles}">\n</head>`)
  return [
    ['dist/index.html', page], ['dist/sw.js', worker],
    [`dist/${app}`, '// The page, packed.\n'], [`dist/${styles}`, '/* The styles, packed. */\n'],
  ]
}

export function release_files(packs: Packs, number: string): [string, string, number][] {
  const plain: [string, string][] = [
    ['package.json', `${JSON.stringify({ name: 'yink', version: number })}\n`],
    ['lib/yink.mjs', '// Yink, packed.\n'],
    ['lib/picture_copy_thread.mjs', '// Yink, packed.\n'],
    ...page_files(packs.releases, number),
  ]
  return [
    ...plain.map(([name, text]): [string, string, number] => [name, text, 0o644]),
    [`lib/native/darwin-arm64/${helper}`, '// The helper program, built.\n', 0o755],
    ...['hear.py', 'auto_send.py'].map((name): [string, string, number] =>
      [`tools/${name}`, '#!/usr/bin/env -S uv run --script\n', 0o755]),
  ]
}

export function yink_install(computer: Computer, packs: Packs, number = version): Install {
  const { files } = computer
  const home = `${computer.home}/.tldraw-sync`
  const data = `${home}/data`
  const flat = number.startsWith('1.')
  const release = `releases/${number}.a1B2c3`
  for (const [name, contents, mode] of release_files(packs, number)) {
    files.make_file(flat ? `${home}/${name}` : `${home}/${release}/${name}`, contents, mode)
  }
  if (!flat) {
    files.make_link(`${home}/current`, release)
    files.make_link(`${home}/lib`, 'current/lib')
    files.make_file(`${home}/settings.json`, settings_of(home, port), 0o600)
  }
  const place = {
    home, data,
    get entry() {
      const linked = files.find(`${home}/current`, 0, 'stat', false).node !== null
      return `${home}/${linked ? 'current/' : ''}lib/yink.mjs`
    },
  }
  computer.install(`${computer.home}/.local/bin/yink`, {
    live: (program) => {
      program.options.argv.splice(0, 1, runtime_file(computer), place.entry)
      yink_run(program, packs)
    },
  })
  computer.install_named(helper, rtc_stand(computer.network))
  system_install(computer)
  return place
}

export const settings_of = (home: string, port: number) =>
  `${JSON.stringify({ BOARD_DATA_DIR: `${home}/data`, YINK_PORT: String(port) })}\n`

function system_install(computer: Computer): void {
  const { host } = computer
  computer.install('/usr/sbin/scutil', {
    answer: ({ args }) => args.at(-1) === 'LocalHostName'
      ? { code: 0, stdout: `${host.name}\n` } : { code: 1, stderr: 'not set\n' },
  })
  computer.install('/usr/bin/open', { answer: () => ({ code: 0 }) })
  computer.install('/bin/stty', { answer: () => ({ code: 0 }) })
  computer.install('/sbin/route', {
    answer: () => ({ code: 0, stdout: '    gateway: 192.168.1.1\n  interface: en0\n' }),
  })
  computer.install('/usr/sbin/arp', {
    answer: () => ({ code: 0, stdout: '? (192.168.1.1) at 2:0:0:0:0:fe on en0 ifscope\n' }),
  })
  computer.install('/bin/ps', { answer: ({ args }) => ps(computer, args) })
}

const two = (value: number) => String(Math.floor(value)).padStart(2, '0')

function ps(computer: Computer, args: readonly string[]): { code: number; stdout: string } {
  const asked = args.join(' ')
  const all = [...computer.programs.values()]
  const one = /-p (\d+)/.exec(asked)
  const listed = one === null ? all : all.filter((program) => program.pid === Number(one[1]))
  const lines = listed.map((program) => {
    const seconds = (computer.clock.elapsed_ms() - program.started_ms) / 1000
    const etime = `${two(seconds / 3600)}:${two((seconds / 60) % 60)}:${two(seconds % 60)}`
    const command = program.options.argv.join(' ')
    if (asked.includes('state=,lstart=')) {
      const began = new Date(computer.date_ms() - seconds * 1000)
      return `S    ${began.toString().slice(0, 24)}`
    }
    const end = asked.includes('args=') ? ` ${command}` : ''
    return `${String(program.pid).padStart(5)} ${program.parent?.pid ?? 1} ${etime}${end}`
  })
  return { code: lines.length > 0 ? 0 : 1, stdout: lines.map((line) => `${line}\n`).join('') }
}

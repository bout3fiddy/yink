// The files a person chooses when a page asks for some: pictures and films of theirs, or what else
// the page takes, and now and then something damaged, or nothing after all.

import { png } from '../../agents/picture'
import { pick } from '../../outside/chance'
import { film } from '../../pen/files'
import { components } from '../../pen/kinds_text'
import { Effects } from '../../screen/effects'
import type { Page } from '../../screen/page'
import { Hand } from '../../screen/hand'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { World } from '../../world/world'
import { shown_read } from './shown'

type Chosen = { readonly name: string; readonly type: string; readonly bytes: Uint8Array }

const picture = (prng: Prng): Chosen => {
  const [width, height] = pick(prng, [[40, 30], [300, 400], [1200, 900], [1, 1]] as const)
  return { name: `IMG_${prng.below(9999)}.png`, type: 'image/png', bytes: png(prng, width, height) }
}

const filmed = (prng: Prng): Chosen => {
  const seconds = pick(prng, [2, 20, 600])
  const [name, type, brand] = pick(prng, [['mp4', 'video/mp4', 'isom'],
    ['MOV', 'video/quicktime', 'qt  ']] as const)
  return { name: `IMG_${prng.below(9999)}.${name}`, type,
    bytes: film({ width: 64, height: 48, seconds }, prng.below(1e6), brand) }
}

const code = (prng: Prng): Chosen => {
  const { name, source } = pick(prng, components)
  return { name, type: '', bytes: new TextEncoder().encode(source) }
}

// What the system lets a person choose, by what the field takes.
function choices({ accept }: HTMLInputElement): ((prng: Prng) => Chosen)[] {
  const all = [
    ...(/image\//.test(accept) ? [picture, picture] : []),
    ...(/video\//.test(accept) ? [filmed] : []),
    ...(/\.[jt]sx?\b/.test(accept) ? [code] : []),
  ]
  return all.length > 0 ? all : [picture, filmed, code]
}

function damaged(prng: Prng, { name, type, bytes }: Chosen): Chosen {
  return { name, type, bytes: bytes.slice(0, prng.below(bytes.length)) }
}

function files_some(prng: Prng, page: Page, field: HTMLInputElement, count: number): File[] {
  const { File: PageFile } = page.window as unknown as { File: typeof File }
  const all = choices(field)
  return Array.from({ length: count }, () => {
    const one = pick(prng, all)(prng)
    const { name, type, bytes } = prng.chance(0.06) ? damaged(prng, one) : one
    return new PageFile([bytes as Uint8Array<ArrayBuffer>], name, { type })
  })
}

function files_tell(page: Page, field: HTMLInputElement, files: File[]): void {
  const list = Object.assign([...files], { item: (at: number) => files[at] ?? null })
  Object.defineProperty(field, 'files', { value: list, configurable: true })
  field.dispatchEvent(event(page, 'input'))
  field.dispatchEvent(event(page, 'change'))
  delete (field as { files?: unknown }).files
}

// Tells the field that asks for files for as long as it does. Nobody can go elsewhere on a page
// that waits for a choice. Here somebody else did, or the choice was left open and they went on.
function field_asking(page: Page): (() => HTMLInputElement | null) | null {
  const { files_asked } = page
  if (files_asked === null) return null
  const { field, url, held } = files_asked
  return () => page.program.gone || page.entry.url !== url || (held && !field.isConnected) ? null
    : field
}

// Chooses one, where the page asks for some, and does not wait for what comes of it.
export async function file_given(prng: Prng, page: Page, hand: Hand): Promise<string | null> {
  const field = field_asking(page)?.()
  page.files_asked = null
  if (!field) return null
  const files = files_some(prng, page, field, 1)
  await hand.act(() => files_tell(page, field, files))
  return files[0]!.name
}

// How long somebody looks whether what they chose is there.
const looks_ms = 2000

export async function files_picked(world: World, prng: Prng, page: Page): Promise<void> {
  const asking = field_asking(page)
  page.files_asked = null
  if (asking === null || asking() === null) return
  await settled(world, prng.between(300, pick(prng, [2000, 20_000])))
  const field = asking()
  if (field === null) return
  const count = prng.chance(0.1) ? 0 : field.multiple ? pick(prng, [1, 1, 2, 5, 12]) : 1
  const files = files_some(prng, page, field, count)
  const names = files.map(({ name }) => name).join(', ')
  world.note(`${page.device.name}, page ${page.number}: chooses ${names || 'no file after all'}`)
  const effects = new Effects(page, field)
  await new Hand(world, page).act(() => {
    if (count === 0) return void field.dispatchEvent(event(page, 'cancel'))
    files_tell(page, field, files)
  })
  await settled(world, looks_ms)
  // It is shown, or it is said why not.
  const there = !page.program.gone && page.device.shows(page) && !page.device.asleep
  if (effects.end() || !there || count === 0) return
  world.finding('the rest keeps working', `chosen in vain: ${field.getAttribute('aria-label')}`,
    'Somebody chose files that a page had asked for, and nothing at all came of it there.',
    `${names}\n${page.device.name}, page ${page.number}, ${page.entry.url}\n${
      shown_read(page).text.slice(0, 800)}`)
}

const event = ({ window }: Page, name: string) =>
  new window.Event(name, { bubbles: true }) as unknown as Event

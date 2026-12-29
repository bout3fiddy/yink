import fs from 'node:fs'
import path from 'node:path'
import {
  build_file_read,
  folder_real,
  install_file_durable,
  text_write,
} from '../cli/context_files'
import { assert } from '../shared/assert'
import { license_bind, license_ours } from './canvas_license'

const demo_bytes_max = 16 * 1024 * 1024

export function site_license_bind(folder: string): void {
  assert(path.isAbsolute(folder), 'the site is an absolute folder')
  folder_real(folder)
  const file = path.join(folder, 'demo.html')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  assert(stat !== undefined, 'the site is built before its key is bound')
  assert(stat.isFile() && stat.nlink === 1, `${file} is not a plain file`)
  const text = build_file_read(file, demo_bytes_max)
  assert(text !== null, `${file} is not an ordinary file`)
  const page = license_bind(text, license_ours)
  assert(page.includes(`data-canvas-license="${license_ours}"`), 'the key is on the page')
  text_write(file, page)
  fs.chmodSync(file, stat.mode & 0o777)
  assert(fs.readFileSync(file, 'utf8') === page, 'the bound page reads back')
  install_file_durable(folder)
}

if (import.meta.main) {
  site_license_bind(path.resolve(process.argv[2] ?? 'dist-site'))
  console.log('site: the canvas licence key is bound into demo.html')
}

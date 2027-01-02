import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'

export function context_home(data: string, data_own: string, home_dir = os.homedir()): string {
  const own = path.resolve(data) === path.resolve(data_own)
  const home = own ? path.join(home_dir, 'tldraw-sync') : path.join(path.resolve(data), 'home')
  assert(path.isAbsolute(home), 'the context home is a definite place')
  return home
}

export function descriptor_forced(descriptor: number): void {
  fs.fsyncSync(descriptor)
}

export function descriptor_write_all(descriptor: number, bytes: Uint8Array): void {
  let written = 0
  while (written < bytes.byteLength) {
    const count = fs.writeSync(descriptor, bytes, written, bytes.byteLength - written)
    assert(count > 0, 'a write makes progress')
    written += count
  }
}

export function file_forced(file: string): void {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  const descriptor = fs.openSync(file, flags)
  try {
    let stat: fs.Stats
    try {
      stat = fs.fstatSync(descriptor)
      if (!stat.isFile()) throw new Error(`${file} is not a plain file`)
    } catch {
      stat = fs.statSync(file)
    }
    if (!stat.isFile() || stat.nlink !== 1) throw new Error(`${file} is not a plain file`)
    fs.fsyncSync(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
}

const temp_name_bytes_max = 255

export function temp_partial(file: string, suffix: '.tmp' | '.partial' = '.partial'): string {
  const beside = `${file}.${process.pid}${suffix}`
  if (Buffer.byteLength(path.basename(beside)) <= temp_name_bytes_max) return beside
  return path.join(path.dirname(file), `.yink-${process.pid}${suffix}`)
}

export function file_new_write(file: string, bytes: Uint8Array): boolean {
  const directory = path.dirname(file)
  const temporary = path.join(directory, `.yink-${process.pid}.partial`)
  try {
    temps_swept(directory, (base) => base === path.basename(file))
    fs.rmSync(temporary, { force: true })
    fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx' })
    file_forced(temporary)
    try {
      fs.linkSync(temporary, file)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const unsupported = ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(
        code ?? '',
      )
      const staged = fs.lstatSync(temporary, { throwIfNoEntry: false }) !== undefined
      if (!unsupported && (code !== 'ENOENT' || !staged)) throw error
      const bytes = fs.readFileSync(temporary)
      try {
        fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
        file_forced(file)
      } catch (copy) {
        if ((copy as NodeJS.ErrnoException).code !== 'EEXIST') {
          fs.rmSync(file, { force: true })
          throw copy
        }
        throw error
      }
    }
    try {
      folder_forced(path.dirname(file))
    } catch {}
    return true
  } catch {
    return false
  } finally {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {}
  }
}

export function folder_forced(folder: string): void {
  const flags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NONBLOCK
  const descriptor = fs.openSync(folder, flags)
  try {
    fs.fsyncSync(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
}

export function temporary_remove(file: string): void {
  fs.rmSync(file, { force: true })
}

function config_folder_safe(stat: fs.Stats, owner: number | undefined): boolean {
  if (!stat.isDirectory()) return false
  if (owner !== undefined && stat.uid !== owner && stat.uid !== 0) return false
  return (stat.mode & 0o022) === 0 || (stat.uid === 0 && (stat.mode & 0o1000) !== 0)
}

function config_path_stat(file: string): fs.Stats | null {
  try {
    return fs.statSync(file, { throwIfNoEntry: false }) ?? null
  } catch {
    return null
  }
}

function config_folder_checked(directory: string, owner: number | undefined): boolean {
  const stat = config_path_stat(directory)
  return stat !== null && config_folder_safe(stat, owner)
}

function config_folder_open(directory: string): number | null {
  if (!path.isAbsolute(directory) || path.resolve(directory) !== directory) return null
  const uid = process.getuid?.()
  const leaf = config_path_stat(directory)
  const owner = uid === 0 ? 0
    : leaf?.uid ?? config_path_stat(path.dirname(directory))?.uid ?? uid
  const root = path.parse(directory).root
  let current = root
  for (const part of directory.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let stat = config_path_stat(current)
    if (stat === null) {
      try {
        fs.mkdirSync(current, { mode: 0o700 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null
      }
      stat = config_path_stat(current)
    }
    if (stat === null || !config_folder_safe(stat, owner)) return null
  }
  const flags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW
  let folder: number
  try {
    folder = fs.openSync(directory, flags)
  } catch {
    return null
  }
  if (!config_folder_checked(directory, owner)) {
    fs.closeSync(folder)
    return null
  }
  return folder
}

function config_folder_base(folder: number, directory: string): string | null {
  const held = folder_resolve(folder, directory)
  if (held === null) return null
  try {
    const descriptor = fs.openSync(held, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY)
    fs.closeSync(descriptor)
    return held
  } catch {
    return null
  }
}

export function config_folder_use<T>(file: string, use: (base: string) => T): T | null {
  assert(path.isAbsolute(file), 'a setting is edited in a definite place')
  const directory = path.dirname(file)
  const folder = config_folder_open(directory)
  if (folder === null) return null
  try {
    const base = config_folder_base(folder, directory)
    if (base === null) return null
    temps_swept(base, (name) => name === path.basename(file))
    const result = use(base)
    try {
      fs.fsyncSync(folder)
    } catch {}
    return result
  } catch {
    return null
  } finally {
    fs.closeSync(folder)
  }
}

export function config_file_write(file: string, text: string, mode = 0o600): boolean {
  const name = path.basename(file)
  let temporary = ''
  const written = config_folder_use(file, (base) => {
    temporary = path.join(base, `${name}.${randomBytes(8).toString('hex')}.tmp`)
    try {
      fs.writeFileSync(temporary, text, { mode, flag: 'wx' })
      file_forced(temporary)
      fs.renameSync(temporary, path.join(base, name))
      return true
    } finally {
      temporary_remove(temporary)
    }
  })
  return written === true
}

export function text_write(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`
  temporary_remove(temporary)
  try {
    fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
    file_forced(temporary)
    fs.renameSync(temporary, file)
    try {
      folder_forced(path.dirname(file))
    } catch {}
  } finally {
    temporary_remove(temporary)
  }
}

const temp_name = /^(.+)\.(?:([0-9a-f]{16})|(\d+))\.(?:tmp|partial)$/u
const fallback_name = /^\.yink-(\d+)\.(?:tmp|partial)$/u
const temp_hex_ms = 24 * 60 * 60 * 1000

function process_live(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function folder_same(named: string, held: string): boolean {
  try {
    const at = fs.lstatSync(named)
    if (!at.isDirectory()) return false
    const open = fs.statSync(held)
    return open.isDirectory() && at.dev === open.dev && at.ino === open.ino
  } catch {
    return false
  }
}

export function temps_swept(
  folder: string,
  keep: (base: string) => boolean,
  named?: string,
): void {
  const anchored = () => named === undefined || folder_same(named, folder)
  let names: string[]
  try {
    names = fs.readdirSync(folder)
  } catch {
    return
  }
  if (!anchored()) return
  for (const name of names) {
    const match = temp_name.exec(name)
    const fallback = match === null ? fallback_name.exec(name) : null
    if (match === null && fallback === null) continue
    if (match !== null && !keep(match[1]!)) continue
    const file = path.join(folder, name)
    let info: fs.Stats
    try {
      info = fs.lstatSync(file)
    } catch {
      continue
    }
    if (!info.isFile()) continue
    const pid = match !== null ? match[3] : fallback![1]
    if (pid !== undefined) {
      const number = Number(pid)
      const expired = Date.now() - info.mtimeMs >= temp_hex_ms
      if (!Number.isSafeInteger(number) || number <= 0) continue
      if (process_live(number) && !expired) continue
    } else if (Date.now() - info.mtimeMs < temp_hex_ms) {
      continue
    }
    if (!anchored()) return
    try {
      fs.unlinkSync(file)
    } catch (error) {
      console.error(`The removal of a temporary file failed: ${file}: ${String(error)}`)
    }
  }
}

export type FileTextRead =
  | { readonly read: true; readonly text: string | null }
  | { readonly read: false }

export function file_text_read_checked(file: string, bytes_max: number): FileTextRead {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  let descriptor: number | null = null

  try {
    descriptor = fs.openSync(file, O_RDONLY | O_NOFOLLOW | (O_NONBLOCK ?? 0))
    const stat = fs.fstatSync(descriptor)

    if (!stat.isFile() || stat.nlink !== 1 || stat.size > bytes_max) {
      return { read: true, text: null }
    }

    const bytes = Buffer.allocUnsafe(bytes_max + 1)
    let count = 0

    while (count <= bytes_max) {
      const read = fs.readSync(descriptor, bytes, count, bytes.length - count, null)

      if (read === 0) return { read: true, text: bytes.toString('utf8', 0, count) }

      count += read
    }

    return { read: true, text: null }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const absent = code === 'ENOENT' || code === 'ELOOP' || code === 'ENOTDIR'
    return absent ? { read: true, text: null } : { read: false }
  } finally {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor)
      } catch {}
    }
  }
}

export function file_text_read(file: string, bytes_max: number): string | null {
  const result = file_text_read_checked(file, bytes_max)
  return result.read ? result.text : null
}

export function private_file_read(file: string, bytes_max: number): string {
  assert(path.isAbsolute(file), 'a private file has a definite place')
  assert(bytes_max > 0, 'a private file read is bounded')
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const descriptor = fs.openSync(file, O_RDONLY | O_NOFOLLOW | (O_NONBLOCK ?? 0))

  try {
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    const owned = uid === undefined || stat.uid === uid
    const plain = stat.isFile() && stat.nlink === 1 && owned && (stat.mode & 0o077) === 0

    if (!plain || stat.size > bytes_max) throw new Error(`${path.basename(file)} is not private`)

    const bytes = Buffer.allocUnsafe(bytes_max + 1)
    let count = 0

    while (count < bytes.length) {
      const read = fs.readSync(descriptor, bytes, count, bytes.length - count, count)

      if (read === 0) break

      count += read
    }

    if (count > bytes_max) throw new Error(`${path.basename(file)} is too large`)
    return bytes.toString('utf8', 0, count)
  } finally {
    fs.closeSync(descriptor)
  }
}

export function build_file_read(file: string, bytes_max: number): string | null {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat === undefined) return null
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(`${file} is not a plain file`)
  const text = file_text_read(file, bytes_max)
  assert(text !== null, `${file} is not an ordinary file`)
  return text
}

export function folder_check(folder: string): fs.Stats {
  const stat = fs.lstatSync(folder)
  if (!stat.isDirectory()) throw new Error(`${folder} is a link, not a folder`)
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid && stat.uid !== 0) {
    throw new Error(`${folder} is not private`)
  }
  if ((stat.mode & 0o022) !== 0 && !(stat.uid === 0 && (stat.mode & 0o1000) !== 0)) {
    throw new Error(`${folder} is not private`)
  }
  return stat
}

export function folder_resolve(fd: number, folder: string): string | null {
  assert(typeof folder === 'string' && path.isAbsolute(folder), 'the folder has a definite place')
  let stat: fs.Stats
  try {
    stat = fs.fstatSync(fd)
  } catch {
    return folder
  }
  if (!stat.isDirectory()) return folder
  const { dev, ino } = stat
  for (const held of [`/proc/self/fd/${fd}`, `/.vol/${dev}/${ino}`]) {
    if (!fs.existsSync(held)) continue
    const place = fs.statSync(held, { throwIfNoEntry: false })
    if (place !== undefined && place.isDirectory()) return held
  }
  return null
}

export function folder_real(folder: string): void {
  assert(path.isAbsolute(folder), 'a real folder has a definite place')
  const stat = fs.lstatSync(folder, { throwIfNoEntry: false })
  if (stat !== undefined && !stat.isDirectory()) throw new Error(`${folder} is not a folder`)
}

export function folder_held(fd: number, folder: string): string {
  const { dev, ino } = fs.fstatSync(fd)
  const held = process.platform === 'darwin' ? `/.vol/${dev}/${ino}` : `/proc/self/fd/${fd}`
  return fs.existsSync(held) ? held : folder
}

function folder_plain(folder: string): fs.Stats {
  const stat = fs.lstatSync(folder)
  if (!stat.isDirectory()) throw new Error(`${folder} is a link, not a folder`)
  return stat
}

function folder_open<T>(
  folders: readonly string[],
  create: boolean,
  use: (held: string) => T,
  outer_plain = false,
): T {
  assert(folders.length > 0, 'a folder is named')
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fs.constants
  const open: number[] = []
  let held = ''

  try {
    for (let i = 0; i < folders.length; i += 1) {
      const name = folders[i]!
      assert(
        i === 0 || (name.length > 0 && name !== '.' && name !== '..' && !name.includes(path.sep)),
        'each inner folder is one name',
      )
      const folder = path.join(held, name)
      if (create && i > 0) {
        try {
          fs.mkdirSync(folder, { mode: 0o700 })
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
      const stat = i === 0 && outer_plain ? folder_plain(folder) : folder_check(folder)
      const fd = fs.openSync(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
      open.push(fd)
      const opened = fs.fstatSync(fd)
      if (!opened.isDirectory() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
        throw new Error(`${folder} changed under its check`)
      }
      held = folder_held(fd, folder)
    }
    return use(held)
  } finally {
    for (const fd of open) fs.closeSync(fd)
  }
}

export function folder_use<T>(folders: readonly string[], use: (held: string) => T): T {
  return folder_open(folders, false, use)
}

export function folder_make<T>(folders: readonly string[], use: (held: string) => T): T {
  return folder_open(folders, true, use)
}

export function folder_use_outer<T>(folders: readonly string[], use: (held: string) => T): T {
  return folder_open(folders, false, use, true)
}

export function folder_list(folder: string): string[] {
  return fs.readdirSync(folder)
}

export function folder_file_remove(folder: string, name: string): void {
  fs.rmSync(path.join(folder, name), { force: true })
}

export function board_write(folder: string, file: string, text: string): void {
  assert(file.startsWith(folder + path.sep), "a board's file is in its folder")
  const inner = path.relative(folder, path.dirname(file)).split(path.sep).filter(Boolean)
  const folders = [path.dirname(folder), path.basename(folder), ...inner]
  folder_use_outer(folders, (held) => text_write(path.join(held, path.basename(file)), text))
}

export function board_read(folder: string, file: string, bytes_max: number): string | null {
  assert(file.startsWith(folder + path.sep), "a board's file is in its folder")
  const inner = path.relative(folder, path.dirname(file)).split(path.sep).filter(Boolean)
  const folders = [path.dirname(folder), path.basename(folder), ...inner]

  try {
    return folder_use_outer(folders, (held) =>
      file_text_read(path.join(held, path.basename(file)), bytes_max),
    )
  } catch {
    return null
  }
}

const settings_partials_sweep = `settings_partials_sweep() {
  partial_dir=$(dirname "$settings_file")
  partial_base=$(basename "$settings_file")
  for partial_file in "$partial_dir/$partial_base".*.partial; do
    [ -f "$partial_file" ] && [ ! -L "$partial_file" ] || continue
    partial_name=\${partial_file##*/}
    partial_pid=\${partial_name#"$partial_base".}
    partial_pid=\${partial_pid%.partial}
    case $partial_pid in '' | *[!0-9]*) continue ;; esac
    [ "$partial_pid" = "$$" ] && continue
    kill -0 "$partial_pid" 2>/dev/null && continue
    rm -f "$partial_file"
  done
}
`

function installer_sweep_missing(script: string): boolean {
  return !script.includes('settings_partials_sweep')
}

function installer_settings_sweep_patch(script: string): string {
  if (script.includes('settings_partials_sweep')) return script
  let patched = script.replace(
    /^settings_write\(\) \{$/m,
    (start) => `${settings_partials_sweep}\n${start}`,
  )
  patched = patched.replace(
    /^([ \t]*)mv -f "\$partial" "\$settings_file"[ \t]*$/mu,
    (line) => `${line}\n  settings_partials_sweep`,
  )
  return patched
}

const installer_settings_move = /^([ \t]*)mv -f "\$partial" "\$settings_file"[ \t]*$/gmu
const installer_settings_restore = /^([ \t]*)cp -p "\$tmp\/settings" "\$settings_file"[ \t]*$/gmu
const settings_sync = `settings_sync_js='const fs = require("node:fs")
const fd = fs.openSync(process.argv[1], "r")
try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }'
settings_sync() {
  _settings_sync_target=$1
  if [ -n "\${runtime:-}" ] && [ -x "$runtime" ]; then
    _settings_sync_runtime=$runtime
  else
    _settings_sync_runtime=$(command -v node 2>/dev/null || command -v bun 2>/dev/null || true)
  fi
  if [ -n "$_settings_sync_runtime" ]; then
    "$_settings_sync_runtime" -e "$settings_sync_js" "$_settings_sync_target"
  elif [ "\${install_target:-}" = container ]; then
    _settings_sync_folder=$(dirname "$_settings_sync_target")
    docker run --rm --entrypoint node \\
      -v "$_settings_sync_folder:$_settings_sync_folder" "$image" \\
      -e "$settings_sync_js" "$_settings_sync_target"
  else
    sync "$_settings_sync_target" 2>/dev/null || sync
  fi
}
`

const page_check = String.raw`
  [ -d "$1/dist" ] && [ ! -L "$1/dist" ] || fail "Missing part of its page."
  if [ -n "$(find "$1/dist" ! -type d ! -type f -print 2>/dev/null)" ]; then
    fail "Missing part of its page."
  fi
  if [ -n "$(find "$1/dist" -type f -links +1 -print 2>/dev/null)" ]; then
    fail "Missing part of its page."
  fi
  [ -f "$1/dist/demo.html" ] && [ -s "$1/dist/demo.html" ] ||
    fail "Missing part of its page."
  find "$1/dist" -type f \
    \( -iname '*.js' -o -iname '*.mjs' -o -iname '*.css' -o -iname '*.html' \
      -o -iname '*.json' -o -iname '*.webmanifest' \) >"$tmp/page-files" 2>/dev/null || true
  page_root=$(cd "$1/dist" && pwd -P)
  while IFS= read -r page_file; do
    page_refs=$(grep -oE '/assets/[A-Za-z0-9._~@+/-]+' "$page_file" 2>/dev/null || true)
    page_lower=$(printf '%s' "$page_file" | tr 'A-Z' 'a-z')
    case $page_lower in
      *.html)
        page_html=$(
          grep -oiE "(^|[^A-Za-z0-9_])(src|href|poster)[[:space:]]*=[[:space:]]*"\
"(\"[^\"]*\"|'[^']*'|[^[:space:]>]+)" "$page_file" 2>/dev/null |
            sed -E "s/^[^=]*=[[:space:]]*//; s/^[\"']//; s/[\"']$//" || true
        )
        page_refs="$page_refs
$page_html"
        ;;
      *.css)
        page_css=$(
          grep -oiE "url\([[:space:]]*[\"']?[^)'\"[:space:]]+" \
            "$page_file" 2>/dev/null |
            sed -E "s/^[^(]*\([[:space:]]*[\"']?//" || true
        )
        page_refs="$page_refs
$page_css"
        ;;
      *.json | *.webmanifest)
        page_json=$(
          grep -oiE "\"(src|href|url)\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" \
            "$page_file" 2>/dev/null |
            sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*"//; s/"$//' || true
        )
        page_refs="$page_refs
$page_json"
        ;;
      *.js | *.mjs)
        page_js=$(
          grep -oE "(^|[^A-Za-z0-9_])(from|import)[[:space:]]*\(?"\
"[[:space:]]*[\"'][^\"']+[\"']" "$page_file" 2>/dev/null || true
          grep -oE "[\"']/[A-Za-z0-9._~@+-]+[\"']" "$page_file" 2>/dev/null || true
        )
        page_js=$(printf '%s\n' "$page_js" |
          sed -E "s/^[^\"']*[\"']//; s/[\"']$//" || true)
        page_refs="$page_refs
$page_js"
        ;;
    esac
    for ref in $page_refs; do
      bare=$(printf '%s' "$ref" | sed -E 's/[#?].*$//')
      case $bare in
        '' | '//'* | *:* | '%'* | '#'* | '?'*) continue ;;
      esac
      bare_lower=$(printf '%s' "$bare" | tr 'A-Z' 'a-z')
      case $bare_lower in
        *.js | *.mjs | *.css | *.html | *.json | *.webmanifest | *.svg) ;;
        *.png | *.apng | *.gif | *.avif | *.bmp | *.jpg | *.jpeg | *.webp | *.ico) ;;
        *.woff | *.woff2 | *.ttf | *.otf | *.mp3 | *.wav | *.ogg | *.oga) ;;
        *.flac | *.opus | *.m4a | *.mp4 | *.m4v | *.mov | *.webm | *.ogv) ;;
        *.pdf | *.wasm) ;;
        *) continue ;;
      esac
      case $bare in
        /*) page_target="$1/dist$bare" ;;
        *) page_target="$(dirname "$page_file")/$bare" ;;
      esac
      page_dir=$(dirname "$page_target")
      page_base=$(basename "$page_target")
      page_real=$(cd "$page_dir" 2>/dev/null && pwd -P) || fail "Missing part of its page."
      case $page_real in
        "$page_root" | "$page_root"/*) ;;
        *) fail "Missing part of its page." ;;
      esac
      [ -f "$page_real/$page_base" ] && [ -s "$page_real/$page_base" ] ||
        fail "Missing part of its page."
    done
  done <"$tmp/page-files"`

const page_packed_check = `
  if [ -n "$(find "$1/dist" -name '*.br' -print 2>/dev/null)" ] ||
    [ -n "$(find "$1/dist" -name '*.gz' -print 2>/dev/null)" ]; then
    page_packed_js='const fs = require("node:fs"), path = require("node:path")
const zlib = require("node:zlib")
const max = 64 * 1024 * 1024
const read = (file) => {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) return null
  return fs.readFileSync(file, { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW })
}
const walk = (folder) => {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name)
    if (entry.isDirectory()) { if (!walk(file)) return false; continue }
    if (!entry.isFile()) return false
    for (const suffix of [".br", ".gz"]) {
      let stat
      try { stat = fs.lstatSync(file + suffix) } catch { continue }
      if (!stat.isFile()) return false
      const plain = read(file), packed = read(file + suffix)
      if (plain === null || packed === null) return false
      try {
        const options = { maxOutputLength: max }
        const open = suffix === ".br"
          ? zlib.brotliDecompressSync(packed, options)
          : zlib.gunzipSync(packed, options)
        if (!open.equals(plain)) return false
      } catch { return false }
    }
  }
  return true
}
process.exit(walk(path.join(process.argv[1], "dist")) ? 0 : 1)'
    page_packed_runtime=''
    for page_packed_try in "\${runtime:-}" "$(cat "$tmp/runtime" 2>/dev/null || true)" \\
      "$(command -v node 2>/dev/null || true)" "$(command -v bun 2>/dev/null || true)" \\
      "\${BUN_INSTALL:-$HOME/.bun}/bin/bun"; do
      if [ -n "$page_packed_try" ] && [ -x "$page_packed_try" ]; then
        page_packed_runtime=$page_packed_try
        break
      fi
    done
    if [ -z "$page_packed_runtime" ] && [ "\${install_target:-native}" != container ]; then
      page_packed_waited=0
      for page_packed_row in \${rows_shown:-}; do
        [ "$page_packed_row" = "\${row:-}" ] && continue
        while [ -z "$page_packed_runtime" ] && [ "$page_packed_waited" -lt 300 ]; do
          page_packed_try=$(cat "$tmp/runtime" 2>/dev/null || true)
          if [ -n "$page_packed_try" ] && [ -x "$page_packed_try" ]; then
            page_packed_runtime=$page_packed_try
            break
          fi
          [ "$(cat "$rows/$page_packed_row/state" 2>/dev/null || true)" = run ] || break
          page_packed_waited=$((page_packed_waited + 1))
          sleep 1
        done
      done
    fi
    if [ -n "$page_packed_runtime" ]; then
      "$page_packed_runtime" -e "$page_packed_js" "$1" || fail "Missing part of its page."
    fi
  fi`

const command_check = String.raw`
  [ -d "$1/lib" ] && [ ! -L "$1/lib" ] || fail "Missing part of its command."
  command_lib=$(cd "$1/lib" && pwd -P) || fail "Missing part of its command."
  command_root=$(cd "$1" && pwd -P) || fail "Missing part of its command."
  command_alias="$command_lib/tldraw-sync.mjs"
  command_bad=$(find "$command_root" -name node_modules -print 2>/dev/null) ||
    fail "Missing part of its command."
  [ -z "$command_bad" ] || fail "Missing part of its command."
  command_bad=$(find "$command_root" ! -type d ! -type f \
    ! -path "$command_alias" -print 2>/dev/null) ||
    fail "Missing part of its command."
  [ -z "$command_bad" ] || fail "Missing part of its command."
  if [ -L "$command_alias" ]; then
    [ "$(readlink "$command_alias")" = "yink.mjs" ] ||
      fail "Missing part of its command."
  fi
  command_bad=$(find "$command_root" -type f -links +1 -print 2>/dev/null) ||
    fail "Missing part of its command."
  [ -z "$command_bad" ] || fail "Missing part of its command."
  command_file="$command_lib/$pkg_name.mjs"
  [ -f "$command_file" ] && [ ! -L "$command_file" ] && [ -s "$command_file" ] ||
    fail "Missing part of its command."
  command_entry="$command_lib/yink.mjs"
  if [ "$command_entry" != "$command_file" ] && [ -f "$command_entry" ]; then
    [ ! -L "$command_entry" ] && [ -s "$command_entry" ] ||
      fail "Missing part of its command."
  fi
  command_big=$(find "$command_lib" -type f -size +32768k \
    \( -iname '*.js' -o -iname '*.mjs' -o -iname '*.cjs' \) -print 2>/dev/null) ||
    fail "Missing part of its command."
  [ -z "$command_big" ] || fail "Missing part of its command."
  find "$command_lib" -type f \
    \( -iname '*.js' -o -iname '*.mjs' -o -iname '*.cjs' \) -print \
    >"$tmp/command-modules" 2>/dev/null ||
    fail "Missing part of its command."
  command_modules=0
  while IFS= read -r command_source; do
    [ -n "$command_source" ] || continue
    command_modules=$((command_modules + 1))
    [ "$command_modules" -le 1024 ] || fail "Missing part of its command."
    command_grep=0
    command_found=$(
      grep -aoiE "[\"'\`]((\.\.?/|/|file:)[^\"'\`]*\.(mjs|js|cjs|node))([?#][^\"'\`]*)?[\"'\`]" \
        "$command_source" 2>/dev/null
    ) || command_grep=$?
    [ "$command_grep" -le 1 ] || fail "Missing part of its command."
    command_found=$(printf '%s\n' "$command_found" |
      sed -E -e "s/^[\"'\`]//" -e "s/[\"'\`]$//" -e "s/[?#].*//")
    command_grep=0
    command_loads=$(
      grep -aoiE "(require|import)[[:space:]]*\([[:space:]]*[\"'\`](\.\.?/|/|file:)[^\"'\`]*" \
        "$command_source" 2>/dev/null
    ) || command_grep=$?
    [ "$command_grep" -le 1 ] || fail "Missing part of its command."
    if [ -n "$command_loads" ]; then
      command_found="$command_found
$(printf '%s\n' "$command_loads" | sed -E -e "s/^[^\"'\`]*[\"'\`]//" -e "s/[?#].*//")"
    fi
    command_grep=0
    command_static=$(
      grep -aoiE "(^|[;}])([[:space:]]*)(import|export)[^\"'\`;]*[\"'\`](\
\.\.?/|/|file:)[^\"'\`]*[\"'\`]" \
        "$command_source" 2>/dev/null
    ) || command_grep=$?
    [ "$command_grep" -le 1 ] || fail "Missing part of its command."
    if [ -n "$command_static" ]; then
      command_found="$command_found
$(printf '%s\n' "$command_static" | sed -E "s/^[^\"'\`]*[\"'\`]//;s/[\"'\`]$//;s/[?#].*//")"
    fi
    while IFS= read -r command_ref; do
      [ -n "$command_ref" ] || continue
      case $command_ref in
        file:///*) command_target=$(printf '%s' "$command_ref" | sed 's#^file://##') ;;
        file:*) fail "Missing part of its command." ;;
        /*) command_target=$command_ref ;;
        *) command_target="$(dirname "$command_source")/$command_ref" ;;
      esac
      command_dir=$(dirname "$command_target")
      command_base=$(basename "$command_target")
      command_real=$(cd "$command_dir" 2>/dev/null && pwd -P) ||
        fail "Missing part of its command."
      case $command_real in
        "$command_lib" | "$command_lib"/*) ;;
        *) fail "Missing part of its command." ;;
      esac
      [ -f "$command_real/$command_base" ] && [ ! -L "$command_real/$command_base" ] &&
        [ -s "$command_real/$command_base" ] ||
        fail "Missing part of its command."
    done <<COMMAND_REFS
$command_found
COMMAND_REFS
  done <"$tmp/command-modules"`

const tools_refs_check = 'tools_refs='
export const tools_python_local = ['auto_send', 'hear', 'voice_cleanup'] as const

const tools_python_check_marker = 'tools_local='

function tools_python_line(module: string): string {
  return `  tools_hits=$(find "$1/tools" -type f -name '*.py' -exec grep -lE ` +
    `'^[[:space:]]*(from[[:space:]]+${module}([[:space:].]|$)|` +
    `import[[:space:]]+([^#]*[[:space:],])?${module}([[:space:],]|$))' {} + ` +
    `2>/dev/null || true)
  if [ -n "$tools_hits" ]; then
    [ -s "$1/tools/${module}.py" ] &&
      [ -n "$(find "$1/tools/${module}.py" -prune -type f -links 1 2>/dev/null)" ] ||
      fail "The download is missing its speech script."
  fi`
}

const tools_python_check =
  `  tools_local=''\n` + tools_python_local.map(tools_python_line).join('\n')

const tools_check = String.raw`
  if [ -e "$1/tools" ] || [ -L "$1/tools" ]; then
    [ -d "$1/tools" ] && [ ! -L "$1/tools" ] ||
      fail "The download is missing its speech script."
    command_bad=$(find "$1/tools" \( ! -type d ! -type f \) -print 2>/dev/null) ||
      fail "The download is missing its speech script."
    [ -z "$command_bad" ] || fail "The download is missing its speech script."
    command_bad=$(find "$1/tools" -type f -links +1 -print 2>/dev/null) ||
      fail "The download is missing its speech script."
    [ -z "$command_bad" ] || fail "The download is missing its speech script."
  fi
  tools_refs=''
  for tools_file in "$1/lib/$pkg_name.mjs" "$1/lib/yink.mjs"; do
    [ -f "$tools_file" ] || continue
    tools_refs="$tools_refs
$(grep -oE '"tools"[[:space:]]*,[[:space:]]*"[^"]+"' "$tools_file" 2>/dev/null |
      sed -E 's/.*,[[:space:]]*"([^"]+)"$/\1/' || true)"
  done
  for tools_ref in $tools_refs; do
    case $tools_ref in
      *[!A-Za-z0-9._-]*) fail "The download is missing its speech script." ;;
    esac
    [ -s "$1/tools/$tools_ref" ] &&
      [ -n "$(find "$1/tools/$tools_ref" -prune -type f -links 1 2>/dev/null)" ] ||
      fail "The download is missing its speech script."
  done`

const installer_log_ready = `log_ready() {
  log=$1
  case "$log" in /*) ;; *) fail "The board's log is in a definite place." ;; esac
  if find "$log" -prune -type f -links 1 -user "$(id -un)" 2>/dev/null | grep -q .; then
    chmod 600 "$log" || fail "The board's log at $log is not private."
    return 0
  fi
  rm -f "$log" || fail "The board's log at $log is not an ordinary file."
  (umask 077; : >"$log") || fail "The board's log at $log cannot be written."
}
service_log_keep() {
  service_file=$1
  log_path=\${data:-$home/data}/server.log
  if [ "$os" = mac ]; then
    SERVICE_LOG=$(xml "$log_path") awk '
      BEGIN { target = ENVIRON["SERVICE_LOG"] }
      {
        if (index($0, "<key>StandardOutPath</key>") > 0 ||
            index($0, "<key>StandardErrorPath</key>") > 0) {
          i = index($0, "<string>"); j = index($0, "</string>")
          if (i > 0 && j > i) $0 = substr($0, 1, i + 7) target substr($0, j)
        }
        print
      }
    ' "$service_file" >"$service_file.new" &&
      cat "$service_file.new" >"$service_file" &&
      rm -f "$service_file.new" || fail "The saved board service cannot be kept."
  else
    SERVICE_LOG=$(unit_escaped "$log_path") awk '
      BEGIN { target = ENVIRON["SERVICE_LOG"] }
      {
        if ($0 ~ /^[[:space:]]*StandardOutput=append:/) {
          match($0, /^[[:space:]]*/)
          $0 = substr($0, 1, RLENGTH) "StandardOutput=append:" target
        }
        if ($0 ~ /^[[:space:]]*StandardError=append:/) {
          match($0, /^[[:space:]]*/)
          $0 = substr($0, 1, RLENGTH) "StandardError=append:" target
        }
        print
      }
    ' "$service_file" >"$service_file.new" &&
      cat "$service_file.new" >"$service_file" &&
      rm -f "$service_file.new" || fail "The saved board service cannot be kept."
  fi
}
`

const installer_board_dirs =
  /^([ \t]*)mkdir -p "\$\(dirname "\$agent"\)" "\$home\/data" "\$data"\n[ \t]*chmod[^\n]*/m
const installer_restore_service = /^([ \t]*)cp -p "\$tmp\/service" "\$agent"$/m

function installer_log_patch(script: string): string {
  const dirs = script
    .replaceAll('$home/data/server.log', '${data:-$home/data}/server.log')
    .replace(
      installer_board_dirs,
      (_line, indent: string) =>
        `${indent}mkdir -p "$(dirname "$agent")" "$home/data" "$data"\n` +
        `${indent}chmod go-w "$home" "$home/data"\n` +
        `${indent}chmod 700 "$data"\n` +
        `${indent}log_ready "\${data:-$home/data}/server.log"`,
    )
  const restore_service = dirs.includes('service_log_keep "$tmp/service"')
    ? dirs
    : dirs.replace(
        installer_restore_service,
        (_line, indent: string) =>
          `${indent}mkdir -p "\${data:-$home/data}"\n` +
          `${indent}chmod 700 "\${data:-$home/data}"\n` +
          `${indent}service_log_keep "$tmp/service"\n` +
          `${indent}log_ready "\${data:-$home/data}/server.log"\n` +
          `${indent}cp -p "$tmp/service" "$agent"`,
      )
  return restore_service.includes('log_ready() {')
    ? restore_service
    : restore_service.replace(
        /^board_keep\(\) \{$/m,
        (start) => `${installer_log_ready}\n${start}`,
      )
}

const installer_settings_partial =
  /^([ \t]*)partial="\$settings_file\.\$\$\.partial"[ \t]*$(?!\n[ \t]*rm -f "\$partial")/m
const installer_agent_partial =
  /^([ \t]*)cat >"\$agent\.partial" <<EOF[ \t]*$(?!\n[ \t]*rm -f "\$agent\.partial")/gm
const installer_command_partial =
  /^([ \t]*)printf.*>"\$bin\/\$name\.partial"[ \t]*$(?!\n[ \t]*rm -f "\$bin\/\$name\.partial")/m
function installer_partial_patch(script: string): string {
  let guarded = script.replace(
    installer_settings_partial,
    (line, indent: string) => `${line}\n${indent}rm -f "$partial"`,
  )
  guarded = guarded.replace(
    installer_agent_partial,
    (line, indent: string) => `${indent}rm -f "$agent.partial"\n${line}`,
  )
  return guarded.replace(
    installer_command_partial,
    (line, indent: string) => `${indent}rm -f "$bin/$name.partial"\n${line}`,
  )
}

const manifest_check = String.raw`
  [ -f "$1/package.json" ] && [ ! -L "$1/package.json" ] &&
    [ -n "$(find "$1/package.json" -prune -type f -links 1 2>/dev/null)" ] ||
    fail "The download was not Yink."`
const manifest_check_marker = 'find "$1/package.json" -prune -type f -links 1'

const installer_staging_write =
  'printf \'%s %s\\n\' "$$" "$(process_started "$$")"' + ' >"$stage/.staging"'
const installer_staging_anchor =
  '  version_valid "$pkg_version" || fail "The download had no valid Yink version."'
const installer_staging_check = `  if [ -e "$1/.staging" ] || [ -L "$1/.staging" ]; then
    [ -f "$1/.staging" ] && [ ! -L "$1/.staging" ] &&
      [ -n "$(find "$1/.staging" -prune -type f -links 1 2>/dev/null)" ] ||
      fail "The download was not Yink."
  fi`

function installer_staging_patch(script: string): string {
  let patched = script
  const at = patched.indexOf(installer_staging_write)
  if (at >= 0) {
    const line_start = patched.lastIndexOf('\n', at) + 1
    const guard = `${patched.slice(line_start, at)}rm -f "$stage/.staging"\n`
    if (!patched.slice(0, line_start).endsWith(guard)) {
      patched = `${patched.slice(0, line_start)}${guard}${patched.slice(line_start)}`
    }
  }
  if (
    patched.includes(installer_staging_anchor) &&
    !patched.includes('"$1/.staging"')
  ) {
    patched = patched.replace(
      installer_staging_anchor,
      `${installer_staging_anchor}\n${installer_staging_check}`,
    )
  }
  return patched
}

const command_entry_check = 'command_entry="$command_lib/yink.mjs"'
const command_scan_check = '"$tmp/command-modules"'

function installer_checks_missing(script: string): boolean {
  if (!script.includes('package_check() {')) return false
  return (
    !script.includes('Missing part of its page.') ||
    !script.includes('Missing part of its command.') ||
    !script.includes('The download is missing its speech script.') ||
    !script.includes(tools_refs_check) ||
    !script.includes(tools_python_check_marker) ||
    !script.includes(command_entry_check) ||
    !script.includes(command_scan_check) ||
    !script.includes(manifest_check_marker) ||
    !script.includes('page_packed_js=')
  )
}

function installer_checks_patch(durable: string): string {
  const anchor = '    fail "The download is missing its page."'
  let added = ''
  if (!durable.includes('Missing part of its page.')) added += `\n${page_check}`
  if (!durable.includes(command_scan_check)) {
    added += `\n${command_check}`
  }
  if (!durable.includes(tools_refs_check)) added += `\n${tools_check}`
  if (!durable.includes(tools_python_check_marker)) added += `\n${tools_python_check}`
  if (!durable.includes('page_packed_js=')) added += `\n${page_packed_check}`
  let patched = durable.replace(anchor, (matched) => `${matched}${added}`)
  if (!patched.includes(manifest_check_marker)) {
    patched = patched.replace('package_check() {', `package_check() {${manifest_check}`)
  }
  return patched
}

const installer_command_move = /^([ \t]*)mv "\$bin\/\$name\.partial" "\$bin\/\$name"[ \t]*$/gmu
const installer_agent_move = /^([ \t]*)mv "\$agent\.partial" "\$agent"[ \t]*$/gmu
const installer_service_restore = /^([ \t]*)cp -p "\$tmp\/service" "\$agent"$/m

function installer_records_missing(script: string): boolean {
  return (
    (script.includes('mv "$bin/$name.partial" "$bin/$name"') &&
      !script.includes('settings_sync "$bin/$name.partial"')) ||
    (script.includes('mv "$agent.partial" "$agent"') &&
      !script.includes('settings_sync "$agent.partial"')) ||
    (script.includes('cp -p "$tmp/service" "$agent"') &&
      !script.includes('settings_sync "$agent.restore"'))
  )
}

function installer_records_patch(script: string): string {
  const durable = script
    .replace(installer_command_move, (move, indent: string) =>
      `${indent}settings_sync "$bin/$name.partial"\n${move}\n${indent}settings_sync "$bin"`)
    .replace(installer_agent_move, (move, indent: string) =>
      `${indent}settings_sync "$agent.partial"\n${move}\n${indent}` +
      `settings_sync "$(dirname "$agent")"`)
  return durable.replace(installer_service_restore, (_restore, indent: string) =>
    `${indent}rm -f "$agent.restore"\n${indent}cp -p "$tmp/service" "$agent.restore"\n` +
    `${indent}settings_sync "$agent.restore"\n${indent}mv -f "$agent.restore" "$agent"\n` +
    `${indent}settings_sync "$(dirname "$agent")"`)
}

const container_shell = `container_running() {
  if container_state=$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null); then
    [ "$container_state" != false ]
  else
    docker inspect "$container" 2>/dev/null | grep -Eq '"Running": *true'
  fi
}

container_keep() {
  [ ! -f "$tmp/container.old" ] || return 0
  docker inspect "$container" >/dev/null 2>&1 || return 0
  if container_running; then container_was=running; else container_was=stopped; fi
  printf 'current %s\n' "$container_was" >"$tmp/container.old"
  docker stop "$container" >/dev/null 2>&1 || fail "The running board could not be stopped."
}

container_restore() {
  [ -f "$tmp/container.old" ] || return 0
  container_moved='' container_was='' container_backup=''
  read -r container_moved container_was container_backup <"$tmp/container.old" || true
  if [ "$container_moved" = previous ] &&
    docker inspect "$container_backup" >/dev/null 2>&1; then
    docker container rename "$container_backup" "$container" >/dev/null 2>&1 ||
      docker rm -f "$container" >/dev/null 2>&1 || true
    docker container rename "$container_backup" "$container" >/dev/null 2>&1 || true
  fi
  if [ "$container_was" = running ]; then
    docker start "$container" >/dev/null 2>&1 || true
  fi
  rm -f "$tmp/container.old"
}

container_run() {
  case $settings_file in '' | /*) ;; *) settings_file=$PWD/$settings_file ;; esac
  container_keep
  if [ -f "$tmp/container.old" ]; then
    container_moved='' container_was='' container_backup=''
    read -r container_moved container_was container_backup <"$tmp/container.old" || true
    if [ "$container_moved" = current ]; then
      container_backup="$container.previous.$$"
      docker container rename "$container" "$container_backup" >/dev/null 2>&1 ||
        fail "Docker could not set the running board aside for the update."
      printf 'previous %s %s\n' "$container_was" "$container_backup" >"$tmp/container.old"
    fi
  fi
  mkdir -p "$home/data" "$data"
  chmod go-w "$home" "$home/data" "$data"
  set -- -d --name "$container" --restart unless-stopped --network host \
    --user "$(id -u):$(id -g)" \
    -v /etc/passwd:/etc/passwd:ro -v /etc/group:/etc/group:ro \
    -v "$HOME:$HOME" -e HOME="$HOME" -e USER="$(id -un)" -w "$HOME"
  case $data in
    "$HOME" | "$HOME"/*) ;;
    *) set -- "$@" -v "$data:$data" ;;
  esac
  case $settings_file in
    "$HOME" | "$HOME"/*) ;;
    *) set -- "$@" -v "$settings_file:$settings_file:ro" ;;
  esac
  docker run "$@" -e YINK_SETTINGS="$settings_file" \
    "$image" serve >/dev/null || fail "Docker did not start the board."
  if ! board_up; then
    docker logs --tail 20 "$container" 2>&1 || true
    fail "The board did not start in Docker."
  fi
  row_put "$row" label 'Board running in Docker, and starts with it'
  container_commit
}

container_commit() {
  [ -f "$tmp/container.old" ] || return 0
  container_moved='' container_was='' container_backup=''
  read -r container_moved container_was container_backup <"$tmp/container.old" || true
  if [ "$container_moved" = previous ]; then
    docker container rm -f "$container_backup" >/dev/null 2>&1 || true
  fi
  rm -f "$tmp/container.old"
}
`

const installer_docker_retire_old = `docker_retire() {
  [ "$os" = linux ] && command -v docker >/dev/null 2>&1 || return 0
  docker inspect "$container" >/dev/null 2>&1 || return 0
  docker stop "$container" >/dev/null 2>&1 || true
  docker rm "$container" >/dev/null 2>&1 || true
}`

const installer_docker_retire_new = `docker_retire() {
  [ "$os" = linux ] && command -v docker >/dev/null 2>&1 || return 0
  docker inspect "$container" >/dev/null 2>&1 || return 0
  if container_state=$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null); then
    [ "$container_state" != false ] && docker_was=running || docker_was=stopped
  else
    if docker inspect "$container" 2>/dev/null | grep -Eq '"Running": *true'; then
      docker_was=running
    else
      docker_was=stopped
    fi
  fi
  printf '%s\n' "$docker_was" >"$tmp/docker_was"
  docker stop "$container" >/dev/null 2>&1 || true
}`

const installer_docker_finish_anchor = 'install_finish() {\n  status=$?\n  cursor_show\n'

const installer_docker_finish_new = `install_finish() {
  status=$?
  cursor_show
  docker_switch=no
  if [ -f "$tmp/docker_was" ]; then
    docker_switch=yes
    if [ "$status" != 0 ]; then
      board_stop
      if [ "$(cat "$tmp/docker_was")" = running ]; then
        docker start "$container" >/dev/null 2>&1 || true
      fi
    else
      docker rm -f "$container" >/dev/null 2>&1 || true
    fi
    rm -f "$tmp/docker_was"
  fi
`

const installer_docker_restore_guard = 'if [ "$restore" = yes ]; then'

const installer_docker_restore_guarded =
  'if [ "$restore" = yes ] && [ "$docker_switch" != yes ]; then'

function installer_docker_switch_patch(script: string): string {
  if (script.includes('docker_was')) return script
  if (!script.includes(installer_docker_retire_old)) return script
  if (!script.includes(installer_docker_finish_anchor)) return script
  return script
    .replace(installer_docker_retire_old, installer_docker_retire_new)
    .replace(installer_docker_finish_anchor, installer_docker_finish_new)
    .replace(installer_docker_restore_guard, installer_docker_restore_guarded)
}

function installer_container_restore_patch(script: string): string {
  const start = script.indexOf('container_run() {')
  const end = script.indexOf('\ndocker_retire() {', start)
  if (start < 0 || end < 0) return script
  let durable = `${script.slice(0, start)}${container_shell}${script.slice(end + 1)}`
  durable = durable.replace(
    '  native_retire\n  docker stop "$container" >/dev/null 2>&1 || true\n  port_choose',
    '  native_retire\n  container_keep\n  port_choose',
  )
  durable = durable.replace(
    'install_finish() {\n  status=$?\n  cursor_show\n',
    'install_finish() {\n  status=$?\n  cursor_show\n' +
      '  if [ "$status" != 0 ]; then container_restore; fi\n',
  )
  return durable
}

export function install_script_durable(script: string): string {
  if (!script.includes('settings_write() {')) return script
  const synced = script.includes('settings_sync_js=')
  const moves = [...script.matchAll(installer_settings_move)]
  const restores = [...script.matchAll(installer_settings_restore)]
  const move_done = script.includes('settings_sync "$partial"')
  const restore_done = script.includes('settings_sync "$settings_file.restore"')
  const move_patch = moves.length === 1 && !move_done
  const restore_patch = restores.length === 1 && !restore_done
  const check_patch = installer_checks_missing(script)
  const partial_patch =
    (script.includes('partial="$settings_file.$$.partial"') &&
      !script.includes('rm -f "$partial"')) ||
    (script.includes('cat >"$agent.partial" <<EOF') &&
      !script.includes('rm -f "$agent.partial"')) ||
    (script.includes('>"$bin/$name.partial"') &&
      !script.includes('rm -f "$bin/$name.partial"'))
  const log_patch =
    script.includes('$home/data/server.log') ||
    (script.includes('board_keep() {') && !script.includes('log_ready() {'))
  const staging_patch = installer_staging_patch(script) !== script
  const docker_switch_patch =
    script.includes('docker_retire() {') && !script.includes('docker_was')
  const container_patch =
    script.includes('container_run() {') && !script.includes('container_keep() {')
  const records_patch = installer_records_missing(script) || installer_sweep_missing(script)
  if (
    !move_patch &&
    !restore_patch &&
    !check_patch &&
    !partial_patch &&
    !log_patch &&
    !staging_patch &&
    !docker_switch_patch &&
    !container_patch &&
    !records_patch
  ) {
    return script
  }
  let durable = synced
    ? script
    : script.replace('settings_write() {', `${settings_sync}\nsettings_write() {`)
  if (move_patch) {
    const indent = moves[0]![1] ?? ''
    const move = moves[0]![0]
    const after = `${indent}settings_sync "$(dirname "$settings_file")"`
    durable = durable.replace(
      installer_settings_move,
      `${indent}settings_sync "$partial"\n${move}\n${after}`,
    )
  }
  if (restore_patch) {
    const indent = restores[0]![1] ?? ''
    const restore = `${indent}rm -f "$settings_file.restore"
${indent}cp -p "$tmp/settings" "$settings_file.restore"
${indent}settings_sync "$settings_file.restore" || sync "$settings_file.restore" 2>/dev/null || sync
${indent}mv -f "$settings_file.restore" "$settings_file"
${indent}settings_sync "$(dirname "$settings_file")" 2>/dev/null || sync`
    durable = durable.replace(installer_settings_restore, restore)
  }
  durable = installer_settings_sweep_patch(durable)
  if (check_patch) durable = installer_checks_patch(durable)
  if (partial_patch) durable = installer_partial_patch(durable)
  if (log_patch) durable = installer_log_patch(durable)
  if (records_patch) durable = installer_records_patch(durable)
  if (staging_patch) durable = installer_staging_patch(durable)
  if (docker_switch_patch) durable = installer_docker_switch_patch(durable)
  if (container_patch) durable = installer_container_restore_patch(durable)
  return durable
}

const install_bytes_max = 1024 * 1024

export function install_file_durable(folder: string): void {
  const file = path.join(folder, 'install')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat === undefined) return
  const script = build_file_read(file, install_bytes_max)
  assert(script !== null, 'a plain install reads as text')
  text_write(file, install_script_durable(script))
  fs.chmodSync(file, stat.mode & 0o777)
}

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { data_directory } from './board_process'
import type { Options } from './commands'
import { leaked_text, private_credential_refusal } from './whiteboard_scope'
import { file_forced, folder_forced } from './context_files'
import { exit_codes, failure, success, type Outcome } from './output'
import {
  blood_browser_find,
  darwin_sandbox_profile,
  executable_find,
  platform_current,
  sandbox_plan,
  web_proxy_open,
  web_timeout_ms_default,
  web_timeout_ms_max,
  web_url_validate,
  type SandboxKind,
  type SpawnSpec,
} from './web_sandbox'

export type WebOptions = Options & {
  readonly query?: string
  readonly url?: string
  readonly selector?: string
  readonly limit?: string
  readonly timeout?: string
  readonly viewport?: string
  readonly 'search-url'?: string
  readonly no_js?: boolean
  readonly full?: boolean
  readonly full_page?: boolean
}

export type SearchHit = {
  readonly title: string
  readonly url: string
  readonly snippet: string
}

const search_url_default = 'https://duckduckgo.com/?ia=web&q='
const search_limit_default = 8
const search_limit_max = 20
const read_chars_default = 12_000
const read_chars_max = 50_000
const stdout_bytes_max = 512 * 1024
const stderr_bytes_max = 32 * 1024
const viewport_pattern = /^(\d{2,4})x(\d{2,4})$/

const spa_crash_patterns = [
  /something went wrong/i,
  /unexpected (application )?error/i,
  /application error:\s*a client-side exception/i,
] as const

const cookie_banner_patterns = [
  /privacy preferences/i,
  /we waarderen uw privacy/i,
  /manage consent/i,
  /beheer (cookie )?toestemming/i,
  /accept (all )?cookies/i,
  /this website uses cookies/i,
  /deze (website|site) maakt gebruik van cookies/i,
] as const

type BrowserRun =
  | {
      readonly ok: true
      readonly stdout: string
      readonly stderr: string
      readonly duration_ms: number
      readonly sandbox: SandboxKind
    }
  | { readonly ok: false; readonly outcome: Outcome }

function parse_int_in_range(
  raw: string | undefined,
  flag: string,
  fallback: number,
  min: number,
  max: number,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true, value: fallback }
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) {
    return { ok: false, error: `${flag} must be a whole number from ${min} to ${max}.` }
  }
  return { ok: true, value: n }
}

function usage_fail(message: string, help_command: string): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: help_command })
}

function sentence(text: string): string {
  const trimmed = text.trim()
  if (trimmed === '') return 'Unexpected error.'
  return trimmed.endsWith('.') ? trimmed : `${trimmed}.`
}

function scratch_remove(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
  }
}

type Scratch =
  | { readonly ok: true; readonly dir: string }
  | { readonly ok: false; readonly outcome: Outcome }

function scratch_failure(err: unknown): Outcome {
  const reason = err instanceof Error ? err.message : String(err)
  return failure('web_failed', sentence(`Could not prepare the web scratch folder: ${reason}`), {
    action: 'ask_human',
    message: 'Check that the temporary folder can be written.',
  })
}

function scratch_create(): Scratch {
  let dir: string
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-web-'))
  } catch (err) {
    return { ok: false, outcome: scratch_failure(err) }
  }
  try {
    return { ok: true, dir: fs.realpathSync(dir) }
  } catch (err) {
    scratch_remove(dir)
    return { ok: false, outcome: scratch_failure(err) }
  }
}

export function looks_like_spa_failure(markdown: string): boolean {
  const trimmed = markdown.trim()
  if (trimmed.length >= 300) return false
  if (trimmed.length === 0) return true
  return spa_crash_patterns.some((pattern) => pattern.test(trimmed))
}

export function looks_like_clipped_main(markdown: string): boolean {
  const trimmed = markdown.trim()
  if (trimmed.length < 600) return true
  if (trimmed.length < 1_500 && cookie_banner_patterns.some((p) => p.test(trimmed))) return true
  return false
}

export function ddg_markdown_parse(markdown: string, limit: number): SearchHit[] {
  const lines = markdown.split(/\r?\n/)
  const hits: SearchHit[] = []
  const seen = new Set<string>()
  const heading_link = /^#{1,3}\s+\[([^\]]+)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/

  for (let i = 0; i < lines.length && hits.length < limit; i++) {
    const match = heading_link.exec(lines[i]!.trim())
    if (match === null) continue
    const title = match[1]!.replace(/\*\*/g, '').trim()
    const raw_url = match[2]!.trim()
    if (title === '' || seen.has(raw_url)) continue
    const validated = web_url_validate(raw_url)
    if (!validated.ok) continue
    const host = new URL(validated.url).hostname.toLowerCase().replace(/\.+$/u, '')
    if (host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) continue

    const snippet_parts: string[] = []
    for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
      const next = lines[j]!.trim()
      if (next === '') {
        if (snippet_parts.length > 0) break
        continue
      }
      if (next.startsWith('#') || /^\d+\.\s+\[/.test(next)) break
      snippet_parts.push(next.replace(/\*\*/g, ''))
    }
    seen.add(raw_url)
    hits.push({ title, url: validated.url, snippet: snippet_parts.join(' ').slice(0, 320) })
  }
  return hits
}

function spawn_sandboxed(spec: SpawnSpec, timeout_ms: number): Promise<BrowserRun> {
  const started = Date.now()
  return new Promise<BrowserRun>((resolve) => {
    const child = spawn(spec.command, [...spec.args], {
      env: spec.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout_bytes = 0
    let stderr_bytes = 0
    const stdout_chunks: Buffer[] = []
    const stderr_chunks: Buffer[] = []
    let timed_out = false

    const timer = setTimeout(() => {
      timed_out = true
      child.kill('SIGKILL')
    }, timeout_ms + 2_000)

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout_bytes >= stdout_bytes_max) return
      const keep = chunk.subarray(0, stdout_bytes_max - stdout_bytes)
      stdout_chunks.push(keep)
      stdout_bytes += keep.length
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr_bytes >= stderr_bytes_max) return
      const keep = chunk.subarray(0, stderr_bytes_max - stderr_bytes)
      stderr_chunks.push(keep)
      stderr_bytes += keep.length
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      const outcome = failure('browser_spawn_failed', `Could not start browser: ${err.message}.`, {
        action: 'ask_human',
        message: 'Check that blood-browser and the OS sandbox are installed and runnable.',
      })
      resolve({ ok: false, outcome })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const duration_ms = Date.now() - started
      const stdout = Buffer.concat(stdout_chunks).toString('utf8')
      const stderr = Buffer.concat(stderr_chunks).toString('utf8').trim()
      if (timed_out || code === 5) {
        const outcome = failure('web_timeout', `Page timed out after ${timeout_ms} ms.`, {
          action: 'retry',
          command: 'yink web-read --help',
        })
        resolve({ ok: false, outcome })
        return
      }
      if (code !== 0) {
        const detail =
          stderr === '' ? `blood-browser exited with code ${code ?? '?'}.` : sentence(stderr)
        const outcome = failure('web_failed', detail, {
          action: 'retry',
          command: 'yink web-read --help',
        })
        resolve({ ok: false, outcome })
        return
      }
      resolve({ ok: true, stdout, stderr, duration_ms, sandbox: spec.sandbox })
    })
  })
}

async function run_blood_browser(
  binary_args: readonly string[],
  timeout_ms: number,
  scratch_dir: string,
): Promise<BrowserRun> {
  const binary_path = blood_browser_find(data_directory())
  if (binary_path === null) {
    return {
      ok: false,
      outcome: failure(
        'browser_missing',
        'blood-browser was not found. Install it on PATH, set YINK_BLOOD_BROWSER, or run: ' +
          'npx -y @context-dot-dev/blood-browser version.',
        { action: 'ask_human', message: 'Install blood-browser for web research.' },
        exit_codes.not_ready,
      ),
    }
  }
  const platform = platform_current()
  let real_scratch: string
  try {
    real_scratch = fs.realpathSync(scratch_dir)
  } catch (err) {
    return { ok: false, outcome: scratch_failure(err) }
  }
  const opened = await web_proxy_open()
  if (!opened.ok) {
    const outcome = failure('web_failed', opened.message, {
      action: 'ask_human',
      message: opened.message,
    })
    return { ok: false, outcome }
  }
  try {
    const plan = sandbox_plan({
      platform,
      binary_path,
      binary_args,
      scratch_dir: real_scratch,
      home_dir: os.homedir(),
      bwrap_path: platform === 'linux' ? executable_find('bwrap') : null,
      sandbox_exec_path: platform === 'darwin' ? executable_find('/usr/bin/sandbox-exec') : null,
      allow_unsandboxed: process.env.YINK_WEB_UNSANDBOXED === '1',
      proxy_url: opened.url,
    })
    if (!plan.ok) {
      const outcome = failure(plan.code, plan.message, {
        action: 'ask_human',
        message: plan.message,
      })
      return { ok: false, outcome }
    }
    if (plan.spec.sandbox === 'sandbox-exec' && plan.spec.profile_path !== undefined) {
      const profile = darwin_sandbox_profile(
        path.dirname(binary_path), real_scratch, os.homedir(), opened.url,
      )
      try {
        fs.writeFileSync(plan.spec.profile_path, profile, { encoding: 'utf8', mode: 0o600 })
      } catch (err) {
        return { ok: false, outcome: scratch_failure(err) }
      }
    }
    return await spawn_sandboxed(plan.spec, timeout_ms)
  } finally {
    await opened.close()
  }
}

export async function web_search(options: WebOptions): Promise<Outcome> {
  const help = 'yink web-search --help'
  const query = options.query?.trim() ?? ''
  if (query === '' || query.length > 500) {
    return usage_fail('--query takes 1 to 500 characters.', help)
  }
  if (leaked_text(query)) return usage_fail(private_credential_refusal, help)
  const limit = parse_int_in_range(
    options.limit, '--limit', search_limit_default, 1, search_limit_max,
  )
  if (!limit.ok) return usage_fail(limit.error, help)
  const timeout = parse_int_in_range(
    options.timeout, '--timeout', web_timeout_ms_default, 1_000, web_timeout_ms_max,
  )
  if (!timeout.ok) return usage_fail(timeout.error, help)

  const base = options['search-url']?.trim() || search_url_default
  const validated = web_url_validate(base)
  if (!validated.ok) {
    return failure('invalid_url', validated.error, { action: 'fix_usage', command: help })
  }
  if (leaked_text(validated.url)) return usage_fail(private_credential_refusal, help)
  let encoded: string
  try {
    encoded = encodeURIComponent(query)
  } catch {
    return usage_fail('--query must be valid Unicode text.', help)
  }
  const search_url = `${validated.url}${encoded}`

  const scratch = scratch_create()
  if (!scratch.ok) return scratch.outcome
  const scratch_dir = scratch.dir
  try {
    const args = [
      'markdown', '--block', 'image', '--block', 'font', '--block', 'style', '--block', 'media',
      '--timeout', String(timeout.value), search_url,
    ]
    const run = await run_blood_browser(args, timeout.value, scratch_dir)
    if (!run.ok) return run.outcome
    if (run.stdout.trim().length === 0) {
      return failure('web_failed', 'The search page printed no text.', {
        action: 'retry',
        command: help,
      })
    }
    const results = ddg_markdown_parse(run.stdout, limit.value)
    const lines = results.map((hit, idx) => `${idx + 1}. ${hit.title} — ${hit.url}`)
    const human =
      results.length === 0
        ? `No results parsed for "${query}" (${run.duration_ms} ms, sandbox=${run.sandbox}).`
        : [`${results.length} results for "${query}" (${run.duration_ms} ms):`, ...lines].join('\n')
    const quiet = results.map((hit) => hit.url).join('\n')
    return success('web_search', human, quiet, {
      query,
      search_url,
      results,
      duration_ms: run.duration_ms,
      sandbox: run.sandbox,
      untrusted_content: true,
    })
  } finally {
    scratch_remove(scratch_dir)
  }
}

function read_args(
  timeout_ms: number,
  options: WebOptions,
  use_main_only: boolean,
  force_no_js: boolean,
): string[] {
  const args = [
    'markdown', '--block', 'image', '--block', 'font', '--block', 'style', '--block', 'media',
    '--timeout', String(timeout_ms),
  ]
  if (use_main_only) args.push('--main-only')
  if (options.selector) args.push('--selector', options.selector)
  if (force_no_js) args.push('--no-js')
  return args
}

function limited_markdown(text: string, limit: number): string {
  if (text.length <= limit) return text

  let end = limit
  const before = text.charCodeAt(end - 1)
  const after = text.charCodeAt(end)

  if (end > 0 && end < text.length && before >= 0xd800 && before <= 0xdbff &&
      after >= 0xdc00 && after <= 0xdfff) end -= 1

  return text.slice(0, end)
}

export async function web_read(options: WebOptions): Promise<Outcome> {
  const help = 'yink web-read --help'
  const checked = web_url_validate(options.url ?? '')
  if (!checked.ok) {
    return failure('invalid_url', checked.error, { action: 'fix_usage', command: help })
  }
  if (leaked_text(checked.url) || leaked_text(options.selector ?? '')) {
    return usage_fail(private_credential_refusal, help)
  }
  const limit = parse_int_in_range(
    options.limit, '--limit', read_chars_default, 200, read_chars_max,
  )
  if (!limit.ok) return usage_fail(limit.error, help)
  const timeout = parse_int_in_range(
    options.timeout, '--timeout', web_timeout_ms_default, 1_000, web_timeout_ms_max,
  )
  if (!timeout.ok) return usage_fail(timeout.error, help)
  const use_main = options.full !== true && options.selector === undefined
  const force_no_js = options.no_js === true
  const scratch = scratch_create()
  if (!scratch.ok) return scratch.outcome
  try {
    let run = await run_blood_browser(
      [...read_args(timeout.value, options, use_main, force_no_js), checked.url],
      timeout.value,
      scratch.dir,
    )
    if (!run.ok) return run.outcome
    let fallback_no_js = false
    let fallback_full = false
    if (!force_no_js && looks_like_spa_failure(run.stdout)) {
      const retry = await run_blood_browser(
        [...read_args(timeout.value, options, use_main, true), checked.url],
        timeout.value,
        scratch.dir,
      )
      const ok = retry.ok && retry.stdout.trim().length > 0 && !looks_like_spa_failure(retry.stdout)
      if (ok) {
        run = retry
        fallback_no_js = true
      }
    }
    if (use_main && looks_like_clipped_main(run.stdout)) {
      const retry = await run_blood_browser(
        [...read_args(timeout.value, options, false, force_no_js || fallback_no_js), checked.url],
        timeout.value,
        scratch.dir,
      )
      if (retry.ok && retry.stdout.trim().length > run.stdout.trim().length * 1.5) {
        run = retry
        fallback_full = true
      }
    }
    if (run.stdout.trim().length === 0) {
      return failure('web_failed', 'The page printed no text.', {
        action: 'retry',
        command: help,
      })
    }
    const markdown = limited_markdown(run.stdout, limit.value)
    return success('web_read', markdown, markdown, {
      url: checked.url, markdown, chars: markdown.length, total_chars: run.stdout.length,
      truncated: run.stdout.length > limit.value,
      fallback_no_js, fallback_full, duration_ms: run.duration_ms, sandbox: run.sandbox,
      untrusted_content: true,
    })
  } finally {
    scratch_remove(scratch.dir)
  }
}

export async function web_shot(options: WebOptions): Promise<Outcome> {
  const help = 'yink web-shot --help'
  const checked = web_url_validate(options.url ?? '')
  if (!checked.ok) {
    return failure('invalid_url', checked.error, { action: 'fix_usage', command: help })
  }
  if (leaked_text(checked.url)) return usage_fail(private_credential_refusal, help)
  if (options.out === null || options.out.trim() === '') {
    return usage_fail('--out <path> is required.', help)
  }
  const timeout = parse_int_in_range(
    options.timeout, '--timeout', web_timeout_ms_default, 1_000, web_timeout_ms_max,
  )
  if (!timeout.ok) return usage_fail(timeout.error, help)
  const viewport = options.viewport?.trim()
  if (viewport !== undefined && !viewport_pattern.test(viewport)) {
    return usage_fail('--viewport must look like WIDTHxHEIGHT, e.g. 1280x720.', help)
  }

  const dest = path.resolve(options.out)
  const scratch = scratch_create()
  if (!scratch.ok) return scratch.outcome
  const scratch_dir = scratch.dir
  try {
    const staged = path.join(scratch_dir, 'shot.png')
    const args = ['screenshot', '--timeout', String(timeout.value), '-o', staged]
    if (options.full_page === true) args.push('--full-page')
    if (viewport !== undefined) args.push('--viewport', viewport)
    args.push(checked.url)

    const run = await run_blood_browser(args, timeout.value, scratch_dir)
    if (!run.ok) return run.outcome
    if (!fs.existsSync(staged)) {
      return failure('web_failed', 'blood-browser did not write a screenshot file.', {
        action: 'retry', command: help,
      })
    }
    let bytes = 0
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 })
      const folder = fs.mkdtempSync(path.join(path.dirname(dest), '.yink-web-shot-'))
      try {
        const temporary = path.join(folder, 'shot.png')
        fs.copyFileSync(staged, temporary, fs.constants.COPYFILE_EXCL)
        fs.chmodSync(temporary, 0o600)
        file_forced(temporary)
        fs.renameSync(temporary, dest)
        try {
          folder_forced(path.dirname(dest))
        } catch {}
        bytes = fs.statSync(dest).size
      } finally {
        scratch_remove(folder)
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return failure('web_failed', sentence(`Could not save screenshot to ${dest}: ${reason}`), {
        action: 'ask_human',
        message: `Check that ${dest} can be written.`,
      })
    }
    const human = `Saved ${dest} (${bytes} bytes, ${run.duration_ms} ms, sandbox=${run.sandbox}).`
    return success('web_shot', human, dest, {
      url: checked.url, file: dest, bytes, duration_ms: run.duration_ms, sandbox: run.sandbox,
    })
  } finally {
    scratch_remove(scratch_dir)
  }
}

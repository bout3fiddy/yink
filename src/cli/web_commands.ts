// Read-only sandboxed web research commands powered by blood-browser:
//   yink web-search --query <text> [--limit <n>] [--search-url <url>] [--timeout <ms>] [--json]
//   yink web-read --url <url> [--selector <css>] [--limit <chars>] [--no-js] [--timeout <ms>] [--json]
//   yink web-shot --url <url> --out <path> [--full-page] [--viewport <WxH>] [--timeout <ms>] [--json]

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { data_directory } from './board_process'
import type { Options } from './commands'
import { exit_codes, failure, success, type Outcome } from './output'
import {
  blood_browser_find,
  darwin_sandbox_profile,
  executable_find,
  platform_current,
  sandbox_plan,
  web_timeout_ms_default,
  web_timeout_ms_max,
  web_url_validate,
  type SandboxKind,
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

// Detects client-side SPA crash screens or near-empty JS renders so web-read can retry --no-js.
export function looks_like_spa_failure(markdown: string): boolean {
  const trimmed = markdown.trim()
  if (trimmed.length < 300) {
    if (trimmed.length === 0) return true
    if (spa_crash_patterns.some((pattern) => pattern.test(trimmed))) return true
  }
  return false
}

// Parses DuckDuckGo rendered Markdown into structured search results, skipping DDG chrome/nav.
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
    let host = ''
    try {
      host = new URL(validated.url).hostname.toLowerCase()
    } catch {
      continue
    }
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
    hits.push({
      title,
      url: validated.url,
      snippet: snippet_parts.join(' ').slice(0, 320),
    })
  }
  return hits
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
  const real_scratch = fs.realpathSync(scratch_dir)
  const allow_unsandboxed = process.env.YINK_WEB_UNSANDBOXED === '1'
  const plan = sandbox_plan({
    platform,
    binary_path,
    binary_args,
    scratch_dir: real_scratch,
    home_dir: os.homedir(),
    bwrap_path: platform === 'linux' ? executable_find('bwrap') : null,
    sandbox_exec_path: platform === 'darwin' ? executable_find('/usr/bin/sandbox-exec') : null,
    allow_unsandboxed,
  })
  if (!plan.ok) {
    return {
      ok: false,
      outcome: failure(plan.code, plan.message, { action: 'ask_human', message: plan.message }),
    }
  }

  if (plan.spec.sandbox === 'sandbox-exec' && plan.spec.profile_path !== undefined) {
    const profile = darwin_sandbox_profile(path.dirname(binary_path), real_scratch, os.homedir())
    fs.writeFileSync(plan.spec.profile_path, profile, { encoding: 'utf8', mode: 0o600 })
  }

  const started = Date.now()
  return await new Promise<BrowserRun>((resolve) => {
    const child = spawn(plan.spec.command, [...plan.spec.args], {
      env: plan.spec.env,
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
      resolve({
        ok: false,
        outcome: failure('browser_spawn_failed', `Could not start blood-browser: ${err.message}.`, {
          action: 'ask_human',
          message: 'Check that blood-browser and the OS sandbox are installed and runnable.',
        }),
      })
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      const duration_ms = Date.now() - started
      const stdout = Buffer.concat(stdout_chunks).toString('utf8')
      const stderr = Buffer.concat(stderr_chunks).toString('utf8').trim()
      if (timed_out || code === 5) {
        resolve({
          ok: false,
          outcome: failure(
            'web_timeout',
            `Page timed out after ${timeout_ms} ms.`,
            { action: 'retry', command: 'yink web-read --help' },
          ),
        })
        return
      }
      if (code !== 0) {
        const detail = stderr === '' ? `blood-browser exited with code ${code ?? 'unknown'}.` : stderr
        resolve({
          ok: false,
          outcome: failure('web_failed', detail, {
            action: 'retry',
            command: 'yink web-read --help',
          }),
        })
        return
      }
      resolve({ ok: true, stdout, stderr, duration_ms, sandbox: plan.spec.sandbox })
    })
  })
}

export async function web_search(options: WebOptions): Promise<Outcome> {
  const query = options.query?.trim() ?? ''
  if (query === '' || query.length > 500) {
    return failure('usage_error', '--query takes 1 to 500 characters.', {
      action: 'fix_usage',
      command: 'yink web-search --help',
    })
  }
  const limit = parse_int_in_range(
    options.limit,
    '--limit',
    search_limit_default,
    1,
    search_limit_max,
  )
  if (!limit.ok) {
    return failure('usage_error', limit.error, {
      action: 'fix_usage',
      command: 'yink web-search --help',
    })
  }
  const timeout = parse_int_in_range(
    options.timeout,
    '--timeout',
    web_timeout_ms_default,
    1_000,
    web_timeout_ms_max,
  )
  if (!timeout.ok) {
    return failure('usage_error', timeout.error, {
      action: 'fix_usage',
      command: 'yink web-search --help',
    })
  }

  const base = options['search-url']?.trim() || search_url_default
  const target = web_url_validate(`${base}${encodeURIComponent(query)}`)
  if (!target.ok) {
    return failure('invalid_url', target.error, {
      action: 'fix_usage',
      command: 'yink web-search --help',
    })
  }

  const scratch_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-web-'))
  try {
    const run = await run_blood_browser(
      [
        'markdown',
        '--block', 'image',
        '--block', 'font',
        '--block', 'style',
        '--block', 'media',
        '--timeout', String(timeout.value),
        target.url,
      ],
      timeout.value,
      scratch_dir,
    )
    if (!run.ok) return run.outcome
    const results = ddg_markdown_parse(run.stdout, limit.value)
    const lines = results.map((hit, idx) => `${idx + 1}. ${hit.title} — ${hit.url}`)
    const human =
      results.length === 0
        ? `No results parsed for "${query}" (${run.duration_ms} ms, sandbox=${run.sandbox}).`
        : [`${results.length} results for "${query}" (${run.duration_ms} ms):`, ...lines].join('\n')
    const quiet = results.map((hit) => hit.url).join('\n')
    return success(
      'web_search',
      human,
      quiet,
      {
        query,
        search_url: target.url,
        results,
        duration_ms: run.duration_ms,
        sandbox: run.sandbox,
        untrusted_content: true,
      },
    )
  } finally {
    fs.rmSync(scratch_dir, { recursive: true, force: true })
  }
}

export async function web_read(options: WebOptions): Promise<Outcome> {
  const checked = web_url_validate(options.url ?? '')
  if (!checked.ok) {
    return failure('invalid_url', checked.error, {
      action: 'fix_usage',
      command: 'yink web-read --help',
    })
  }
  const limit = parse_int_in_range(
    options.limit,
    '--limit',
    read_chars_default,
    200,
    read_chars_max,
  )
  if (!limit.ok) {
    return failure('usage_error', limit.error, {
      action: 'fix_usage',
      command: 'yink web-read --help',
    })
  }
  const timeout = parse_int_in_range(
    options.timeout,
    '--timeout',
    web_timeout_ms_default,
    1_000,
    web_timeout_ms_max,
  )
  if (!timeout.ok) {
    return failure('usage_error', timeout.error, {
      action: 'fix_usage',
      command: 'yink web-read --help',
    })
  }

  const base_args = [
    'markdown',
    '--main-only',
    '--block', 'image',
    '--block', 'font',
    '--block', 'style',
    '--block', 'media',
    '--timeout', String(timeout.value),
  ]
  if (options.selector) base_args.push('--selector', options.selector)
  if (options.no_js === true) base_args.push('--no-js')

  const scratch_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-web-'))
  try {
    let run = await run_blood_browser([...base_args, checked.url], timeout.value, scratch_dir)
    if (!run.ok) return run.outcome

    let fallback_no_js = false
    if (options.no_js !== true && looks_like_spa_failure(run.stdout)) {
      const retry = await run_blood_browser(
        [...base_args, '--no-js', checked.url],
        timeout.value,
        scratch_dir,
      )
      const retry_clean = retry.ok && retry.stdout.trim().length > 0 && !looks_like_spa_failure(retry.stdout)
      if (retry_clean) {
        run = retry
        fallback_no_js = true
      }
    }

    const full_chars = run.stdout.length
    const truncated = full_chars > limit.value
    const markdown = truncated ? run.stdout.slice(0, limit.value) : run.stdout
    return success(
      'web_read',
      markdown,
      markdown,
      {
        url: checked.url,
        markdown,
        chars: markdown.length,
        total_chars: full_chars,
        truncated,
        fallback_no_js,
        duration_ms: run.duration_ms,
        sandbox: run.sandbox,
        untrusted_content: true,
      },
    )
  } finally {
    fs.rmSync(scratch_dir, { recursive: true, force: true })
  }
}

export async function web_shot(options: WebOptions): Promise<Outcome> {
  const checked = web_url_validate(options.url ?? '')
  if (!checked.ok) {
    return failure('invalid_url', checked.error, {
      action: 'fix_usage',
      command: 'yink web-shot --help',
    })
  }
  if (options.out === null || options.out.trim() === '') {
    return failure('usage_error', '--out <path> is required.', {
      action: 'fix_usage',
      command: 'yink web-shot --help',
    })
  }
  const timeout = parse_int_in_range(
    options.timeout,
    '--timeout',
    web_timeout_ms_default,
    1_000,
    web_timeout_ms_max,
  )
  if (!timeout.ok) {
    return failure('usage_error', timeout.error, {
      action: 'fix_usage',
      command: 'yink web-shot --help',
    })
  }
  const viewport = options.viewport?.trim()
  if (viewport !== undefined && !viewport_pattern.test(viewport)) {
    return failure('usage_error', '--viewport must look like WIDTHxHEIGHT, e.g. 1280x720.', {
      action: 'fix_usage',
      command: 'yink web-shot --help',
    })
  }

  const dest = path.resolve(options.out)
  const scratch_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-web-'))
  try {
    const real_scratch = fs.realpathSync(scratch_dir)
    const staged = path.join(real_scratch, 'shot.png')
    const args = ['screenshot', '--timeout', String(timeout.value), '-o', staged]
    if (options.full_page === true) args.push('--full-page')
    if (viewport !== undefined) args.push('--viewport', viewport)
    args.push(checked.url)

    const run = await run_blood_browser(args, timeout.value, real_scratch)
    if (!run.ok) return run.outcome

    if (!fs.existsSync(staged)) {
      return failure('web_failed', 'blood-browser did not write a screenshot file.', {
        action: 'retry',
        command: 'yink web-shot --help',
      })
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(staged, dest)
    const bytes = fs.statSync(dest).size
    return success(
      'web_shot',
      `Saved ${dest} (${bytes} bytes, ${run.duration_ms} ms, sandbox=${run.sandbox}).`,
      dest,
      {
        url: checked.url,
        file: dest,
        bytes,
        duration_ms: run.duration_ms,
        sandbox: run.sandbox,
      },
    )
  } finally {
    fs.rmSync(scratch_dir, { recursive: true, force: true })
  }
}

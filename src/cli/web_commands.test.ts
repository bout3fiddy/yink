import { start_instructions, visual_instructions } from './visual_lesson'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  blood_browser_find,
  clean_env,
  darwin_sandbox_profile,
  is_private_ip,
  sandbox_plan,
  web_url_validate,
} from './web_sandbox'
import {
  ddg_markdown_parse,
  looks_like_clipped_main,
  looks_like_spa_failure,
  web_read,
  web_search,
  web_shot,
  type WebOptions,
} from './web_commands'
import { command_refusal } from './feature_commands'
import { feature_switch } from './features_kept'
import { primer, primer_chars_max } from './agent_primer'

let tmp_root = ''
let saved_env: Record<string, string | undefined> = {}

function base_options(extra: Partial<WebOptions> = {}): WebOptions {
  return {
    port: null,
    no_open: false,
    out: null,
    file: null,
    session: null,
    name: null,
    terminal: false,
    ...extra,
  }
}

beforeEach(() => {
  tmp_root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-web-test-')))
  saved_env = {
    YINK_BLOOD_BROWSER: process.env.YINK_BLOOD_BROWSER,
    YINK_WEB_UNSANDBOXED: process.env.YINK_WEB_UNSANDBOXED,
  }
})

afterEach(() => {
  for (const [key, val] of Object.entries(saved_env)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
  fs.rmSync(tmp_root, { recursive: true, force: true })
})

test('web_url_validate allows public URLs and rejects private, loopback, file, and creds', () => {
  expect(web_url_validate('https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API')).toEqual({
    ok: true,
    url: 'https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API',
  })
  expect(web_url_validate('http://example.com/a?b=1')).toEqual({
    ok: true,
    url: 'http://example.com/a?b=1',
  })

  for (const bad of [
    '',
    'file:///etc/hosts',
    'javascript:alert(1)',
    'https://user:pass@example.com/',
    'http://localhost:8080/',
    'http://foo.local/',
    'http://service.internal/',
    'http://127.0.0.1/',
    'http://10.0.0.1/',
    'http://172.16.5.1/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
  ]) {
    expect(web_url_validate(bad).ok).toBe(false)
  }
  expect(is_private_ip('8.8.8.8')).toBe(false)
  expect(is_private_ip('1.1.1.1')).toBe(false)
})

test('macOS sandbox_plan uses sandbox-exec with cleared env and denies homes and writes', () => {
  const plan = sandbox_plan({
    platform: 'darwin',
    binary_path: '/opt/bin/blood-browser',
    binary_args: ['markdown', 'https://example.com'],
    scratch_dir: '/private/tmp/yink-web-123',
    home_dir: '/Users/alice',
    bwrap_path: null,
    sandbox_exec_path: '/usr/bin/sandbox-exec',
    allow_unsandboxed: false,
  })
  expect(plan.ok).toBe(true)
  if (!plan.ok) return
  expect(plan.spec.sandbox).toBe('sandbox-exec')
  expect(plan.spec.command).toBe('/usr/bin/sandbox-exec')
  expect(plan.spec.args.slice(0, 3)).toEqual([
    '-f',
    '/private/tmp/yink-web-123/blood-browser.sb',
    '/opt/bin/blood-browser',
  ])
  expect(plan.spec.env).toEqual(clean_env('/private/tmp/yink-web-123'))

  const profile = darwin_sandbox_profile('/opt/bin', '/private/tmp/yink-web-123', '/Users/alice')
  expect(profile).toContain('(deny file-read*')
  expect(profile).toContain('(subpath "/Users")')
  expect(profile).toContain('(deny file-write*)')
  expect(profile).toContain('(deny network-outbound (remote ip "localhost:*"))')
})

test('Linux sandbox_plan uses bwrap with cleared env and maps scratch into /tmp/work', () => {
  const scratch = '/tmp/yink-web-abc'
  const plan = sandbox_plan({
    platform: 'linux',
    binary_path: '/home/ci/.local/bin/blood-browser',
    binary_args: ['screenshot', '-o', `${scratch}/shot.png`, 'https://example.com'],
    scratch_dir: scratch,
    home_dir: '/home/ci',
    bwrap_path: '/usr/bin/bwrap',
    sandbox_exec_path: null,
    allow_unsandboxed: false,
  })
  expect(plan.ok).toBe(true)
  if (!plan.ok) return
  expect(plan.spec.sandbox).toBe('bwrap')
  expect(plan.spec.command).toBe('/usr/bin/bwrap')
  expect(plan.spec.args).toContain('--clearenv')
  expect(plan.spec.args).toContain('--unshare-pid')
  expect(plan.spec.args).toContain('/opt/blood-browser/blood-browser')
  expect(plan.spec.args).toContain('/tmp/work/shot.png')
  expect(plan.spec.args).not.toContain(`${scratch}/shot.png`)
})

test('sandbox_plan fails closed on Linux and macOS when sandbox binary is missing', () => {
  const linux_fail = sandbox_plan({
    platform: 'linux',
    binary_path: '/usr/local/bin/blood-browser',
    binary_args: ['markdown', 'https://example.com'],
    scratch_dir: '/tmp/yink-web-1',
    home_dir: '/home/ci',
    bwrap_path: null,
    sandbox_exec_path: null,
    allow_unsandboxed: false,
  })
  expect(linux_fail.ok).toBe(false)
  if (!linux_fail.ok) expect(linux_fail.code).toBe('sandbox_unavailable')

  const linux_override = sandbox_plan({
    platform: 'linux',
    binary_path: '/usr/local/bin/blood-browser',
    binary_args: ['markdown', 'https://example.com'],
    scratch_dir: '/tmp/yink-web-1',
    home_dir: '/home/ci',
    bwrap_path: null,
    sandbox_exec_path: null,
    allow_unsandboxed: true,
  })
  expect(linux_override.ok).toBe(true)
  if (linux_override.ok) expect(linux_override.spec.sandbox).toBe('none')
})

test('ddg_markdown_parse extracts organic results and drops DuckDuckGo internal links', () => {
  const sample = [
    '## [DuckDuckGo](https://duckduckgo.com/)',
    '1. [Mozilla](https://duckduckgo.com/?q=mdn)',
    '## [RTCIceCandidate - MDN](https://developer.mozilla.org/en-US/docs/Web/API/RTCIceCandidate)',
    'The **RTCIceCandidate** interface represents a candidate ICE configuration.',
    '',
    '## [WebRTC connectivity - MDN](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API)',
    'ICE candidates and peer connection negotiation.',
    '## [Local](http://127.0.0.1/secret)',
  ].join('\n')

  const hits = ddg_markdown_parse(sample, 5)
  expect(hits).toEqual([
    {
      title: 'RTCIceCandidate - MDN',
      url: 'https://developer.mozilla.org/en-US/docs/Web/API/RTCIceCandidate',
      snippet: 'The RTCIceCandidate interface represents a candidate ICE configuration.',
    },
    {
      title: 'WebRTC connectivity - MDN',
      url: 'https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API',
      snippet: 'ICE candidates and peer connection negotiation.',
    },
  ])
})

test('looks_like_spa_failure detects short error boundaries without flagging normal pages', () => {
  expect(looks_like_spa_failure('')).toBe(true)
  expect(
    looks_like_spa_failure('# Something went wrong\nAn unexpected error occurred while rendering.'),
  ).toBe(true)
  expect(looks_like_spa_failure('Normal article content '.repeat(30))).toBe(false)
})

test('looks_like_clipped_main catches tiny or cookie-only --main-only results', () => {
  expect(looks_like_clipped_main('Short snippet')).toBe(true)
  expect(looks_like_clipped_main('Privacy Preferences. ' + 'word '.repeat(140))).toBe(true)
  expect(looks_like_clipped_main('Full event agenda listing. '.repeat(40))).toBe(false)
})

test('web_read drops --main-only automatically when clipped, and respects --full', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'for arg in "$@"; do',
      '  if [ "$arg" = "--main-only" ]; then',
      '    echo "Privacy Preferences: We use cookies."',
      '    exit 0',
      '  fi',
      'done',
      'echo "# Full Agenda"',
      'echo "Show 1, Show 2, Show 3, Show 4, Show 5 — full listing without main-only."',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const auto = await web_read(base_options({ url: 'https://example.com' }))
  expect(auto.kind).toBe('success')
  if (auto.kind === 'success') {
    const data = auto.data as Record<string, unknown>
    expect(data.fallback_full).toBe(true)
    expect(String(data.markdown)).toContain('# Full Agenda')
  }

  const explicit = await web_read(base_options({ url: 'https://example.com', full: true }))
  expect(explicit.kind).toBe('success')
  if (explicit.kind === 'success') {
    const data = explicit.data as Record<string, unknown>
    expect(data.fallback_full).toBe(false)
    expect(String(data.markdown)).toContain('# Full Agenda')
  }
})

test('web_read retries with --no-js when a SPA hits a client-side error boundary', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'for arg in "$@"; do',
      '  if [ "$arg" = "--no-js" ]; then',
      '    echo "# Full SSR Page"',
      '    echo "Real content rendered cleanly without JavaScript."',
      '    exit 0',
      '  fi',
      'done',
      'echo "# Something went wrong"',
      'echo "An unexpected error occurred while rendering this page."',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const outcome = await web_read(base_options({ url: 'https://example.com' }))
  expect(outcome.kind).toBe('success')
  if (outcome.kind !== 'success') return
  const data = outcome.data as Record<string, unknown>
  expect(data.fallback_no_js).toBe(true)
  expect(data.untrusted_content).toBe(true)
  expect(String(data.markdown)).toContain('# Full SSR Page')
})

test('web_search and web_shot work end-to-end with a stub binary', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'cmd="$1"; shift',
      'if [ "$cmd" = "screenshot" ]; then',
      '  out=""',
      '  while [ $# -gt 0 ]; do',
      '    if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi',
      '  done',
      '  printf "PNGDATA" > "$out"',
      '  exit 0',
      'fi',
      'echo "## [Example Docs](https://example.com/docs)"',
      'echo "Helpful documentation snippet."',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const searched = await web_search(base_options({ query: 'example docs', limit: '5' }))
  expect(searched.kind).toBe('success')
  if (searched.kind === 'success') {
    const data = searched.data as { results: { title: string; url: string }[] }
    expect(data.results).toHaveLength(1)
    expect(data.results[0]?.url).toBe('https://example.com/docs')
  }

  const shot_path = path.join(tmp_root, 'nested', 'out.png')
  const shot = await web_shot(base_options({ url: 'https://example.com', out: shot_path }))
  expect(shot.kind).toBe('success')
  expect(fs.readFileSync(shot_path, 'utf8')).toBe('PNGDATA')
})

test('blood_browser_find checks YINK_BLOOD_BROWSER and data_dir/bin', () => {
  const bin_dir = path.join(tmp_root, 'data', 'bin')
  fs.mkdirSync(bin_dir, { recursive: true })
  const bin = path.join(bin_dir, 'blood-browser')
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

  expect(blood_browser_find(path.join(tmp_root, 'data'), { PATH: '' }, tmp_root)).toBe(bin)
  const other = path.join(tmp_root, 'other')
  expect(blood_browser_find(other, { PATH: '', YINK_BLOOD_BROWSER: bin }, tmp_root)).toBe(bin)
})

test('web_research flag is on by default and a local switch can hide it', () => {
  const home = path.join(tmp_root, 'home')
  expect(command_refusal('web-search', home)).toBeNull()
  const text = primer('a', home)
  expect(text).toContain('yink web-search|web-read|web-shot')
  const lesson = [...visual_instructions(true), ...start_instructions].join(' ').length
  expect(text.length - 1 - lesson).toBeLessThanOrEqual(primer_chars_max)

  feature_switch(home, 'web_research', false)
  expect(command_refusal('web-search', home)).toMatchObject({
    kind: 'failure',
    code: 'feature_off',
  })
  expect(primer('a', home)).not.toContain('web-search')
})

test('web commands return a full-sentence failure for a reason without a full stop', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'cmd="$1"; shift',
      'if [ "$cmd" = "screenshot" ]; then',
      '  while [ $# -gt 0 ]; do',
      '    if [ "$1" = "-o" ]; then printf PNGDATA > "$2"; shift 2; else shift; fi',
      '  done',
      '  exit 0',
      'fi',
      'echo "net::ERR_CONNECTION_REFUSED" >&2',
      'exit 1',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  let threw: unknown = null
  const read = await web_read(base_options({ url: 'https://example.com' })).catch(
    (err: unknown) => {
      threw = err
      return null
    },
  )
  expect(threw).toBeNull()
  expect(read?.kind).toBe('failure')
  if (read?.kind === 'failure') {
    expect(read.code).toBe('web_failed')
    expect(read.message).toContain('net::ERR_CONNECTION_REFUSED')
  }

  const search = await web_search(base_options({ query: 'example' }))
  expect(search.kind).toBe('failure')
  if (search.kind === 'failure') {
    expect(search.code).toBe('web_failed')
    expect(search.message).toContain('net::ERR_CONNECTION_REFUSED')
  }

  const blocker = path.join(tmp_root, 'blocker')
  fs.writeFileSync(blocker, 'not a folder')
  threw = null
  const shot = await web_shot(
    base_options({ url: 'https://example.com', out: path.join(blocker, 'shot.png') }),
  ).catch((err: unknown) => {
    threw = err
    return null
  })
  expect(threw).toBeNull()
  expect(shot?.kind).toBe('failure')
  if (shot?.kind === 'failure') expect(shot.code).toBe('web_failed')
})

test('web commands end in a failure outcome when the temp folder cannot be created', async () => {
  type CommandOutcome = Awaited<ReturnType<typeof web_read>>
  const capture = async (
    run: Promise<CommandOutcome>,
  ): Promise<{ threw: unknown; outcome: CommandOutcome | null }> => {
    try {
      return { threw: null, outcome: await run }
    } catch (error) {
      return { threw: error, outcome: null }
    }
  }
  const saved_tmpdir = process.env.TMPDIR
  process.env.TMPDIR = path.join(tmp_root, 'temp-gone')
  try {
    const results = await Promise.all([
      capture(web_read(base_options({ url: 'https://example.com' }))),
      capture(web_search(base_options({ query: 'example' }))),
      capture(
        web_shot(base_options({ url: 'https://example.com', out: path.join(tmp_root, 's.png') })),
      ),
    ])
    for (const one of results) {
      expect(one.threw).toBeNull()
      expect(one.outcome?.kind).toBe('failure')
      if (one.outcome?.kind === 'failure') expect(one.outcome.next_action).toBeDefined()
    }
  } finally {
    if (saved_tmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = saved_tmpdir
  }
})

test('web_read fails when the browser exits without printing a page', async () => {
  const fake_bin = path.join(tmp_root, 'silent-blood-browser')
  fs.writeFileSync(fake_bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const outcome = await web_read(base_options({ url: 'https://example.com' }))
  expect(outcome.kind).toBe('failure')
  if (outcome.kind !== 'failure') return
  expect(outcome.code).toBe('web_failed')
  expect(outcome.next_action).toBeDefined()
})

test('web_shot replaces a link at the output path without changing its target', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'if [ "$1" = "screenshot" ]; then',
      '  out=""',
      '  while [ $# -gt 0 ]; do',
      '    if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi',
      '  done',
      '  printf "PNGDATA" > "$out"',
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const victim = path.join(tmp_root, 'victim.txt')
  const before = 'keep this file whole\n'
  fs.writeFileSync(victim, before, { mode: 0o600 })
  const shots = path.join(tmp_root, 'shots')
  fs.mkdirSync(shots)
  const linked = path.join(shots, 'linked.png')
  fs.symlinkSync(victim, linked)

  const replaced = await web_shot(base_options({ url: 'https://example.com', out: linked }))
  expect(replaced.kind).toBe('success')
  expect(fs.readFileSync(victim, 'utf8')).toBe(before)
  expect(fs.lstatSync(linked).isSymbolicLink()).toBe(false)
  expect(fs.readFileSync(linked, 'utf8')).toBe('PNGDATA')

  const regular = path.join(shots, 'regular.png')
  fs.writeFileSync(regular, 'old picture', { mode: 0o600 })
  const overwritten = await web_shot(base_options({ url: 'https://example.com', out: regular }))
  expect(overwritten.kind).toBe('success')
  expect(fs.readFileSync(regular, 'utf8')).toBe('PNGDATA')
})

test('web_url_validate refuses trailing-dot localhost and private hosts', () => {
  for (const bad of [
    'http://localhost.:8080/',
    'http://localhost../',
    'http://foo.local./',
    'http://service.internal./',
    'http://[::1]./',
  ]) {
    expect(web_url_validate(bad).ok).toBe(false)
  }
  expect(web_url_validate('https://example.com./path')).toEqual({
    ok: true,
    url: 'https://example.com./path',
  })
})

test('a long non-ASCII search query is not refused as an invalid URL', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'echo "## [Example Result](https://example.com/result)"',
      'echo "A matching page."',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const query = '😀'.repeat(250)
  const outcome = await web_search(base_options({ query }))
  expect(outcome.kind).toBe('success')
  if (outcome.kind === 'success') {
    const data = outcome.data as { query: string; search_url: string }
    expect(data.query).toBe(query)
    expect(data.search_url).toContain(encodeURIComponent(query))
  }

  const ascii = await web_search(base_options({ query: 'a'.repeat(500) }))
  expect(ascii.kind).toBe('success')
})

test('a search result at a root-dotted DuckDuckGo name is still internal', () => {
  const sample = [
    '## [DuckDuckGo](https://duckduckgo.com./)',
    '1. [MDN through search](https://duckduckgo.com./?q=mdn)',
    '## [MDN](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API)',
    'The RTCIceCandidate interface represents a candidate ICE configuration.',
  ].join('\n')

  expect(ddg_markdown_parse(sample, 5)).toEqual([
    {
      title: 'MDN',
      url: 'https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API',
      snippet: 'The RTCIceCandidate interface represents a candidate ICE configuration.',
    },
  ])
})

test('web_url_validate refuses IPv4-embedded IPv6 forms including local NAT64', () => {
  for (const bad of [
    'http://[::ffff:0:127.0.0.1]/',
    'http://[::127.0.0.1]/',
    'http://[64:ff9b::127.0.0.1]/',
    'http://[64:ff9b:1::127.0.0.1]/',
    'http://[2002:7f00:1::]/',
  ]) {
    expect(web_url_validate(bad).ok).toBe(false)
  }
  expect(web_url_validate('https://example.com/page').ok).toBe(true)
  expect(web_url_validate('http://[2002:0808:0808::]/').ok).toBe(true)
})

test('web_url_validate refuses local aliases that resolve to loopback', () => {
  expect(web_url_validate('https://example.com/article')).toEqual({
    ok: true,
    url: 'https://example.com/article',
  })
  for (const bad of [
    'http://localhost.localdomain:7357/',
    'http://localhost6.localdomain6/',
    'http://ip6-localhost/',
    'http://ip6-loopback/',
    'http://home.arpa/',
    'http://intranet/',
  ]) {
    expect(web_url_validate(bad).ok).toBe(false)
  }
})

test('web_shot saves a private screenshot in a private folder', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'while [ $# -gt 0 ]; do',
      '  if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi',
      'done',
      'printf "PNGDATA" > "$out"',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'
  const folder = path.join(tmp_root, 'new-folder')
  const out = path.join(folder, 'shot.png')
  const saved_umask = process.umask(0o022)
  try {
    const outcome = await web_shot(base_options({ url: 'https://example.com', out }))
    expect(outcome.kind).toBe('success')
    expect(fs.statSync(out).mode & 0o777).toBe(0o600)
    expect(fs.statSync(folder).mode & 0o077).toBe(0)
  } finally {
    process.umask(saved_umask)
  }
})

test('a public page cannot redirect web research to private or site-local addresses', async () => {
  expect(is_private_ip('198.18.0.1')).toBe(true)
  expect(is_private_ip('198.19.255.255')).toBe(true)
  expect(is_private_ip('198.17.0.1')).toBe(false)
  expect(is_private_ip('fec0::1')).toBe(true)
  expect(is_private_ip('2606:4700::1')).toBe(false)
  expect(web_url_validate('http://198.18.0.1/internal').ok).toBe(false)
  expect(web_url_validate('http://[fec0::1]/').ok).toBe(false)

  const secret = 'private-metadata '.repeat(100)
  let private_requested = 0
  let public_requested = 0
  const internal = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      private_requested += 1
      return new Response(secret)
    },
  })
  const external = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      public_requested += 1
      return new Response(null, {
        status: 302,
        headers: { location: `http://127.0.0.1:${internal.port}/metadata` },
      })
    },
  })
  const fake_bin = path.join(tmp_root, 'redirect-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'for url do :; done',
      'headers=$(mktemp)',
      `curl --noproxy "*" --silent --show-error --max-time 4 --head --output /dev/null \\`,
      `  --dump-header "$headers" --resolve "redirect.test:${external.port}:127.0.0.1" \\`,
      '  "$url" || exit 1',
      `location=$(awk 'tolower($1)=="location:" {sub(/\\r$/, "", $2); print $2}' "$headers")`,
      '[ -n "$location" ] || exit 0',
      'if [ -n "$HTTP_PROXY" ]; then',
      '  exec curl --proxy "$HTTP_PROXY" --silent --show-error --max-time 4 "$location"',
      'fi',
      'exec curl --noproxy "*" --silent --show-error --max-time 4 "$location"',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'
  try {
    const outcome = await web_read(
      base_options({ url: `http://redirect.test:${external.port}/start` }),
    )
    expect(public_requested).toBeGreaterThan(0)
    expect(outcome.kind).toBe('failure')
    expect(private_requested).toBe(0)
  } finally {
    external.stop(true)
    internal.stop(true)
  }
})

test('closing web research ends an active HTTP upstream', async () => {
  const { default: http } = await import('node:http')
  const { default: net } = await import('node:net')
  const { web_proxy_open } = await import('./web_sandbox')
  const target_sockets = new Set<import('node:net').Socket>()
  const target = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.write('first chunk')
    setInterval(() => response.write('more'), 20).unref()
  })
  target.on('connection', (socket) => {
    target_sockets.add(socket)
    socket.once('close', () => target_sockets.delete(socket))
  })
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
  const target_port = (target.address() as import('node:net').AddressInfo).port
  const original_request = http.request
  const mutable_http = http as unknown as { request: typeof http.request }
  mutable_http.request = ((options: import('node:http').RequestOptions, callback: never) => {
    const mapped = options.host === '203.0.113.10'
      ? { ...options, host: '127.0.0.1', port: target_port }
      : options
    return original_request(mapped, callback)
  }) as typeof http.request
  const opened = await web_proxy_open()
  if (!opened.ok) throw new Error(opened.message)
  let client: import('node:net').Socket | undefined
  try {
    const proxy = new URL(opened.url)
    client = net.connect({ host: proxy.hostname, port: Number(proxy.port) })
    await new Promise<void>((resolve) => client!.once('connect', resolve))
    client.write('GET http://203.0.113.10/start HTTP/1.1\r\nHost: 203.0.113.10\r\n\r\n')
    await new Promise<void>((resolve) => client!.once('data', () => resolve()))
    expect(target_sockets.size).toBe(1)
    client.destroy()
    await opened.close()
    await Bun.sleep(30)
    expect(target_sockets.size).toBe(0)
  } finally {
    client?.destroy()
    for (const socket of target_sockets) socket.destroy()
    mutable_http.request = original_request
    await new Promise<void>((resolve) => target.close(() => resolve()))
  }
})

test('closing web research ends a CONNECT whose DNS lookup was pending', async () => {
  const { default: dns } = await import('node:dns/promises')
  const { default: net } = await import('node:net')
  const { web_proxy_open } = await import('./web_sandbox')
  const pending_sockets = new Set<import('node:net').Socket>()
  const pending_target = net.createServer((socket) => {
    pending_sockets.add(socket)
    socket.once('close', () => pending_sockets.delete(socket))
  })
  await new Promise<void>((resolve) => pending_target.listen(0, '127.0.0.1', resolve))
  const address = pending_target.address() as import('node:net').AddressInfo
  const original_lookup = dns.lookup
  const original_connect = net.connect
  const started = Promise.withResolvers<void>()
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const mutable_dns = dns as unknown as { lookup: typeof dns.lookup }
  const mutable_net = net as unknown as { connect: typeof net.connect }
  mutable_dns.lookup = (async () => {
    started.resolve()
    await gate
    return [{ address: '203.0.113.10', family: 4 }]
  }) as unknown as typeof dns.lookup
  mutable_net.connect = ((options: import('node:net').NetConnectOpts) => {
    const tcp = options as import('node:net').TcpNetConnectOpts
    return original_connect(tcp.host === '203.0.113.10'
      ? { ...options, host: '127.0.0.1', port: address.port } as import('node:net').NetConnectOpts
      : options)
  }) as typeof net.connect
  const pending = await web_proxy_open()
  if (!pending.ok) throw new Error(pending.message)
  let client: import('node:net').Socket | undefined
  try {
    const proxy = new URL(pending.url)
    client = net.connect({ host: proxy.hostname, port: Number(proxy.port) })
    await new Promise<void>((resolve) => client!.once('connect', resolve))
    client.write('CONNECT public.test:443 HTTP/1.1\r\nHost: public.test:443\r\n\r\n')
    await started.promise
    client.destroy()
    await pending.close()
    release()
    await Bun.sleep(30)
    expect(pending_sockets.size).toBe(0)
  } finally {
    release()
    client?.destroy()
    for (const socket of pending_sockets) socket.destroy()
    mutable_dns.lookup = original_lookup
    mutable_net.connect = original_connect
    await new Promise<void>((resolve) => pending_target.close(() => resolve()))
  }
})

test('a screenshot in a directory it cannot list is reported saved', async () => {
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      'if [ "$1" = "screenshot" ]; then',
      '  out=""',
      '  while [ $# -gt 0 ]; do',
      '    if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi',
      '  done',
      '  printf "PNGDATA" > "$out"',
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'
  const drop = path.join(tmp_root, 'drop')
  fs.mkdirSync(drop, { mode: 0o700 })
  const out = path.join(drop, 'shot.png')
  fs.chmodSync(drop, 0o300)
  try {
    const outcome = await web_shot(base_options({ url: 'https://example.com', out }))
    expect(outcome.kind).toBe('success')
    expect(fs.readFileSync(out, 'utf8')).toBe('PNGDATA')
  } finally {
    fs.chmodSync(drop, 0o700)
  }
})

test('a public host that begins with the localhost label is not refused', () => {
  expect(web_url_validate('https://example.com/').ok).toBe(true)
  expect(web_url_validate('http://localhost.com/').ok).toBe(true)
  expect(web_url_validate('https://localhost.company.com/docs').ok).toBe(true)
})

test('web_read never cuts a printed surrogate pair when limiting the page', async () => {
  const printed = Buffer.from('a'.repeat(199) + '\u{1F600}' + 'b'.repeat(10), 'utf8')
  const page = path.join(tmp_root, 'printed-page.txt')
  fs.writeFileSync(page, printed)
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(fake_bin, `#!/bin/sh\nexec cat '${page}'\n`, { mode: 0o755 })
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const cut = await web_read(base_options({ url: 'https://example.com', limit: '200', full: true }))
  expect(cut.kind).toBe('success')
  if (cut.kind === 'success') {
    const reported = Buffer.from(cut.data.markdown as string, 'utf8')
    expect(reported.equals(printed.subarray(0, reported.length))).toBe(true)
  }

  const whole = await web_read(
    base_options({ url: 'https://example.com', limit: '201', full: true }),
  )
  expect(whole.kind).toBe('success')
  if (whole.kind === 'success') {
    const reported = Buffer.from(whole.data.markdown as string, 'utf8')
    expect(reported.equals(printed.subarray(0, reported.length))).toBe(true)
  }
})

test('web_url_validate refuses shorthand loopback IPv4 behind trailing dots', () => {
  expect(web_url_validate('http://127.1../').ok).toBe(false)
  expect(web_url_validate('http://0177.0.0.1../').ok).toBe(false)
  expect(web_url_validate('http://0x7f.1../').ok).toBe(false)
  expect(web_url_validate('http://127.0.0.1../').ok).toBe(false)
  expect(web_url_validate('https://example.com./path')).toEqual({
    ok: true,
    url: 'https://example.com./path',
  })
})

test('web_url_validate refuses the localdomain4 loopback alias', () => {
  for (const bad of [
    'http://localhost4.localdomain4/',
    'http://localhost.localdomain4/',
    'http://LOCALHOST4.LOCALDOMAIN4./',
  ]) {
    expect(web_url_validate(bad).ok).toBe(false)
  }
  expect(web_url_validate('https://localhost.company.com/docs').ok).toBe(true)
})

test('web_search fails when the browser exits without printing a search page', async () => {
  const silent = path.join(tmp_root, 'silent-blood-browser')
  fs.writeFileSync(silent, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  process.env.YINK_BLOOD_BROWSER = silent
  process.env.YINK_WEB_UNSANDBOXED = '1'

  const outcome = await web_search(base_options({ query: 'example docs', limit: '5' }))
  expect(outcome.kind).toBe('failure')
  if (outcome.kind === 'failure') expect(outcome.code).toBe('web_failed')
})

test('a web search query carrying the machine key is refused before it is sent', async () => {
  const data = path.join(tmp_root, 'data')
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  const capture = path.join(tmp_root, 'args.txt')
  const fake_bin = path.join(tmp_root, 'fake-blood-browser')
  fs.writeFileSync(
    fake_bin,
    [
      '#!/bin/sh',
      `printf '%s\\n' "$@" > '${capture}'`,
      'echo "## [Example Docs](https://example.com/docs)"',
      'echo "Helpful documentation snippet."',
    ].join('\n'),
    { mode: 0o755 },
  )
  process.env.YINK_BLOOD_BROWSER = fake_bin
  process.env.YINK_WEB_UNSANDBOXED = '1'
  try {
    const refused = await web_search(base_options({ query: 'a'.repeat(64) }))
    expect(refused.kind).toBe('failure')
    expect(fs.existsSync(capture)).toBe(false)
    const key_url = `https://example.com/${'a'.repeat(64)}`
    const routed = await web_search(base_options({ query: 'example', 'search-url': key_url }))
    const read = await web_read(base_options({ url: key_url }))
    const selected = await web_read(
      base_options({ url: 'https://example.com', selector: 'a'.repeat(64) }),
    )
    const shot = await web_shot(base_options({ url: key_url, out: path.join(tmp_root, 's.png') }))
    for (const outcome of [routed, read, selected, shot]) expect(outcome.kind).toBe('failure')
    expect(fs.existsSync(capture)).toBe(false)
    const plain = await web_search(base_options({ query: 'example docs', limit: '3' }))
    expect(plain.kind).toBe('success')
    expect(fs.readFileSync(capture, 'utf8')).not.toContain('a'.repeat(64))
  } finally {
    delete process.env.BOARD_DATA_DIR
  }
})

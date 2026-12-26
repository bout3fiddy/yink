// What a program Yink starts for an agent is told of the person's environment: a short list, never
// all of it. An agent can print what it holds, and what it prints is kept in its chat and sent to
// its model's maker. A list of what to leave out would miss the next secret with a plain name.

const passed = new Set([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'PWD', 'TMPDIR', 'TMP', 'TEMP', 'TZ', 'LANG',
  'LANGUAGE', 'TERM', 'COLORTERM', 'NO_COLOR', 'DISPLAY', 'WAYLAND_DISPLAY',
  'DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK', '__CF_USER_TEXT_ENCODING',
  // The way out to the network, and whom to trust there.
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  // Where programs keep their files, and their sign-ins.
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'BOARD_DATA_DIR', 'BUN_INSTALL', 'NVM_DIR', 'PNPM_HOME',
  'VOLTA_HOME', 'CARGO_HOME', 'RUSTUP_HOME', 'GOPATH', 'JAVA_HOME', 'PYENV_ROOT',
  'HOMEBREW_PREFIX', 'HOMEBREW_CELLAR', 'HOMEBREW_REPOSITORY',
])
const passed_family = /^(LC|XDG)_[A-Z_]+$/
const yink_setting = /^(YINK|TLDRAW_SYNC)_[A-Z0-9_]+$/
const yink_secret = /KEY|TOKEN|SECRET|PASS|LICENSE/

// The board itself also needs its canvas licence, and where its voice models listen.
const board_only = ['TLDRAW_LICENSE', 'TLDRAW_LICENSE_KEY', 'AUTO_SEND_PORT'] as const

export const env_name_pattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

function agent_passed(name: string): boolean {
  if (passed.has(name) || passed_family.test(name)) return true

  return yink_setting.test(name) && !yink_secret.test(name)
}

// `named` are the variables the person lets through by name, in agents.toml.
export function agent_env(
  env: Readonly<NodeJS.ProcessEnv>,
  named: readonly string[] = [],
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}

  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && (agent_passed(name) || named.includes(name))) out[name] = value
  }

  return out
}

// For the board's own process: any program of the same person can read what it was started with.
export function board_env(
  env: Readonly<NodeJS.ProcessEnv>,
  named: readonly string[] = [],
): NodeJS.ProcessEnv {
  return agent_env(env, [...board_only, ...named])
}

// A host started from a terminal holds all of it: what an agent is not told goes before any
// program is started, so that none can be handed it by oversight.
export function agent_env_keep(env: NodeJS.ProcessEnv, named: readonly string[] = []): void {
  const kept = agent_env(env, named)

  for (const name of Object.keys(env)) {
    if (!Object.hasOwn(kept, name)) delete env[name]
  }
}

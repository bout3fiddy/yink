import { expect, test } from 'bun:test'
import { agent_env, agent_env_keep, board_env } from './agent_env'

// Some of these names say nothing of being a secret.
const secrets = {
  ZONE_DNS: 'x', TLDRAW_SYNC_WORKERS_TOKEN: 'x', YINK_VOICE_KEY: 'x', DATABASE_URL: 'x',
  ANTHROPIC_API_KEY: 'x', GH_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'x', CLAUDE_CODE_SESSION_ID: 'x',
}
const usual = {
  HOME: '/home/a', PATH: '/bin', LC_ALL: 'C', XDG_CONFIG_HOME: '/home/a/.config',
  CODEX_HOME: '/home/a/.codex', BOARD_DATA_DIR: '/data', YINK_BOARD: '1', TLDRAW_SYNC_PORT: '2',
}

test('an agent is told the usual few and none of the keys', () => {
  expect(agent_env({ ...secrets, ...usual, UNKNOWN: 'x', EMPTY: undefined })).toEqual(usual)
})

test('a variable named in agents.toml is let through, and only that one', () => {
  expect(agent_env({ ...secrets, ...usual }, ['ANTHROPIC_API_KEY', 'NOT_SET']))
    .toEqual({ ...usual, ANTHROPIC_API_KEY: 'x' })
})

test('the board holds its canvas licence, which no agent is told', () => {
  const env = { ...secrets, ...usual, TLDRAW_LICENSE_KEY: 'l' }
  expect(board_env(env)).toEqual({ ...usual, TLDRAW_LICENSE_KEY: 'l' })
  expect(agent_env(env)).toEqual(usual)
})

test('a host lets go of what its agent is not told', () => {
  const env: NodeJS.ProcessEnv = { ...secrets, ...usual }
  agent_env_keep(env, ['GH_TOKEN'])
  expect(env).toEqual({ ...usual, GH_TOKEN: 'x' })
})

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { host_pids, hosts_started } from './agent_processes'

test('only live hosts with their own board logs count, including a real second host', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-hosts-'))
  const session = '0123456789abcdef'
  const other = 'fedcba9876543210'
  const argv = ' bun src/cli/main.ts agent-host --session ' + session + ' --agent Claude'
  const lines = [' 4902' + argv, ' 4924' + argv, ' 5000 bun tests/fake_claude.ts' + argv]
  const log = (id: string, pid: number) =>
    fs.writeFileSync(path.join(root, 'agents', id + '-' + pid + '.log'), '')
  try {
    fs.mkdirSync(path.join(root, 'agents'))
    log(other, 4924)
    log(session, 4902)
    expect(host_pids(root, session, lines)).toEqual([4902])
    expect(host_pids(root, undefined, lines)).toEqual([4902])
    log(session, 4924)
    expect(host_pids(root, session, lines)).toEqual([4902, 4924])
    expect(host_pids(root, session, [])).toEqual([])
    expect(hosts_started(root, session).sort()).toEqual([4902, 4924])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

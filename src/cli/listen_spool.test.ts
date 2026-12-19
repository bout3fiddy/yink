import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spool_claim_stale_ms, spool_open, spool_put, spool_take } from './listen_spool'

test('after another waiter takes a released line, only it can settle that claim', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  const close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10 })
    spool_put(directory, line)
    const first = spool_take(directory)!
    first.release()
    const next = spool_take(directory)!
    expect(next.line).toBe(line)

    first.release()
    expect(spool_take(directory)).toBeNull()
    first.done()
    next.release()
    const last = spool_take(directory)!
    expect(last.line).toBe(line)
    last.done()
    last.release()
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a claim left by a waiter process that dies before done is offered again', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  let close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'wake up' })
    spool_put(directory, line)

    // A separate waiter process claims the line and dies before calling done().
    const module_path = path.join(import.meta.dir, 'listen_spool.ts')
    const script =
      `import { spool_take } from ${JSON.stringify(module_path)}; ` +
      `const t = spool_take(${JSON.stringify(directory)}); ` +
      `if (!t) process.exit(2); process.stdout.write(t.line);`
    const died = Bun.spawnSync([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' })
    expect(died.exitCode).toBe(0)
    expect(died.stdout.toString()).toBe(line)
    expect(fs.readdirSync(path.join(directory, 'taken'))).toEqual([])

    // Restarting the listener and replaying the request keeps it available for the next waiter.
    close()
    close = spool_open(directory)!
    spool_put(directory, line)

    const next = spool_take(directory)
    expect(next?.line).toBe(line)
    next?.done()
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a replay during a live claim does not double-deliver; an expired claim is reclaimed', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  let close = spool_open(directory)!
  try {
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 10, text: 'in flight' })
    spool_put(directory, line)
    const live = spool_take(directory)!
    expect(live.line).toBe(line)

    // A board replay or listener restart while a live waiter prints must not steal its claim.
    close()
    close = spool_open(directory)!
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()

    // Once the claim ages past spool_claim_stale_ms, another waiter reclaims it safely and the
    // stale waiter's late release cannot drop the replacement claim.
    const next = spool_take(directory, Date.now() + spool_claim_stale_ms + 1000)!
    expect(next.line).toBe(line)
    live.release()
    expect(spool_take(directory)).toBeNull()
    next.done()
    spool_put(directory, line)
    expect(spool_take(directory)).toBeNull()
  } finally {
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

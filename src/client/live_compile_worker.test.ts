import { expect, test } from 'bun:test'

type CompilerSelf = { onmessage?: (event: { data: unknown }) => void }
type Reply = { document?: string; error?: string }

test('a preview document allows inline scripts but no outside script source', async () => {
  const holder: CompilerSelf = {}
  const prior = new Map<string, PropertyDescriptor | undefined>()
  for (const key of ['self', 'postMessage', '__LIVE_RUNTIME__', '__LIVE_STYLE__']) {
    prior.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  }
  let answer: Reply | null = null
  try {
    Object.defineProperty(globalThis, 'self', { configurable: true, value: holder })
    Object.defineProperty(globalThis, 'postMessage', {
      configurable: true,
      value: (message: Reply) => { answer = message },
    })
    Object.defineProperty(globalThis, '__LIVE_RUNTIME__', { configurable: true, value: '' })
    Object.defineProperty(globalThis, '__LIVE_STYLE__', { configurable: true, value: '' })
    await import('./live_compile_worker' + '.ts?test')
    expect(typeof holder.onmessage).toBe('function')
    const key = '0123456789abcdef0123456789abcdef'
    holder.onmessage!({
      data: { source: 'export default () => <div>Hello</div>', data: '{}', key },
    })
    expect(answer).not.toBeNull()
    expect(answer!.error).toBeUndefined()
    const html = Buffer.from(answer!.document!, 'base64').toString('utf8')
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)
    expect(policy).not.toBeNull()
    const script_src = policy![1]!
      .split('; ')
      .find((part) => part.startsWith('script-src '))!
      .slice('script-src '.length)
      .split(/\s+/)
    expect(script_src).toContain("'unsafe-inline'")
    expect(script_src.some((source) => source.startsWith("'nonce-"))).toBe(false)
    expect(script_src.some((source) => source.includes(':') || source.includes('/'))).toBe(false)
  } finally {
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

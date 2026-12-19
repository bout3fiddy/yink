import { expect, test } from 'bun:test'
import { project_href } from './rail_stand'

function with_search<T>(search: string | undefined, run: () => T): T {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  if (search === undefined) {
    Reflect.deleteProperty(globalThis, 'window')
  } else {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { search } },
    })
  }
  try {
    return run()
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
}

test('project_href keeps device pairing params and clears place params', () => {
  const id = '0123456789abcdef'
  const other = 'fedcba9876543210'
  const code = 'a'.repeat(32)

  with_search('', () => {
    expect(project_href('draw', id)).toBe(`/draw?in=${id}`)
    expect(project_href('stage', id)).toBe(`/?in=${id}`)
  })

  with_search(`?device=${code}`, () => {
    const draw = new URL(project_href('draw', id), 'https://mac.example')
    expect(draw.pathname).toBe('/draw')
    expect(draw.searchParams.get('in')).toBe(id)
    expect(draw.searchParams.get('device')).toBe(code)

    const stage = new URL(project_href('stage', id), 'https://mac.example')
    expect(stage.pathname).toBe('/')
    expect(stage.searchParams.get('in')).toBe(id)
    expect(stage.searchParams.get('device')).toBe(code)
  })

  with_search(`?at=settings&device=${code}&in=${other}`, () => {
    const url = new URL(project_href('draw', id), 'https://mac.example')
    expect(url.pathname).toBe('/draw')
    expect(url.searchParams.get('at')).toBeNull()
    expect(url.searchParams.get('in')).toBe(id)
    expect(url.searchParams.get('device')).toBe(code)
  })

  with_search(undefined, () => {
    expect(project_href('draw', id)).toBe(`/draw?in=${id}`)
  })
})

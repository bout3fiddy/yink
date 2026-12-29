export type View = { x: number; y: number; z: number }

const reach_max = 10_000_000
const zoom_min = 0.001
const zoom_max = 64

export const view_key = (session: string) => `tldraw-sync.camera.${session}`

export function view_parse(text: string | null): View | null {
  if (text === null || text.length > 200) return null

  let value: unknown = null

  try {
    value = JSON.parse(text)
  } catch {
    return null
  }

  if (typeof value !== 'object' || value === null) return null

  const { x, y, z } = value as Partial<View>
  const finite = [x, y, z].every((part) => typeof part === 'number' && Number.isFinite(part))

  if (!finite || Math.abs(x!) > reach_max || Math.abs(y!) > reach_max) return null

  if (z! < zoom_min || z! > zoom_max) return null

  return { x: x!, y: y!, z: z! }
}

import type { SlotRead } from './slots'

export type Json = Record<string, unknown>

export type Effect = {
  readonly path: string
  readonly slot: (json: Json, url: URL) =>
    { readonly name: string; readonly value: unknown; readonly read: SlotRead } | null
}

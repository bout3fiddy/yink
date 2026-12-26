// What a change that was accepted leaves behind, said once for each address. It is applied to every
// request that comes by, whoever made it and however often, so a changed or repeated request is
// judged as the first was.

import type { SlotRead } from './slots'

export type Json = Record<string, unknown>

export type Effect = {
  readonly path: string
  // The place a request sets, what it is to hold then, and how it is read. Null for a request that
  // sets nothing the rule knows of.
  readonly slot: (json: Json, url: URL) =>
    { readonly name: string; readonly value: unknown; readonly read: SlotRead } | null
}

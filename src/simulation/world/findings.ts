// What a run found wrong. Two findings with one key are the same one seen twice.

export type Finding = {
  readonly check: string
  readonly key: string
  readonly words: string
  detail: string
  readonly at_ms: number
  readonly step: number
  // What it comes of, when that was found and told before (known.ts).
  known: string | null
}

const findings_max = 40
const detail_chars_max = 4000

export class Findings {
  readonly list: Finding[] = []

  // What is kept of it, or null when it was found before.
  add(finding: Finding): Finding | null {
    // Whether a fault is known can depend on its details or on trouble before a restart.
    // An earlier, explained occurrence must not hide an unexplained one with the same key.
    const at = this.list.findIndex((one) => one.key === finding.key)
    if (at >= 0 && (this.list[at]!.known === null || finding.known !== null)) return null
    if (at < 0 && this.list.length >= findings_max) return null
    const kept = { ...finding, detail: finding.detail.slice(0, detail_chars_max) }
    if (at < 0) this.list.push(kept)
    else this.list[at] = kept
    return kept
  }
}

// What of a message tells one kind of failure from another: no numbers, ids or marks.
export function key_of(text: string): string {
  return text.split('\n')[0]!.replace(/zq[0-9a-z]{8}/g, '…').replace(/[0-9a-f]{12,}/g, '…')
    .replace(/\d+/g, '#').slice(0, 160)
}

type Keep = (text: string, base: string) => Promise<string | null>
export type Kept =
  | { phase: 'saved' | 'typed' | 'writing' }
  | { phase: 'refused'; message: string }

export class KeptWords {
  latest: string
  private writing: { phase: 'posting' | 'queued' } | null = null

  constructor(public saved: string) {
    this.latest = saved
  }

  get busy(): boolean {
    return this.writing !== null
  }

  async save(keep: Keep, show: (state: Kept) => void): Promise<void> {
    if (this.writing) {
      this.writing.phase = 'queued'
      return
    }
    while (this.latest !== this.saved) {
      const words = this.latest
      this.writing = { phase: 'posting' }
      show({ phase: 'writing' })
      let refusal: string | null
      let again: boolean
      try {
        refusal = await keep(words, this.saved)
        again = this.queued()
      } finally {
        this.writing = null
      }
      if (refusal === null) this.saved = words
      if (this.latest === words && refusal !== null && !again) {
        return show({ phase: 'refused', message: refusal })
      }
      if (!again && this.latest !== this.saved) return show({ phase: 'typed' })
    }
    show({ phase: 'saved' })
  }

  private queued(): boolean {
    return this.writing?.phase === 'queued'
  }
}

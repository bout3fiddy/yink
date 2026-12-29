import { assert } from '../shared/assert'

export class ListEdits {
  generation = 0
  private unsaved = 0
  private heard: (() => void) | null = null

  hear(changed: () => void): () => void {
    assert(this.heard === null, 'a list has one reader')
    this.heard = changed
    return () => {
      if (this.heard === changed) this.heard = null
    }
  }

  get settled(): boolean {
    return this.unsaved === 0
  }

  made(): void {
    this.generation += 1
    this.heard?.()
  }

  async saving(kept: Promise<unknown>): Promise<void> {
    this.unsaved += 1
    this.made()
    try {
      await kept
    } catch {
    } finally {
      this.unsaved -= 1
      assert(this.unsaved >= 0, 'a change is settled once')
      this.made()
    }
  }
}

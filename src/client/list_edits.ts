// The changes a page makes to a list it also reads. Each is shown here at once, so a list asked
// for before it is older than what is on screen. One shown before the computer has saved it is
// waited for: a list read meanwhile could show the old order again for a moment.
import { assert } from '../shared/assert'

export class ListEdits {
  // Counts the changes: what was asked under an earlier count is dropped.
  generation = 0
  private unsaved = 0
  private heard: (() => void) | null = null

  // The one reader of the list, told after each change. Returns how to stop.
  hear(changed: () => void): () => void {
    assert(this.heard === null, 'a list has one reader')
    this.heard = changed
    return () => {
      if (this.heard === changed) this.heard = null
    }
  }

  // Whether every change shown has been saved or refused.
  get settled(): boolean {
    return this.unsaved === 0
  }

  // A change the computer has confirmed.
  made(): void {
    this.generation += 1
    this.heard?.()
  }

  // A change shown ahead of the computer's answer, which `kept` gives, whatever it is.
  async saving(kept: Promise<unknown>): Promise<void> {
    this.unsaved += 1
    this.made()
    try {
      await kept
    } catch {
      // Refused or lost: whoever sent it says so, and the next list has the last word.
    } finally {
      this.unsaved -= 1
      assert(this.unsaved >= 0, 'a change is settled once')
      this.made()
    }
  }
}

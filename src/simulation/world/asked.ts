// The requests of a run that are remembered, so that they can be asked again: some of each kind
// there was, however many there were of another.

import { json_of, type Recorded } from './world'

const kept_max = 600

// One address takes requests that say several things.
function kind_of({ method, path, by, body }: Recorded): string {
  const names = method === 'GET' ? [] : Object.keys(json_of(body) ?? {}).sort()
  return `${method} ${path.replace(/\?.*/, '')} ${by.kind} ${names.join()}`
}

export class Asked {
  readonly all: Recorded[] = []
  private readonly kinds = new Map<Recorded, string>()
  private readonly counts = new Map<string, number>()

  // The oldest of the kind there is most of is forgotten.
  add(one: Recorded): void {
    if (this.all.length >= kept_max) {
      const [most, count] = [...this.counts].reduce((some, other) =>
        other[1] > some[1] ? other : some)
      const [gone] = this.all.splice(this.all.findIndex((each) =>
        this.kinds.get(each) === most), 1)
      this.kinds.delete(gone!)
      this.counts.set(most, count - 1)
    }
    const kind = kind_of(one)
    this.all.push(one)
    this.kinds.set(one, kind)
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1)
  }
}

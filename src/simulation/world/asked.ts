import { json_of, type Recorded } from './world'

const kept_max = 600

function kind_of({ method, path, by, body }: Recorded): string {
  const names = method === 'GET' ? [] : Object.keys(json_of(body) ?? {}).sort()
  return `${method} ${path.replace(/\?.*/, '')} ${by.kind} ${names.join()}`
}

export class Asked {
  readonly all: Recorded[] = []
  private readonly kinds = new Map<Recorded, string>()
  private readonly counts = new Map<string, number>()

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

// The older way to read a file a page was given: happy-dom's own reads none but its own files.

import type { Page } from './page'

const names = ['loadstart', 'load', 'error', 'abort', 'loadend', 'progress'] as const
type Heard = Partial<Record<`on${typeof names[number]}`, ((event: Event) => void) | null>>

export function reader_class(page: Page) {
  return class FileReader extends EventTarget {
    static readonly EMPTY = 0
    static readonly LOADING = 1
    static readonly DONE = 2
    readyState = 0
    result: string | ArrayBuffer | null = null
    error: unknown = null
    private reads = 0

    readAsDataURL(file: Blob): void {
      this.read(file, (bytes) => `data:${file.type || 'application/octet-stream'};base64,${
        Buffer.from(bytes).toString('base64')}`)
    }

    readAsText(file: Blob): void {
      this.read(file, (bytes) => new TextDecoder().decode(bytes))
    }

    readAsArrayBuffer(file: Blob): void {
      this.read(file, (bytes) => bytes)
    }

    abort(): void {
      if (this.readyState !== 1) return
      this.reads += 1
      this.readyState = 2
      this.tell('abort')
      this.tell('loadend')
    }

    private read(file: Blob, turn: (bytes: ArrayBuffer) => string | ArrayBuffer): void {
      if (this.readyState === 1) {
        throw new DOMException('The object is in an invalid state.', 'InvalidStateError')
      }
      const read = ++this.reads
      this.readyState = 1
      const ends = (name: 'load' | 'error', result: string | ArrayBuffer | null, error: unknown) =>
        page.enter(() => {
          if (read !== this.reads) return
          Object.assign(this, { readyState: 2, result, error })
          this.tell(name)
          this.tell('loadend')
        })
      file.arrayBuffer().then((bytes) => ends('load', turn(bytes), null),
        (error: unknown) => ends('error', null, error))
    }

    private tell(name: typeof names[number]): void {
      const event = new Event(name)
      page.guarded(() => (this as Heard)[`on${name}`]?.(event))
      this.dispatchEvent(event)
    }
  }
}

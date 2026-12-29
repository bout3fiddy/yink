import type { Page } from './page'

const watched = { subtree: true, childList: true, characterData: true, attributes: true }
const of_the_press = /^(style|data-.*)$/

const outside = ({ asked_count, opened_count, entry, files_asked, sounding, device }: Page) =>
  [asked_count, opened_count, entry.url, files_asked === null, device.clipboard,
    device.kept_count, ...Object.values(sounding)].join(' ')

export class Effects {
  private changed = false
  private readonly before: string
  private readonly focus: Element | null
  private readonly observer: MutationObserver

  constructor(private readonly page: Page, private readonly on: Element) {
    const { window } = page
    this.before = outside(page)
    this.focus = this.focused
    this.observer = new window.MutationObserver(((all: MutationRecord[]) => {
      if (this.changed || !all.some((one) => this.real(one))) return
      this.changed = true
      this.observer.disconnect()
    }) as never) as unknown as MutationObserver
    this.observer.observe(window.document.body as never, watched)
  }

  private get focused(): Element | null {
    const { activeElement, body } = this.page.window.document
    return [this.on, body].includes(activeElement as never) ? null : activeElement as never
  }

  private real({ type, target, attributeName }: MutationRecord): boolean {
    return type !== 'attributes' || !this.on.contains(target) ||
      !of_the_press.test(attributeName ?? '')
  }

  end(): boolean {
    if (!this.changed) this.changed = this.observer.takeRecords().some((one) => this.real(one))
    this.observer.disconnect()
    return this.changed || outside(this.page) !== this.before || this.focused !== this.focus
  }
}

// Playwright owns the result. This reporter identifies only the first unexpected
// outcome, without sending a title or failure text into a workflow step name.
import { writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import type { Reporter, TestCase } from '@playwright/test/reporter'

export default class Notice implements Reporter {
  private sent = false

  onTestEnd(test: TestCase) {
    const path = process.env.YINK_FIRST_FAILURE
    if (!path || this.sent || test.outcome() !== 'unexpected') return
    const name = relative(process.cwd(), test.location.file)
    const where = /^tests\/[\w./-]+\.e2e\.ts$/i.test(name)
      ? name + ':' + test.location.line : 'browser'
    writeFileSync(path, where + '\n')
    this.sent = true
  }
}

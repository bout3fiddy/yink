import { appendFileSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import type { Reporter, TestCase } from '@playwright/test/reporter'

export default class Notice implements Reporter {
  private sent = false

  onTestEnd(test: TestCase) {
    const path = process.env.YINK_FIRST_FAILURE
    if (!path) return
    const outcome = test.outcome()
    const name = relative(process.cwd(), test.location.file)
    const where = /^tests\/[\w./-]+\.e2e\.ts$/i.test(name)
      ? name + ':' + test.location.line : 'browser'
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (outcome === 'flaky' && summary) {
      appendFileSync(summary, '- Passed only on its second try: `' + where + '`\n')
    }
    if (this.sent || outcome !== 'unexpected' || test.results.length <= test.retries) return
    writeFileSync(path, where + '\n')
    this.sent = true
  }
}

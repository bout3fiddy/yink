// Playwright owns the result. This reporter identifies only the first unexpected
// outcome, without sending a title or failure text into a workflow step name.
// A failure with a try left is not one yet. A test that passes on its second try is
// listed in the job summary, so that a retry never hides it.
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

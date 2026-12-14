// Keep the boundary of the manual checks visible as new journeys arrive.
import { strict as assert } from 'node:assert'
import { readdirSync } from 'node:fs'

const here = import.meta.dir
const runner = await Bun.file(here + '/verify.sh').text()
const table = await Bun.file(here + '/COVERAGE.md').text()
const rows = table.split('\n').filter((s) => s.startsWith('| ')).slice(2)
function names(column: number) {
  const values = rows.flatMap((s) => s.split('|')[column]!.trim().split(/ +/))
  return new Set(values.filter((name) => name !== '—'))
}
function files(path: string, suffix: string) {
  return new Set(readdirSync(path).filter((s) => s.endsWith(suffix))
    .map((s) => s.slice(0, -suffix.length)))
}
const models = files(here, '.tla')
const journeys = files(here + '/../tests', '.e2e.ts')
assert.deepEqual(files(here, '.cfg'), models)
assert.deepEqual(names(2), models)
assert.deepEqual(names(3), journeys)
let properties = 0
for (const name of models) {
  assert(runner.includes('\ncheck ' + name + ' ' + name + ' pass\n'), 'missing run for ' + name)
  assert(runner.includes('\nmutate ' + name + ' '), 'missing negative check for ' + name)
  const config = await Bun.file(here + '/' + name + '.cfg').text()
  for (const line of config.split('\n')) {
    if (/^(INVARIANTS|PROPERTIES) /.test(line)) properties += line.trim().split(/ +/).length - 1
  }
}
console.log(models.size, 'models with', properties, 'properties and', journeys.size, 'journey files indexed')

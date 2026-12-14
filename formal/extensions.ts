import { strict as assert } from 'node:assert'
import { packs_now_said } from '../src/cli/packs'
import {
  feature_names, features, features_now, feature_of_command, feature_of_place, feature_of_route,
  switched_parse,
} from '../src/shared/features'
import { compare, type Machine } from './edges'

function packs(): Machine {
  let enabled = false
  let version = 0
  let given = false
  let told = new Map<string, string>()
  let note = 'none'
  return {
    read() { return { enabled, version, given, told: Number(told.get('music')?.[0] ?? 0), note } },
    actions: {
      Switch() { enabled = !enabled },
      Assign() { given = !given },
      Install() { version++ },
      Restart() { told.clear(); note = 'none' },
      Message() {
        const pack = {
          version: version + '.0.0', page: 'Lesson ' + version,
          folder: '/music', name: 'music', about: 'Music',
        }
        const on = features_now({ packs: enabled }).packs
        const update = packs_now_said(told, on && given ? [pack] : [])
        told = update.told
        const text = update.said.join('\n')
        note = text.includes(pack.page) ? 'page' : text.includes('switched off') ? 'withdraw' : 'none'
      },
    },
  }
}
await compare('Packs', packs)

// Exhaust every explicit on/off combination and every registered entry point.
// Dependencies, if added, must also be modeled here.
const combinations = 2 ** feature_names.length
for (let mask = 0; mask < combinations; mask++) {
  const values = feature_names.map((name, i) => [name, Boolean(mask & (1 << i))])
  const requested = Object.fromEntries(values)
  const now = features_now(switched_parse(JSON.stringify(requested)))
  for (const name of feature_names) {
    const flag = features[name]
    assert.equal(flag.needs, null)
    assert.equal(now[name], requested[name])
    for (const route of flag.routes) {
      assert.equal(feature_of_route(route), name)
      assert.equal(feature_of_route(route + '/child'), name)
      assert.notEqual(feature_of_route(route + '-other'), name)
    }
    for (const command of flag.commands) assert.equal(feature_of_command(command), name)
    for (const place of flag.places) assert.equal(feature_of_place(place), name)
  }
}
console.log('Feature registry matched', combinations, 'switch combinations')

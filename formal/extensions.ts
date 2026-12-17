import { strict as assert } from 'node:assert'
import {
  feature_names, features, features_now, feature_of_command, feature_of_place, feature_of_route,
  switched_parse,
} from '../src/shared/features'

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

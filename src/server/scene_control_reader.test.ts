import { expect, test } from 'bun:test'
import { native_view_controls_bytes_max } from '../shared/constants'
import { scene_controls_write } from '../shared/scene_controls'
import { native_controls_migrate } from './scene_control_reader'

test('an invisible-label board at the byte bound migrates to controls that fit', () => {
  const controls = Array.from({ length: 610 }, (_, i) => ({
    id: `f${String(i).padStart(39, '0')}`, kind: 'toggle', label: '\u200b',
  }))
  const migrated = native_controls_migrate(controls)
  expect(migrated).not.toBeNull()
  const json = JSON.stringify(scene_controls_write(migrated!))
  expect(new TextEncoder().encode(json).length).toBeLessThanOrEqual(
    native_view_controls_bytes_max,
  )
})

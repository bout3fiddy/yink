import { expect, test } from 'bun:test'
import { upnp_mapping_read } from './port_words'

test('a padded client address in a mapping answer names this computer', () => {
  const answer = (client: string, port: number) =>
    `<NewInternalClient>${client}</NewInternalClient><NewInternalPort>${port}</NewInternalPort>`
  expect(upnp_mapping_read(answer('192.168.001.020', 50_000), '192.168.1.20', 50_000)).toBe(true)
  const padded = answer('192.168.1.20', 50_000)
  expect(upnp_mapping_read(padded, '192.168.001.020', 50_000)).toBe(true)
  expect(upnp_mapping_read(answer('192.168.001.021', 50_000), '192.168.1.20', 50_000)).toBe(false)
  expect(upnp_mapping_read(answer('192.168.1.20', 50_000), '192.168.1.20', 9)).toBe(false)
  const notAddress = answer('not-an-address', 50_000)
  expect(upnp_mapping_read(notAddress, '192.168.1.20', 50_000)).toBeNull()
  expect(upnp_mapping_read(answer('1.2.3.999', 50_000), '192.168.1.20', 50_000)).toBeNull()
  const noClient = '<NewInternalPort>50000</NewInternalPort>'
  expect(upnp_mapping_read(noClient, '192.168.1.20', 50_000)).toBeNull()
})

test('a UPnP answer whose comments join into a marker is read without asserting', async () => {
  const { upnp_clean, upnp_error_code, upnp_fault } = await import('./port_words')
  const body = '<<!--x-->!--'
  expect(upnp_fault(body)).toBe(false)
  expect(upnp_clean(body)).toBe(false)
  expect(upnp_error_code(body)).toBeNull()
})

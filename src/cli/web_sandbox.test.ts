import { expect, test } from 'bun:test'
import { web_url_validate } from './web_sandbox'

test('web_url_validate refuses the Oracle Cloud instance metadata address', () => {
  expect(web_url_validate('https://example.com/').ok).toBe(true)
  expect(web_url_validate('http://192.0.0.192/opc/v1/instance/').ok).toBe(false)
  expect(web_url_validate('http://192.0.0.9/').ok).toBe(true)
  expect(web_url_validate('http://192.0.0.10/').ok).toBe(true)
})

test('web_url_validate refuses IPv6 multicast and still allows public hosts', () => {
  expect(web_url_validate('http://[ff02::1]/').ok).toBe(false)
  expect(web_url_validate('http://[ff0e::25]/').ok).toBe(false)
  expect(web_url_validate('http://[fe80::1]/').ok).toBe(false)
  expect(web_url_validate('http://[2606:4700::1]/').ok).toBe(true)
})

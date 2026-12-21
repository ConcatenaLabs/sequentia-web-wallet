import test from 'node:test'
import assert from 'node:assert/strict'
import { networkSource, requestSource } from './network-source.mjs'

test('transport peers share IPv4 /24 and IPv6 /48 budgets', () => {
  assert.equal(networkSource('192.0.2.1'), networkSource('192.0.2.254'))
  assert.notEqual(networkSource('192.0.2.1'), networkSource('192.0.3.1'))
  assert.equal(networkSource('::ffff:192.0.2.1'), networkSource('192.0.2.1'))
  assert.equal(networkSource('::ffff:c000:201'), networkSource('192.0.2.1'))
  assert.equal(networkSource('2001:db8:1::1234'), networkSource('2001:0db8:0001:abcd::1'))
  assert.notEqual(networkSource('2001:db8:1::'), networkSource('2001:db8:2::'))
  assert.equal(networkSource(), 'unknown')
})

test('only loopback sockets trust the last forwarded address', () => {
  for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1']) {
    for (const prefix of ['', '198.51.100.1, ', '2001:db8:2::1, 198.51.100.2, ']) {
      assert.equal(requestSource({ socket: { remoteAddress }, headers: { 'x-forwarded-for': prefix + ' 192.0.2.42 ' } }), '192.0.2.0/24')
    }
    assert.equal(requestSource({ socket: { remoteAddress } }), networkSource(remoteAddress))
  }
  for (const remoteAddress of ['203.0.113.42', '2001:db8:3::1']) {
    assert.equal(requestSource({ socket: { remoteAddress }, headers: { 'x-forwarded-for': '198.51.100.1, 192.0.2.42' } }), networkSource(remoteAddress))
  }
  assert.equal(requestSource({}), 'unknown')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { installClaimLogging } from './btc-ark/claim-logging.js'

test('completed receive races are quiet while unexpected claim failures remain errors', () => {
  const errors = [], debug = []
  const logger = { error: (...a) => errors.push(a), debug: (...a) => debug.push(a) }
  installClaimLogging(logger)
  logger.error('Failed to claim lightning receive for hash: no pending lightning receive found')
  logger.error('Failed to claim lightning receive for hash:', new Error('already claimed on another device'))
  logger.error('Failed to claim lightning receive for hash: connection refused')
  logger.error('another operation: no pending lightning receive found')
  assert.equal(debug.length, 2)
  assert.deepEqual(errors.map((a) => a[0]), ['Failed to claim lightning receive for hash: connection refused', 'another operation: no pending lightning receive found'])
})

test('the worker installs claim filtering before opening the wallet', async () => {
  const { readFile } = await import('node:fs/promises')
  const { default: vm } = await import('node:vm')
  const errors = [], debug = [], replies = []
  const logger = { error: (...a) => errors.push(a), debug: (...a) => debug.push(a) }
  const source = (await readFile(new URL('./btc-ark/worker.js', import.meta.url), 'utf8')).replace(/^import .*$/gm, '')
  const context = vm.createContext({ console: logger, installClaimLogging, init: async () => {}, setLogLevel: () => {},
    BtcArk: { open: async () => {
      logger.error('Failed to claim lightning receive for hash: no pending lightning receive found')
      logger.error('Failed to claim lightning receive for hash: unexpected response')
      return {}
    } }, self: { postMessage: (value) => replies.push(value) } })
  vm.runInContext(source, context)
  context.self.onmessage({ data: { id: 1, op: 'open', args: {} } })
  await vm.runInContext('chain', context)
  assert.equal(replies[0].ok, true)
  assert.equal(debug.length, 1)
  assert.equal(errors.length, 1)
  assert.match(errors[0][0], /unexpected response/)
})

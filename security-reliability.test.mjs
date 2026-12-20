import { test } from 'node:test'
import assert from 'node:assert/strict'
import { operatorInfoCache, tradeStateWord, USER_WORDS } from './user-trade.js'
import { catchUpWait, catchUpAfterSync, catchUpSyncIn, CATCH_UP_LAST_MS } from './leaves.js'

test('#852: info remains shared while pending, caches from settlement, retries rejection', async () => {
  let t = 0, calls = 0, resolve, reject
  const info = operatorInfoCache(() => { calls++; return new Promise((a, b) => { resolve = a; reject = b }) }, () => t)
  const first = info()
  await Promise.resolve()
  t = 60_000
  assert.equal(info(), first)
  assert.equal(calls, 1)
  resolve({ operator: 'one' })
  await first
  t += 4999
  assert.equal(info(), first)
  t += 2
  const second = info()
  await Promise.resolve()
  reject(new Error('offline'))
  assert.equal(await second, null)
  const retry = info()
  await Promise.resolve()
  assert.equal(calls, 3)
  resolve({ operator: 'two' })
  assert.deepEqual(await retry, { operator: 'two' })
})

test('#847: catch-up errors slow down after ten attempts and reach the wait cap', () => {
  let w = catchUpWait(null, { now: 0, mailbox: { refused: [{ leaf_id: 'c', reason: 'which this wallet never drew' }] } })
  for (let i = 1; i <= 10; i++) {
    w = catchUpAfterSync(w, { now: i * 60_000, sync: { caught_up: { error: 'offline' } } }).wait
    assert.equal(w.nulls, i)
    assert.equal(w.tries, 0)
  }
  assert.equal(catchUpSyncIn(w, { now: 600_000 }), 600_000)
  assert.equal(catchUpAfterSync(w, { now: CATCH_UP_LAST_MS, sync: { caught_up: { error: 'offline' } } }).wait, null)
})

test('#838: a late received row stays late when its round starts', () => {
  const r = { source: 'leaf-maker', state: 'sent', swapState: 'done', at: 1000, sentAt: 1000 }
  assert.equal(tradeStateWord(r, 601001), USER_WORDS.receivedSlow)
  Object.assign(r, { settleState: ['pending'], settleMin: 6, settleSince: 602000 })
  assert.equal(tradeStateWord(r, 603000), USER_WORDS.receivedSlow)
  assert.equal(tradeStateWord(r, 1000000), USER_WORDS.receivedSlow)
  r.state = 'settled'
  assert.equal(tradeStateWord(r, 1000000), 'Settled')
})

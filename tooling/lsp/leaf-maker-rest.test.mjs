// The leaf maker's resting desk: its ladder sizes, each order's whole-atom price, when an order is
// repriced, and the relay offer that lists it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { restSizes, restTerms, offPrice, restOffer, restSize, fundableRoom, staleRateAssets, notRestedWait, restOrderTiming, restUpkeep, NOT_RESTED_BASE_S, NOT_RESTED_MAX_S, REFRESH_BEFORE_EXPIRY_S } from './leaf-maker-rest.mjs'

test('a resting ladder: level k is first × growth^k atoms of what is given', () => {
  assert.deepEqual(restSizes({ ladder: { levels: 4, growth: 1.4, first: '300000' } }, null), [300000n, 420000n, 587999n, 823199n])
  assert.deepEqual(restSizes({ ladder: { levels: 3 } }, null), [], 'no first level, no ladder')
})

test("an order's price is a whole number of atoms, step_bps a level further from the rate", () => {
  const t0 = restTerms(300000n, { rate_num: '47', rate_den: '40' }, 25, 0)
  assert.equal(t0.want, 352500n); assert.equal(t0.rate_num, 352500n); assert.equal(t0.rate_den, 300000n)
  const t3 = restTerms(823199n, { rate_num: '47', rate_den: '40' }, 25, 3)
  assert.equal(t3.want, 974514n, 'ceil(823199 × 47/40 × 1.0075)')
  assert.equal((t3.amount * t3.rate_num) % t3.rate_den, 0n)
})

test('an order is repriced only past reprice_bps', () => {
  const rec = { rate_num: '352500', rate_den: '300000' }
  assert.equal(offPrice(rec, { rate_num: '47', rate_den: '40' }, 300), false)
  assert.equal(offPrice(rec, { rate_num: '50', rate_den: '40' }, 300), true)
})

test('the relay offer of a resting order: its signed amount, the coin it rests at now, a listing before its delist time', () => {
  const now = 1_800_000_000
  const rec = { offer_id: 'aa'.repeat(16), amount: '300000' }
  const served = { order: 'bb'.repeat(32), asset: 'cc'.repeat(32), coin: 'dd'.repeat(32), value: '120000', expiry: now + 30 * 86400,
    terms: { asset_b: 'ee'.repeat(32), rate_num: '352500', rate_den: '300000', min_lot: '3000', maker: 'ff'.repeat(32), expiry: now + 7 * 86400, refund_key: '11'.repeat(32) } }
  const o = restOffer(rec, served, { server: 'http://op', operator: '22'.repeat(32) }, now, 21600)
  assert.equal(o.offer_amount, '300000'); assert.equal(o.want_amount, '352500')
  assert.equal(o.resting_leaf.coin, served.coin); assert.equal(o.resting_leaf.value, '120000')
  assert.ok(Number(o.expires_at_unix) <= now + 7 * 86400 - 21600)
  assert.equal(restOffer(rec, { ...served, terms: { ...served.terms, expiry: now + 21600 + 300 } }, { server: 's', operator: 'o' }, now, 21600), null, 'too near its delist time')
})

test('an order the feed\'s mid moved through is stale, one still over it is not', async () => {
  const { throughMid } = await import('./leaf-maker-rest.mjs')
  // the feed's rate with a 100 bps spread: mid 1.0 want per give
  const now = { rate_num: '101', rate_den: '100' }
  assert.equal(throughMid({ rate_num: '1003', rate_den: '1000' }, now, 100, 10), false) // 30 bps over the mid
  assert.equal(throughMid({ rate_num: '1001', rate_den: '1000' }, now, 100, 10), true)  // within 10 bps
  assert.equal(throughMid({ rate_num: '990', rate_den: '1000' }, now, 100, 10), true)   // under the mid
})

test('a level is not rested through the book\'s best bid', async () => {
  const { crossesBook } = await import('./leaf-maker-rest.mjs')
  assert.equal(crossesBook({ rate_num: '1000', rate_den: '1000' }, 0, 10), false)      // no bid
  assert.equal(crossesBook({ rate_num: '1000', rate_den: '1000' }, 0.99, 10), false)   // over the bid by 101 bps
  assert.equal(crossesBook({ rate_num: '1000', rate_den: '1000' }, 0.9995, 10), true)  // within 10 bps
  assert.equal(crossesBook({ rate_num: '1000', rate_den: '1000' }, 1.2, 10), true)     // under the bid
})

test('a level is rested at its cancelled coin\'s value only within a thousandth of its size', () => {
  assert.equal(restSize(1_000_000n, 999_000n), 999_000n)
  assert.equal(restSize(1_000_000n, 998_999n), 1_000_000n, 'more than a thousandth short: the full size')
  assert.equal(restSize(1_000_000n, 1_000_001n), 1_000_000n, 'never more than the level')
  assert.equal(restSize(1_000_000n, ''), 1_000_000n)
  assert.equal(restSize('28625282061', String(28625282061 - 2368)), 28625282061n - 2368n)
})

test('fundableRoom bounds each asset by fundable and in-flight cap headroom', () => {
  const A = '11'.repeat(32), B = '22'.repeat(32), C = '33'.repeat(32), D = '44'.repeat(32)
  const room = fundableRoom({ server_info: { assets: [
    { asset: A, fundable: '1567887645' },
    { asset: B, fundable: '5000', in_flight_cap: '10000', in_flight: '8000' },
    { asset: C, fundable: '5000', in_flight_cap: '10000', in_flight: '12000' },
    { asset: D, in_flight_cap: '10000', in_flight: '3000' },
  ] } })
  assert.equal(room.get(A), 1567887645n)
  assert.equal(room.get(B), 2000n, 'in-flight headroom tighter than fundable')
  assert.equal(room.get(C), 0n, 'over cap clamps to zero')
  assert.equal(room.get(D), 7000n, 'cap headroom without fundable')
  assert.equal(fundableRoom({ server_info: {} }).size, 0)
})

test('staleRateAssets names only assets whose operator rate is stale', () => {
  const A = '11'.repeat(32), B = '22'.repeat(32), C = '33'.repeat(32)
  const s = staleRateAssets({ server_info: { assets: [
    { asset: A, rate: { stale: true } },
    { asset: B, rate: { stale: false } },
    { asset: C },
  ] } })
  assert.deepEqual([...s], [A])
})

test('notRestedWait backs off exponentially across consecutive not_rested endings and resets after another outcome', () => {
  const slot = 'aa:bb#0'
  const t0 = 1_800_000_000
  assert.equal(notRestedWait([], slot, t0), 0)
  const r1 = [{ slot, done: 'not_rested', done_at: t0 }]
  assert.equal(notRestedWait(r1, slot, t0 + 100), NOT_RESTED_BASE_S - 100)
  assert.equal(notRestedWait(r1, slot, t0 + NOT_RESTED_BASE_S), 0)
  const r2 = [...r1, { slot, done: 'not_rested', done_at: t0 + 400 }]
  assert.equal(notRestedWait(r2, slot, t0 + 400), NOT_RESTED_BASE_S * 2)
  const rMany = Array.from({ length: 8 }, (_, i) => ({ slot, done: 'not_rested', done_at: t0 + i * 10 }))
  assert.equal(notRestedWait(rMany, slot, t0 + 70), NOT_RESTED_MAX_S)
  // Another outcome breaks the streak
  const rReset = [...r2, { slot, done: 'repriced', done_at: t0 + 500 }]
  assert.equal(notRestedWait(rReset, slot, t0 + 501), 0)
  // A fresh not_rested after a repriced starts back at base
  const rAgain = [...rReset, { slot, done: 'not_rested', done_at: t0 + 600 }]
  assert.equal(notRestedWait(rAgain, slot, t0 + 600), NOT_RESTED_BASE_S)
})

test('restOrderTiming and restUpkeep cancel past delist time and refresh before coin expiry', () => {
  const now = 1_800_000_000
  const margin = 6 * 3600
  const fresh = { state: 'resting', hops: 0, expiry: now + 20 * 86400, terms: { expiry: now + 5 * 86400 } }
  assert.deepEqual(restOrderTiming(fresh, now, margin), { refundExpired: false, coinNearExpiry: false, coinPastExit: false })
  assert.equal(restUpkeep(fresh, { depthLimit: 5, refreshKeeps: true, nowUnix: now, marginSecs: margin }), null)

  // Past delist time (terms.expiry - margin <= now + 600): must cancel, not refresh (refresh keeps terms.expiry)
  const expired = { state: 'resting', hops: 0, expiry: now + 20 * 86400, terms: { expiry: now + margin + 500 } }
  assert.equal(restOrderTiming(expired, now, margin).refundExpired, true)
  assert.equal(restUpkeep(expired, { depthLimit: 5, refreshKeeps: true, nowUnix: now, marginSecs: margin }), 'cancel')
  assert.equal(restUpkeep({ ...expired, hops: 5 }, { depthLimit: 5, refreshKeeps: true, nowUnix: now, marginSecs: margin }), 'refresh', 'at depth limit: refresh first so it can be cancelled')

  // Coin approaching batch expiry ahead of refresh_from while landed terms remain valid
  const nearCoin = { state: 'resting', hops: 0, expiry: now + REFRESH_BEFORE_EXPIRY_S - 60, terms: { expiry: now + 15 * 86400 } }
  assert.equal(restOrderTiming(nearCoin, now, margin).coinNearExpiry, true)
  assert.equal(restUpkeep(nearCoin, { depthLimit: 5, refreshKeeps: true, nowUnix: now, marginSecs: margin }), 'refresh')
  assert.equal(restUpkeep(nearCoin, { depthLimit: 5, refreshKeeps: false, nowUnix: now, marginSecs: margin }), 'cancel')

  // Explicit zero margin is preserved (not coerced to 6 hours) in both restOrderTiming and restOffer
  const twoHoursLeft = { state: 'resting', hops: 0, order: 'bb'.repeat(32), asset: 'cc'.repeat(32), coin: 'dd'.repeat(32), value: '1000',
    expiry: now + 20 * 86400, terms: { asset_b: 'ee'.repeat(32), rate_num: '1', rate_den: '1', min_lot: '10', maker: 'ff'.repeat(32), refund_key: '11'.repeat(32), expiry: now + 2 * 3600 } }
  assert.equal(restOrderTiming(twoHoursLeft, now, 0).refundExpired, false, 'zero margin keeps 2h-left order active')
  assert.equal(restOrderTiming(twoHoursLeft, now, null).refundExpired, true, 'absent margin defaults to 6h')
  assert.ok(restOffer({ offer_id: 'aa'.repeat(16), amount: '1000' }, twoHoursLeft, { server: 'http://op', operator: '22'.repeat(32) }, now, 0), 'zero margin allows listing 2h before expiry')
  assert.equal(restOffer({ offer_id: 'aa'.repeat(16), amount: '1000' }, twoHoursLeft, { server: 'http://op', operator: '22'.repeat(32) }, now, null), null, 'absent margin delists 2h before expiry')
})

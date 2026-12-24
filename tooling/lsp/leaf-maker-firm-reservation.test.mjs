// Firm-offer coin reservations, upkeep exclusion, and fast terminal refusal on spent / unheld
// coins (web wallet #685).
//
//   node --test tooling/lsp/leaf-maker-firm-reservation.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createFirmCoinReservations,
  participateUnreserved,
  createPerSwapQueue,
  leavesOf,
  knownCoins,
  receivedDue,
  deepDue,
  ownToRefresh,
  coinsToMerge,
  shapeFor,
  completionRefused,
  goneAnswer,
  roomNow,
  budgetedSpendable,
} from './leaf-maker.mjs'
import { spendableFrom } from '../../user-trade.js'

const G = 'aa'.repeat(32), U = 'bb'.repeat(32)
const coin = (id, asset, value, kind = 'batch', state = 'live') => ({ leaf_id: id, asset, value: String(value), kind, state })

test('firm-offer coin reservations block concurrent quotes/offers until release or TTL expiry', () => {
  let now = 1_000_000
  const res = createFirmCoinReservations(() => now)
  const coins = [coin('c1', G, 1000), coin('c2', G, 800)]
  const rates = new Map([[G, 100_000_000n]])

  res.reserve('swap-1', ['c1'], now + 300_000)
  assert.equal(res.isReserved('c1'), true)
  assert.equal(res.isReserved('c2'), false)
  assert.equal(res.size(), 1)

  // Even when holdings.coins was read before swap_offer (or changes was pruned), reserved coins
  // appear as offered so concurrent quotes and firm offers cannot double-allocate c1.
  const view = res.applyToCoins(coins)
  assert.equal(view.find((c) => c.leaf_id === 'c1').state, 'offered')
  assert.equal(view.find((c) => c.leaf_id === 'c2').state, 'live')
  assert.equal(spendableFrom(view, { plans: [] }).get(G), 800n)
  assert.equal(roomNow(10_000n, view, rates), 9000n)
  assert.equal(budgetedSpendable(spendableFrom(view, { plans: [] }), view, 9000n, rates).get(G), 800n)

  // Before TTL expiry, c1 stays reserved; at TTL expiry, it releases automatically.
  now += 299_999
  assert.equal(res.isReserved('c1'), true)
  now += 1
  assert.equal(res.isReserved('c1'), false)
  assert.equal(res.size(), 0)
  assert.equal(res.applyToCoins(coins).find((c) => c.leaf_id === 'c1').state, 'live')
})

test('releasing an older swap never clobbers a newer reservation on the same leaf', () => {
  let now = 1_000_000
  const res = createFirmCoinReservations(() => now)
  res.reserve('swap-1', ['c1'], now + 60_000)
  res.reserve('swap-2', ['c1'], now + 120_000)
  res.release('swap-1')
  assert.equal(res.isReserved('c1'), true, 'swap-2 still holds c1')
  res.release('swap-2')
  assert.equal(res.isReserved('c1'), false)
})

test('leavesOf falls back to decoding offer inputs when details.inputs is absent', () => {
  const payload = Buffer.from(JSON.stringify({ inputs: [{ leaf_id: 'f1' }, { leaf_id: 'f2' }, { leaf_id: 'f1' }] })).toString('hex')
  assert.deepEqual(leavesOf({ swap: 's1', offer: 'arca-offer:' + payload }), ['f1', 'f2'])
  assert.deepEqual(leavesOf({ swap: 's1', details: { inputs: [{ leaf_id: 'd1' }] }, offer: 'arca-offer:' + payload }), ['d1'])
})

test('upkeep planners (settle, deepDue, ownToRefresh, merge, cut) never pick a coin reserved by a firm offer', () => {
  let now = 2_000_000
  const res = createFirmCoinReservations(() => now)
  const rcv1 = coin('rcv1', U, 50_000, 'transfer')
  const rcv2 = coin('rcv2', U, 40_000, 'transfer')
  const ownDeep = coin('own1', U, 20_000, 'transfer')
  const cutRes = coin('res1', G, 1_000_000, 'batch')
  const cutRes2 = coin('res2', G, 2_000_000, 'batch')
  const crumbs = Array.from({ length: 10 }, (_, i) => coin('m' + i, G, 100, 'board'))

  res.reserve('s-rcv', ['rcv1', 'own1'], now + 300_000)
  res.reserve('s-cut', ['res1'], now + 300_000)
  res.reserve('s-mrg', ['m0', 'm1'], now + 300_000)

  const raw = [rcv1, rcv2, ownDeep, cutRes, cutRes2, ...crumbs]
  const view = res.applyToCoins(knownCoins(raw, [], 0))
  const seen = new Map([['rcv1', 0], ['rcv2', 0]])
  const hops = new Map([['rcv1', 4], ['rcv2', 4], ['own1', 4]])
  const lineage = new Map([['rcv1', 'received'], ['rcv2', 'received'], ['own1', 'own']])

  assert.deepEqual(receivedDue(view, seen, now, 600_000, { all: true }), ['rcv2'])
  assert.deepEqual(deepDue(view, hops, 5), ['rcv2'])
  assert.deepEqual(ownToRefresh(view, { lineageOf: lineage, hopsOf: hops, depthLimit: 5, now }), [])
  const merged = coinsToMerge(view, G, 4, [], null, null, 100_000n)
  assert.ok(!merged.includes('m0') && !merged.includes('m1'), 'reserved crumbs are excluded from merge: ' + JSON.stringify(merged))
  assert.equal(shapeFor(view, G, 100_000n).leaf, 'res2', 'cut skips reserved reserve coin res1 and picks res2')

  // After release, the coins become eligible again.
  res.release('s-rcv')
  res.release('s-cut')
  const after = res.applyToCoins(raw)
  assert.deepEqual(receivedDue(after, seen, now, 600_000, { all: true }), ['rcv1', 'rcv2', 'own1'])
  assert.deepEqual(ownToRefresh(after, { lineageOf: lineage, hopsOf: hops, depthLimit: 5, now }), ['own1'])
  assert.equal(shapeFor(after, G, 100_000n).leaf, 'res1')
})

test('concurrent firm offer reserving a coin while upkeep quote is in flight aborts upkeep participate', async () => {
  let now = 3_000_000
  const res = createFirmCoinReservations(() => now)
  const calls = []
  const cmd = async (name, args) => {
    calls.push([name, args])
    if (name === 'quote') {
      // Simulate a concurrent /v1/firm overtaking upkeep between quote and participate.
      res.reserve('concurrent-firm', ['c1'], now + 300_000)
      return { coins: ['c1'], pieces: 4 }
    }
    return { participations: [{ state: 'pending' }] }
  }
  const atomic = async (fn) => fn(cmd)

  const outcome = await participateUnreserved({
    cmd,
    atomic,
    reservations: res,
    leaves: ['c1'],
    extraArgs: { piece: '1000', pieces: 4 },
    minLeaves: 1,
  })
  assert.equal(outcome.skipped, true)
  assert.equal(outcome.reason, 'reserved')
  assert.deepEqual(calls.map((c) => c[0]), ['quote'], 'participate is never called once c1 is reserved')

  // When a subset of settle leaves is reserved before quote, only unreserved leaves are quoted and participated.
  calls.length = 0
  const cmd2 = async (name, args) => {
    calls.push([name, args])
    if (name === 'quote') return { coins: args.leaves }
    return { participations: [{ state: 'pending' }] }
  }
  const out2 = await participateUnreserved({
    cmd: cmd2,
    atomic: async (fn) => fn(cmd2),
    reservations: res,
    leaves: ['c1', 'c2'],
    minLeaves: 1,
  })
  assert.equal(out2.skipped, false)
  assert.deepEqual(out2.leaves, ['c2'])
  assert.deepEqual(calls, [
    ['quote', { leaves: ['c2'] }],
    ['participate', { leaves: ['c2'], shown: ['c2'] }],
  ])

  // Merge requiring >= 2 leaves skips immediately if filtering leaves fewer than 2.
  calls.length = 0
  const out3 = await participateUnreserved({
    cmd: cmd2,
    atomic: async (fn) => fn(cmd2),
    reservations: res,
    leaves: ['c1', 'c2'],
    minLeaves: 2,
  })
  assert.equal(out3.skipped, true)
  assert.equal(calls.length, 0)
})

test('completionRefused recognizes non-sending "not held for the swap" and double_spend refusals, never sending', () => {
  for (const state of ['live', 'spent', 'given', 'forfeited', 'offered', 'exited', 'lost']) {
    assert.equal(
      completionRefused({ kind: 'refused', message: `refused: coin b4b758ea1234 is ${state} now, not held for the swap` }),
      true,
      `state ${state} must be treated as a terminal completion refusal`,
    )
  }
  assert.equal(
    completionRefused({ kind: 'refused', message: 'the server refused cosign_transfer (409 double_spend): leaf c00d5a07 is already spent' }),
    true,
  )
  // Critical safety invariant: a coin that is `sending` may have been co-signed!
  assert.equal(
    completionRefused({ kind: 'refused', message: 'refused: coin b4b758ea1234 is sending now, not held for the swap' }),
    false,
  )
  assert.equal(
    completionRefused({ kind: 'unreachable', message: 'cannot reach the server: leaf c00d5a07 is already spent' }),
    false,
  )
  // Unknown non-refusal error kinds (e.g. internal/timeout) must not match regex fallbacks.
  assert.equal(
    completionRefused({ kind: 'internal', message: 'internal error: leaf c00d5a07 is already spent' }),
    false,
  )
  assert.equal(
    completionRefused({ kind: 'timeout', message: 'timeout: coin b4b758ea1234 is live now, not held for the swap' }),
    false,
  )
})

test('goneAnswer fills structured code and coin for not-held and double_spend refusals without breaking explicit fields', () => {
  const notHeld = goneAnswer('aa'.repeat(32), { kind: 'refused', message: 'refused: coin b4b758ea1234 is live now, not held for the swap' }, null)
  assert.equal(notHeld.gone, true)
  assert.equal(notHeld.code, 'not_held')
  assert.equal(notHeld.coin, 'b4b758ea1234')
  assert.equal(notHeld.whose, null)

  const spent = goneAnswer('bb'.repeat(32), { kind: 'refused', message: 'the server refused cosign_transfer (409 double_spend): leaf c00d5a07abcd is already spent' }, null)
  assert.equal(spent.gone, true)
  assert.equal(spent.code, 'coin_spent')
  assert.equal(spent.coin, 'c00d5a07abcd')
})

test('per-swap accept queue serializes concurrent accepts for the same swap and allows different swaps in parallel', async () => {
  const q = createPerSwapQueue()
  const order = []
  let releaseFirst
  const firstGate = new Promise((ok) => { releaseFirst = ok })

  const p1 = q.run('s1', async () => {
    order.push('s1-start-1')
    await firstGate
    order.push('s1-end-1')
    return 'r1'
  })
  const p2 = q.run('s1', async () => {
    order.push('s1-start-2')
    return 'r2'
  })
  const p3 = q.run('s2', async () => {
    order.push('s2-run')
    return 'r3'
  })

  assert.equal(await p3, 'r3')
  assert.deepEqual(order, ['s1-start-1', 's2-run'], 's2 runs in parallel while s1-2 waits behind s1-1')
  releaseFirst()
  assert.deepEqual(await Promise.all([p1, p2]), ['r1', 'r2'])
  assert.deepEqual(order, ['s1-start-1', 's2-run', 's1-end-1', 's1-start-2'])
  assert.equal(q.size(), 0, 'queue cleans up settled swaps')

  // Failure in first request still allows subsequent request and cleans up.
  await assert.rejects(() => q.run('s3', async () => { throw new Error('boom') }), /boom/)
  assert.equal(await q.run('s3', async () => 'ok'), 'ok')
  assert.equal(q.size(), 0)
})

test('leaf-maker.mjs wires firm coin reservations into upkeep and BTC desk held amounts into quotes', () => {
  const src = readFileSync(new URL('./leaf-maker.mjs', import.meta.url), 'utf8')
  assert.match(src, /createFirmCoinReservations\(/, 'maker instantiates firm coin reservation tracker')
  assert.match(src, /firmCoins\.reserve\(/, 'maker reserves coins on firm offer')
  assert.match(src, /firmCoins\.release\(/, 'maker releases coins on completion/refusal/release/expiry')
  assert.match(src, /participateUnreserved\(/, 'upkeep guards settle/merge/cut participations against firm reservations')
  assert.match(src, /desk \? desk\.reserved\(\) : new Map\(\)/, 'in-tree quotes and firm offers subtract BTC desk reserved amounts')
})

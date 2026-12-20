// The maker's book is kept while it reads its coins again or reshapes them (web #659): between two
// readings it offers from what it knows it holds (knownCoins), less what its trades took and what it
// gave to a round; and a desk never deadlocks on an asset the operator caps (withinHeadroom,
// intakeStopped).
//
//   node --test tooling/lsp/leaf-maker-book-kept.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { knownCoins, madeBy, leavesOf, budgetHeld, roomNow, budgetedSpendable, headroomOf, intakeStopped, withinHeadroom, lineageSummary, receivedOnly, heldOut, ownToRefresh, UNREAD } from './leaf-maker.mjs'
import { spendableFrom } from '../../user-trade.js'

const G = 'aa'.repeat(32), U = 'bb'.repeat(32), S = 'cc'.repeat(32)
const rates = new Map([[G, 100_000_000n], [U, 100_000_000n], [S, 100_000_000n]])
const coin = (id, asset, value, kind = 'batch', state = 'live') => ({ leaf_id: id, asset, value: String(value), kind, state })

test('a firm offer holds its coins in the book until the next reading, and the rest stays offered', () => {
  const coins = [coin('g1', G, 1000), coin('g2', G, 800), coin('u1', U, 5000)]
  const changes = [{ at: 20, kind: 'offered', leaves: ['g1'], id: 's1' }]
  const v = knownCoins(coins, changes, 10)
  assert.equal(v.find((c) => c.leaf_id === 'g1').state, 'offered')
  const sp = spendableFrom(v, { plans: [] })
  assert.equal(sp.get(G), 800n, 'g2 still offered')
  // The room counts the offered round coin; the other still fits.
  const room = roomNow(10_000n, v, rates)
  assert.equal(room, 9000n)
  assert.equal(budgetedSpendable(sp, v, room, rates).get(G), 800n)
})

test('a completed trade leaves its coins out and counts its change and what it was paid, until read', () => {
  const coins = [coin('g1', G, 1000, 'batch', 'offered'), coin('g2', G, 800)]
  const changes = [{ at: 20, kind: 'done', leaves: ['g1'], id: 's1', made: [{ asset: U, value: '900' }, { asset: G, value: '100' }] }]
  const v = knownCoins(coins, changes, 10)
  assert.ok(!v.some((c) => c.leaf_id === 'g1'))
  const unread = v.filter((c) => c.state === UNREAD)
  assert.equal(unread.length, 2)
  assert.equal(spendableFrom(v, { plans: [] }).get(G), 800n, 'the change is not quoted before it is read')
  assert.equal(roomNow(10_000n, v, rates), 9000n, 'what the trade made counts against the room (900 + 100)')
  // A reading made after the trade already has it: nothing counted twice.
  const after = [coin('g2', G, 800), coin('c1', G, 100, 'transfer'), coin('r1', U, 900, 'transfer')]
  assert.deepEqual(knownCoins(after, changes, 10), after)
  // A change older than the reading is in it.
  assert.deepEqual(knownCoins(coins, changes, 30), coins)
})

test('coins given to a round leave the book at once', () => {
  const coins = [coin('g1', G, 1000), coin('g2', G, 800, 'transfer')]
  const v = knownCoins(coins, [{ at: 20, kind: 'given', leaves: ['g1', 'g2'] }], 10)
  assert.deepEqual(v.map((c) => c.state), ['given', 'given'])
  assert.equal(spendableFrom(v, { plans: [] }).get(G), undefined)
})

test('the library\'s answers name the coins and what a trade makes', () => {
  const o = { swap: 's', details: { inputs: [{ leaf_id: 'g1' }, { leaf_id: 'g2' }], outputs: [{ asset: U, value: '900' }, { asset: G, value: '50' }] } }
  assert.deepEqual(leavesOf(o), ['g1', 'g2'])
  assert.deepEqual(madeBy(o, U, 900n), [{ asset: U, value: '900' }, { asset: G, value: '50' }])
  assert.deepEqual(madeBy({ swap: 's' }, U, 900n), [{ asset: U, value: '900' }], 'an older library: what the offer asked')
  assert.deepEqual(leavesOf({ inputs: ['x'] }), ['x'], 'lightning_pay names its inputs')
  assert.deepEqual(leavesOf(null), [])
})

test('what fills the budget is summed by asset, kind and state', () => {
  const coins = [coin('r1', S, 5000, 'transfer'), coin('r2', S, 3000, 'transfer', 'given'), coin('b1', G, 700), coin('o1', G, 400, 'batch', 'offered')]
  const h = budgetHeld(coins, rates, (a) => (a === S ? 'SEQ' : 'GOLD'))
  assert.deepEqual(h.map((e) => [e.asset, e.kind, e.state, e.n, e.atoms]), [['SEQ', 'transfer', 'live', 1, '5000'], ['SEQ', 'transfer', 'given', 1, '3000'], ['GOLD', 'batch', 'offered', 1, '400']])
  const l = lineageSummary({ coins: [{ lineage: 'received', asset: S, kind: 'transfer', state: 'live', value: '5', hops: 2 }, { lineage: 'received', asset: S, kind: 'transfer', state: 'live', value: '7', hops: 4 }, { lineage: 'own', asset: S, kind: 'batch', state: 'spent', value: '9' }] })
  assert.deepEqual(l, [{ lineage: 'received', asset: S, kind: 'transfer', state: 'live', n: 2, atoms: '12', hops_most: 4 }])
})

// The box at 04:13Z on 2026-11-13: the operator's SEQ in flight 4.147e15 of a cap of 4.396e15, and the
// BTC desk holding 5.33e14 atoms of SEQ out of round.
const INFO = { assets: [{ asset: S, in_flight: '4146809801173023', in_flight_cap: '4395572007484306' }, { asset: G }] }

test('received coins of a capped asset settle in parts the operator can take on, the smallest first', () => {
  const room = headroomOf(INFO)
  assert.equal(room.get(S), 248762206311283n)
  assert.ok(!room.has(G))
  const coins = [coin('a', S, 200_000_000_000_000, 'transfer'), coin('b', S, 150_000_000_000_000, 'transfer'), coin('c', S, 183_445_400_305_576, 'transfer'), coin('g', G, 5, 'transfer')]
  const r = withinHeadroom([{ asset: S, leaves: ['a', 'b', 'c'], piece: null }, { asset: G, leaves: ['g'], piece: null }], coins, room)
  // 0.9 of the headroom is 223,885,985,680,154: the smallest, b, fits; b + c does not.
  assert.deepEqual(r.groups, [{ asset: S, leaves: ['b'], piece: null }, { asset: G, leaves: ['g'], piece: null }])
  assert.deepEqual(r.waiting, [{ asset: S, leaves: ['c', 'a'] }])
  // All of them at once (as before) is more than the operator takes on: it is held back and withdrawn.
  assert.ok(200_000_000_000_000n + 150_000_000_000_000n + 183_445_400_305_576n > room.get(S))
})

test('the maker takes in no more of an asset than the operator can take on of what it holds already', () => {
  assert.deepEqual([...intakeStopped(INFO, [{ asset: S, value: '533445400305576' }])], [S])
  assert.deepEqual([...intakeStopped(INFO, [{ asset: S, value: '1000' }])], [], 'a little held: it still takes SEQ in')
  assert.deepEqual([...intakeStopped({ assets: [{ asset: S, in_flight: '10', in_flight_cap: '10' }] }, [])], [S], 'a full cap, as before')
  assert.deepEqual([...intakeStopped(INFO, null)], [])
})

test('only coins of received lineage are settled: a coin the maker made itself is never given to a refresh for its kind', () => {
  // The BTC desk at 03:56Z: its own payment's change (own lineage, kind transfer, 5.33M tSEQ) went
  // to a refresh with what takers paid it; given, a library counts it at risk whole.
  const lineage = new Map([['change', 'own'], ['paid', 'received'], ['swapped', 'trade']])
  assert.deepEqual(receivedOnly(['change', 'paid', 'swapped', 'unknown'], lineage), ['paid', 'unknown'])
  assert.deepEqual(receivedOnly(['x'], new Map([['x', null]])), ['x'], 'a library that names no lineage: settled as before')
})

test('a live coin of its own lineage counts nothing against the room, as the library counts it (web #778)', () => {
  const rates = new Map([['M', 100_000_000n]])
  const coins = [
    { leaf_id: 'own', asset: 'M', value: '869520', kind: 'transfer', state: 'live' },
    { leaf_id: 'rcv', asset: 'M', value: '30000', kind: 'transfer', state: 'live' },
    { leaf_id: 'trd', asset: 'M', value: '5000', kind: 'transfer', state: 'live' },
    { leaf_id: 'gvn', asset: 'M', value: '7000', kind: 'transfer', state: 'given' },
  ]
  const lineageOf = new Map([['own', 'own'], ['rcv', 'received'], ['trd', 'trade'], ['gvn', 'own']])
  // Without lineage (an older library), every one counts, as before.
  assert.equal(roomNow(1_000_000n, coins, rates), 88_480n)
  // With it: the received coin, and the one given to a round whatever its lineage (the library
  // counts a coin given to a participation at its whole value).
  assert.equal(roomNow(1_000_000n, coins, rates, lineageOf), 963_000n)
  assert.equal(heldOut(coins[0], lineageOf), false)
  assert.equal(heldOut(coins[0], new Map([['own', null]])), true, 'a coin the library names no lineage for counts')
  assert.deepEqual(budgetHeld(coins, rates, (a) => a, lineageOf).map((e) => [e.state, e.n, e.atoms]), [['live', 1, '30000'], ['given', 1, '7000']])
})

test('a received coin larger than the headroom goes alone when nothing smaller fits; never waits for good (web #778)', () => {
  const coins = [{ leaf_id: 'big', asset: 'M', value: '120000' }, { leaf_id: 'own', asset: 'M', value: '150000' }]
  const room = new Map([['M', 100_000n]])
  const g = [{ asset: 'M', leaves: ['big'], piece: null }]
  assert.deepEqual(withinHeadroom(g, coins, room).groups, [], 'without `alone`, as before: it waits')
  assert.deepEqual(withinHeadroom(g, coins, room, new Set(['big'])).groups, [{ asset: 'M', leaves: ['big'], piece: null }])
  assert.deepEqual(withinHeadroom([{ asset: 'M', leaves: ['own'], piece: null }], coins, room, new Set(['big'])).groups, [], 'only a coin named in `alone`')
})

test('its own coins too deep to keep are refreshed, each only when the operator can take it whole; never one for its size (web #778, arca #911)', () => {
  const coins = [
    { leaf_id: 'large', asset: 'M', value: '848792', kind: 'transfer', state: 'live' },
    { leaf_id: 'small', asset: 'M', value: '20000', kind: 'transfer', state: 'live' },
    { leaf_id: 'deep', asset: 'M', value: '20000', kind: 'transfer', state: 'live' },
    { leaf_id: 'deepLarge', asset: 'M', value: '848792', kind: 'transfer', state: 'live' },
    { leaf_id: 'rcv', asset: 'M', value: '900000', kind: 'transfer', state: 'live' },
    { leaf_id: 'batch', asset: 'M', value: '900000', kind: 'batch', state: 'live' },
  ]
  const lineageOf = new Map([['large', 'own'], ['small', 'own'], ['deep', 'trade'], ['deepLarge', 'own'], ['rcv', 'received'], ['batch', 'own']])
  const hopsOf = new Map([['large', 1], ['small', 2], ['deep', 3], ['deepLarge', 4], ['rcv', 4]])
  const o = { lineageOf, hopsOf, depthLimit: 5, now: 1_000_000 }
  // The large coin of its own one reassignment deep is left alone: the library spends it only when
  // no smaller coin pays, and its refresh would make the operator front it whole.
  assert.deepEqual(ownToRefresh(coins, o), ['deep', 'deepLarge'])
  assert.deepEqual(ownToRefresh(coins, { ...o, sizes: new Map([['M', 62500n]]) }), ['deep', 'deepLarge'], 'a working coin\'s size changes nothing')
  assert.deepEqual(ownToRefresh(coins, { ...o, headroom: new Map([['M', 200_000n]]) }), ['deep'], 'a deep coin the headroom cannot take whole waits')
  assert.deepEqual(ownToRefresh(coins, { ...o, gaveUp: new Map([['deep', 999_000]]) }), ['deepLarge'], 'not one given up within ten minutes')
  assert.deepEqual(ownToRefresh(coins, { ...o, depthLimit: null }), [], 'an operator that publishes no limit: none')
})

test('the library\'s own at_risk mark is read when it names one; the mirror only when it does not (arca #893)', async () => {
  const { learnPlaces, placesStale } = await import('./leaf-maker.mjs')
  const own = { leaf_id: 'own', asset: 'M', value: '870000', kind: 'transfer', state: 'given' }
  const rcv = { leaf_id: 'rcv', asset: 'M', value: '30000', kind: 'transfer', state: 'live' }
  // An older library (f8e98e1b): no mark. The mirror, #889's defect included: its own coin given to
  // a round counts whole.
  const old = new Map()
  learnPlaces({ coins: [{ leaf_id: 'own', lineage: 'own', state: 'given', hops: 1 }, { leaf_id: 'rcv', lineage: 'received', state: 'live', hops: 0 }] }, old, new Map(), [own, rcv])
  assert.equal(old.marked, undefined)
  assert.equal(heldOut(own, old), true)
  assert.equal(heldOut({ ...own, state: 'live' }, old), false)
  assert.equal(heldOut(rcv, old), true)
  assert.equal(placesStale([own, rcv], old), false, 'an older library is read once a coin, for its lineage')
  // A library that names the mark: what it says, whatever the mirror would.
  const now = new Map()
  learnPlaces({ coins: [{ leaf_id: 'own', lineage: 'own', state: 'given', at_risk: false }, { leaf_id: 'rcv', lineage: 'received', state: 'live', at_risk: true }] }, now, new Map(), [own, rcv])
  assert.equal(now.marked, true)
  assert.equal(heldOut(own, now), false, 'its own coin given to a round counts nothing (arca #889 fixed)')
  assert.equal(heldOut(rcv, now), true)
  const odd = new Map()
  learnPlaces({ coins: [{ leaf_id: 'rcv', lineage: 'received', state: 'live', at_risk: false }] }, odd, new Map(), [rcv])
  assert.equal(heldOut(rcv, odd), false, 'the mark decides, not the mirror')
  // A coin whose state moved since it was marked: the mirror of that library's rule decides, and
  // the places are read again.
  const sent = { ...own, state: 'offered' }
  assert.equal(placesStale([sent], now), true)
  assert.equal(heldOut(sent, now), true, 'offered to a swap: counts whole, as that library counts it')
  assert.equal(heldOut({ ...own, leaf_id: 'new', state: 'given' }, new Map([...now].concat([['new', 'own']])) ), true, 'a map without the mark falls back to the older rule')
  // A mark the library could not read (null, at_risk_error): the mirror, and no read again until
  // the coin's state moves.
  const unread = new Map()
  learnPlaces({ coins: [{ leaf_id: 'own', lineage: 'own', state: 'given', at_risk: null }], at_risk_error: 'record not read' }, unread, new Map(), [own])
  assert.equal(heldOut(own, unread), false, 'its own coin given, by the rule of a library that names the mark')
  assert.equal(placesStale([own], unread), false)
  // A library without coin_places at all: every coin counts as received, read once.
  const none = new Map()
  learnPlaces(null, none, new Map(), [rcv])
  assert.equal(heldOut(rcv, none), true)
  assert.equal(placesStale([rcv], none), false)
  // What /v1/explain counts: which coins the mark decided and which the mirror.
  const { heldOutDecided } = await import('./leaf-maker.mjs')
  assert.deepEqual(heldOutDecided([own, rcv], now), { by_mark: 2, by_mirror: 0 })
  assert.deepEqual(heldOutDecided([own, rcv, sent], now), { by_mark: 2, by_mirror: 1 })
  assert.deepEqual(heldOutDecided([own, rcv], old), { by_mark: 0, by_mirror: 2 })
})

test('what it takes in of a capped asset is judged from its coins now, not from last minute\'s reading (web #778, case c)', async () => {
  const { intakeLeft, lowerRoom, capQuotes } = await import('./leaf-maker.mjs')
  // The operator caps M at 1,000,000 with 900,000 in flight: a headroom of 100,000, of which the
  // maker counts on 90,000. It holds 60,000 of M received out of round (two sales of 30,000).
  const info = { assets: [{ asset: 'M', in_flight: '900000', in_flight_cap: '1000000' }, { asset: 'X' }] }
  const coins = [{ leaf_id: 'a', asset: 'M', value: '30000', kind: 'transfer', state: 'live' },
    { leaf_id: 'b', asset: 'M', value: '30000', kind: 'transfer', state: 'unread' },
    { leaf_id: 'own', asset: 'M', value: '500000', kind: 'transfer', state: 'live' }]
  const lineageOf = new Map([['a', 'received'], ['own', 'own']])
  const left = intakeLeft(coins, info, lineageOf)
  assert.equal(left.get('M'), 30_000n, 'the share of the headroom less what it holds, its own change not counted')
  assert.equal(left.has('X'), false, 'an uncapped asset is not bounded here')
  // A third sale of 30,000 fits; a fourth does not: the quote is cut to what is left.
  const q = { give_asset: 'X', want_asset: 'M', rate_num: '1', rate_den: '1', min_give: '10000', max_give: '206333' }
  const room = lowerRoom(new Map([['M', 400_000n], ['X', 400_000n]]), left)
  assert.equal(capQuotes([q], room).quotes[0].max_give, '30000')
  const full = intakeLeft([...coins, { leaf_id: 'c', asset: 'M', value: '30000', kind: 'transfer', state: 'unread' }], info, lineageOf)
  assert.equal(full.get('M'), 0n)
  assert.deepEqual(capQuotes([q], lowerRoom(null, full)).later, [{ give_asset: 'X', want_asset: 'M' }], 'past it, the pair is named for after the next round')
  assert.equal(intakeLeft(coins, null).size, 0, 'no bound without the operator\'s info')
})

test('a coin at the operator\'s depth limit quotes nothing, is not kept to keep its asset offered, and settles at once (web #778, case d)', async () => {
  const { payableView, deepDue, depthLimitOf, keepFree, whyUnoffered, budgetedSpendable } = await import('./leaf-maker.mjs')
  assert.equal(depthLimitOf({ depth_limit: 5 }), 5)
  assert.equal(depthLimitOf({ server_info: { depth_limit: 5 } }), 5)
  assert.equal(depthLimitOf(null), null)
  const coins = [
    { leaf_id: 'deep', asset: 'M', value: '257860', kind: 'transfer', state: 'live' },
    { leaf_id: 'near', asset: 'M', value: '40000', kind: 'transfer', state: 'live' },
    { leaf_id: 'fresh', asset: 'M', value: '30000', kind: 'transfer', state: 'live' },
  ]
  const hopsOf = new Map([['deep', 5], ['near', 3], ['fresh', 1]])
  const view = payableView(coins, hopsOf, 5)
  assert.deepEqual(view.map((c) => c.state), ['at_depth_limit', 'live', 'live'])
  // What a quote gives: the largest coin that pays, not the one at the limit.
  const rates = new Map([['M', 100_000_000n]])
  assert.equal(budgetedSpendable(new Map([['M', 327_860n]]), view, 10n ** 9n, rates).get('M'), 40_000n)
  // Every coin that would pay at the limit: the asset is not offered, and the log says why.
  const alone = payableView([coins[0]], hopsOf, 5)
  assert.match(whyUnoffered(alone, 'M', 10n ** 9n, rates), /depth limit/)
  assert.equal(budgetedSpendable(new Map([['M', 257_860n]]), alone, 10n ** 9n, rates).get('M'), 0n)
  // Due now: the coins within two reassignments of the limit, whatever their rest.
  assert.deepEqual(deepDue(coins, hopsOf, 5), ['deep', 'near'])
  assert.deepEqual(deepDue(coins, hopsOf, null), [])
  // keepFree does not keep the coin at the limit to keep the asset offered: it cannot pay.
  const plan = keepFree(payableView([coins[0]], hopsOf, 5), ['deep'], { roomValue: 10n ** 9n, rates, sizes: new Map([['M', 312_500n]]) })
  assert.deepEqual(plan.give, ['deep'])
  assert.deepEqual(plan.keep, [])
  // Without the operator's limit or the hops, nothing changes.
  assert.equal(payableView(coins, hopsOf, null), coins)
})

test('#653/#659: consecutive offers and acceptance update quotes before any coin reread', async () => {
  const { quotesFrom } = await import('./leaf-maker.mjs')
  const coins = [coin('g1', G, 1000), coin('g2', G, 800), coin('g3', G, 600)]
  const pairs = [{ give: G, want: U, rate_num: '1', rate_den: '1', min_give: '1' }]
  const changes = []
  const quote = () => {
    const view = knownCoins(coins, changes, 10)
    const room = roomNow(2000n, view, rates)
    return quotesFrom(pairs, budgetedSpendable(spendableFrom(view, { plans: [] }), view, room, rates), new Map(), 0)
  }
  assert.equal(quote()[0].max_give, '1000')
  changes.push({ at: 20, kind: 'offered', leaves: ['g1'], id: 's1' })
  assert.equal(quote()[0].max_give, '800', 'the next firm can still use g2 during the priority reread')
  changes.push({ at: 21, kind: 'offered', leaves: ['g2'], id: 's2' })
  assert.deepEqual(quote(), [], 'two open offers reserve their full worth')
  changes.push({ at: 22, kind: 'done', leaves: ['g1'], id: 's1', made: [{ asset: U, value: '900' }, { asset: G, value: '100' }] })
  assert.deepEqual(quote(), [], 'acceptance does not restore spent room before the next pass')
  const view = knownCoins(coins, changes, 10)
  assert.equal(roomNow(2000n, view, rates), 200n)
  assert.equal(coins[0].state, 'live', 'the periodic reading has not changed')
})

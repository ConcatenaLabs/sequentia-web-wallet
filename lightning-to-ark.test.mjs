// lightning-to-ark.js: the move of a wallet's own Lightning balances to the Ark, as Ambra makes it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { amountToMove, withinAllowance, allowanceAtoms, channelLockedIn, payingNode, lightningLegs, minLeaves, btcChannelPart,
  receivesUnderWay, movingOf, channelPart, closeVerdict, isLimitRefusal, mountLightningToArk, MIN_MOVE_SATS,
  RETRY_MS, LIMIT_WAIT_MS, SIGNER_UNVALUED_ATOMS, withinArk } from './lightning-to-ark.js'
import { DEFAULT_WORDS } from './default-arca.js'
import { USER_MODE_FORBIDDEN_WORDS } from './user-trade.js'

const USDX = 'c8eccacf0953'.padEnd(64, '0')
const kindOf = (c) => (c.leg === 'btc' ? 'BTC' : c.asset)
const btcCh = (o = {}) => ({ node_key: 'btc:aa', leg: 'btc', asset_label: 'BTC', state: 'CHANNELD_NORMAL', owner: 'channeld', short_channel_id: '1x1x0', spendable_units: 100000, balance_units: 101000, ...o })
const usdxCh = (o = {}) => ({ node_key: 'seq:usdx:bb', leg: USDX, asset: USDX, state: 'CHANNELD_NORMAL', owner: 'channeld', short_channel_id: '2x1x0', spendable_units: 5_000_000_000, balance_units: 5_050_000_000, ...o })
const info = { server_info: { assets: [
  { asset: USDX, min_leaf: '2700301', lightning: { state: 'up', receives: true } },
  { asset: 'ee'.repeat(32), min_leaf: '1', supervised: { landing_allowance: '4' } },
  { asset: 'dd'.repeat(32), min_leaf: '1', lightning: { state: 'down', receives: true } },
] } }

test('the words are the contract\'s, and none is forbidden in default mode', () => {
  const s = DEFAULT_WORDS.moving('0.001', 'BTC')
  assert.equal(s, 'Moving 0.001 BTC so it can be sent in seconds.')
  for (const w of USER_MODE_FORBIDDEN_WORDS) assert.ok(!new RegExp(`\\b${w}`, 'i').test(s), w)
})

test('a move leaves the routing fee in the channel, and is held to nine tenths of the day\'s limit', () => {
  assert.equal(amountToMove(100000n), 100000n - 1000n - 10n)
  assert.equal(amountToMove(5000n), null)                // below the least worth moving
  assert.equal(amountToMove(3_000_000n, 2_700_301n), 2_969_990n)
  assert.equal(amountToMove(2_700_000n, 2_700_301n), null)  // below the smallest leaf
  assert.equal(withinAllowance(99_000n, null), 99_000n)   // no limit
  assert.equal(withinAllowance(99_000n, 50_000n), 45_000n)
  assert.equal(withinAllowance(99_000n, 5_000n), null)    // what is left moves another day
  assert.equal(withinAllowance(null, 1n), null)
})

test('the daily limit is the signer\'s: own, default, reference at the rate, none', () => {
  assert.equal(allowanceAtoms({ reference: null }, 'btc', 7n), null)     // the page's default: no limit
  assert.equal(allowanceAtoms({ assets: { btc: 123 } }, 'btc', 7n), 123n)
  assert.equal(allowanceAtoms({ assets: { btc: null }, default: 5 }, 'btc'), null)
  assert.equal(allowanceAtoms({ default: 5 }, USDX), 5n)
  // 1,000 reference units at a BTC price of 100,000: 1,000,000 sats.
  assert.equal(allowanceAtoms({}, 'btc', 100_000n * 100_000_000n), 1_000_000n)
  assert.equal(allowanceAtoms({ reference: 50n * 100_000_000n, rates: { [USDX]: 100_000_000 } }, USDX), 5_000_000_000n)
  assert.equal(allowanceAtoms({}, USDX, null), SIGNER_UNVALUED_ATOMS)
  assert.ok(isLimitRefusal(new Error('Your device declined this payment: over the daily limit')))
  assert.ok(!isLimitRefusal(new Error('no route')))
})

test('only a channel locked in, with its daemon, pays; the node that can pay most is chosen', () => {
  assert.ok(channelLockedIn(btcCh()))
  assert.ok(!channelLockedIn(btcCh({ state: 'CHANNELD_AWAITING_LOCKIN' })))
  assert.ok(!channelLockedIn(btcCh({ owner: null })))
  assert.ok(channelLockedIn({ state: 'CHANNELD_NORMAL' }))   // a status that does not report the owner
  const n = payingNode([btcCh(), btcCh({ node_key: 'btc:cc', spendable_units: 200000 }), btcCh({ node_key: 'btc:dd', spendable_units: 900000, state: 'CHANNELD_AWAITING_LOCKIN' }),
    { ...btcCh(), node_key: undefined, spendable_units: 9e9 }, usdxCh()], 'BTC', kindOf)
  assert.equal(n.node_key, 'btc:cc')
  assert.equal(n.spendable, 200000n)
  assert.equal(payingNode([usdxCh({ state: 'CHANNELD_AWAITING_LOCKIN' })], USDX, kindOf), null)
})

test('the assets moved are those the operator receives over Lightning, never a supervised one', () => {
  assert.deepEqual(lightningLegs(info), [USDX])
  assert.equal(minLeaves(info).get(USDX), 2_700_301n)
  assert.deepEqual(lightningLegs(null), [])
})

test('what is moving: paid from the channel, not lapsed, until its leaf is the wallet\'s', () => {
  const t = 1_800_000_000_000
  const r = { h1: { asset: USDX, state: 'waiting', amount: '100', value: '99', expires_at: t / 1000 + 600 },
    h2: { asset: USDX, state: 'waiting', amount: '7', value: '6', expires_at: t / 1000 - 1 },
    h3: { asset: USDX, state: 'issuing', amount: '50', value: '49' }, h4: { asset: USDX, state: 'waiting', amount: '5', value: '4' } }
  assert.deepEqual([...movingOf(r, [], new Set(['h1', 'h2', 'h3']), t)], [[USDX, 150n]])
  assert.deepEqual([...movingOf(r, [{ state: 'receiving', asset: USDX, value: '49' }], new Set(['h1', 'h3']), t)], [[USDX, 100n]])
  assert.ok(receivesUnderWay(r, USDX, t))
  assert.ok(!receivesUnderWay({ h2: r.h2 }, USDX, t))
  assert.ok(!receivesUnderWay({ h1: r.h1 }, USDX, t, new Set(['h1'])))
  assert.equal(channelPart(100n, null, null), 100n)
  assert.equal(channelPart(1000n, 990n, 1000n), 1000n)   // read before it left: never counted twice
  assert.equal(channelPart(10n, 990n, 1000n), 1000n)     // read after
  assert.equal(channelPart(0n, 990n, 1000n), 1000n)      // a status that missed the node: no dip
  assert.equal(channelPart(10n, 990n, null), 1000n)
})

test('an emptied channel closes when cheap and safe, else says why it stays', () => {
  const c = btcCh({ spendable_units: 0, balance_units: 1010 })
  assert.deepEqual(closeVerdict({ channel: c, left: 1010n, spendable: 0n, fee: 200n }), { close: true, why: null })
  assert.match(closeVerdict({ channel: c, left: 0n, spendable: 0n, fee: 200n }).why, /nothing of this wallet/)
  assert.match(closeVerdict({ channel: c, left: 1010n, spendable: 0n, fee: 200n, moving: true }).why, /on its way/)
  assert.match(closeVerdict({ channel: c, left: 1010n, spendable: 0n, fee: 600n }).why, /cost too much/)
  assert.match(closeVerdict({ channel: c, left: 1010n, spendable: 0n, fee: null }).why, /cannot be priced/)
  assert.match(closeVerdict({ channel: btcCh(), left: 101000n, spendable: 100000n, fee: 200n }).why, /enough to move/)
  assert.match(closeVerdict({ channel: { ...c, state: 'CHANNELD_AWAITING_LOCKIN' }, left: 1010n, spendable: 0n, fee: 1n }).why, /not open/)
})

// A page on fakes: the channels, the node, the ark and the leaf wallet.
function page (o = {}) {
  let t = 1_800_000_000_000
  const store = new Map()
  const W = {
    t: () => t, advance: (ms) => { t += ms },
    channels: o.channels || [btcCh(), usdxCh()],
    dev: false, busy: false, paid: [], closes: [], logs: [], changes: 0, received: 'paid', payState: 'none',
    payImpl: o.payImpl || (async () => ({ paid: true })),
    receives: {}, coins: [],
    // The Bitcoin ark's server, as its info says: Second's mainnet figures.
    arkInfo: o.arkInfo === undefined ? { max_vtxo_sat: '10000000', min_board_sat: '50000', required_board_confirmations: 2 } : o.arkInfo,
  }
  const deps = {
    dev: () => W.dev, personBusy: () => W.busy, channels: () => W.channels, kindOf,
    refreshChannels: async () => { if (o.afterPay) o.afterPay(W) },
    connect: async (k) => (k === 'BTC' ? 'btc:aa' : 'seq:usdx:bb'),
    pay: async (p) => {
      W.paid.push(p)
      const r = await W.payImpl(p)
      // The operator holds what was paid until the leaf's round.
      for (const v of Object.values(W.receives)) if (p.bolt11 === 'lnsq' + v.amount) v.state = 'issuing'
      return r
    },
    payStatus: async () => ({ state: W.payState }),
    ark: { isOpen: () => true, invoice: async (sats) => ({ invoice: 'lntb' + sats, payment_hash: 'hb' + sats, expires_at: t / 1000 + 600 }), received: async () => ({ state: W.received }), refresh: async () => {}, info: () => W.arkInfo },
    leaves: {
      isOpen: () => true, info: () => o.info || info, coins: () => W.coins, refresh: () => {},
      run: async (cmd, args) => {
        if (cmd === 'lightning_receives') return W.receives
        if (cmd === 'lightning_receive_quote') { if (o.quoteRefuses) throw new Error(o.quoteRefuses); return { value: args.amount } }
        if (cmd === 'lightning_receive') { const h = 'ha' + args.amount; W.receives[h] = { asset: args.asset, state: 'waiting', amount: args.amount, value: String(BigInt(args.amount) - 1n), expires_at: t / 1000 + 600 }; return { invoice: 'lnsq' + args.amount, payment_hash: h, value: W.receives[h].value, fee: '1' } }
        throw new Error('unknown ' + cmd)
      },
    },
    allowance: async () => (o.allowance === undefined ? null : o.allowance),
    closeFee: async () => (o.closeFee === undefined ? 200n : o.closeFee),
    close: async (p) => { W.closes.push(p); return { closing_txid: 'cc'.repeat(32), type: 'mutual' } },
    store: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, tag: () => 'w1',
    onChange: () => { W.changes++ }, log: (...a) => W.logs.push(a.join(' ')), now: () => t, sleep: async (ms) => { t += ms },
  }
  W.m = mountLightningToArk(deps)
  W.deps = deps
  W.store = store
  return W
}

test('BTC: the channel pays an invoice of the wallet\'s own ark, and the figure holds while it moves', async () => {
  const W = page({ payImpl: async function () { return { paid: true } } })
  let seen = null
  W.payImpl = async () => { seen = { moving: W.m.movingBtc(), part: W.m.channelPart('BTC', 101000n) }; return { paid: true } }
  await W.m.tick()
  assert.equal(W.paid.length, 1)
  assert.deepEqual(W.paid[0], { node_key: 'btc:aa', bolt11: 'lntb98990' })
  assert.deepEqual(seen, { moving: 98990n, part: 101000n })   // the figure: the channel's, never more
  assert.equal(W.m.movingBtc(), null)                       // received in the ark: nothing moving
  assert.ok(W.m.ownHashes().has('hb98990'))
  // Not looked at again before RETRY_MS.
  await W.m.tick(); assert.equal(W.paid.length, 1)
})

test('BTC: a move is held to the largest coin the ark\'s server publishes, the rest moving on a later pass', async () => {
  assert.equal(withinArk(98990n, { max_vtxo_sat: '10000000' }), 98990n)
  assert.equal(withinArk(30_000_000n, { max_vtxo_sat: '10000000' }), 10_000_000n)
  assert.equal(withinArk(30_000_000n, { max_vtxo_sat: null }), 30_000_000n)   // a server that names no largest
  assert.equal(withinArk(30_000_000n, null), null)                            // not read yet: nothing on a guess
  assert.equal(withinArk(null, { max_vtxo_sat: '10000000' }), null)
  // A channel holding 0.3 BTC moves 0.1 BTC now; once that landed, the channel is not closed.
  const W = page({ channels: [btcCh({ spendable_units: 30_000_000, balance_units: 30_300_000 })] })
  await W.m.tick()
  assert.equal(W.paid.length, 1)
  assert.equal(W.paid[0].bolt11, 'lntb10000000')
  assert.equal(W.closes.length, 0)
  // The next pass moves the next 0.1 BTC.
  W.channels = [btcCh({ spendable_units: 20_000_000, balance_units: 20_200_000 })]
  W.advance(RETRY_MS + 1); await W.m.tick()
  assert.equal(W.paid[1].bolt11, 'lntb10000000')
})

test('BTC: nothing moves before the ark\'s server has said its limits', async () => {
  const W = page({ arkInfo: null })
  await W.m.tick()
  assert.equal(W.paid.length, 0)
  assert.ok(W.logs.some((l) => /waiting for the ark to say its limits/.test(l)))
  W.arkInfo = { max_vtxo_sat: '10000000', min_board_sat: '50000' }
  await W.m.tick()
  assert.equal(W.paid.length, 1)
})

test('BTC: a refused payment moves nothing, and is tried again later', async () => {
  const W = page({ payImpl: async () => { throw new Error('no route') } })
  W.received = 'waiting'
  await W.m.tick()
  assert.equal(W.paid.length, 1)
  assert.equal(W.m.movingBtc(), null)
  assert.ok(W.logs.some((l) => /BTC not moved now: no route/.test(l)))
  W.advance(RETRY_MS + 1)
  await W.m.tick()
  assert.equal(W.paid.length, 2)
})

test('BTC: a payment over the daily limit waits hours, not minutes', async () => {
  const W = page({ payImpl: async () => { throw new Error('Your device declined this payment') } })
  W.received = 'waiting'
  await W.m.tick()
  W.advance(RETRY_MS + 1); await W.m.tick(); assert.equal(W.paid.length, 1)
  W.advance(LIMIT_WAIT_MS); await W.m.tick(); assert.equal(W.paid.length, 2)
})

test('BTC: held to the limit, never in developer mode, never while a person uses the wallet, never from a channel opening', async () => {
  const W = page({ allowance: 50_000n })
  W.dev = true; await W.m.tick(); assert.equal(W.paid.length, 0)
  W.dev = false; W.busy = true; await W.m.tick(); assert.equal(W.paid.length, 0)
  W.busy = false
  W.channels = [btcCh({ state: 'CHANNELD_AWAITING_LOCKIN' })]; await W.m.tick(); assert.equal(W.paid.length, 0)
  W.channels = [btcCh()]; await W.m.tick()
  assert.equal(W.paid[0].bolt11, 'lntb45000')
})

test('BTC: a move cut short by a reload is followed again, and shown as moving meanwhile', async () => {
  const W = page()
  W.received = 'waiting'; W.payState = 'pending'
  W.payImpl = () => new Promise(() => {})   // the page closes while the payment is on its way
  const t = W.m.tick()
  await new Promise((r) => setImmediate(r))
  assert.equal(W.m.movingBtc(), 98990n)
  // A new page on the same store finds it.
  const W2 = page()
  for (const [k, v] of W.store) W2.store.set(k, v)
  assert.equal(W2.m.movingBtc(), 98990n)
  W2.received = 'paid'
  await W2.m.tick()
  assert.equal(W2.m.movingBtc(), null)
  assert.equal(W2.paid.length, 0)   // nothing paid twice
  void t
})

test('assets: the channel pays the leaf wallet\'s Lightning receive; moving until its leaf is the wallet\'s', async () => {
  const W = page({ channels: [usdxCh()] })
  await W.m.tickAssets()
  assert.equal(W.paid.length, 1)
  const amount = 5_000_000_000n - 50_000_000n - 10n
  assert.deepEqual(W.paid[0], { node_key: 'seq:usdx:bb', bolt11: 'lnsq' + amount })
  assert.equal(W.m.moving(USDX), amount)
  // The channel read after the payment left it: the figure is unchanged.
  assert.equal(W.m.channelPart(USDX, 100_000_010n), 5_050_000_000n)
  assert.equal(W.m.channelPart(USDX, 5_050_000_000n), 5_050_000_000n)   // read before it left
  // Another tick does not pay a second time while the first is under way.
  W.advance(RETRY_MS); await W.m.tickAssets(); assert.equal(W.paid.length, 1)
  // The leaf arrives: nothing is moving, and the emptied channel is closed.
  W.coins = [{ state: 'receiving', asset: USDX, value: String(amount - 1n) }]
  W.channels = [usdxCh({ spendable_units: 0, balance_units: 50_000_010 })]
  await W.m.tickAssets()
  assert.equal(W.m.moving(USDX), null)
  assert.equal(W.closes.length, 1)
  assert.equal(W.closes[0].channel.short_channel_id, '2x1x0')
})

test('assets: a move is held to the most the operator takes in one payment over Lightning', async () => {
  const limited = (receive) => ({ server_info: { assets: [{ asset: USDX, min_leaf: '2700301', lightning: { state: 'up', receives: true, max_payment: { send: '1', receive } } }] } })
  const W = page({ channels: [usdxCh()], info: limited('1000000000') })
  await W.m.tickAssets()
  assert.equal(W.paid.length, 1)
  assert.deepEqual(W.paid[0], { node_key: 'seq:usdx:bb', bolt11: 'lnsq1000000000' })
  assert.equal(W.m.moving(USDX), 1_000_000_000n)
  // A limit under the smallest leaf moves nothing.
  const W2 = page({ channels: [usdxCh()], info: limited('2000000') })
  await W2.m.tickAssets()
  assert.equal(W2.paid.length, 0)
  assert.ok(W2.logs.some((l) => /takes at most 2000000 in one payment over Lightning now/.test(l)))
  // No limit published: the whole move, as before.
  const W3 = page({ channels: [usdxCh()] })
  await W3.m.tickAssets()
  assert.deepEqual(W3.paid[0], { node_key: 'seq:usdx:bb', bolt11: 'lnsq' + (5_000_000_000n - 50_000_000n - 10n) })
})

test('assets: a payment refused before it left gives its receive up', async () => {
  const W = page({ channels: [usdxCh()], payImpl: async () => { throw new Error('no route') } })
  W.payState = 'failed'
  await W.m.tickAssets()
  assert.equal(W.paid.length, 1)
  assert.equal(W.m.moving(USDX), null)
  // The receive is given up: not under way, so a later tick asks again.
  W.advance(RETRY_MS + 1)
  await W.m.tickAssets()
  assert.equal(W.paid.length, 2)
})

test('assets: a coins read refused between the receive and the payment gives the receive up', async () => {
  // A wallet whose leaf wallet answers through another document (the extension's) can refuse a read.
  const W = page({ channels: [usdxCh()] })
  let reads = 0
  W.deps.leaves.coins = () => { reads++; if (reads === 2) throw Object.assign(new Error('the wallet was busy'), { kind: 'busy' }); return W.coins }
  await W.m.tickAssets()
  assert.equal(W.paid.length, 0, 'nothing paid')
  assert.ok(W.logs.some((l) => /not moved now: the wallet was busy/.test(l)))
  assert.equal(W.m.moving(USDX), null, 'nothing counted as moving for a receive never paid')
  // A later pass asks again.
  W.advance(RETRY_MS + 1)
  await W.m.tickAssets()
  assert.equal(W.paid.length, 1)
})

test('assets: a payment the service stopped waiting for is still on its way', async () => {
  const W = page({ channels: [usdxCh()], payImpl: async () => { throw new Error('the request timed out') } })
  W.payState = 'pending'
  await W.m.tickAssets()
  assert.ok(W.m.moving(USDX) > 0n)
})

test('assets: too little to reach the smallest leaf moves nothing; a refused quote moves nothing', async () => {
  const W = page({ channels: [usdxCh({ spendable_units: 2_000_000 })] })
  await W.m.tickAssets()
  assert.equal(W.paid.length, 0)
  const W2 = page({ channels: [usdxCh()], quoteRefuses: 'the operator does not receive this much' })
  await W2.m.tickAssets()
  assert.equal(W2.paid.length, 0)
  assert.ok(W2.logs.some((l) => /not moved now: the operator/.test(l)))
})

test('a channel this browser never moved from is closed once emptied (a restored wallet); a costly close is not made and says why', async () => {
  const W = page({ channels: [usdxCh({ spendable_units: 0, balance_units: 50_000_010 })] })
  await W.m.tickAssets()
  assert.equal(W.closes.length, 1, 'what is left, too little to move, comes back to the wallet')
  const W1 = page({ channels: [usdxCh({ spendable_units: 0, balance_units: 0 })] })
  await W1.m.tickAssets()
  assert.equal(W1.closes.length, 0)
  assert.match(W1.m.closeWhy('2x1x0'), /nothing of this wallet/)
  const W2 = page({ channels: [btcCh()], closeFee: 600n })
  await W2.m.tick()
  W2.channels = [btcCh({ spendable_units: 0, balance_units: 1010 })]
  W2.advance(RETRY_MS + 1)
  await W2.m.tick()
  assert.equal(W2.closes.length, 0)
  assert.match(W2.m.closeWhy('1x1x0'), /cost too much/)
})

test('MIN_MOVE_SATS is Ambra\'s', () => { assert.equal(MIN_MOVE_SATS, 5000n) })

test('assets: what is moving is shown again at once after a reload', async () => {
  const W = page({ channels: [usdxCh()] })
  await W.m.tickAssets()
  const m = W.m.moving(USDX)
  assert.ok(m > 0n)
  const W2 = page({ channels: [usdxCh({ spendable_units: 0, balance_units: 100_000_010 })] })
  for (const [k, v] of W.store) W2.store.set(k, v)
  const again = mountLightningToArk({ ...W2.m.state.deps, store: { getItem: (k) => W2.store.get(k) ?? null, setItem: (k, v) => W2.store.set(k, v) }, tag: () => 'w1', now: () => 1_800_000_000_000, kindOf })
  assert.equal(again.moving(USDX), m)
  assert.equal(again.channelPart(USDX, 100_000_010n), 5_050_000_000n)
})

test('what an emptied channel\'s close pays stays in the figure until the wallet\'s own scan counts it', async () => {
  const W = page({ channels: [usdxCh()] })
  let seen = false
  W.m = mountLightningToArk({ ...W.deps, seen: async () => seen })
  await W.m.tickAssets()
  W.coins = [{ state: 'receiving', asset: USDX, value: String(5_000_000_000n - 50_000_000n - 10n - 1n) }]
  W.channels = [usdxCh({ spendable_units: 0, balance_units: 50_000_010 })]
  await W.m.tickAssets()
  assert.equal(W.closes.length, 1)
  // The channel has left the status; its 50,000,010 atoms are on their way to the address.
  W.channels = []
  assert.equal(W.m.channelPart(USDX, 0n), 50_000_010n)
  await W.m.checkClosed()
  assert.equal(W.m.channelPart(USDX, 0n), 50_000_010n, 'not counted on the chain yet')
  seen = true
  await W.m.checkClosed()
  assert.equal(W.m.channelPart(USDX, 0n), 0n, 'the chain counts it now: never twice')
})

test('without a way to tell, a close\'s payment is not held (never counted twice)', async () => {
  const W = page({ channels: [usdxCh()] })
  await W.m.tickAssets()
  W.coins = [{ state: 'receiving', asset: USDX, value: String(5_000_000_000n - 50_000_000n - 10n - 1n) }]
  W.channels = [usdxCh({ spendable_units: 0, balance_units: 50_000_010 })]
  await W.m.tickAssets()
  assert.equal(W.closes.length, 1)
  assert.equal(W.m.channelPart(USDX, 0n), 0n)
})

test('assets: the move stops counting the moment its leaf is the wallet\'s, in any state, not at the next pass', async () => {
  const W = page({ channels: [usdxCh()] })
  await W.m.tickAssets()
  const amount = 5_000_000_000n - 50_000_000n - 10n
  assert.equal(W.m.moving(USDX), amount)
  // The leaf wallet's sync claims the leaf, held at once: the figure counts it from now.
  W.coins = [{ state: 'held', asset: USDX, value: String(amount - 1n) }]
  assert.equal(W.m.moving(USDX), null, 'no pass ran, yet nothing is moving')
  assert.equal(W.m.channelPart(USDX, 100_000_010n), 100_000_010n, 'the channel counts what it reads')
})

test('a move holds the figure at what all the asset\'s channels held, not only the paying one\'s', async () => {
  const other = usdxCh({ node_key: 'seq:usdx:cc', short_channel_id: '3x1x0', state: 'CHANNELD_AWAITING_LOCKIN', spendable_units: 0, balance_units: 500_000_000 })
  const W = page({ channels: [usdxCh(), other] })
  await W.m.tickAssets()
  assert.ok(W.m.moving(USDX) > 0n)
  // lnBalanceFor counts both channels: 5,050,000,000 + 500,000,000.
  assert.equal(W.m.channelPart(USDX, 5_550_000_000n), 5_550_000_000n)
})

test('what a close pays is held from the moment its channel leaves the list, and not once the wallet holds it', async () => {
  const W = page({ channels: [usdxCh({ spendable_units: 0, balance_units: 50_000_010 })] })
  let release, holdsDuring = null, txs = new Set()
  W.m = mountLightningToArk({ ...W.deps, seen: async () => false, seenNow: (k, t) => txs.has(t),
    close: (p) => new Promise((ok) => { W.closes.push(p); release = ok }) })
  const t = W.m.tickAssets()
  for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setImmediate(r))
  assert.equal(W.m.channelPart(USDX, 50_000_010n), 50_000_010n, 'still listed: the channel itself counts, once')
  W.channels = []   // closing: the service no longer lists it in a CHANNELD state
  holdsDuring = W.m.channelPart(USDX, 0n)
  release({ closing_txid: 'dd'.repeat(32), type: 'mutual' })
  await t
  assert.equal(holdsDuring, 50_000_010n, 'held while the close had not answered')
  assert.equal(W.m.channelPart(USDX, 0n), 50_000_010n, 'held after it answered')
  txs.add('dd'.repeat(32))
  assert.equal(W.m.channelPart(USDX, 0n), 0n, 'the wallet holds the transaction: not twice')
})

test('BTC channel part: the move counts here until the ark holds it, then only what stays', () => {
  // On its way, the ark not holding it: what the channels held, whatever the read.
  assert.equal(btcChannelPart(101000n, { moving: 98990n, from: 101000n }), 101000n)
  assert.equal(btcChannelPart(1500n, { moving: 98990n, from: 101000n }), 101000n)
  // The ark holds it: a read from before the payment counts only what stays, a fresh read itself.
  assert.equal(btcChannelPart(101000n, { moving: 98990n, from: 101000n, landed: true }), 2010n)
  assert.equal(btcChannelPart(1500n, { moving: 98990n, from: 101000n, landed: true }), 1500n)
  // No move: the read.
  assert.equal(btcChannelPart(7n, {}), 7n)
})

test('BTC: the figure never counts a move twice, whether the ark or the channel read is first', async () => {
  // The ark can claim the payment before the follow sees it paid; the service's channel read lags.
  let claimable = 0n
  const W = page()
  W.deps.ark.claimable = () => claimable
  const seen = []
  W.payImpl = async () => {
    seen.push(W.m.channelPart('BTC', 101000n))   // left, the ark not holding it yet
    claimable = 98990n
    seen.push(W.m.channelPart('BTC', 101000n))   // the ark counts it: the stale read counts what stays
    return { paid: true }
  }
  await W.m.tick()
  assert.deepEqual(seen, [101000n, 2010n])
  claimable = 0n
  // Landed, the read still from before: what stays; then a fresh read is the figure, and ends the hold.
  assert.equal(W.m.channelPart('BTC', 101000n), 2010n)
  assert.equal(W.m.channelPart('BTC', 1500n), 1500n)
  assert.equal(W.m.channelPart('BTC', 101000n), 101000n)
})

test('BTC: the emptied channel is closed only on a read taken after the move, never on the old balance', async () => {
  let refreshes = 0
  const W = page({ afterPay: (w) => { if (++refreshes >= 3) w.channels = [btcCh({ spendable_units: 500, balance_units: 1500 }), usdxCh()] } })
  await W.m.tick()
  assert.equal(W.closes.length, 1)
  assert.equal(W.closes[0].channel.balance_units, 1500)
  // A read that never catches up: nothing is closed, and the reason is given.
  const V = page()
  await V.m.tick()
  assert.equal(V.closes.length, 0)
  assert.ok(V.logs.some((l) => /not read since the move yet/.test(l)), V.logs.join('\n'))
})


test('#853: refused receives preserve a moving channel until a healthy read', async () => {
  const W = page()
  await W.m.tickAssets()
  const moving = W.m.moving(USDX)
  assert.ok(moving > 0n)
  const run = W.deps.leaves.run
  W.deps.leaves.run = async () => { throw new Error('worker restarting') }
  W.channels = [usdxCh({ balance_units: 50_000_010, spendable_units: 0 })]
  W.advance(60_000)
  await W.m.tickAssets()
  assert.equal(W.m.moving(USDX), moving)
  assert.equal(W.closes.length, 0)
  W.deps.leaves.run = run
  W.receives = {}
  await W.m.tickAssets()
  assert.equal(W.m.moving(USDX), null)
  assert.equal(W.closes.length, 1)
})

test('#851: synchronous renders do not ask an async coins provider repeatedly', async () => {
  const W = page()
  let calls = 0
  W.deps.leaves.coins = async () => { calls++; return W.coins }
  await W.m.tickAssets()
  const before = calls
  for (let i = 0; i < 20; i++) { W.m.moving(USDX); W.m.channelPart(USDX, 100n) }
  await Promise.resolve()
  assert.equal(calls, before)
  await W.m.tickAssets()
  assert.ok(calls > before, 'upkeep refreshes the snapshot')
  W.deps.leaves.coins = async () => { calls++; throw new Error('offline') }
  await W.m.tickAssets()
  const failed = calls
  W.m.moving(USDX)
  assert.equal(calls, failed)
})

test('assets: a failed receives refresh preserves daily-limit backoff', async () => {
  const W = page({ channels: [usdxCh()] })
  const run = W.deps.leaves.run
  let refuseRead = false
  W.deps.leaves.run = async (cmd, args) => {
    if (cmd === 'lightning_receives' && refuseRead) throw new Error('read unavailable')
    return run(cmd, args)
  }
  W.payImpl = async () => { refuseRead = true; throw new Error('over the daily limit') }
  await W.m.tickAssets()
  assert.equal(W.paid.length, 1)
  assert.ok(W.logs.some((l) => /over the daily limit/.test(l)))
  refuseRead = false
  W.advance(RETRY_MS + 1)
  await W.m.tickAssets()
  assert.equal(W.paid.length, 1)
  W.advance(LIMIT_WAIT_MS)
  await W.m.tickAssets()
  assert.equal(W.paid.length, 2)
})

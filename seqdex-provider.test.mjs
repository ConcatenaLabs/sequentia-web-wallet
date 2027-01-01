// seqdex-provider.js and seqdex-terms.js behind wallet-api.js: a site of this origin asks over the
// channel, against fake wallet hooks. What is advertised, what is refused before any dialog, what
// the dialog says, and what reaches the wallet once it is approved.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mountPageApi, SITE_METHODS, PSET_METHODS, STAKING_METHODS, METHODS } from './wallet-api.js'
import { SEQDEX_METHODS, SEQDEX_FEATURES } from './seqdex-provider.js'
import { normalize } from './seqdex-terms.js'

const NAMES = ['dexFillPayLock', 'dexSwapConfidentialBtc', 'getFeeCreditStatus', 'getPerpAccount', 'openPerpAccount',
  'placePerpOrder', 'splicePerpAccount', 'pledgePerpBtc', 'exitPerpAccount']
const FEATURES = ['paylock', 'confidential-btc', 'fee-credit', 'perp-vault', 'perp-btc-pairs']

const PAGE = 'https://sequentiatestnet.com/dex/'
const asset = 'ab'.repeat(32), vault = '12'.repeat(32), txid = '34'.repeat(32), commitment = '56'.repeat(32)
const fee = { asset, atoms: '200' }
const spot = { base: asset, quote: 'BTC', offerId: 'offer-1', side: 'buy', takeBase: '10000' }
const paylock = { priceSat: '1000', feeMode: 'PREPAID_CREDIT' }
const covenant = { ...paylock, priceSatNum: '1', priceSatDen: '10', minLot: '6000', bond: { asset, atoms: '10' } }
const swap = { floor: 1000, deadline: 1012, fee, btcFeeSats: '120', confidential: false }
const state = { vault_id: vault, funding_epoch: '3', state_seq: '7', fee, margin_usd: '20000000000' }
const order = { market_id: 1, side: 'buy', type: 'market', size: '100000000', priced_in: 'BTC',
  price: '31000000000', price_decimals: 12, rest: false, reduce_only: false, leverage: 10 }
const ethLeg = { marketId: 1, delta: order.size, before: '0', price: '300000000000', aggressor: true }
const btcLeg = { marketId: 0, delta: '-3000000', before: '0', price: '10000000000000', aggressor: true }
const trade = { ...state, fills: [ethLeg, btcLeg], fee_bps: 2, settle_decimals: 6, fee: { asset, atoms: '600000' } }
const pledge = { ...state, fund_height: 1000, longstop: 5320, btc_price: btcLeg.price, btcFeeSats: '140' }
const account = {
  settle: { ticker: 'USDC', decimals: 6, balance: '125000000' }, realized_pnl_usd: '-123',
  collateral: [{ market_id: 3, balance: '200', init_bps: 8000, maint_bps: 9000 }],
  btc_pledge: { sats: '50000', credit_active: true },
  positions: [{ market_id: 0, size: '-3000000', entry_price: btcLeg.price, entry_funding: '-10' }],
}
const credits = { asset: 'BTC', creditAsset: asset, availableAtoms: '200', lockedAtoms: '50' }
const change = { asset, amount: '12345' }
// Each signing method: what the site asks, the wallet's quote, what the site is answered.
const SIGNS = {
  dexFillPayLock: [{ ...spot, paylock }, swap, { state: 'pending', swapId: txid }],
  dexSwapConfidentialBtc: [{ ...spot, paylock, side: 'sell' }, { ...swap, confidential: true }, { state: 'settled', swapId: txid }],
  openPerpAccount: [change, { ...state, funding_epoch: '0', state_seq: '0' }, { txid }],
  splicePerpAccount: [{ ...change, direction: 'withdraw' }, state, { txid }],
  placePerpOrder: [order, trade, { filled: order.size, state_seq: '8' }],
  pledgePerpBtc: [{ sats: '50000' }, pledge, { txid }],
  exitPerpAccount: [{}, { ...state, notional_usd: '600000000000' }, { txid }],
}
const READS = { getPerpAccount: [{}, account], getFeeCreditStatus: [{ asset: 'BTC' }, credits] }
const ALL = { ...SIGNS, ...READS }

const REJECTED = 'the user rejected the request'
const DISCONNECTED = 'this site is not connected; call connect first'
const LOCKED = 'the wallet is locked; unlock it in its own page first'

// The wallet's hooks, each recording its calls. Their answers carry a field no site may see.
function makeHooks (calls) {
  const hooks = {}
  for (const [method, [, review, result]] of Object.entries(SIGNS)) {
    hooks[method] = {
      prepare: async (intent) => { calls.push(['prepare', intent]); return { params: intent.params, review, commitment, secret: 'private data' } },
      confirm: async (payload) => { calls.push(['confirm', payload]); return { ...result, secret: 'private data' } },
    }
  }
  for (const [method, [, result]] of Object.entries(READS)) {
    hooks[method] = async (intent) => { calls.push(['read', intent]); return { ...result, secret: 'private data' } }
  }
  return hooks
}

const until = async (fn) => { for (let i = 0; i < 500 && !fn(); i++) await new Promise((r) => setTimeout(r, 1)); assert.ok(fn(), 'timed out') }

// A wallet page and a site on its channel. `seqdex` true gives every hook, a list gives those, and
// false leaves the wallet as it is today.
async function wallet ({ seqdex = true, connect = true, page = PAGE, meta = () => ({ ticker: 'GOLD', precision: 2 }), site: more = {} } = {}) {
  const h = { calls: [], shown: [], posted: [], unlocked: true, attention: 0, decide: async () => true }
  const hooks = makeHooks(h.calls)
  const ch = { postMessage: (m) => h.posted.push(structuredClone(m)), onmessage: null }
  const site = { unlocked: () => h.unlocked, account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }), attention: () => { h.attention++ }, ...more }
  if (seqdex) site.seqdex = seqdex === true ? hooks : Object.fromEntries(seqdex.map((k) => [k, hooks[k]]))
  h.hooks = site.seqdex
  const mounted = mountPageApi({
    leaves: { mode: () => 'user', isOpen: () => false }, assetMeta: meta, fmtAtoms: String, channel: ch, site,
    confirm: async (d) => { if (/^Connect /.test(d.title)) return true; h.shown.push(d); return h.decide(d) },
  })
  h.accountsChanged = () => mounted.accountsChanged()
  h.window = mounted.request
  ch.onmessage({ data: { type: 'hello', from: 's' } })
  const walletId = h.posted.pop().wallet
  let id = 0
  h.ask = async (method, params, from = page) => {
    const n = ++id
    ch.onmessage({ data: structuredClone({ type: 'request', id: n, from: 's', wallet: walletId, page: from, method, params }) })
    await until(() => h.posted.some((m) => m.id === n))
    return h.posted.find((m) => m.id === n)
  }
  h.run = (method, params = ALL[method][0]) => h.ask(method, params)
  h.quote = (method, review, params) => { h.hooks[method].prepare = async (intent) => ({ params: params || intent.params, review, commitment }) }
  h.kinds = () => h.calls.map(([kind]) => kind)
  if (connect) assert.equal((await h.ask('connect')).ok, true)
  h.attention = 0
  return h
}

function refused (a, code, why) {
  assert.equal(a.ok, false, JSON.stringify(a.result))
  assert.equal(a.code, code, a.error)
  if (why instanceof RegExp) assert.match(a.error, why)
  else if (why) assert.equal(a.error, why)
}
const rowsOf = (d) => Object.fromEntries(d.rows)

test('a wallet with no hooks advertises none of it, refuses every call, and is otherwise unchanged', async () => {
  assert.deepEqual([...SEQDEX_METHODS].sort(), [...NAMES].sort())
  assert.deepEqual(SEQDEX_FEATURES, FEATURES)
  for (const list of [METHODS, SITE_METHODS, PSET_METHODS, STAKING_METHODS]) assert.ok(!list.some((m) => NAMES.includes(m)))
  for (const more of [{}, { seqdex: null }, { seqdex: {} }, { seqdex: { placePerpOrder: {}, getPerpAccount: true, dexFillPayLock: () => {} } }]) {
    const h = await wallet({ seqdex: false, site: more })
    const caps = (await h.ask('getCapabilities')).result
    assert.deepEqual(caps.methods, SITE_METHODS)
    assert.deepEqual(caps.features.filter((f) => FEATURES.includes(f)), [])
    for (const name of NAMES) {
      refused(await h.run(name), 'SEQDEX_UNAVAILABLE', name + ' is unavailable in this wallet.')
      await assert.rejects(h.window({ method: name, params: ALL[name][0] }), { message: 'unknown method: ' + name })
    }
    assert.deepEqual(h.shown, [])
  }
  refused(await (await wallet({ seqdex: false, connect: false })).run('placePerpOrder'), undefined, DISCONNECTED)
})

test('a wallet advertises exactly what its hooks back', async () => {
  const caps = async (seqdex) => {
    const c = (await (await wallet({ seqdex })).ask('getCapabilities')).result
    assert.deepEqual(c.methods.slice(0, SITE_METHODS.length), SITE_METHODS)
    return [c.methods.filter((m) => NAMES.includes(m)).sort(), c.features.filter((f) => FEATURES.includes(f))]
  }
  assert.deepEqual(await caps(true), [[...NAMES].sort(), FEATURES])
  assert.deepEqual(await caps(['dexFillPayLock']), [['dexFillPayLock'], ['paylock']])
  assert.deepEqual(await caps(['dexSwapConfidentialBtc', 'getFeeCreditStatus']), [['dexSwapConfidentialBtc', 'getFeeCreditStatus'], ['confidential-btc', 'fee-credit']])
  // The pairs need the order hook only; the vault needs all six.
  assert.deepEqual(await caps(['placePerpOrder']), [['placePerpOrder'], ['perp-btc-pairs']])
  const perp = ['getPerpAccount', 'openPerpAccount', 'placePerpOrder', 'splicePerpAccount', 'pledgePerpBtc', 'exitPerpAccount']
  assert.deepEqual(await caps(perp), [[...perp].sort(), ['perp-vault', 'perp-btc-pairs']])
  assert.deepEqual((await caps(perp.slice(0, 5)))[1], ['perp-btc-pairs'])

  // Half a signing hook backs nothing, and a method without its hook is refused.
  const h = await wallet({ seqdex: ['placePerpOrder', 'dexFillPayLock'] })
  delete h.hooks.placePerpOrder.confirm
  const c = (await h.ask('getCapabilities')).result
  assert.ok(!c.methods.includes('placePerpOrder') && !c.features.includes('perp-btc-pairs') && c.methods.includes('dexFillPayLock'))
  refused(await h.run('placePerpOrder'), 'SEQDEX_UNAVAILABLE')
  refused(await h.run('getPerpAccount'), 'SEQDEX_UNAVAILABLE')
  assert.deepEqual(h.calls, [])
})

test('every method waits for the site to be connected and the wallet unlocked', async () => {
  const h = await wallet({ connect: false })
  for (const name of NAMES) refused(await h.run(name), undefined, DISCONNECTED)
  await h.ask('connect')
  // The connection is the page's, not the whole origin's.
  for (const name of NAMES) refused(await h.ask(name, ALL[name][0], 'https://sequentiatestnet.com/other/'), undefined, DISCONNECTED)
  h.unlocked = false
  for (const name of NAMES) refused(await h.run(name), undefined, LOCKED)
  assert.deepEqual([h.calls, h.shown], [[], []])
})

test('each signing method: one dialog, then the wallet gets exactly what was shown', async () => {
  for (const [method, [params, review, result]] of Object.entries(SIGNS)) {
    const h = await wallet()
    const a = await h.run(method)
    assert.deepEqual(a.result, result, method + ' ' + a.error)
    assert.equal(h.shown.length, 1)
    assert.equal(h.attention, 1)
    const d = h.shown[0], rows = rowsOf(d)
    assert.match(d.title, / for SeqDEX\?$/)
    assert.match(d.text, /^SeqDEX asks you to /)
    assert.equal(rows.Site, PAGE)
    assert.ok(rows.Action && d.warning)
    assert.equal(new Set(d.rows.map(([k]) => k)).size, d.rows.length, 'no row hides another')
    assert.doesNotMatch(JSON.stringify([d, a]), /private data|undefined|NaN|\[object/)
    assert.deepEqual(h.calls[0], ['prepare', { origin: PAGE, method, params }])
    const { digest, ...payload } = h.calls[1][1]
    assert.match(digest, /^[0-9a-f]{64}$/)
    assert.deepEqual(payload, { origin: PAGE, method, params, review, commitment })
    assert.equal(h.calls.length, 2)
  }
})

test('a declined dialog confirms nothing', async () => {
  const h = await wallet()
  h.decide = async () => false
  for (const method of Object.keys(SIGNS)) refused(await h.run(method), undefined, REJECTED)
  assert.equal(h.shown.length, 7)
  assert.ok(!h.kinds().includes('confirm'))
})

test('PayLock: both chains, the fees, the bond, and what a confidential swap still reveals', async () => {
  const h = await wallet()
  assert.equal((await h.run('dexFillPayLock', { ...spot, paylock_covenant: covenant })).ok, true)
  let d = h.shown.pop(), rows = rowsOf(d)
  assert.equal(rows.Action, 'Reserve and fill a PayLock covenant')
  assert.equal(rows.Market, 'GOLD / BTC on Bitcoin testnet4')
  assert.equal(rows['You send'], '0.00001 BTC (1000 sats)')
  assert.equal(rows['You receive'], '100 GOLD (10000 atoms) of ' + asset)
  assert.equal(rows['Bitcoin network fee'], '0.0000012 BTC (120 sats)')
  assert.equal(rows['Sequentia network fee'], '2 GOLD (200 atoms) of ' + asset)
  assert.equal(rows['Reservation bond'], '0.1 GOLD (10 atoms) of ' + asset)
  assert.match(rows['Settlement fee'], /^1000 BtcFeeCredit atoms/)
  assert.equal(rows['Bitcoin heights'], 'Funding floor 1000, target 1012, cancellation lock time 1010, emergency refund from 1300')
  assert.match(d.warning, /lose it to the seller on refund/)

  await h.run('dexSwapConfidentialBtc')
  d = h.shown.pop(); rows = rowsOf(d)
  assert.match(rows['You send'], /GOLD/)
  assert.match(rows['You receive'], /1000 sats/)
  assert.match(d.warning, /payment is public.*Only the Sequentia leg is confidential.*reveals the BTC price/)

  h.quote('dexFillPayLock', { ...swap, dripAtoms: '2' })
  await h.run('dexFillPayLock', { ...spot, paylock: { ...paylock, feeMode: 'SEQ_DRIP' } })
  assert.match(rowsOf(h.shown.pop())['Settlement fee'], /\(2 atoms\).*to stakers$/)
})

test('a BTC cross-pair: one dialog with both legs, one state step and one fee', async () => {
  const h = await wallet()
  assert.deepEqual((await h.run('placePerpOrder')).result, { filled: '100000000', state_seq: '8' })
  assert.equal(h.shown.length, 1)
  const d = h.shown[0], rows = rowsOf(d)
  assert.equal(d.title, 'Sign a perpetuals trade for SeqDEX?')
  assert.equal(rows.Market, 'ETH-BTC')
  assert.equal(rows.Direction, 'Buy')
  assert.equal(rows['Worst price'], '0.031 BTC')
  assert.equal(rows['ETH-USD'], 'Buy 1 ETH at 3000 USD (3000 USD, taker)')
  assert.equal(rows['BTC-USD'], 'Sell 0.03 BTC at 100000 USD (3000 USD, taker)')
  assert.equal(rows['ETH position'], 'From flat to long 1')
  assert.equal(rows['BTC position'], 'From flat to short 0.03')
  assert.equal(rows['USD notional'], '3000 USD')
  assert.equal(rows['BTC notional'], '0.03 BTC (3000000 sats)')
  assert.equal(rows['Fee rate'], '2 basis points on 3000 USD of taker volume')
  assert.equal(rows['Trading fee'], '6000 GOLD (600000 atoms) of ' + asset)
  assert.equal(rows.Leverage, '10x')
  assert.equal(rows['Available margin after'], '200 USD')
  assert.equal(rows['Next state'], '8')
  assert.match(d.warning, /^One signature covers both legs in one atomic state step/)
  assert.deepEqual(h.kinds(), ['prepare', 'confirm'])
})

test('a USD pair has one leg; a cross-pair sell, another precision and half a satoshi', async () => {
  const h = await wallet()
  h.quote('placePerpOrder', { ...trade, fills: [{ ...ethLeg, delta: '-100000000', before: '100000000', aggressor: false }], fee: { asset, atoms: '0' } })
  const a = await h.run('placePerpOrder', { ...order, type: 'limit', rest: true, reduce_only: true, side: 'sell', priced_in: 'USD', price_decimals: 8, price: ethLeg.price })
  assert.equal(a.ok, true, a.error)
  let d = h.shown.pop(), rows = rowsOf(d)
  assert.equal(rows.Market, 'ETH-USD')
  assert.equal(rows['Limit price'], '3000 USD')
  assert.equal(rows['ETH position'], 'From long 1 to flat')
  assert.equal('BTC-USD' in rows, false)
  assert.doesNotMatch(d.warning, /both legs/)
  assert.match(d.warning, /No order will remain on the book/)

  // One millionth of a SOL at 500 USD is half a satoshi at 100000 USD: the hedge rounds away from zero.
  h.quote('placePerpOrder', { ...trade, fills: [{ ...ethLeg, marketId: 2, delta: '-1', price: '50000000000' }, { ...btcLeg, delta: '1' }], fee: { asset, atoms: '0' } })
  h.hooks.placePerpOrder.confirm = async () => ({ filled: '1', state_seq: '8' })
  assert.equal((await h.run('placePerpOrder', { ...order, side: 'sell', market_id: 2, size: '1', price: '5000000000' })).ok, true)
  rows = rowsOf(h.shown.pop())
  assert.match(rows['SOL-USD'], /^Sell 0.000001 SOL at 500 USD/)
  assert.match(rows['BTC-USD'], /^Buy 0.00000001 BTC/)
})

test('only a complete reduce-only close may unwind a hedge that no longer matches the ratio', async () => {
  const h = await wallet()
  const close = { ...order, reduce_only: true }
  const quote = (before, delta, atoms, aggressor = true) => h.quote('placePerpOrder', { ...trade,
    fills: [{ ...ethLeg, before: '-100000000' }, { ...btcLeg, before, delta, aggressor }], fee: { asset, atoms } })
  quote('4000000', '-4000000', '800000')
  refused(await h.run('placePerpOrder'), 'SEQDEX_MISMATCH', /hedge does not match/)
  assert.equal((await h.run('placePerpOrder', close)).ok, true)
  assert.match(h.shown[0].warning, /closes both positions in full/)
  assert.match(rowsOf(h.shown[0])['Fee rate'], /4000 USD/)
  assert.equal(rowsOf(h.shown[0])['BTC position'], 'From long 0.04 to flat')
  quote('5000000', '-4000000', '800000')
  refused(await h.run('placePerpOrder', close), 'SEQDEX_MISMATCH', /hedge does not match/)
  // A maker leg pays nothing, so the fee is on the taker leg alone.
  quote('4000000', '-4000000', '800000', false)
  refused(await h.run('placePerpOrder', close), 'SEQDEX_MISMATCH', /fee mismatch/)
  quote('4000000', '-4000000', '600000', false)
  assert.equal((await h.run('placePerpOrder', close)).ok, true)
  assert.equal(h.shown.length, 2)
})

test('vault changes show the collateral, the epoch, the pledge heights and the exit wait', async () => {
  const h = await wallet()
  for (const m of ['openPerpAccount', 'splicePerpAccount', 'pledgePerpBtc', 'exitPerpAccount']) await h.run(m)
  const [open, splice, lock, exit] = h.shown.map(rowsOf)
  assert.equal(open['Deposit into vault'], '123.45 GOLD (12345 atoms) of ' + asset)
  assert.equal(splice['Withdraw from vault'], '123.45 GOLD (12345 atoms) of ' + asset)
  assert.equal(splice['Next funding epoch'], '4')
  assert.match(h.shown[1].warning, /reduces your protection against liquidation/)
  assert.equal(lock['Collateral locked'], '0.0005 BTC (50000 sats) on Bitcoin testnet4')
  assert.equal(lock.Value, '50 USD at 100000 USD per BTC')
  assert.equal(lock['Bitcoin heights'], 'Funding 1000, credit expires at 4312, seizure cutoff 5032, reclaim at 5320')
  assert.match(h.shown[2].warning, /seized.*30 to 32 days/)
  assert.equal(exit['Open positions'], '6000 USD gross notional')
  assert.match(h.shown[3].warning, /120 Sequentia blocks/)
  assert.equal((await h.run('splicePerpAccount', { ...change, direction: 'deposit' })).ok, true)
  assert.ok(rowsOf(h.shown[4])['Deposit into vault'])
})

test('the two reads are silent and answer only checked, documented fields', async () => {
  const h = await wallet()
  for (const [method, [params, expected]] of Object.entries(READS)) {
    assert.deepEqual((await h.run(method)).result, expected)
    assert.deepEqual(h.calls.at(-1), ['read', { origin: PAGE, method, params }])
  }
  assert.deepEqual((await h.run('getPerpAccount', undefined)).result, account)
  h.hooks.getFeeCreditStatus = async () => ({ ...credits, asset })
  assert.equal((await h.run('getFeeCreditStatus', { asset: asset.toUpperCase() })).result.asset, asset)
  refused(await h.run('getFeeCreditStatus'), 'SEQDEX_FAILED')
  for (const availableAtoms of [1.5, '-1', '01', undefined]) {
    h.hooks.getFeeCreditStatus = async () => ({ ...credits, availableAtoms })
    refused(await h.run('getFeeCreditStatus'), 'SEQDEX_FAILED')
  }
  const position = account.positions[0]
  for (const bad of [{ positions: [position, position] }, { positions: [{ ...position, size: '0' }] }, { positions: {} },
    { settle: { ...account.settle, ticker: 'X' } }, { settle: null }, { btc_pledge: { sats: '50000' } },
    { btc_pledge: undefined }, { collateral: undefined }, { collateral: null }, { ok: false }]) {
    h.hooks.getPerpAccount = async () => ({ ...account, ...bad })
    refused(await h.run('getPerpAccount'), 'SEQDEX_FAILED', 'The wallet could not verify the request.')
  }
  const withoutPledge = { ...account }
  delete withoutPledge.btc_pledge
  h.hooks.getPerpAccount = async () => withoutPledge
  refused(await h.run('getPerpAccount'), 'SEQDEX_FAILED', 'The wallet could not verify the request.')
  // A getter returning a valid value first and a different one second must never alter the returned result.
  let tickerReads = 0
  h.hooks.getPerpAccount = async () => ({
    ...account,
    settle: {
      get ticker () { return tickerReads++ === 0 ? 'USDC' : 'EVIL' },
      decimals: account.settle.decimals,
      balance: account.settle.balance,
    },
  })
  assert.equal((await h.run('getPerpAccount')).result.settle.ticker, 'USDC')
  h.hooks.getPerpAccount = async () => null
  refused(await h.run('getPerpAccount'), 'SEQDEX_FAILED')
  assert.deepEqual([h.shown, h.attention], [[], 0])
})

test('non-plain objects, receipt getter changes and numeric -0 market ids are rejected', async () => {
  const h = await wallet()
  let stateReads = 0
  const baseSwap = h.hooks.dexFillPayLock.confirm
  h.hooks.dexFillPayLock.confirm = async () => ({
    swapId: asset,
    get state () { return stateReads++ === 0 ? 'pending' : 'settled' },
  })
  assert.equal((await h.run('dexFillPayLock')).result.state, 'pending')
  h.hooks.dexFillPayLock.confirm = baseSwap
  for (const method of ['getPerpAccount', 'exitPerpAccount']) {
    for (const bad of [new Date(), new Map(), new Set()]) {
      refused(await h.ask(method, bad), 'INVALID_PARAMS', /^INVALID_PARAMS: /)
    }
  }
  const origPrepare = h.hooks.placePerpOrder.prepare
  h.hooks.placePerpOrder.prepare = async (ctx) => {
    const r = await origPrepare(ctx)
    return { ...r, fills: r.fills.map((f, i) => i === 1 ? { ...f, marketId: -0 } : f) }
  }
  refused(await h.run('placePerpOrder'), 'SEQDEX_FAILED')
  h.hooks.placePerpOrder.prepare = origPrepare
})

test('invalid input reaches neither the wallet nor a dialog', async () => {
  const h = await wallet()
  const bad = async (method, params) => refused(await h.ask(method, params), 'INVALID_PARAMS', /^INVALID_PARAMS: /)
  const AMOUNTS = [undefined, null, 1, 1.1, 1n, NaN, true, [], ['1'], {}, '', ' 1', '1 ', '1\n', '1.0', '1e6', '0x1', '1_000', '01', '-0', '0', '-1', '+1',
    '\u0661', '\uff11', '1\u202e', '\u200b1', '18446744073709551616', '9'.repeat(32), '1'.repeat(100000)]
  for (const v of AMOUNTS) {
    await bad('openPerpAccount', { asset, amount: v })
    await bad('splicePerpAccount', { ...change, direction: 'deposit', amount: v })
    await bad('pledgePerpBtc', { sats: v })
    await bad('dexFillPayLock', { ...spot, takeBase: v, paylock })
    await bad('dexFillPayLock', { ...spot, paylock: { ...paylock, priceSat: v } })
    await bad('placePerpOrder', { ...order, size: v })
    if (v !== '18446744073709551616') await bad('placePerpOrder', { ...order, priced_in: 'USD', price_decimals: 8, price: v })
  }
  for (const v of [undefined, null, 12, [asset], 'btc', 'BTC ', 'oamp:' + asset, asset + 'x', asset + '\n', '0x' + asset.slice(2), asset.slice(1), 'zz'.repeat(32), '\u202e' + asset.slice(1), 'a'.repeat(100000)]) {
    await bad('getFeeCreditStatus', { asset: v })
    await bad('openPerpAccount', { ...change, asset: v })
    await bad('splicePerpAccount', { ...change, direction: 'deposit', asset: v })
    await bad('dexSwapConfidentialBtc', { ...spot, paylock, base: v })
  }
  for (const offerId of ['', 'two\nlines', 'a b', 'a\u202eb', 'a\u2066', 'a\u0000', 'a\u200b', 'é', '<b>', 'x'.repeat(129), 7, null]) await bad('dexFillPayLock', { ...spot, paylock, offerId })
  for (const params of [
    [], 'text', 5, {}, { ...spot }, { ...spot, paylock, quote: asset }, { ...spot, paylock, side: 'BUY' }, { ...spot, paylock, pset: 'data' },
    { ...spot, paylock, paylock_covenant: covenant }, { ...spot, paylock: null }, { ...spot, paylock: [] }, { ...spot, paylock: { ...paylock, feeMode: 'FREE' } },
    { ...spot, paylock: { ...paylock, note: 'x' } }, { ...spot, paylock: { ...paylock, priceSat: '2100000000000001' } },
    { ...spot, side: 'sell', paylock_covenant: covenant }, { ...spot, paylock_covenant: { ...covenant, priceSat: '1001' } },
    { ...spot, paylock_covenant: { ...covenant, priceSatDen: '0' } }, { ...spot, paylock_covenant: { ...covenant, minLot: '1' } },
    { ...spot, paylock_covenant: { ...covenant, minLot: '5000' } }, { ...spot, paylock_covenant: { ...covenant, bond: { asset: 'BTC', atoms: '1' } } },
  ]) await bad('dexFillPayLock', params)
  await bad('dexSwapConfidentialBtc', { ...spot, paylock_covenant: covenant })
  await bad('dexSwapConfidentialBtc', { ...spot, paylock: { ...paylock, feeMode: 'SEQ_DRIP' } })
  for (const patch of [
    { market_id: 0 }, { market_id: 25 }, { market_id: -1 }, { market_id: 1.5 }, { market_id: '1' }, { market_id: NaN }, { market_id: 1n },
    { market_id: -0, priced_in: 'USD', price_decimals: 8 }, { side: 'short' }, { type: 'stop' }, { leverage: 0 }, { leverage: 26 }, { leverage: '10' },
    { leverage: 2.5 }, { price_decimals: 8 }, { priced_in: 'btc' }, { priced_in: asset }, { price: '18446744073709551616' }, { size: '10000000000000001' },
    { rest: true }, { rest: 0 }, { reduce_only: 'false' }, { fills: [ethLeg] }, { digest: commitment },
  ]) await bad('placePerpOrder', { ...order, ...patch })
  for (const direction of ['exit', 'Deposit', null, ['deposit']]) await bad('splicePerpAccount', { ...change, direction })
  for (const sats of ['49999', '2100000000000001']) await bad('pledgePerpBtc', { sats })
  await bad('exitPerpAccount', { wait: 0 })
  await bad('getPerpAccount', { vault_id: vault })
  assert.deepEqual([h.calls, h.shown, h.attention], [[], [], 0])
})

test('a request is read once as plain data', () => {
  let reads = 0
  const params = { asset, get amount () { return reads++ ? '999999' : '5' } }
  assert.deepEqual(normalize('openPerpAccount', params), { asset, amount: '5' })
  assert.equal(reads, 1)
  const invalid = { code: 'INVALID_PARAMS' }
  assert.throws(() => normalize('openPerpAccount', { asset, amount: () => '5' }), invalid)
  assert.throws(() => normalize('openPerpAccount', Object.create({ asset, amount: '5' })), invalid, 'inherited fields do not count')
  assert.throws(() => normalize('openPerpAccount', null), invalid)
  assert.throws(() => normalize('constructor', {}), /unknown method/)
})

test('a wallet quote that differs from the request, or from itself, is refused before the dialog', async () => {
  const h = await wallet()
  const bad = async (method, review, params = ALL[method][0], quoted) => {
    h.quote(method, review, quoted)
    refused(await h.run(method, params), 'SEQDEX_MISMATCH', /\. Nothing was signed\.$/)
  }
  await bad('dexFillPayLock', swap, { ...spot, paylock }, { ...spot, paylock, takeBase: '1' })
  await bad('dexFillPayLock', swap, { ...spot, paylock }, { ...spot, paylock: { ...paylock, priceSat: '1001' } })
  await bad('dexFillPayLock', { ...swap, confidential: true })
  await bad('dexFillPayLock', { ...swap, deadline: 1002 })
  await bad('dexFillPayLock', { ...swap, dripAtoms: '2' })
  await bad('dexFillPayLock', { ...swap, btcFeeSats: '2100000000000000' })
  await bad('dexFillPayLock', { ...swap, deadline: 1013 }, { ...spot, paylock_covenant: covenant })
  await bad('dexSwapConfidentialBtc', swap)
  await bad('openPerpAccount', state)
  await bad('openPerpAccount', SIGNS.openPerpAccount[1], change, { ...change, amount: '12346' })
  await bad('splicePerpAccount', state, SIGNS.splicePerpAccount[0], { ...change, direction: 'deposit' })
  await bad('splicePerpAccount', { ...state, funding_epoch: '18446744073709551615' })
  await bad('pledgePerpBtc', { ...pledge, longstop: 5319 })
  await bad('pledgePerpBtc', { ...pledge, longstop: 5609 })
  await bad('exitPerpAccount', { ...SIGNS.exitPerpAccount[1], fee: { asset, atoms: '-1' } })
  await bad('exitPerpAccount', { ...SIGNS.exitPerpAccount[1], vault_id: 'x' })
  for (const fills of [
    null, [], [ethLeg], [btcLeg, ethLeg], [ethLeg, ethLeg], [ethLeg, btcLeg, btcLeg], [ethLeg, null],
    [ethLeg, { ...btcLeg, delta: '3000000' }], [ethLeg, { ...btcLeg, delta: '-2999999' }], [ethLeg, { ...btcLeg, delta: '0' }],
    [ethLeg, { ...btcLeg, marketId: 2 }], [{ ...ethLeg, delta: '-100000000' }, btcLeg], [{ ...ethLeg, aggressor: 'yes' }, btcLeg],
    [{ ...ethLeg, note: 'x' }, btcLeg],
  ]) await bad('placePerpOrder', { ...trade, fills })
  await bad('placePerpOrder', { ...trade, fee: { asset, atoms: '1200000' } })
  await bad('placePerpOrder', { ...trade, settle_decimals: 7 })
  await bad('placePerpOrder', trade, { ...order, price: '29999999999' })
  await bad('placePerpOrder', trade, { ...order, reduce_only: true })
  await bad('placePerpOrder', { ...trade, state_seq: '18446744073709551615' })
  await bad('placePerpOrder', { ...trade, extra: txid })
  await bad('placePerpOrder', undefined)
  for (const c of [undefined, '', commitment.slice(1)]) {
    h.hooks.openPerpAccount.prepare = async ({ params }) => ({ params, review: SIGNS.openPerpAccount[1], commitment: c })
    refused(await h.run('openPerpAccount'), 'SEQDEX_MISMATCH')
  }
  assert.deepEqual([h.calls, h.shown], [[], []])
})

test('what changes while the dialog is open stops the confirmation', async () => {
  for (const [during, code, why] of [
    [(h, d) => { d.rows[0][1] = 'another site' }, 'SEQDEX_MISMATCH', /differs from the terms shown/],
    [(h, d) => { d.warning = '' }, 'SEQDEX_MISMATCH', /differs from the terms shown/],
    [(h) => { h.unlocked = false }, undefined, LOCKED],
    [(h) => { h.accountsChanged() }, undefined, DISCONNECTED],
  ]) {
    const h = await wallet()
    h.decide = async (d) => { during(h, d); return true }
    refused(await h.run('placePerpOrder'), code, why)
    assert.deepEqual(h.kinds(), ['prepare'])
  }
})

test('a wallet switched under a request is refused, even once the site is connected again', async () => {
  const h = await wallet()
  let answer
  h.hooks.getPerpAccount = () => new Promise((resolve) => { answer = resolve })
  const read = h.run('getPerpAccount')
  await until(() => answer)
  h.accountsChanged()
  assert.equal((await h.ask('connect')).ok, true)
  answer(account)
  refused(await read, 'SEQDEX_MISMATCH', 'The wallet changed. Nothing was signed.')
})

test('one dialog at a time: a second request is quoted only after the first is decided', async () => {
  const h = await wallet()
  let decide
  h.decide = () => new Promise((resolve) => { decide = resolve })
  const first = h.run('placePerpOrder')
  await until(() => decide)
  const second = h.run('openPerpAccount')
  refused(await h.run('openPerpAccount', { asset, amount: '0' }), 'INVALID_PARAMS')
  assert.deepEqual((await h.run('getFeeCreditStatus')).result, credits, 'a read does not wait')
  assert.equal(h.shown.length, 1)
  assert.deepEqual(h.kinds(), ['prepare', 'read'])
  h.decide = async () => true
  decide(false)
  refused(await first, undefined, REJECTED)
  assert.deepEqual((await second).result, { txid })
  assert.equal(h.shown.length, 2)
})

test('the digest binds the page, the normalized request, the quote and the commitment', async () => {
  const h = await wallet()
  const digest = async (params = change, page = PAGE) => { assert.equal((await h.ask('openPerpAccount', params, page)).ok, true); return h.calls.at(-1)[1].digest }
  const first = await digest()
  assert.equal(await digest({ amount: change.amount, asset: asset.toUpperCase() }), first)
  const other = 'https://sequentiatestnet.com/dex/perps.html'
  await h.ask('connect', undefined, other)
  const seen = new Set([first, await digest(change, other), await digest({ asset, amount: '12346' })])
  for (const plan of [{ commitment: txid }, { commitment, review: { ...SIGNS.openPerpAccount[1], margin_usd: '1' } }]) {
    h.hooks.openPerpAccount.prepare = async ({ params }) => ({ params, review: SIGNS.openPerpAccount[1], ...plan })
    seen.add(await digest())
  }
  assert.equal(seen.size, 5)
})

test('wrong receipts and wallet errors never read as success and never carry the wallet’s words', async () => {
  const h = await wallet()
  const unsure = 'The wallet could not confirm the outcome. Check your wallet before trying again.'
  for (const [method, result] of [
    ['placePerpOrder', { ...SIGNS.placePerpOrder[2], ok: false }], ['placePerpOrder', { ...SIGNS.placePerpOrder[2], error: 'private data' }],
    ['placePerpOrder', { filled: '1', state_seq: '8' }], ['placePerpOrder', { filled: order.size, state_seq: '7' }], ['placePerpOrder', undefined],
    ['dexFillPayLock', { state: 'failed', swapId: txid }], ['dexFillPayLock', { state: 'pending' }], ['openPerpAccount', { txid: 'private data' }],
  ]) {
    h.hooks[method].confirm = async () => result
    refused(await h.run(method), 'SEQDEX_FAILED', unsure)
  }
  const fails = (code) => async () => { throw Object.assign(new Error('private data'), { code }) }
  for (const [code, out] of [[undefined, 'SEQDEX_FAILED'], ['INVALID_PARAMS', 'SEQDEX_FAILED'], ['SEQDEX_UNAVAILABLE', 'SEQDEX_UNAVAILABLE'], ['SEQDEX_MISMATCH', 'SEQDEX_MISMATCH']]) {
    h.hooks.exitPerpAccount = { prepare: async ({ params }) => ({ params, review: SIGNS.exitPerpAccount[1], commitment }), confirm: fails(code) }
    h.hooks.pledgePerpBtc.prepare = h.hooks.getPerpAccount = fails(code)
    for (const method of ['exitPerpAccount', 'pledgePerpBtc', 'getPerpAccount']) {
      const a = await h.run(method)
      refused(a, out)
      assert.doesNotMatch(JSON.stringify(a), /private data/)
    }
  }
})

test('an asset name that could mislead the dialog is left out, and the asset id is always there', async () => {
  for (const m of [{ ticker: 'GOLD\u202e', precision: 2 }, { ticker: 'A\nB', precision: 2 }, { ticker: 'G\u200bOLD', precision: 2 }, { ticker: 'G'.repeat(33), precision: 2 },
    { ticker: '?', precision: 0 }, { ticker: 'abababab…', precision: 0, unnamed: true }, { ticker: 'GOLD', precision: -1 }, { ticker: 'GOLD', precision: 1e9 }, { ticker: 5 }, null]) {
    const h = await wallet({ meta: () => m })
    assert.equal((await h.run('openPerpAccount')).ok, true, JSON.stringify(m))
    assert.equal(rowsOf(h.shown[0])['Deposit into vault'], '12345 atoms of ' + asset)
  }
  const h = await wallet({ meta: () => { throw new Error('no record') } })
  await h.run('dexFillPayLock')
  assert.equal(rowsOf(h.shown[0]).Market, 'Sequentia asset / BTC on Bitcoin testnet4')
})

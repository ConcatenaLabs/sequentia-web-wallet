// The user composer's BTC trades against stand-ins of the leaf library, a maker's BTC desk and a
// Bitcoin Lightning wallet: the order of the one hash-lock, and what a ticket counts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createEngine, tradeStateWord, USER_WORDS, forbiddenIn, ownShortMost, refusalMost, refusalLive, refusalAll } from './user-trade.js'
import { MAKER_LOCK_MS, needSeconds, btcTrades } from './user-trade-btc.js'

const X = 'aa'.repeat(32)
const H = 'cd'.repeat(32), P = 'ef'.repeat(32)
const admitted = (pay, receive) => () => ({ pairs: { chains: { g: { pairs: [{ pay, receive, sources: ['btc-gateway'] }] } } }, genesis: 'g' })

function standIn () {
  const s = { calls: [], posts: [], coins: [{ leaf_id: 'c1', asset: X, value: '1000000', state: 'live', expiry: 1790000000 }], receives: {}, pays: {}, ready: false,
    btcPaid: [], invoices: {}, parts: [] }
  const mem = new Map()
  s.store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }
  s.lib = {
    command (cmd, a) {
      s.calls.push(cmd)
      switch (cmd) {
        case 'coins': return s.coins
        case 'plans': return { plans: [] }
        case 'sync': return {}
        case 'participations': return s.parts
        case 'lightning_pay_quote': return { payment_hash: H, asset: X, amount: s.want, fee: '200', margins: '480', spends: String(BigInt(s.want) + 680n),
          gives: ['c1'], change: String(1000000n - BigInt(s.want) - 680n) }
        case 'lightning_pay': {
          const change = String(1000000n - BigInt(s.want) - 680n)
          s.pays[H] = { state: 'paying' }; s.coins[0].state = 'spent'; s.coins.push({ leaf_id: 'chg', asset: X, value: change, state: 'live', expiry: 1790000000 })
          return { change }
        }
        case 'lightning_payments': return s.pays
        case 'lightning_post_preimage': s.posted = a.preimage; return {}
        case 'lightning_receive_quote': return { asset: X, amount: a.amount, fee: '200', value: String(BigInt(a.amount) - 200n), claim_margins: '416', claimed: String(BigInt(a.amount) - 616n) }
        case 'settle_quote': return { asset: X, value: a.value, fee: '3', after: String(BigInt(a.value) - 3n) }
        case 'lightning_receive': s.receives[a.hash] = { state: 'waiting' }; return { invoice: 'lnsqrt-x', fee: '200', value: String(BigInt(a.amount) - 200n) }
        case 'lightning_receives': return s.receives
        case 'lightning_receive_ready':
          assert.equal(a.need_seconds, needSeconds(18))
          return s.ready ? { ready: true } : { ready: false, why: 'the received leaf\'s round is not final' }
        case 'lightning_receive_preimage': s.receives[a.hash].preimage = a.preimage; s.receives[a.hash].state = 'received'; s.receives[a.hash].leaf = 'r1'; s.coins.push({ leaf_id: 'r1', asset: X, value: s.claimed, state: 'live' }); return {}
        case 'quote': return { coins: (a.leaves || []).map((l) => ({ leaf_id: l, fee: '3' })) }
        case 'participate': s.parts = a.leaves.map((l, i) => ({ participation: 'p' + i, state: 'pending' })); return { participations: s.parts }
        default: throw new Error('no command ' + cmd)
      }
    },
  }
  s.fetchJson = async (url, init) => {
    const b = init && init.body ? JSON.parse(init.body) : null
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: 'BTC', want_asset: X, rate_num: '2', rate_den: '1', min_give: '1000', max_give: '1000000' },
      { give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
    s.posts.push([url.split('/v1/btc/')[1], b])
    if (url.endsWith('/v1/btc/firm')) {
      if (b.give_asset === 'BTC') { s.want = String(BigInt(b.give) * 2n); return { swap: 's1', invoice: 'lnsqrt-x', give: b.give, want: s.want, expires_at: 4e9 } }
      return { swap: 's2', invoice: 'lnbcrt-maker', give: b.give, want: String((BigInt(b.give) + 1n) / 2n), expires_at: 4e9 }
    }
    return {}
  }
  s.btc = {
    balance: async () => 500000n,
    invoice: async ({ sats }) => { s.invoices[H] = { sats, status: 'unpaid' }; return { invoice: 'lnbcrt-wallet', payment_hash: H, expires_at: 4e9 } },
    decode: async () => ({ sats: s.makerSats, payment_hash: H, expires_at: 4e9, min_final_cltv: 18 }),
    invoiceStatus: async (h) => (s.invoices[h] && s.invoices[h].status === 'paid' ? { status: 'paid', preimage: P, ...(s.invoices[h].net != null ? { net: s.invoices[h].net, receiveFee: s.invoices[h].receiveFee } : {}) } : { status: 'unpaid' }),
    cancelInvoice: async () => {},
    pay: async ({ invoice }) => { s.btcPaid.push(invoice); return { state: 'complete', preimage: P } },
    payStatus: async () => (s.btcPaid.length ? { state: 'complete', preimage: P } : { state: 'none' }),
  }
  return s
}

test('selling for BTC: the wallet\'s hash, its leaf pays first, and the preimage goes to the operator once the BTC came', async () => {
  const s = standIn()
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.source, 'btc-gateway')
  // 100,340 sat would take 200,680, 680 of fees and 3 to settle the change: sized down to fit.
  assert.equal(q.ticket.amountIn, '200677', 'what leaves the wallet in all: the amount, the fee, the margins and the change\'s settle')
  assert.equal(q.ticket.amountOut, '99997')
  assert.ok(s.posts.some(([p]) => p === 'release'), 'the firm offer that did not fit is released')
  assert.deepEqual(q.ticket.fees, [{ asset: X, atoms: '683' }])
  const firm = s.posts.filter(([p]) => p === 'firm').pop()[1]
  assert.equal(firm.invoice, 'lnbcrt-wallet', 'the maker receives under the wallet\'s own hash')
  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'sent')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'sent', 'nothing settled before the BTC comes')
  s.invoices[H].status = 'paid'
  s.invoices[H].net = '98997'
  s.invoices[H].receiveFee = '1000'
  r = await eng.advance(eng.records()[0])
  assert.equal(s.posted, P, 'the preimage is handed to the operator, so the wallet\'s payment settles')
  assert.equal(r.state, 'sent')
  s.pays[H].state = 'paid'
  r = await eng.advance(eng.records()[0])
  assert.ok(r.settle, 'the change the payment left is asked into the next round')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
  assert.equal(r.btcNet, '98997')
  assert.equal(r.btcReceiveFee, '1000')
})

test('buying with BTC: the maker\'s hash, its leaf first, and the BTC paid only once the wallet\'s leaf is held for good', async () => {
  const s = standIn()
  s.makerSats = 50000n
  s.claimed = String(100000n - 616n)
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.amountIn, '50000')
  assert.equal(q.ticket.amountOut, String(100000n - 616n - 3n), 'the amount less the receive fee, the claim\'s margins and the settle fee')
  assert.deepEqual(q.ticket.fees, [{ asset: X, atoms: '619' }])
  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'waiting', 'nothing of the wallet\'s has left yet')
  assert.ok(s.posts.some(([p, b]) => p === 'lock' && b.invoice === 'lnsqrt-x'), 'the maker is asked to lock first')
  s.receives[H].state = 'issuing'
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'waiting'); assert.equal(s.btcPaid.length, 0, 'no BTC before the leaf is final')
  s.ready = true
  r = await eng.advance(eng.records()[0])
  assert.equal(s.btcPaid.length, 1)
  assert.equal(r.preimage, P)
  r = await eng.advance(eng.records()[0])
  assert.ok(r.settle, 'the claimed coin goes into the next round')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

// The library can make a spent coin live again (a plan's step that did not happen: store.rs
// unspend_coin) or a lost one (a round final again: plan.rs revive_step_leaf). A trade still under
// way counts what came back from the coins it did not hold before, so a coin spent at the approval
// and live again by then is never taken for what the trade got back (#777 review).
test('selling for BTC, returned: a coin of the asset paid, spent at the approval and live again since, is not counted as what came back', async () => {
  const s = standIn()
  s.coins.push({ leaf_id: 'old', asset: X, value: '5000', state: 'spent', expiry: 1790000000 })
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.ok(q.ok, q.why)
  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'sent')
  assert.ok(eng.records()[0].before.includes('old'), 'the unfinished trade keeps the spent coin among what the wallet held')
  // The plan that spent it did not happen: it is live again. Then the maker never pays: the
  // payment fails back, its leaf home less its margins (480).
  s.coins.find((c) => c.leaf_id === 'old').state = 'live'
  s.pays[H].state = 'returned'
  s.coins.push({ leaf_id: 'ret', asset: X, value: String(BigInt(s.want) + 200n), state: 'live', expiry: 1790000000 })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned')
  assert.deepEqual(r.feesPaid, [{ asset: X, atoms: '480' }], 'the margins lost, not hidden by the coin made live again')
  assert.notEqual(tradeStateWord(r), USER_WORDS.returned, 'the row names the fees paid')
})

test('buying with BTC: a maker that never locks leaves nothing moved', async () => {
  const s = standIn()
  s.makerSats = 50000n
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  await eng.confirm(q.choice, q.ticket)
  s.receives[H].state = 'failed'
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned'); assert.equal(s.btcPaid.length, 0)
})

test('a wallet with no Bitcoin Lightning is offered no BTC trade', async () => {
  const s = standIn()
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: null })
  assert.equal((await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })).why, 'no-funds')
  const e2 = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: null })
  assert.equal((await e2.quote({ payAsset: X, receiveAsset: 'BTC', amount: '50000' })).why, 'not-offered')
})

test('buying with BTC: a maker that refuses to lock at first leaves the trade under way, not returned', async () => {
  const s = standIn()
  s.makerSats = 50000n
  s.claimed = String(100000n - 616n)
  let refuse = true, locks = 0
  const fetchJson = s.fetchJson
  s.fetchJson = async (url, init) => {
    if (url.endsWith('/v1/btc/lock')) locks++
    if (url.endsWith('/v1/btc/lock') && refuse) { refuse = false; throw new Error('refused: the payment\'s spends changed since it was shown') }
    return fetchJson(url, init)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  const r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'waiting', 'the receive is asked: the trade is under way')
  await eng.advance(eng.records()[0])
  assert.equal(locks, 2, 'the lock is asked for again as the trade is followed')
})

test('buying with BTC: an operator that does not answer the readiness check is asked again; only a refusal returns the trade', async () => {
  const s = standIn()
  s.makerSats = 50000n
  const orig = s.lib.command.bind(s.lib)
  let mode = 'unreachable'
  s.lib.command = (cmd, a) => {
    if (cmd === 'lightning_receive_ready' && mode) {
      const e = new Error(mode === 'refused' ? 'refused: the leaf must start home in 10 s' : 'cannot reach the operator: info'); e.kind = mode; throw e
    }
    return orig(cmd, a)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  await eng.confirm(q.choice, q.ticket)
  s.receives[H].state = 'issuing'
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'waiting', 'an operator that did not answer is asked again')
  mode = 'refused'
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned'); assert.equal(s.btcPaid.length, 0)
})

test('buying with BTC: a maker that never pays its side in is given up on after the wait, nothing paid', async () => {
  const s = standIn()
  s.makerSats = 50000n
  let t = 1_000_000
  const posts = []
  const fetchJson = s.fetchJson
  s.fetchJson = async (url, init) => { posts.push(url.split('/v1/')[1]); return fetchJson(url, init) }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc, now: () => t })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  await eng.confirm(q.choice, q.ticket)
  // The maker answers the lock and never pays: the receive stays waiting.
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'waiting')
  t += MAKER_LOCK_MS
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned'); assert.equal(s.btcPaid.length, 0, 'no BTC paid')
  assert.ok(posts.includes('btc/release'), 'the maker is told to let its offer go')
})

// A purchase whose asset became final only after the maker's invoice ran out (a parent-chain split
// held finality for hours): the maker renews the invoice under the same hash, or the trade comes back.
async function boughtPastTheInvoice (renew) {
  const s = standIn()
  s.makerSats = 50000n
  s.claimed = String(100000n - 616n)
  const ran = Math.floor(Date.now() / 1000) - 60
  s.btc.decode = async (inv) => inv === 'lnbcrt-maker-2' ? { sats: s.makerSats, payment_hash: renew === 'other-hash' ? 'ab'.repeat(32) : H, expires_at: 4e9, min_final_cltv: 18 }
    : { sats: s.makerSats, payment_hash: H, expires_at: s.expired ? ran : 4e9, min_final_cltv: 18 }
  const fetch0 = s.fetchJson
  s.fetchJson = async (url, init) => {
    if (url.endsWith('/v1/btc/invoice')) { s.posts.push(['invoice', JSON.parse(init.body)]); if (!renew) throw new Error('404 no such path'); return { swap: 's2', invoice: 'lnbcrt-maker-2' } }
    return fetch0(url, init)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  assert.ok(q.ok, q.why)
  await eng.confirm(q.choice, q.ticket)
  s.receives[H].state = 'issuing'
  s.expired = true
  s.ready = true
  const r = await eng.advance(eng.records()[0])
  return { s, r }
}

test('buying with BTC: an invoice that ran out while the asset became final is renewed under the same hash and paid', async () => {
  const { s, r } = await boughtPastTheInvoice('same')
  assert.deepEqual(s.posts.find(([p]) => p === 'invoice')[1], { swap: 's2' })
  assert.deepEqual(s.btcPaid, ['lnbcrt-maker-2'], 'the renewed invoice is paid, never the one that ran out')
  assert.equal(r.preimage, P)
})

test('buying with BTC: a maker that renews no invoice leaves the trade returned, nothing paid, and the row says why', async () => {
  const { s, r } = await boughtPastTheInvoice(null)
  assert.equal(r.state, 'returned'); assert.equal(r.whyKind, 'lapsed')
  assert.deepEqual(s.btcPaid, [])
  assert.equal(tradeStateWord(r), USER_WORDS.returnedLapsed)
  assert.deepEqual(forbiddenIn(USER_WORDS.returnedLapsed), [])
})

test('buying with BTC: a renewed invoice under another hash is not paid', async () => {
  const { s, r } = await boughtPastTheInvoice('other-hash')
  assert.equal(r.state, 'returned'); assert.deepEqual(s.btcPaid, [])
})

// Ambra #162: BTC held at the wallet's address and none on the ark is never "You have no BTC": the
// wallet moves what the trade needs and says so.
test('BTC at the address and none on the ark: moved for the trade, never no-funds', async () => {
  const s = standIn()
  const moved = []
  const empty = { ...s.btc, balance: async () => 0n }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: empty,
    btcAtAddress: () => 17700000000n, btcMove: (n) => moved.push(n) })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  assert.equal(q.why, 'btc-moving')
  assert.deepEqual(moved, [50000n])
  assert.equal(USER_WORDS.btcMoving(2), 'Your BTC is being moved so it can be traded. It is ready after 2 Bitcoin blocks. Nothing has moved yet.')
  const none = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: empty,
    btcAtAddress: () => 0n, btcMove: (n) => moved.push(n) })
  assert.equal((await none.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })).why, 'no-funds')
})

test('buying with BTC: the claimed coin is settled even when the claim came out below the quote', async () => {
  const s = standIn()
  s.makerSats = 50000n
  // The operator's fee rates rose between the ticket and the claim: the claim's margins took 7
  // atoms more than the quote said, so no coin has the quoted value.
  s.claimed = String(100000n - 616n - 7n)
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  assert.ok(q.ok, q.why)
  await eng.confirm(q.choice, q.ticket)
  s.receives[H].state = 'issuing'; s.ready = true
  await eng.advance(eng.records()[0])
  let r = await eng.advance(eng.records()[0])
  assert.ok(r.settle, 'the coin the claim made goes into the next round')
  assert.deepEqual(r.settle.coins, ['r1'])
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

// A stand-in whose claim lands as `land` leaves the claimed coin, once the library has had it.
function claimedThen (land) {
  const s = standIn()
  s.makerSats = 50000n
  s.claimed = String(100000n - 616n)
  const inner = s.lib.command
  s.lib.command = (cmd, a) => {
    const r = inner(cmd, a)
    if (cmd === 'lightning_receive_preimage') land(s, s.coins.find((x) => x.leaf_id === 'r1'))
    return r
  }
  return s
}

async function bought (s) {
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '50000' })
  assert.ok(q.ok, q.why)
  await eng.confirm(q.choice, q.ticket)
  s.receives[H].state = 'issuing'; s.ready = true
  await eng.advance(eng.records()[0])
  return eng
}

test('buying with BTC: a claimed coin the library gave up to a refresh is settled by that refresh', async () => {
  const PID = '9a'.repeat(32)
  // The library's refresh of received coins takes the claimed coin as soon as it lands.
  const s = claimedThen((s, c) => { c.state = 'given'; c.note = 'participation ' + PID; s.parts = [{ participation: PID, state: 'pending' }] })
  const eng = await bought(s)
  let r = await eng.advance(eng.records()[0])
  assert.deepEqual(r.settle, { coins: ['r1'], participations: [PID] }, 'the refresh that took the coin is followed')
  assert.ok(!s.calls.includes('participate'), 'no round of its own is asked for the coin')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'sent', 'waiting while the refresh waits')
  // The refresh is taken back (the operator kept it waiting): the coin is live again, and settled
  // in a round of the trade's own.
  s.parts[0].state = 'void'
  const c = s.coins.find((x) => x.leaf_id === 'r1'); c.state = 'live'; c.note = ''
  r = await eng.advance(eng.records()[0])
  r = await eng.advance(eng.records()[0])
  assert.deepEqual(r.settle && r.settle.coins, ['r1'])
  assert.ok(s.calls.includes('participate'), 'a round of the trade\'s own')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

test('buying with BTC: a claimed coin already spent by its released refresh is settled', async () => {
  const PID = '7b'.repeat(32)
  const s = claimedThen((s, c) => {
    c.state = 'spent'; c.spent_by = 'participation ' + PID
    s.parts = [{ participation: PID, state: 'released', new_leaves: [{ state: 'live' }] }]
  })
  const eng = await bought(s)
  let r = await eng.advance(eng.records()[0])
  if (r.state !== 'settled') r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
  assert.ok(!s.calls.includes('participate'))
})

test('buying with BTC: a claimed coin paid on out of round leaves nothing to settle', async () => {
  const s = claimedThen((s, c) => { c.state = 'spent'; c.spent_by = 'transfer ' + 'ab'.repeat(32) })
  const eng = await bought(s)
  let r = await eng.advance(eng.records()[0])
  if (r.state !== 'settled') r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
  assert.ok(!s.calls.includes('participate'))
})

// The trade after a purchase or a sale often pays at once on what the trade brought (sequentia-
// testnet-ops#98: the check's next trade spent the claimed coin and the sale's change 41 s after
// the claim). The settle is done all the same, and a trade must never wait on it forever.
test('buying with BTC: a settle round released after the next trade paid on its new leaf is settled', async () => {
  const s = claimedThen(() => {})
  const eng = await bought(s)
  let r = await eng.advance(eng.records()[0])
  assert.ok(r.settle, 'the claimed coin goes into the next round')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'spent' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled', 'released, its new leaf already paid on by the next trade: settled')
})

test('buying with BTC: a settle participation the library no longer lists is asked again, and a coin paid on meanwhile settles it', async () => {
  const s = claimedThen(() => {})
  const eng = await bought(s)
  let r = await eng.advance(eng.records()[0])
  assert.ok(r.settle)
  s.parts = []
  const c = s.coins.find((x) => x.leaf_id === 'r1'); c.state = 'spent'; c.spent_by = 'transfer ' + 'ab'.repeat(32)
  r = await eng.advance(eng.records()[0])
  assert.equal(r.settle, null, 'a participation the library does not list is not waited on')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

async function sold (s) {
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.ok(q.ok, q.why)
  await eng.confirm(q.choice, q.ticket)
  s.invoices[H].status = 'paid'
  await eng.advance(eng.records()[0])
  s.pays[H].state = 'paid'
  return eng
}

test('selling for BTC: the change is named by its id, and settled once the next trade has paid on it', async () => {
  const s = standIn()
  const inner = s.lib.command
  s.lib.command = (cmd, a) => { const r = inner(cmd, a); return cmd === 'lightning_pay' ? { ...r, transfer: { transfer_id: 't1', outputs: ['htlc1', 'chg'] } } : r }
  const eng = await sold(s)
  assert.equal(eng.records()[0].settleTargets[0].leaf_id, 'chg', 'the change coin named by the payment\'s transfer')
  const c = s.coins.find((x) => x.leaf_id === 'chg'); c.state = 'spent'; c.spent_by = 'transfer ' + 'ab'.repeat(32)
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled', 'the change paid on by the next trade leaves nothing to settle')
  assert.ok(!s.calls.includes('participate'))
})

test('selling for BTC: from a library that names no change coin, change paid on by the next trade settles the sale', async () => {
  const s = standIn()
  const eng = await sold(s)
  assert.equal(eng.records()[0].settleTargets[0].leaf_id, undefined)
  const c = s.coins.find((x) => x.leaf_id === 'chg'); c.state = 'spent'; c.spent_by = 'transfer ' + 'ab'.repeat(32)
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

test('selling for BTC: what the payment spends changed since the ticket was shown: nothing is paid, the price is asked again (TR1)', async () => {
  const s = standIn()
  const inner = s.lib.command
  s.lib.command = (cmd, a) => { if (cmd === 'lightning_pay') throw new Error('refused: the payment\'s spends changed since it was shown: it is now 200700; nothing is signed'); return inner(cmd, a) }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.ok(q.ok, q.why)
  const released = s.posts.filter(([p]) => p === 'release').length
  await assert.rejects(eng.confirm(q.choice, q.ticket), (e) => e.code === 'lapsed')
  assert.deepEqual(eng.records(), [], 'nothing was tried, so no trade is listed')
  assert.ok(s.posts.filter(([p]) => p === 'release').length > released, 'the maker\'s offer is let go')
})

test('selling for BTC: the wallet\'s own coins falling short is said as such, never "nobody could confirm a price" (#666)', async () => {
  const s = standIn()
  const lib = s.lib
  const short = { command (cmd, a) {
    if (cmd === 'lightning_pay_quote') throw new Error('refused: the wallet holds 999647047 of asset ' + X + ' in live coins, and paying 999931875 takes 999932651 with the margins its transactions leave for their fees')
    return lib.command(cmd, a)
  } }
  const eng = createEngine({ leaves: short, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.equal(q.ok, false)
  // Nothing more of it is on its way: what can be traded now, the library's own figure.
  assert.equal(q.why, 'own-short', 'the wallet\'s own shortfall: ' + q.why)
  assert.equal(q.most, String(999931875n - (999932651n - 999647047n)))
  assert.ok(s.posts.some(([p]) => p === 'release'), 'the maker\'s offer is released')
  const w = USER_WORDS.ownShort('9.99646271 X')
  assert.equal(w, 'You can trade up to 9.99646271 X now: the fees of this trade come out of what you hold. Nothing has moved.')
  assert.ok(!/try again|nobody|something went wrong/i.test(w))
})

test('the wallet\'s own refusals, as the library words them, give what can be traded now (#666)', () => {
  // As recorded on the testnet (2026-11-12 07:32 UTC): short with the margins, then change below the smallest leaf.
  assert.equal(ownShortMost('refused: the wallet holds 983379745 of asset ' + X + ' in live coins, and paying 999964423 takes 999965503 with the margins its transactions leave for their fees', 999964423n),
    999964423n - (999965503n - 983379745n))
  assert.equal(ownShortMost('refused: the change would be below the operator\'s smallest leaf in asset ' + X + ' (1000000 atoms): pay a little less, or that much more', 983000000n), 982000000n)
  assert.equal(ownShortMost('refused: the server is busy', 1000n), null)
})

test('the wallet\'s own shortfall while more of it is on its way: settled first, then the whole amount (#666)', async () => {
  const s = standIn()
  const lib = s.lib
  const short = { command (cmd, a) {
    if (cmd === 'lightning_pay_quote') throw new Error('refused: the wallet holds 999647047 of asset ' + X + ' in live coins, and paying 999931875 takes 999932651 with the margins its transactions leave for their fees')
    return lib.command(cmd, a)
  } }
  const eng = createEngine({ leaves: short, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc, held: () => 5_000_000_000n })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  // Answered with the engine's ticket to wait and go (#565), never a refusal.
  assert.ok(q.ok && q.ticket.indicative, JSON.stringify(q))
  assert.equal(q.ticket.amountIn, '200680', 'the whole amount')
})

test('the wallet\'s own refusal carries what can be traded now as a value: the page takes it, never its words (#666)', async () => {
  // The library's refusal with its figures (`most`, `live`): they are the ones taken, whatever the words say.
  const e = Object.assign(new Error('refused: the wallet holds 999647047 of asset ' + X + ' in live coins, and paying 999931875 takes 999932651 with the margins its transactions leave for their fees'),
    { kind: 'refused', most: '998646271', all: '999646271', live: '999647047' })
  // The library's `most` is the ceiling below which every amount pays (what it holds less the margins and
  // the smallest coin of 1,000,000); the words give only the exact amount that empties the coins (`all`).
  assert.equal(refusalMost(e, 999931875n), 998646271n)
  assert.equal(refusalLive(e), 999647047n)
  // The change's refusal, its figure only.
  const c = Object.assign(new Error('refused: the change would be below the operator\'s smallest leaf in asset ' + X + ' (1000000 atoms): pay a little less, or that much more'),
    { kind: 'refused', most: '982400000', all: '983400000' })
  // Change of 400,000 under a smallest coin of 1,000,000: the ceiling is 982,400,000, above the words' 982,000,000.
  assert.equal(refusalMost(c, 983000000n), 982400000n)
  assert.equal(refusalLive(c), null)
  // A library that does not carry them yet: read from its words, as before.
  assert.equal(refusalMost({ message: c.message }, 983000000n), 982000000n)
  assert.equal(refusalMost({ message: 'refused: the server is busy' }, 1000n), null)
  // The page's error from the library keeps both figures.
  const { LeafError } = await import('./leaves.js')
  const le = new LeafError({ kind: 'refused', message: e.message, asset: X, most: '999640000', live: '999647047' })
  assert.deepEqual([le.most, le.live], ['999640000', '999647047'])
  // Through the engine: the quote's `most` is the library's value.
  const s = standIn()
  const lib = s.lib
  const short = { command (cmd, a) { if (cmd === 'lightning_pay_quote') throw e; return lib.command(cmd, a) } }
  const eng = createEngine({ leaves: short, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.equal(q.why, 'own-short', q.why)
  assert.equal(q.most, '998646271', 'the library\'s figure, not one read out of its words (' + String(999931875n - (999932651n - 999647047n)) + ')')
  // With what emptying the coins pays in all, above it: the library's `all` plus the margins its
  // words name (999932651 - 999931875 = 776), the person's figure being all-in.
  assert.equal(q.all, '999647047')
  assert.equal(refusalAll(e), 999646271n)
  assert.equal(refusalAll({ message: e.message }), null, 'never read out of the words')
  const le2 = new LeafError({ kind: 'refused', message: e.message, most: '1', all: '2' })
  assert.equal(le2.all, '2')
})

for (const shown of [900000n, 1000000n, 2000000n]) test(`dust refusal with balance ${shown}`, async () => {
  const s = standIn()
  const leaves = { command (cmd, a) {
    if (cmd === 'lightning_pay_quote') throw new Error("refused: the change would be below the operator's smallest leaf in asset " + X + ' (1000 atoms): pay a little less, or that much more')
    return s.lib.command(cmd, a)
  } }
  const eng = createEngine({ leaves, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc, held: () => shown })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  if (shown > 1000000n) assert.ok(q.ok && q.ticket.indicative, JSON.stringify(q))
  else assert.equal(q.why, 'own-short')
})

for (const freshMatches of [true, false]) test(`BTC moved book refresh matches=${freshMatches}`, async () => {
  const s = standIn()
  let reads = 0
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/quotes')) {
      reads++
      return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: reads > 1 && freshMatches ? '2' : '1', rate_den: '1', min_give: '1000', max_give: '1000000' }] }
    }
    if (url.endsWith('/v1/btc/firm')) {
      const b = JSON.parse(init.body)
      s.makerSats = String(BigInt(b.give) * 2n)
      return { swap: 'moved', invoice: 'lnbcrt-maker', give: b.give, want: s.makerSats, expires_at: 4e9 }
    }
    return s.fetchJson(url, init)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '100000' })
  assert.equal(reads, 2, 'one initial book and exactly one refresh across retries')
  assert.equal(q.ok, freshMatches, q.why)
  if (q.ok) assert.ok(BigInt(q.ticket.amountIn) <= 100000n)
})

test('dust refusal settles first with the exact live held balance', async () => {
  const { readFile, writeFile, unlink } = await import('node:fs/promises')
  const url = new URL('./.d87-quote-held-test.mjs', import.meta.url)
  const source = await readFile(new URL('./user-trade.js', import.meta.url), 'utf8')
  await writeFile(url, source.replace('return { quote: personWaits(quote),', 'return { quote: quoteHeld,'))
  try {
    const { createEngine: rawEngine } = await import(url.href)
    const s = standIn()
    const leaves = { command (cmd, a) {
      if (cmd === 'lightning_pay_quote') throw new Error("refused: the change would be below the operator's smallest leaf in asset " + X + ' (1000 atoms): pay a little less, or that much more')
      return s.lib.command(cmd, a)
    } }
    const eng = rawEngine({ leaves, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store, btc: s.btc, held: () => 2000000n })
    assert.deepEqual(await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' }),
      { ok: false, why: 'settle-first', payAsset: X, coins: [], held: '1000000' })
  } finally { await unlink(url) }
})

// A price that lapses before anything is signed leaves no trace of a trade: the maker's offer and
// the wallet's invoice are let go, and no "Returned: nothing traded." row is made.
async function btcQuote (dir) {
  const s = standIn()
  const cancelled = []
  s.btc.cancelInvoice = async (h) => { cancelled.push(h) }
  if (dir === 'buy') s.makerSats = '100000'
  const pair = dir === 'sell' ? [X, 'BTC'] : ['BTC', X]
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(...pair), store: s.store, btc: s.btc })
  const q = await eng.quote({ payAsset: pair[0], receiveAsset: pair[1], amount: dir === 'sell' ? '200680' : '100000' })
  assert.ok(q.ok, q.why)
  const releases = () => s.posts.filter(([p]) => p === 'release').length
  return { s, eng, q, cancelled, releases }
}
const changedSince = (s) => {
  const inner = s.lib.command
  s.lib.command = (cmd, a) => { if (cmd === 'lightning_pay') throw new Error('refused: the payment\'s spends changed since it was shown: it is now 200700; nothing is signed'); return inner(cmd, a) }
}

for (const dir of ['sell', 'buy']) {
  test(`a firm BTC offer that ran out before a fresh confirm (${dir}) leaves no record`, async () => {
    const { s, eng, q, cancelled, releases } = await btcQuote(dir)
    q.choice.btc.offer.expires_at = 1
    const before = releases()
    cancelled.length = 0   // the quote's own, sizing down
    await assert.rejects(eng.confirm(q.choice, q.ticket), (e) => e.code === 'lapsed')
    assert.deepEqual(eng.records(), [])
    assert.equal(releases(), before + 1, 'the maker\'s offer is let go, once')
    assert.deepEqual(cancelled, dir === 'sell' ? [H] : [])
    assert.ok(!s.calls.includes('lightning_pay') && !s.calls.includes('lightning_receive'))
  })
}

test('selling for BTC: a payment that changed since it was shown releases the offer and the invoice, once each', async () => {
  const { s, eng, q, cancelled, releases } = await btcQuote('sell')
  changedSince(s)
  const before = releases()
  cancelled.length = 0   // the quote's own, sizing down
  await assert.rejects(eng.confirm(q.choice, q.ticket), (e) => e.code === 'lapsed')
  assert.deepEqual(eng.records(), [])
  assert.equal(releases(), before + 1)
  assert.deepEqual(cancelled, [H])
})

for (const how of ['expired', 'changed since it was shown']) {
  test(`a trade confirmed before is left as it was when its new BTC price is ${how}`, async () => {
    const { s, eng, q } = await btcQuote('sell')
    const prior = { id: 'p1', at: Date.now(), source: 'btc-gateway', state: 'repricing', repriceSince: Date.now(), ticket: q.ticket, accepted: q.ticket }
    const key = 'swk.usertrade.default'
    s.store.setItem(key, JSON.stringify([prior]))
    assert.deepEqual(eng.records(), [prior], 'the store under test is the engine\'s')
    if (how === 'expired') q.choice.btc.offer.expires_at = 1; else changedSince(s)
    await assert.rejects(eng.confirm(q.choice, q.ticket, structuredClone(prior)), (e) => e.code === 'lapsed')
    assert.deepEqual(eng.records(), [prior])
  })
}

test('buying with BTC: a receive that changed since it was shown is a price no longer held', async () => {
  for (const how of ['another fee', 'refused']) {
    const { s, eng, q, releases } = await btcQuote('buy')
    const inner = s.lib.command
    s.lib.command = (cmd, a) => {
      if (cmd !== 'lightning_receive') return inner(cmd, a)
      if (how === 'refused') throw new Error('refused: the receive changed since it was shown')
      return { ...inner(cmd, a), fee: '201' }
    }
    const before = releases()
    await assert.rejects(eng.confirm(q.choice, q.ticket), (e) => e.code === 'lapsed', how)
    assert.deepEqual(eng.records(), [], how)
    assert.equal(releases(), before + 1, how)
    assert.equal(s.btcPaid.length, 0)
  }
})

test('selling for BTC: a wallet switched while the payment waits cancels the invoice where it was made', async () => {
  const s = standIn()
  let tag = 'a'
  const cancelled = { a: [], b: [] }
  const adapter = (w) => ({ ...s.btc, cancelInvoice: async (h) => { cancelled[w].push(h) } })
  const adapters = { a: adapter('a'), b: adapter('b') }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store,
    tag: () => tag, get btc () { return adapters[tag] } })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.ok(q.ok, q.why)
  cancelled.a.length = 0
  const inner = s.lib.command
  s.lib.command = (cmd, a) => { if (cmd === 'lightning_pay') { tag = 'b'; throw new Error('refused: the payment\'s spends changed since it was shown') } return inner(cmd, a) }
  await assert.rejects(eng.confirm(q.choice, q.ticket), (e) => e.code === 'lapsed')
  assert.deepEqual(cancelled, { a: [H], b: [] })
  assert.deepEqual(JSON.parse(s.store.getItem('swk.usertrade.a')), [])
  assert.equal(s.store.getItem('swk.usertrade.b'), null)
})

// A desk whose price moves between its quotes and its firm offer (ambra #126): each rate is atoms
// of the asset paid per unit received, [num, den]; the lists are answered in turn, the last for
// good. `again(n)`, when given, answers the second reading of the quotes in place of the desk.
function movingDesk (dir, { quoteRates, firmRates, again = null }) {
  const s = standIn()
  s.reads = 0; s.firms = 0; s.made = []; s.cancelled = []; s.payQuote = {}
  const at = (l, i) => l[Math.min(i, l.length - 1)]
  const ceil = (a, b) => (a + b - 1n) / b
  s.level = ([n, d], extra = {}) => ({ give_asset: dir === 'sell' ? 'BTC' : X, want_asset: dir === 'sell' ? X : 'BTC', rate_num: String(n), rate_den: String(d), min_give: '1000', max_give: '1000000', ...extra })
  const hashOf = (i) => i.toString(16).padStart(64, '0')
  s.btc.invoice = async () => { const h = hashOf(s.made.length + 1); s.made.push(h); return { invoice: 'lnbcrt-wallet', payment_hash: h, expires_at: 4e9 } }
  s.btc.cancelInvoice = async (h) => { s.cancelled.push(h) }
  const inner = s.lib.command
  s.lib.command = (cmd, a) => { const r = inner(cmd, a); return cmd === 'lightning_pay_quote' ? { ...r, payment_hash: s.made.at(-1), ...s.payQuote } : r }
  s.fetchJson = async (url, init) => {
    if (url.endsWith('/v1/quotes')) {
      const rate = at(quoteRates, s.reads)
      if (s.reads > 0) s.signal = init && init.signal
      if (s.reads++ > 0 && again) return again(s)
      return { quotes: [s.level(rate)] }
    }
    const b = JSON.parse(init.body), path = url.split('/v1/btc/')[1]
    s.posts.push([path, b])
    if (path !== 'firm') return {}
    const [n, d] = at(firmRates, s.firms++)
    const cost = String(ceil(BigInt(b.give) * BigInt(n), BigInt(d)))
    if (b.give_asset === 'BTC') { s.want = cost; return { swap: 's' + s.firms, invoice: 'lnsqrt-x', give: b.give, want: cost, expires_at: 4e9 } }
    s.makerSats = cost
    return { swap: 's' + s.firms, invoice: 'lnbcrt-maker', give: b.give, want: cost, expires_at: 4e9 }
  }
  s.released = () => s.posts.filter(([p]) => p === 'release').length
  s.asked = () => s.posts.filter(([p]) => p === 'firm').map(([, b]) => BigInt(b.give))
  return s
}

// Selling: 2 atoms for a sat, then more. Buying: 0.5 sat for an atom, then dearer.
const MOVES = { sell: [[2, 1], [21, 10], [22, 10]], buy: [[1, 2], [51, 100], [52, 100]] }
function askDesk (s, dir, more = {}) {
  const pair = dir === 'sell' ? [X, 'BTC'] : ['BTC', X]
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(...pair), store: s.store, btc: s.btc, ...more })
  return eng.quote({ payAsset: pair[0], receiveAsset: pair[1], amount: dir === 'sell' ? '200000' : '50000' })
}
function allLetGo (s, q) {
  assert.equal(q.ok, false, JSON.stringify(q.ticket))
  assert.equal(q.why, 'no-firm-offer')
  assert.ok(s.firms > 0)
  assert.equal(s.released(), s.firms, 'every firm offer is released')
  assert.deepEqual(s.cancelled, s.made, 'every invoice is cancelled')
}

test('selling for BTC: the price moves before the firm offer: quotes read once again, the resize held to the new level', async () => {
  const [was, now] = MOVES.sell
  const s = movingDesk('sell', { quoteRates: [was, now], firmRates: [now] })
  const q = await askDesk(s, 'sell')
  assert.ok(q.ok, q.why)
  assert.equal(s.reads, 2)
  // 100,000 sat take 210,000 and 680 of fees and 3 to settle: the excess is sized off at the new rate.
  assert.deepEqual(s.asked(), [100000n, 100000n - (10683n * 10n + 20n) / 21n - 1n])
  assert.ok(BigInt(q.ticket.amountIn) <= 200000n)
  assert.equal(s.released(), 1)
  assert.deepEqual(s.cancelled, s.made.slice(0, -1), 'only the invoice of the offer taken is kept')
  assert.deepEqual([q.choice.entry.rateNum, q.choice.entry.rateDen], [21n, 10n], 'the ticket\'s level is the one read again')
})

test('the candidate carries the level read again, its bounds too, on both sides', async () => {
  for (const dir of ['sell', 'buy']) {
    const [was, now] = MOVES[dir]
    const s = movingDesk(dir, { quoteRates: [was], firmRates: [now], again: (d) => ({ quotes: [d.level(now, { min_give: '2000', max_give: '900000' })] }) })
    const q = await askDesk(s, dir)
    assert.ok(q.ok, dir + ' ' + q.why)
    const e = q.choice.entry
    assert.deepEqual([e.rateNum, e.rateDen, e.minReceive, e.maxReceive], [BigInt(now[0]), BigInt(now[1]), 2000n, 900000n], dir)
    assert.equal(e.raw.rate_num, String(now[0]), dir)
  }
})

test('selling for BTC: a desk over even its new quotes is refused and let go of', async () => {
  const [was, now, dearer] = MOVES.sell
  const s = movingDesk('sell', { quoteRates: [was, now], firmRates: [dearer] })
  allLetGo(s, await askDesk(s, 'sell'))
  assert.equal(s.reads, 2, 'read again once in a price')
})

for (const [what, over] of [['hash', { payment_hash: 'ab'.repeat(32) }], ['asset', { asset: 'bb'.repeat(32) }], ['amount', { amount: '1' }]]) {
  test(`selling for BTC: an invoice of another ${what} is refused without reading the quotes again`, async () => {
    const [was, now] = MOVES.sell
    const s = movingDesk('sell', { quoteRates: [was, now], firmRates: [now] })
    s.payQuote = over
    allLetGo(s, await askDesk(s, 'sell'))
    assert.equal(s.reads, 1)
    assert.ok(s.made.length > 0)
  })
}

for (const dir of ['sell', 'buy']) {
  const [was, now] = MOVES[dir]
  const moved = (again) => movingDesk(dir, { quoteRates: [was], firmRates: [now], again })

  test(`${dir}: quotes that stall are given up on at the price's deadline`, async () => {
    const s = moved(() => new Promise(() => {}))
    let timer
    const q = await Promise.race([askDesk(s, dir, { quoteFirmMs: 300, btcOnlyFirmMs: 300, quoteReadMs: 60000 }),
      new Promise((resolve) => { timer = setTimeout(resolve, 5000, 'still waiting') })])
    clearTimeout(timer)
    assert.notEqual(q, 'still waiting')
    // The quote itself may answer at its deadline just before the letting go.
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(q.ok, false)
    assert.equal(s.reads, 2)
    assert.equal(s.signal.aborted, true, 'the read given up on is aborted')
    assert.equal(s.firms, 1)
    assert.equal(s.released(), 1)
    assert.deepEqual(s.cancelled, s.made)
  })

  for (const [what, again] of [
    ['no quotes', () => ({ quotes: [] })],
    ['nothing', () => null],
    ['an error', () => { throw new Error('down') }],
    ['a zero rate', (s) => ({ quotes: [s.level([0, 1])] })],
    ['a zero denominator', (s) => ({ quotes: [s.level([3, 0])] })],
    ['a negative rate', (s) => ({ quotes: [s.level([-3, -1])] })],
    ['a maximum under its minimum', (s) => ({ quotes: [s.level([3, 1], { min_give: '200000', max_give: '1000' })] })],
    ['a negative minimum', (s) => ({ quotes: [s.level(now, { min_give: '-5' })] })],
    ['an unreadable minimum', (s) => ({ quotes: [s.level(now, { min_give: 'lots' })] })],
    ['an empty minimum', (s) => ({ quotes: [s.level(now, { min_give: '' })] })],
    ['a negative maximum', (s) => ({ quotes: [s.level(now, { max_give: '-5' })] })],
    ['an unreadable maximum', (s) => ({ quotes: [s.level(now, { max_give: 'lots' })] })],
  ]) {
    test(`${dir}: quotes read again that answer ${what} leave the offer refused and let go of`, async () => {
      const s = moved(again)
      allLetGo(s, await askDesk(s, dir))
      assert.equal(s.reads, 2, 'read once in a price, however often the desk is asked')
    })
  }

  test(`${dir}: quotes read again in time stop the deadline's timer`, async () => {
    const s = movingDesk(dir, { quoteRates: [was, now], firmRates: [now] })
    const q = await askDesk(s, dir, { quoteFirmMs: 300, btcOnlyFirmMs: 300 })
    assert.ok(q.ok, q.why)
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(s.signal.aborted, false)
  })

  test(`${dir}: a level read again far off the price feed is not taken`, async () => {
    const s = movingDesk(dir, { quoteRates: [was, [was[0] * 10, was[1]]], firmRates: [[was[0] * 10, was[1]]] })
    allLetGo(s, await askDesk(s, dir, { fairRate: () => was[1] / was[0] }))
    assert.equal(s.reads, 2)
  })
}

// The BTC trades alone: what the engine's own reading of the quotes never hands on.
for (const dir of ['sell', 'buy']) {
  const level = { rateNum: 3n, rateDen: 1n, minReceive: 1n, maxReceive: 1000000n }
  for (const [what, refresh] of [
    ['null', async () => null],
    ['an error thrown at once', () => { throw new Error('down') }],
    ['no array', async () => ({})],
    ['a zero rate denominator', async () => [{ ...level, rateDen: 0n }]],
    ['a zero rate numerator', async () => [{ ...level, rateNum: 0n }]],
    ['a negative rate', async () => [{ ...level, rateNum: -3n, rateDen: -1n }]],
    ['a negative minimum', async () => [{ ...level, minReceive: -1n }]],
    ['no maximum', async () => [{ ...level, maxReceive: undefined }]],
    ['a maximum under its minimum', async () => [{ ...level, minReceive: 200000n, maxReceive: 1000n }]],
  ]) {
    test(`${dir}: a refresh answering ${what} is refused and let go of`, async () => {
      const [was, now] = MOVES[dir]
      const s = movingDesk(dir, { quoteRates: [was], firmRates: [now] })
      const T = btcTrades({ run: async (c, a) => s.lib.command(c, a), deps: { fetchJson: s.fetchJson, btc: s.btc }, put: (r) => r, log: () => {}, now: Date.now, settleStep: () => {}, maxFeePpm: 1000 })
      const entry = { ...level, source: 'btc-gateway', id: 'm', maker: 'http://m', rateNum: BigInt(was[0]), rateDen: BigInt(was[1]), minReceive: 1000n }
      const sell = dir === 'sell'
      assert.equal(await T.firm(entry, sell ? X : 'BTC', sell ? 'BTC' : X, sell ? 200000n : 50000n, 500000n, { receive: 100000n }, null, null, refresh), null)
      assert.equal(s.firms, 1)
      assert.equal(s.released(), 1)
      assert.equal(s.made.length, sell ? 1 : 0)
      assert.deepEqual(s.cancelled, s.made)
    })
  }

  test(`${dir}: an answer from the desk that cannot be read is let go of`, async () => {
    const [was] = MOVES[dir]
    const s = movingDesk(dir, { quoteRates: [was], firmRates: [was] })
    const inner = s.lib.command
    if (dir === 'sell') s.lib.command = (c, x) => c === 'lightning_pay_quote' ? null : inner(c, x)
    else s.btc.decode = async () => null
    allLetGo(s, await askDesk(s, dir))
  })
}

test('buying with BTC: an invoice that runs short while the quotes are read again is refused and let go of', async () => {
  const [was, now] = MOVES.buy
  for (const passes of [0, 100_000]) {
    let skew = 0
    const s = movingDesk('buy', { quoteRates: [was], firmRates: [now], again: (d) => { skew = passes; return { quotes: [d.level(now)] } } })
    // The desk's most, well within what is paid: the offer is never resized, so never asked again.
    const level = s.level
    s.level = (rate) => level(rate, { max_give: '50000' })
    const expires = Math.floor(Date.now() / 1000) + 2400 + 50
    s.btc.decode = async () => ({ sats: s.makerSats, payment_hash: H, expires_at: expires, min_final_cltv: 18 })
    const q = await askDesk(s, 'buy', { now: () => Date.now() + skew })
    assert.equal(s.reads, 2)
    if (passes) allLetGo(s, q)
    else { assert.ok(q.ok, q.why); assert.equal(s.firms, 1) }
  }
})

test('selling for BTC: a ticket let go of after a wallet switch cancels its invoice where it was made', async () => {
  const s = standIn()
  let tag = 'a'
  const cancelled = { a: [], b: [] }
  const adapter = (w) => ({ ...s.btc, cancelInvoice: async (h) => { cancelled[w].push(h) } })
  const adapters = { a: adapter('a'), b: adapter('b') }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted: admitted(X, 'BTC'), store: s.store,
    tag: () => tag, get btc () { return adapters[tag] } })
  const q = await eng.quote({ payAsset: X, receiveAsset: 'BTC', amount: '200680' })
  assert.ok(q.ok, q.why)
  assert.ok(!Object.keys(q.choice.btc).includes('wallet'), 'the wallet is never copied or stored with the choice')
  cancelled.a.length = 0
  tag = 'b'
  eng.drop(q.choice)
  assert.deepEqual(cancelled, { a: [H], b: [] })
})

test('the page\'s fetchJson keeps a read uncached when it is handed only a signal', async () => {
  const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const body = /const r = await fetch\(url, (init && init\.body .*)\);\r?\n/.exec(page)[1]
  const options = new Function('init', 'USER_READ_TIMEOUT_MS', 'return ' + body)
  const signal = new AbortController().signal
  assert.deepEqual(options({ signal }, 1000), { cache: 'no-store', signal })
  assert.equal(options(undefined, 1000).cache, 'no-store')
  assert.equal(options({ method: 'POST', body: '{}' }, 1000).headers['content-type'], 'application/json')
})

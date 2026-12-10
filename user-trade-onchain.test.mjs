// The user composer's fill of a transparent covenant order on the chain ('onchain-fill'), from
// the wallet's own on-chain coins, against stand-ins of the relay and the page's on-chain wallet:
// the ticket from the FILL's own amounts and one fill's network fee, the FILL built from the
// terms shown, Settled once it is final, Returned when it never reaches the chain.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine, UNCERTAIN_MS } from './user-trade.js'
import { planPlaceOrder, buildCovenantTerms } from './covenant-order.js'

const X = 'aa'.repeat(31) + '01', Y = 'bb'.repeat(31) + '02'
const rev = (h) => h.match(/../g).reverse().join('')
// An order selling 1,000,000 of Y for X at 4 X per 3 Y, placed as the page places one.
const params = { assetA: rev(Y), assetB: rev(X), sellAtoms: 1000000n, rateNum: 4n, rateDen: 3n, minLot: 10000n,
  expiryLocktime: 1900000000, makerProg: '11'.repeat(32), makerX: '22'.repeat(32) }
const plan = planPlaceOrder(params)
const terms = buildCovenantTerms(plan.order, 'cd'.repeat(32), 0, plan.tap)
const offer = { offer_id: 'o1', offer_asset: Y, want_asset: X, offer_amount: '1000000', covenant: terms, _verified: true, _status: { active_amount: '1000000' } }

function standIn ({ onchainX = 2000000n, feeAsset = X, feeAtoms = 50n } = {}) {
  const s = { taken: [], status: 'pending', t: 0, store: { m: {}, getItem (k) { return this.m[k] ?? null }, setItem (k, v) { this.m[k] = v } } }
  s.engine = createEngine({
    leaves: { command (cmd) { if (cmd === 'coins') return []; if (cmd === 'plans') return { plans: [] }; throw new Error('no leaves') } },
    fetchJson: async () => ({}), makers: () => [], relayBook: async () => [offer], store: s.store, now: () => s.t,
    admitted: () => ({ pairs: { chains: { g: { pairs: [{ pay: X, receive: Y, sources: ['onchain-fill'] }] } } }, genesis: 'g' }),
    onchain: {
      balance: (a) => (a === X ? onchainX : 0n),
      fee: () => ({ asset: feeAsset, atoms: feeAtoms }),
      take: async (matched, { onTxid }) => { s.taken.push(matched); onTxid('f1'.repeat(32)); return { txid: 'f1'.repeat(32) } },
      status: (txid, hex, out) => { if (s.status === 'gone' && out) { out.by = 'b'.repeat(64); out.height = 100 } return s.status },
      ended: async () => { if (s.ended === 'throw') throw new Error('HTTP 502'); return s.ended },
    },
  })
  return s
}

test('a covenant order taken on the chain from on-chain coins: the FILL\'s own price, one fee, Settled once final', async () => {
  const s = standIn()
  const q = await s.engine.quote({ payAsset: X, receiveAsset: Y, amount: '400050' })
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.source, 'onchain-fill')
  // 400,000 of X at 4 per 3 buys 300,000 of Y; the fee of 50 is paid in X as well.
  assert.equal(q.ticket.amountOut, '300000')
  assert.equal(q.ticket.amountIn, '400050')
  assert.deepEqual(q.ticket.fees, [{ asset: X, atoms: '50' }])
  let r = await s.engine.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'sent'); assert.equal(r.txid, 'f1'.repeat(32))
  assert.equal(s.taken[0].fill_base_amount, '300000', 'the FILL is built for the amount shown')
  s.status = 'confirmed'
  r = await s.engine.advance(s.engine.records()[0])
  assert.equal(r.state, 'sent', 'not Settled while the FILL is not final')
  s.status = 'final'
  r = await s.engine.advance(s.engine.records()[0])
  assert.equal(r.state, 'settled')
})

test('a fee in another asset is shown in that asset, the price alone in what is paid', async () => {
  const Z = 'cc'.repeat(32)
  const s = standIn({ feeAsset: Z, feeAtoms: 7n })
  const q = await s.engine.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.ok(q.ok, q.why)
  assert.equal(q.ticket.amountIn, '400000'); assert.equal(q.ticket.amountOut, '300000')
  assert.deepEqual(q.ticket.fees, [{ asset: Z, atoms: '7' }])
})

test('nothing on the chain and no leaves: no funds; a FILL the node refuses when posted again is Returned; absence alone never', async () => {
  assert.equal((await standIn({ onchainX: 0n }).engine.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })).why, 'no-funds')
  const s = standIn()
  const q = await s.engine.quote({ payAsset: X, receiveAsset: Y, amount: '400050' })
  await s.engine.confirm(q.choice, q.ticket)
  let r
  for (const st of ['unknown', 'unreadable']) {
    s.status = st
    for (let i = 0; i < 3; i++) { s.t += UNCERTAIN_MS; r = await s.engine.advance(s.engine.records()[0]) }
    assert.equal(r.state, 'sent', `${st}: no verdict from absence, a 5xx or no answer`)
  }
  s.status = 'gone'
  r = await s.engine.advance(s.engine.records()[0])
  assert.equal(r.state, 'returned', 'the node refused it, posted again')
})

test('an order whose covenant sells another asset than it is listed for is not taken', async () => {
  const s = standIn()
  const wrong = { ...offer, offer_asset: X, want_asset: Y }
  s.engine = createEngine({ leaves: { command (c) { if (c === 'coins') return []; if (c === 'plans') return { plans: [] }; throw new Error('x') } },
    fetchJson: async () => ({}), makers: () => [], relayBook: async () => [wrong], store: s.store, now: () => 0,
    admitted: () => ({ pairs: { chains: { g: { pairs: [{ pay: Y, receive: X, sources: ['onchain-fill'] }] } } }, genesis: 'g' }),
    onchain: { balance: () => 2000000n, fee: () => ({ asset: Y, atoms: 50n }), take: async () => { throw new Error('must not take') }, status: () => 'unknown' } })
  const q = await s.engine.quote({ payAsset: Y, receiveAsset: X, amount: '400000' })
  assert.equal(q.ok, false)
})

test('the router plans an on-chain fill as one native step, and the book lists every covenant order', async () => {
  const { planSingleStep } = await import('./tooling/lsp/settlement-router.mjs')
  const { onchainFillEntries } = await import('./tooling/lsp/single-step-book.mjs')
  const p = planSingleStep('onchain-fill', { payAsset: X, receiveAsset: Y })
  assert.equal(p.path, 'native'); assert.deepEqual(p.commands, ['covenant_fill'])
  assert.throws(() => planSingleStep('onchain-fill', { payAsset: 'BTC', receiveAsset: Y }), /no BTC/)
  const es = onchainFillEntries([offer, { ...offer, _verified: false }, { ...offer, covenant: null }], { payAsset: X, receiveAsset: Y })
  assert.equal(es.length, 1); assert.equal(es[0].source, 'onchain-fill'); assert.equal(es[0].maxReceive, 1000000n)
})

// A FILL's bytes with one input (the order's coin), for the fact read at the explorer.
const fillOn = (coin) => '02000000' + '00' + '01' + coin.match(/../g).reverse().join('') + '00000000' + '00' + 'fdffffff' + '00'
const SPENT_COIN = '5a'.repeat(32), REPLACING_COIN = '6b'.repeat(32)
const FILL_SPENT = fillOn(SPENT_COIN), FILL_REPLACING = fillOn(REPLACING_COIN)

test('the page\'s on-chain wallet: a FILL\'s fee in the asset paid at the node\'s rate, and where a FILL stands', async () => {
  const { makeUserOnchain, EST_FILL_VSIZE } = await import('./user-onchain.js')
  const answers = { a: { confirmed: true }, b: { confirmed: false } }
  let t = 0
  const oc = makeUserOnchain({ now: () => t,
    feeRateFor: (a) => { if (a !== X) throw new Error('no fee rate'); return 50000000n }, feerate: 2000, rateScale: 100000000,
    balance: () => 7n,
    // As the explorer answers: /tx/<id>/status gives {"confirmed":false} for any id; /tx/<id> is 404 for one it does not know.
    esploraFetch: async (path, o) => {
      if (o && o.method === 'POST') { posted.push(o.body); const [status, text] = post[o.body]; if (status === 'throw') throw new TypeError('Failed to fetch'); return { ok: status < 300, status, text: async () => text } }
      // The order's coin: spent in a block by another taker, or by one still in the mempool.
      if (/\/outspend\//.test(path)) { const v = path.includes(SPENT_COIN) ? { spent: true, txid: 'f'.repeat(64), status: { confirmed: true } } : path.includes(REPLACING_COIN) ? { spent: true, txid: 'e'.repeat(64), status: { confirmed: true } } : { spent: false }; return { ok: true, status: 200, json: async () => v } }
      // The spenders themselves: one in a block, one only in the mempool (whatever the outspend said).
      if (path === '/tx/' + 'f'.repeat(64)) return { ok: true, status: 200, json: async () => ({ txid: 'f'.repeat(64), status: { confirmed: true, block_height: 9 } }) }
      if (path === '/tx/' + 'e'.repeat(64)) return { ok: true, status: 200, json: async () => ({ txid: 'e'.repeat(64), status: { confirmed: false } }) }
      const [, , id, sub] = path.split('/')
      if (id === 'down') return { ok: false, status: 502, json: async () => null }
      if (sub === 'status') return { ok: true, status: 200, json: async () => answers[id] || { confirmed: false } }
      return answers[id] ? { ok: true, status: 200, json: async () => ({ txid: id, status: answers[id] }) } : { ok: false, status: 404 }
    },
  })
  const posted = []
  const post = { live: [200, 'c'], taken: [400, 'bad-txns-inputs-missingorspent'], fee: [400, 'min relay fee not met, 1 < 2'], gw: [502, ''], lost: ['throw'], [FILL_SPENT]: [400, 'bad-txns-inputs-missingorspent'], [FILL_REPLACING]: [400, 'txn-mempool-conflict'] }
  // 2,000 sat/kvB × 1,500 vB = 3,000 reference atoms, at half a reference unit per atom of X: 6,000.
  assert.equal(EST_FILL_VSIZE, 1500n)
  assert.deepEqual(oc.fee(X), { asset: X, atoms: 6000n })
  assert.throws(() => oc.fee(Y), /no fee rate/, 'an asset the node takes no fee in cannot pay a FILL')
  assert.equal(await oc.status('a'), 'final'); assert.equal(await oc.status('b'), 'pending'); assert.equal(await oc.status('c'), 'unknown')
  assert.equal(await oc.status('down', 'live'), 'unreadable', 'a 5xx on the read decides nothing')
  assert.equal(posted.length, 0)
  // Unknown to the explorer, with its bytes: posted again, and the node's answer decides.
  // Unknown to the explorer, with its bytes: posted again, which only revives it. No answer to the post
  // ends it; only a block holding another transaction that spends one of its coins.
  // (Each post here is a back-off step later: ten minutes apart.)
  const again = (h) => { t += 10 * 60_000; return oc.status('c', h) }
  assert.equal(await again('live'), 'pending')
  assert.equal(await again('taken'), 'unknown', 'missing or spent is no fact')
  assert.equal(await again('fee'), 'unknown', 'one node\'s fee floor is no fact')
  assert.equal(await again('gw'), 'unknown')
  assert.equal(await again('lost'), 'unreadable')
  assert.equal(await again(FILL_REPLACING), 'unknown', 'its coin spent by a transaction still in the mempool: not yet')
  assert.equal(await again(FILL_SPENT), 'gone', 'its coin spent by another transaction in a block')
  assert.deepEqual(posted, ['live', 'taken', 'fee', 'gw', 'lost', FILL_REPLACING, FILL_SPENT])
  // The re-post's back-off: a FILL read every minute for an hour is posted at minutes 0, 1, 3, 7, 15,
  // 25, 35, 45, 55 of it; between posts, a 404 is 'unknown' and nothing is posted.
  posted.length = 0
  const at = []
  for (let m = 0; m < 60; m++) { t = 1e9 + m * 60_000; const c = posted.length; await oc.status('d', 'taken'); if (posted.length > c) at.push(m) }
  assert.deepEqual(at, [0, 1, 3, 7, 15, 25, 35, 45, 55])
  // The explorer showing it starts the back-off over.
  answers.d = { confirmed: false }; await oc.status('d', 'taken'); delete answers.d
  const c = posted.length; await oc.status('d', 'taken')
  assert.equal(posted.length, c + 1, 'shown, then lost again: posted at once')
  assert.equal(oc.balance(X), 7n)
})

test('a FILL the node refuses is a refusal (nothing moved), one it already holds is out, anything else unknown', async () => {
  const { broadcastAnswer } = await import('./user-onchain.js')
  const refused = broadcastAnswer(new Error('broadcast failed: sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}'), 'ab')
  assert.equal(refused.error.kind, 'refused'); assert.match(refused.error.message, /^refused: the node took no FILL: .*missingorspent/)
  assert.deepEqual(broadcastAnswer(new Error('broadcast failed: txn-already-in-mempool'), 'ab'), { txid: 'ab' })
  const away = new Error('fetch failed')
  assert.equal(broadcastAnswer(away, 'ab').error, away, 'an esplora that does not answer leaves it unknown')
  // The engine fails a refused FILL at once: nothing to follow.
  const s = standIn()
  const eng = createEngine({ leaves: { command (cmd) { if (cmd === 'coins') return []; if (cmd === 'plans') return { plans: [] }; throw new Error('no leaves') } },
    fetchJson: async () => ({}), makers: () => [], relayBook: async () => [offer], store: s.store,
    admitted: () => ({ pairs: { chains: { g: { pairs: [{ pay: X, receive: Y, sources: ['onchain-fill'] }] } } }, genesis: 'g' }),
    onchain: { balance: () => 2000000n, fee: () => ({ asset: X, atoms: 50n }), status: () => 'unknown',
      take: async (m, { onTxid }) => { onTxid('ab'); throw refused.error } } })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400050' })
  await assert.rejects(eng.confirm(q.choice, q.ticket), /refused/)
  assert.equal(eng.records()[0].state, 'failed')
})

test('a FILL whose first post the node refuses waits as sent: the take answers its txid; with no txid, or an explorer failing for itself, the error', async () => {
  const { fillPostAnswer } = await import('./user-onchain.js')
  for (const m of ['bad-txns-inputs-missingorspent', 'missing-inputs', 'min relay fee not met, 1 < 2'])
    assert.equal(fillPostAnswer(new Error('broadcast failed: sendrawtransaction RPC error: {"code":-25,"message":"' + m + '"}'), 'ab'), 'ab', m)
  assert.equal(fillPostAnswer(new Error('broadcast failed: txn-already-in-mempool'), 'ab'), 'ab')
  assert.throws(() => fillPostAnswer(new Error('broadcast failed: sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}'), null), /refused/)
  assert.throws(() => fillPostAnswer(new Error('fetch failed'), 'ab'), /fetch failed/)
})

test('an esplora that fails for itself is not the node refusing the FILL', async () => {
  const { broadcastAnswer } = await import('./user-onchain.js')
  const e = new Error('broadcast failed: Block height out of range')
  assert.equal(broadcastAnswer(e, 'ab').error, e, 'left unknown, followed on the chain')
  assert.equal(broadcastAnswer(new Error('broadcast failed: sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}'), 'ab').error.kind, 'refused')
})

test('a FILL returned by a block reopens when that block leaves the chain, and is read again until ten thousand blocks pass', async () => {
  const s = standIn()
  const q = await s.engine.quote({ payAsset: X, receiveAsset: Y, amount: '400050' })
  await s.engine.confirm(q.choice, q.ticket)
  s.status = 'gone'
  let r = await s.engine.advance(s.engine.records()[0])
  assert.equal(r.state, 'returned'); assert.deepEqual(r.endedBy, { by: 'b'.repeat(64), height: 100 })
  // Still in a block: stays returned; a failed read changes nothing.
  s.ended = { in: true, height: 100, tip: 150 }
  await s.engine.resume(); assert.equal(s.engine.records()[0].state, 'returned')
  s.ended = 'throw'
  await s.engine.resume(); assert.equal(s.engine.records()[0].state, 'returned')
  // A Bitcoin reorganisation took that block back: live again, its FILL posted again.
  s.ended = { in: false }; s.status = 'pending'
  await s.engine.resume()
  r = s.engine.records()[0]
  assert.equal(r.state, 'sent'); assert.equal(r.endedBy, undefined)
  // Ended again, and ten thousand blocks pass over that block: kept for good.
  s.status = 'gone'; r = await s.engine.advance(r)
  assert.equal(r.state, 'returned')
  s.ended = { in: true, height: 100, tip: 100 + 10_081 }
  await s.engine.resume()
  r = s.engine.records()[0]
  assert.equal(r.state, 'returned'); assert.equal(r.endedBy, undefined, 'no longer read again')
  s.ended = { in: false }
  await s.engine.resume(); assert.equal(s.engine.records()[0].state, 'returned')
})

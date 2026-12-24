// Hold-invoice BTC purchase flow on the BTC desk (leaf-maker-btc.mjs) and CLN RPC helpers
// (cln-rpc.mjs): no asset is locked until the buyer's BTC HTLC is held with sufficient amount and
// CLTV margin; unpaid offers and short-margin/underpaid/failed-lock holds cancel immediately.
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { btcDesk, checkBtcConfig, HOLD_CLTV_DEFAULT, HOLD_MIN_CLTV_MARGIN, HOLD_SETTLE_MIN_CLTV_MARGIN } from './leaf-maker-btc.mjs'
import { clnRpc, clnBitcoinWallet } from '../cln-rpc.mjs'
import { decodeBolt11 } from '../../bolt11.js'

const X = 'aa'.repeat(32)
// A valid testnet BOLT11 template (20,000 sat) used by the mock CLN `invoice` + `signinvoice`.
const TPL_BOLT11 = 'lntb200u1p4wy0ptsp58klvvgcchzulj3kzftnj037meh8577j75uy903fsyfsupg2ld0sspp5u7vlrjpcpe8z952smk9zn6wefcsz55em92upm0lwsuf26e4hp3gsdq5v3snxgrrdpjkx6eqd9hqxqy9gcqcqz9c9qyysgqhy747ysgx623vxwyt83t875mje9s6kqn4j6flq8f24emqkwy7afhqpw92v23vewqxk8mxulxwg2cr86qyact8tks56v76tlzy45ps3gp87tptd'

function fakeHoldNode (st = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-hold-'))
  const sock = path.join(dir, 'lightning-rpc')
  st.rpcCalls = st.rpcCalls || []
  st.holds = st.holds || new Map()
  st.deletedLabels = st.deletedLabels || []
  const srv = net.createServer((c) => {
    let buf = ''
    c.on('data', (d) => {
      buf += d
      let req; try { req = JSON.parse(buf) } catch { return }
      const m = req.method
      const p = req.params || {}
      st.rpcCalls.push([m, p])
      const fail = (code, message) => c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code, message } }))
      const ok = (result) => c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }))
      if (st.noHoldPlugin && m.startsWith('holdinvoice')) return fail(-32601, `Unknown command '${m}'`)
      if (m === 'listpeerchannels') return ok({ channels: [{ state: 'CHANNELD_NORMAL', spendable_msat: 400000000, receivable_msat: 300000000 }] })
      if (m === 'holdinvoice') {
        st.holds.set(p.payment_hash, {
          payment_hash: p.payment_hash,
          state: 'waiting',
          amount_msat: p.amount_msat,
          received_msat: 0,
          cltv_expiry: null,
          blockheight: st.blockheight ?? 1000,
          cltv: p.cltv || 0,
        })
        return ok({ payment_hash: p.payment_hash, state: 'waiting', received_msat: 0, bolt11: null })
      }
      if (m === 'holdinvoicelookup') {
        const h = st.holds.get(p.payment_hash)
        if (!h) return ok({ payment_hash: p.payment_hash, state: 'unknown' })
        return ok({ ...h, blockheight: h.blockheight !== undefined ? h.blockheight : (st.blockheight ?? 1000) })
      }
      if (m === 'holdinvoicesettle') {
        if (st.settleError) return fail(-1, st.settleError)
        const h = st.holds.get(p.payment_hash)
        if (!h) return fail(-1, `unknown held payment_hash ${p.payment_hash}`)
        const digest = createHash('sha256').update(Buffer.from(p.preimage, 'hex')).digest('hex')
        if (digest !== p.payment_hash) return fail(-1, 'preimage does not hash to payment_hash')
        h.state = 'settled'
        h.preimage = p.preimage
        st.settledHash = p.payment_hash
        st.settledPreimage = p.preimage
        return ok({ payment_hash: p.payment_hash, state: 'settled', resolved_htlcs: 1, received_msat: h.received_msat })
      }
      if (m === 'holdinvoicecancel') {
        if (st.cancelError) return fail(-1, st.cancelError)
        const h = st.holds.get(p.payment_hash)
        if (!h) return fail(-1, `unknown held payment_hash ${p.payment_hash}`)
        h.state = 'cancelled'
        st.cancelledHashes = st.cancelledHashes || []
        st.cancelledHashes.push(p.payment_hash)
        return ok({ payment_hash: p.payment_hash, state: 'cancelled', failed_htlcs: 1, received_msat: h.received_msat })
      }
      if (m === 'invoice') {
        const hash = p.preimage ? createHash('sha256').update(Buffer.from(p.preimage, 'hex')).digest('hex') : '11'.repeat(32)
        return ok({ bolt11: TPL_BOLT11, payment_hash: hash, expires_at: Math.floor(Date.now() / 1000) + (p.expiry || 300) })
      }
      if (m === 'delinvoice') { st.deletedLabels.push(p.label); return ok({}) }
      if (m === 'signinvoice') {
        if (st.signError) return fail(-1, st.signError)
        return ok({ bolt11: p.invstring })
      }
      if (m === 'listinvoices') return ok({ invoices: [] })
      return ok({})
    })
  })
  return new Promise((resolve) => srv.listen(sock, () => resolve({ sock, dir, close: () => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }) } })))
}

async function setupDesk (t, st = {}, { btcCfg = {}, info = { templates: { list: ['htlc-1', 'htlc-2'] } }, nowFn, storeDir } = {}) {
  const n = await fakeHoldNode(st)
  const store = storeDir || fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-hold-store-'))
  t.after(() => { n.close(); if (!storeDir) fs.rmSync(store, { recursive: true, force: true }) })
  st.calls = st.calls || []
  st.locks = st.locks || []
  st.pays = st.pays || {}
  st.opPosts = st.opPosts || []
  st.trades = st.trades || []
  const cmd = async (name, a) => {
    st.calls.push([name, a])
    if (name === 'locks') { if (st.readsFail) throw new Error('worker gone'); return st.locks }
    if (name === 'lightning_payments') { if (st.readsFail) throw new Error('worker gone'); return st.pays }
    if (name === 'lightning_receives') return {}
    if (name === 'lightning_pay_quote') {
      if (st.quoteError) throw new Error(st.quoteError)
      return st.quoteResult || { payment_hash: st.lastHash, asset: X, amount: '20000' }
    }
    if (name === 'lock_to') {
      if (st.lockRefused) { st.locks = [{ role: 'payer', hash: a.request.payment_hash, state: 'refused' }]; throw new Error('refused: coins too deep') }
      if (st.lockUnanswered) { st.locks = [{ role: 'payer', hash: a.request.payment_hash, state: 'locking' }]; throw new Error('operator did not answer') }
      st.locks = [{ role: 'payer', hash: a.request.payment_hash, state: 'locked', leaf_id: 'L1' }]
      return { payment_hash: a.request.payment_hash, leaf_id: 'L1', inputs: ['c1'], change: '0' }
    }
    if (name === 'lightning_pay') {
      if (st.payRefused) throw new Error('refused: no live coins')
      if (st.payUnanswered) { st.pays[st.lastHash] = { state: 'requested' }; throw new Error('unreachable') }
      st.pays[st.lastHash] = { state: 'paying', htlc_leaf_id: 'H1' }
      return { inputs: ['c1'], change: '0' }
    }
    if (name === 'lightning_post_preimage') {
      if (st.postPreimageError) throw new Error(st.postPreimageError)
      st.postedHtlc1 = a
      return {}
    }
    if (name === 'coins') return st.coins || []
    if (name === 'lightning_receive') throw new Error('probe refused')
    throw new Error('unexpected cmd ' + name)
  }
  const lookup = async (h) => (st.receiveStatus ? st.receiveStatus(h) : null)
  const postOp = async (p, body) => {
    st.opPosts.push([p, body])
    if (p === '/v1/lock_preimage' && st.postLockPreimageError) throw new Error(st.postLockPreimageError)
    if (p === '/v1/participation_status' && st.participationStatus) return st.participationStatus(body.participation_id)
    if (p === '/v1/batch_status' && st.batchStatus) return st.batchStatus(body.leaf_id)
    return {}
  }
  const cfg = {
    store_dir: store,
    offer_ttl_seconds: 300,
    btc: {
      rpc: n.sock,
      keep_sats: '20000',
      hold_invoice: true,
      locking_seconds: 0.1,
      pairs: [{ give: X, want: 'BTC', rate_num: '1', rate_den: '1', min_give: '1000' }],
      ...btcCfg,
    },
  }
  const opts = {
    cfg, cmd, log: () => {}, liveRates: () => new Map(), lookup,
    opInfo: () => info, postOp, onTrade: (s) => st.trades.push(s),
    ...(nowFn ? { now: nowFn } : {}),
  }
  const desk = await btcDesk(opts)
  const reqFor = (hash, over = {}) => ({
    kind: 'arca-lock-request', payment_hash: hash, asset: X, value: '20000',
    min_timeout: Math.floor((nowFn ? nowFn() : Date.now()) / 1000) + 3600, owner: 'k', ...over,
  })
  return { desk, store, opts, reqFor }
}

test('cln-rpc hold helpers register, mint signed BOLT11 under target hash, lookup, settle, cancel, and clean up throwaway invoice on error', async (t) => {
  const st = {}
  const n = await fakeHoldNode(st)
  t.after(() => n.close())
  const wallet = clnBitcoinWallet(clnRpc(n.sock))
  const preimage = '42'.repeat(32)
  const hash = createHash('sha256').update(Buffer.from(preimage, 'hex')).digest('hex')

  const reg = await wallet.holdInvoice({ paymentHash: hash, sats: 20000n, cltv: 36 })
  assert.equal(reg.payment_hash, hash)
  assert.equal(reg.state, 'waiting')

  const minted = await wallet.mintHoldBolt11({ paymentHash: hash, sats: 20000n, expiry: 300, cltv: 36 })
  assert.equal(minted.payment_hash, hash)
  const decoded = decodeBolt11(minted.invoice)
  assert.equal(decoded.ok, true)
  assert.equal(decoded.paymentHash, hash)
  assert.equal(st.deletedLabels.length, 1, 'throwaway invoice deleted')
  const invCall = st.rpcCalls.find(([m]) => m === 'invoice')[1]
  assert.equal(invCall.cltv, 36)
  assert.equal(invCall.expiry, 300)

  // Missing/invalid cltv_expiry or blockheight normalizes to null.
  st.holds.get(hash).state = 'accepted'
  st.holds.get(hash).received_msat = 20_000_000
  st.holds.get(hash).cltv_expiry = 0
  st.holds.get(hash).blockheight = ''
  const bad = await wallet.holdInvoiceLookup(hash)
  assert.equal(bad.cltv_expiry, null)
  assert.equal(bad.blockheight, null)

  st.holds.get(hash).cltv_expiry = 1036
  st.holds.get(hash).blockheight = 1000
  const good = await wallet.holdInvoiceLookup(hash)
  assert.equal(good.state, 'accepted')
  assert.equal(good.received_msat, 20_000_000n)
  assert.equal(good.cltv_expiry, 1036)
  assert.equal(good.blockheight, 1000)

  const settled = await wallet.holdInvoiceSettle(hash, preimage)
  assert.equal(settled.state, 'settled')

  // Throwaway invoice is still deleted even if signinvoice fails.
  st.signError = 'signing unavailable'
  await assert.rejects(wallet.mintHoldBolt11({ paymentHash: hash, sats: 20000n, expiry: 300, cltv: 36 }), /signing unavailable/)
  assert.equal(st.deletedLabels.length, 2, 'throwaway invoice cleaned up on signinvoice error')
})

test('startup fails closed when btc.hold_invoice is true and holdinvoice-seq RPC is missing', async (t) => {
  const st = { noHoldPlugin: true }
  await assert.rejects(setupDesk(t, st), /holdinvoice-seq RPC is unavailable/)
})

test('checkBtcConfig rejects invalid hold config values', () => {
  for (const bad of [
    { hold_invoice: 'yes' },
    { allow_v1_unheld: 1 },
    { hold_cltv: 0 },
    { hold_min_cltv_margin: -1 },
    { hold_settle_min_cltv_margin: 1.5 },
    { hold_cltv: 12, hold_min_cltv_margin: 18 },
    { hold_min_cltv_margin: 10, hold_settle_min_cltv_margin: 12 },
  ]) {
    assert.throws(() => checkBtcConfig({ rpc: '/unused', ...bad }), /btc\./)
  }
})

test('hold-first happy path (htlc-2): zero asset locked at firm/lock; locks, settles, and posts preimage only once HTLC is held', async (t) => {
  const st = {}
  const { desk, reqFor } = await setupDesk(t, st)
  const [c1, f] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  assert.equal(c1, 200, JSON.stringify(f))
  assert.equal(f.hold, true)
  const sw = desk.swaps.get(f.swap)
  st.lastHash = sw.hash
  assert.equal(sw.mode, 'hold')
  assert.equal(sw.state, 'offered')
  assert.ok(!st.calls.some(([n]) => n === 'lock_to' || n === 'lightning_pay'), 'no asset locked at firm')

  const [c2, l] = await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lnsq1wallet', lock: reqFor(sw.hash) })
  assert.equal(c2, 200, JSON.stringify(l))
  assert.equal(l.state, 'awaiting_hold')
  assert.ok(!st.calls.some(([n]) => n === 'lock_to' || n === 'lightning_pay'), 'no asset locked at /v1/btc/lock')

  // Polling while still waiting locks nothing.
  await desk.stepNow()
  assert.equal(sw.state, 'awaiting_hold')
  assert.ok(!st.calls.some(([n]) => n === 'lock_to' || n === 'lightning_pay'))

  // Incoming BTC HTLC lands with full amount and safe CLTV margin.
  const hold = st.holds.get(sw.hash)
  hold.state = 'accepted'
  hold.received_msat = 20_000_000
  hold.cltv_expiry = 1000 + HOLD_CLTV_DEFAULT
  hold.blockheight = 1000

  await desk.stepNow()
  assert.equal(st.calls.filter(([n]) => n === 'lock_to').length, 1, 'htlc-2 locked once hold accepted')
  assert.equal(st.settledHash, sw.hash, 'hold settled immediately after lock_to')
  assert.equal(st.settledPreimage, sw.own_preimage)
  assert.equal(sw.state, 'settled')
  assert.equal(sw.posted, true)
  assert.deepEqual(st.opPosts.find(([p]) => p === '/v1/lock_preimage'), ['/v1/lock_preimage', { payment_hash: sw.hash, preimage: sw.own_preimage }])

  // Wallet claims -> tick marks swap done and reports trade.
  st.locks = [{ role: 'payer', hash: sw.hash, state: 'claimed' }]
  await desk.tick()
  assert.equal(sw.state, 'done')
  assert.equal(st.trades.length, 1)
})

test('hold-first happy path (htlc-1 fallback): waits for operator round finality before settling and guards CLTV floor', async (t) => {
  const st = { lockRefused: true }
  let roundState = 'broadcast'
  let partState = 'pending'
  st.receiveStatus = (h) => ({ state: 'accepted', participation_id: 'part1' })
  st.participationStatus = () => ({ state: partState, outputs: [{ leaf_id: 'leaf-recv-1' }] })
  st.batchStatus = () => ({ leaf_id: 'leaf-recv-1', rounds: [{ round_txid: 'r1', vout: 0, state: roundState }] })
  const { desk, reqFor } = await setupDesk(t, st)
  const [, f] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw = desk.swaps.get(f.swap)
  st.lastHash = sw.hash
  await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lnsq1wallet', lock: reqFor(sw.hash) })

  const hold = st.holds.get(sw.hash)
  hold.state = 'accepted'
  hold.received_msat = 20_000_000
  hold.cltv_expiry = 1036
  hold.blockheight = 1000

  // lock_to refused before signing -> falls back to htlc-1; participation still pending so NOT settled yet.
  await desk.stepNow()
  assert.equal(sw.leg, 'htlc-1')
  assert.equal(sw.state, 'locked')
  assert.equal(st.settledHash, undefined, 'must not settle htlc-1 before round is final')

  // Participation released, round still broadcast -> still not settled.
  partState = 'released'
  await desk.stepNow()
  assert.equal(sw.state, 'locked')
  assert.equal(st.settledHash, undefined)

  // Round becomes final -> settles hold and posts preimage via lightning_post_preimage.
  roundState = 'final'
  await desk.stepNow()
  assert.equal(sw.state, 'settled')
  assert.equal(st.settledHash, sw.hash)
  assert.deepEqual(st.postedHtlc1, { hash: sw.hash, preimage: sw.own_preimage })
  assert.equal(sw.posted, true)

  st.pays[sw.hash] = { state: 'paid' }
  await desk.tick()
  assert.equal(sw.state, 'done')
  assert.equal(st.trades.length, 1)
})

test('hold-first htlc-1 CLTV deadline guard cancels hold without revealing preimage when margin drops below settle floor', async (t) => {
  const st = {}
  st.receiveStatus = () => ({ state: 'accepted', participation_id: 'part1' })
  st.participationStatus = () => ({ state: 'pending', outputs: [] })
  const { desk } = await setupDesk(t, st, { info: { templates: { list: ['htlc-1'] } } })
  const [, f] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw = desk.swaps.get(f.swap)
  st.lastHash = sw.hash
  await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lnsq1wallet' })

  const hold = st.holds.get(sw.hash)
  hold.state = 'accepted'
  hold.received_msat = 20_000_000
  hold.cltv_expiry = 1036
  hold.blockheight = 1000

  await desk.stepNow()
  assert.equal(sw.state, 'locked')
  assert.equal(st.settledHash, undefined)

  // Blocks advance until remaining margin is below HOLD_SETTLE_MIN_CLTV_MARGIN.
  hold.blockheight = 1036 - (HOLD_SETTLE_MIN_CLTV_MARGIN - 1)
  await desk.stepNow()
  assert.equal(st.settledHash, undefined, 'preimage never revealed past CLTV floor')
  assert.equal(st.postedHtlc1, undefined)
  assert.ok(st.cancelledHashes.includes(sw.hash), 'hold cancelled cleanly')
  assert.equal(sw.hold_cancelled, true)
})

test('unpaid buyer / griefer walking away locks zero asset and hold cancels on expiry', async (t) => {
  let clock = 1_700_000_000_000
  const st = {}
  const { desk, reqFor } = await setupDesk(t, st, { nowFn: () => clock })
  const [, f] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw = desk.swaps.get(f.swap)
  st.lastHash = sw.hash
  await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lnsq1wallet', lock: reqFor(sw.hash) })
  assert.equal(sw.state, 'awaiting_hold')

  clock += 301_000
  await desk.stepNow()
  assert.equal(sw.state, 'lapsed')
  assert.ok(st.cancelledHashes.includes(sw.hash))
  assert.ok(!st.calls.some(([n]) => n === 'lock_to' || n === 'lightning_pay'), 'zero asset locked for unpaid buyer')
})

test('short CLTV margin, missing cltv_expiry/blockheight, or underpaid received_msat cancels hold and locks zero asset', async (t) => {
  const cases = [
    ['underpaid', { received_msat: 19_999_000, cltv_expiry: 1036, blockheight: 1000 }],
    ['short CLTV margin', { received_msat: 20_000_000, cltv_expiry: 1000 + HOLD_MIN_CLTV_MARGIN - 1, blockheight: 1000 }],
    ['missing cltv_expiry', { received_msat: 20_000_000, cltv_expiry: null, blockheight: 1000 }],
    ['missing blockheight', { received_msat: 20_000_000, cltv_expiry: 1036, blockheight: null }],
  ]
  for (const [label, patch] of cases) {
    const st = {}
    const { desk, reqFor } = await setupDesk(t, st)
    const [, f] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
    const sw = desk.swaps.get(f.swap)
    st.lastHash = sw.hash
    await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lnsq1wallet', lock: reqFor(sw.hash) })
    Object.assign(st.holds.get(sw.hash), { state: 'accepted', ...patch })
    await desk.stepNow()
    assert.equal(sw.state, 'void', label)
    assert.ok(st.cancelledHashes && st.cancelledHashes.includes(sw.hash), `${label}: hold cancelled`)
    assert.ok(!st.calls.some(([n]) => n === 'lock_to' || n === 'lightning_pay'), `${label}: zero asset locked`)
  }
})

test('lock failure before commitment cancels hold immediately; indeterminate lock keeps hold alive', async (t) => {
  // Case 1: both legs refused before signing -> hold cancelled immediately.
  const st1 = { lockRefused: true, payRefused: true }
  const { desk: d1, reqFor: r1 } = await setupDesk(t, st1)
  const [, f1] = await d1.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw1 = d1.swaps.get(f1.swap)
  st1.lastHash = sw1.hash
  await d1.route('POST', '/v1/btc/lock', { swap: f1.swap, invoice: 'lnsq1wallet', lock: r1(sw1.hash) })
  Object.assign(st1.holds.get(sw1.hash), { state: 'accepted', received_msat: 20_000_000, cltv_expiry: 1036, blockheight: 1000 })
  await d1.stepNow()
  assert.equal(sw1.state, 'void')
  assert.ok(st1.cancelledHashes.includes(sw1.hash), 'hold cancelled immediately when lock refused before signing')

  // Case 2: lock_to threw after operator may have accepted (library holds state: 'locking') -> hold NOT cancelled.
  const st2 = { lockUnanswered: true }
  const { desk: d2, reqFor: r2 } = await setupDesk(t, st2)
  const [, f2] = await d2.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw2 = d2.swaps.get(f2.swap)
  st2.lastHash = sw2.hash
  await d2.route('POST', '/v1/btc/lock', { swap: f2.swap, invoice: 'lnsq1wallet', lock: r2(sw2.hash) })
  Object.assign(st2.holds.get(sw2.hash), { state: 'accepted', received_msat: 20_000_000, cltv_expiry: 1036, blockheight: 1000 })
  await d2.stepNow()
  assert.equal(sw2.state, 'locking')
  assert.ok(!st2.cancelledHashes || !st2.cancelledHashes.includes(sw2.hash), 'hold NOT cancelled while lock may stand')
  // Once library confirms lock landed, desk settles hold and posts preimage.
  st2.locks = [{ role: 'payer', hash: sw2.hash, state: 'locked', leaf_id: 'L1' }]
  await d2.stepNow()
  assert.equal(sw2.state, 'settled')
  assert.equal(st2.settledHash, sw2.hash)
})

test('restart recovery resumes mid-awaiting_hold, mid-locked, and mid-settled (preimage post retry)', async (t) => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-hold-restart-'))
  t.after(() => fs.rmSync(store, { recursive: true, force: true }))
  const st = { postLockPreimageError: 'operator temporarily down' }
  const { desk: d1, reqFor } = await setupDesk(t, st, { storeDir: store })
  const [, f] = await d1.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw1 = d1.swaps.get(f.swap)
  st.lastHash = sw1.hash
  await d1.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lnsq1wallet', lock: reqFor(sw1.hash) })
  assert.equal(sw1.state, 'awaiting_hold')

  // Simulate desk restart mid-awaiting_hold (reusing same store & hold state on node).
  const { desk: d2 } = await setupDesk(t, st, { storeDir: store })
  const sw2 = d2.swaps.get(f.swap)
  assert.equal(sw2.state, 'awaiting_hold')
  Object.assign(st.holds.get(sw2.hash), { state: 'accepted', received_msat: 20_000_000, cltv_expiry: 1036, blockheight: 1000 })
  // Settling succeeds, but posting preimage fails transiently -> stays settled with posted: false.
  await d2.stepNow()
  assert.equal(sw2.state, 'settled')
  assert.equal(st.settledHash, sw2.hash)
  assert.ok(!sw2.posted)

  // Simulate another restart mid-settled with !posted, now operator is back up -> retries preimage post!
  st.postLockPreimageError = null
  const { desk: d3 } = await setupDesk(t, st, { storeDir: store })
  const sw3 = d3.swaps.get(f.swap)
  assert.equal(sw3.state, 'settled')
  await d3.stepNow()
  assert.equal(sw3.posted, true)
  assert.ok(st.opPosts.some(([p, b]) => p === '/v1/lock_preimage' && b.preimage === sw3.own_preimage))
})

test('restart recovery mid-locked detects already-settled hold on node and posts preimage', async (t) => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-hold-locked-'))
  t.after(() => fs.rmSync(store, { recursive: true, force: true }))
  const st = {}
  const { desk: d1, reqFor } = await setupDesk(t, st, { storeDir: store })
  const [, f] = await d1.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw = d1.swaps.get(f.swap)
  st.lastHash = sw.hash
  await d1.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lnsq1wallet', lock: reqFor(sw.hash) })
  // Simulate crash after lock_to + holdinvoicesettle on CLN, before btc-swaps.json recorded 'settled'.
  sw.state = 'locked'
  sw.leg = 'htlc-2'
  fs.writeFileSync(path.join(store, 'btc-swaps.json'), JSON.stringify(Object.fromEntries(d1.swaps), null, 1))
  Object.assign(st.holds.get(sw.hash), { state: 'settled', received_msat: 20_000_000, preimage: sw.own_preimage })

  const { desk: d2 } = await setupDesk(t, st, { storeDir: store })
  await d2.stepNow()
  const sw2 = d2.swaps.get(f.swap)
  assert.equal(sw2.state, 'settled')
  assert.equal(sw2.posted, true)
  assert.ok(st.opPosts.some(([p, b]) => p === '/v1/lock_preimage' && b.preimage === sw2.own_preimage))
})

test('v1 backward compatibility and allow_v1_unheld: false enforcement', async (t) => {
  // Default allow_v1_unheld: true -> v1 client omitting hold: true gets v1 flow.
  const st1 = {}
  const { desk: d1 } = await setupDesk(t, st1, { btcCfg: { hold_invoice: true } })
  const [c1, f1] = await d1.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000' }, async () => new Map([[X, 1_000_000n]]), '0')
  assert.equal(c1, 200)
  assert.equal(f1.hold, undefined)
  assert.equal(d1.swaps.get(f1.swap).mode, undefined)

  // allow_v1_unheld: false -> v1 client omitting hold: true is refused with 426; hold: true succeeds.
  const st2 = {}
  const { desk: d2 } = await setupDesk(t, st2, { btcCfg: { hold_invoice: true, allow_v1_unheld: false } })
  const [c2, r2] = await d2.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000' }, async () => new Map([[X, 1_000_000n]]), '0')
  assert.equal(c2, 426)
  assert.match(r2.error, /hold/)
  const [c3, f3] = await d2.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  assert.equal(c3, 200)
  assert.equal(f3.hold, true)
  assert.equal((await d2.route('POST', '/v1/btc/invoice', { swap: f3.swap }))[0], 409, 'reinvoice refused on hold swap')
  assert.equal((await d2.route('POST', '/v1/btc/release', { swap: f3.swap }))[1].state, 'released')
  assert.ok(st2.cancelledHashes.includes(d2.swaps.get(f3.swap).hash), 'release cancels hold on node')

  // hold_invoice: false with allow_v1_unheld: false refuses hold: true with 409.
  const st3 = {}
  const { desk: d3 } = await setupDesk(t, st3, { btcCfg: { hold_invoice: false, allow_v1_unheld: false } })
  const [c4] = await d3.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  assert.equal(c4, 409)
})

test('concurrent release during lockHold quote never revives a released hold swap, and oversized lock timeout with invoice falls back to htlc-1', async (t) => {
  const st = {}
  const { desk, reqFor } = await setupDesk(t, st)
  const [, f1] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw1 = desk.swaps.get(f1.swap)
  st.lastHash = sw1.hash
  // Release before lockHold finishes: lockHold must return 409 and leave state released.
  await desk.route('POST', '/v1/btc/release', { swap: f1.swap })
  const [c1] = await desk.route('POST', '/v1/btc/lock', { swap: f1.swap, invoice: 'lnsq1wallet', lock: reqFor(sw1.hash) })
  assert.equal(c1, 409)
  assert.equal(sw1.state, 'released')

  // Long min_timeout (e.g. Bark Ark send+exit) with valid invoice falls back to htlc-1 cleanly.
  const [, f2] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '20000', hold: true }, async () => new Map([[X, 1_000_000n]]), '0')
  const sw2 = desk.swaps.get(f2.swap)
  st.lastHash = sw2.hash
  const longReq = reqFor(sw2.hash, { min_timeout: Math.floor(Date.now() / 1000) + 10 * 86400 })
  const [c2, r2] = await desk.route('POST', '/v1/btc/lock', { swap: f2.swap, invoice: 'lnsq1wallet', lock: longReq })
  assert.equal(c2, 200, JSON.stringify(r2))
  assert.equal(sw2.state, 'awaiting_hold')
  assert.equal(sw2.lock_request, undefined, 'oversized htlc-2 request declined')
  assert.equal(sw2.invoice_x, 'lnsq1wallet', 'htlc-1 invoice kept')
})

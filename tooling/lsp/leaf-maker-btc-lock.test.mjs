// The BTC desk pays a wallet's receive once, and a payment that never completes cannot leave the
// swap 'locked' and unpaid: it is 'locking' while the library pays, and offered again after the
// locking window, so the wallet's next lock pays it.
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { btcDesk } from './leaf-maker-btc.mjs'

const HASH = 'ab'.repeat(32)
function fakeNode (st = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-lock-'))
  const sock = path.join(dir, 'lightning-rpc')
  const srv = net.createServer((c) => {
    let buf = ''
    c.on('data', (d) => {
      buf += d
      let req; try { req = JSON.parse(buf) } catch { return }
      const result = req.method === 'listpeerchannels' ? { channels: [{ state: 'CHANNELD_NORMAL', spendable_msat: 400000000, receivable_msat: 300000000 }] }
        : req.method === 'decode' ? { valid: true, amount_msat: 1000000, payment_hash: HASH, created_at: Math.floor(Date.now() / 1000), expiry: 7200 }
        : req.method === 'getroute' ? { route: [{ amount_msat: 1000000, delay: 18 }] }
        : req.method === 'listinvoices' ? { invoices: [{ payment_hash: HASH, status: st.paid ? 'paid' : 'unpaid', payment_preimage: st.paid ? 'cd'.repeat(32) : undefined }] }
        : req.method === 'invoice' ? { bolt11: 'lntb1fake', payment_hash: HASH, expires_at: Math.floor(Date.now() / 1000) + 3600 } : {}
      c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }))
    })
  })
  return new Promise((ok) => srv.listen(sock, () => ok({ sock, dir, close: () => srv.close() })))
}

const X = 'aa'.repeat(32)
test('a payment that never completes is offered again, and the next lock pays it once', async () => {
  const n = await fakeNode()
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-lock-store-'))
  let pays = 0, hang = true, first = null
  const hung = []
  const cmd = async (name) => {
    if (name === 'lightning_pay_quote') return { payment_hash: HASH, asset: X, amount: '50000' }
    if (name === 'lightning_pay') { pays++; if (hang) return new Promise((ok, no) => hung.push(no)); return { ok: true } }
    if (name === 'lightning_payments' || name === 'lightning_receives') return {}
    if (name === 'locks') return []
    throw new Error('no operator here')
  }
  try {
    const cfg = { store_dir: store, offer_ttl_seconds: 300,
      btc: { rpc: n.sock, keep_sats: '20000', locking_seconds: 0.2, pairs: [{ give: X, want: 'BTC', rate_num: '1', rate_den: '1', min_give: '1000' }] } }
    const desk = await btcDesk({ cfg, cmd, log: () => {}, liveRates: () => new Map() })
    const [code, f] = await desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '50000' }, async () => new Map([[X, 10_000_000n]]), '0')
    assert.equal(code, 200, JSON.stringify(f))
    // the first lock's payment never returns
    first = desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lntb1wallet' }).catch(() => null)
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(desk.swaps.get(f.swap).state, 'locking')
    // a lock asked meanwhile pays nothing more
    assert.deepEqual((await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lntb1wallet' }))[1].state, 'locking')
    assert.equal(pays, 1)
    // past the window, with no payment recorded, the next lock pays it
    await new Promise((r) => setTimeout(r, 300))
    hang = false
    const [c2, r2] = await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lntb1wallet' })
    assert.equal(c2, 200); assert.equal(r2.state, 'locked'); assert.equal(pays, 2)
    // locked now: another lock pays nothing
    assert.equal((await desk.route('POST', '/v1/btc/lock', { swap: f.swap, invoice: 'lntb1wallet' }))[1].state, 'locked')
    assert.equal(pays, 2)
    // the first, hung payment failing now changes nothing: the swap stays locked
    for (const no of hung.splice(0)) no(new Error('the first payment failed late'))
    await first
    assert.equal(desk.swaps.get(f.swap).state, 'locked')
  } finally { for (const no of hung) no(new Error('the test is over')); await first; n.close(); fs.rmSync(n.dir, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }) }
})

async function limitedDesk (t, limits = {}) {
  const st = {}, n = await fakeNode(st)
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-limits-'))
  t.after(() => { n.close(); fs.rmSync(n.dir, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }) })
  const cfg = { store_dir: store, btc: { rpc: n.sock, ...limits, pairs: [{ give: X, want: 'BTC', rate_num: '1', rate_den: '1' }] } }
  const cmd = async (name) => {
    if (name === 'locks') { if (st.beforeRead) await st.beforeRead(); return [] }
    if (name === 'lightning_payments') return st.paid ? { [HASH]: { state: 'paid' } } : {}
    if (name === 'lightning_pay_quote') return { payment_hash: HASH, asset: X, amount: '1000' }
    return {}
  }
  const options = { cfg, cmd, log: () => {}, liveRates: () => new Map() }
  const d = await btcDesk(options)
  const offer = (source = 'a', give = '1000', desk = d) => desk.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give }, async () => new Map([[X, st.spendable ?? 10000n]]), 0, source)
  return { d, st, offer, options }
}

test('concurrent firm requests enforce source limits and persist their source', async (t) => {
  const { d, offer, options } = await limitedDesk(t)
  const replies = await Promise.all([offer(), offer(), offer()])
  assert.deepEqual(replies.map((r) => r[0]), [200, 200, 429])
  assert.match(replies[2][1].error, /source/)
  assert.equal((await offer('b'))[0], 200)
  const restored = await btcDesk(options)
  assert.equal((await offer('a', '1000', restored))[0], 429)
  await d.route('POST', '/v1/btc/release', { swap: replies[0][1].swap })
  assert.equal((await offer())[0], 200)
})

test('total count and inventory share bound offers across sources', async (t) => {
  const { offer } = await limitedDesk(t, { max_open_locks_total: 2 })
  assert.equal((await offer('a'))[0], 200)
  assert.equal((await offer('b'))[0], 200)
  const refused = await offer('c')
  assert.equal(refused[0], 429)
  assert.match(refused[1].error, /total/)
  const other = await limitedDesk(t)
  assert.equal((await other.offer('a', '3000'))[0], 200)
  assert.equal((await other.offer('b', '2000'))[0], 200)
  const share = await other.offer('c')
  assert.equal(share[0], 429)
  assert.match(share[1].error, /inventory share/)
})

test('expiry and settlement release capacity while a live lock retains it', async (t) => {
  const { d, st, offer } = await limitedDesk(t, { max_open_locks_per_source: 1 })
  const first = (await offer())[1]
  d.swaps.get(first.swap).expires = Date.now() - 1
  const second = await offer()
  assert.equal(second[0], 200)
  assert.equal(d.swaps.get(first.swap).state, 'lapsed')
  await d.route('POST', '/v1/btc/lock', { swap: second[1].swap, invoice: 'wallet-invoice' })
  assert.equal(d.swaps.get(second[1].swap).state, 'locked')
  d.swaps.get(second[1].swap).expires = Date.now() - 1
  assert.equal((await offer())[0], 429, 'offer expiry does not release an outstanding lock')
  st.paid = true
  await d.tick()
  assert.equal(d.swaps.get(second[1].swap).state, 'done')
  assert.equal((await offer())[0], 200)
})

test('configured source and share limits apply without weakening the total bound', async (t) => {
  const { offer } = await limitedDesk(t, { max_open_locks_per_source: 3, max_open_lock_share: 0.3 })
  assert.equal((await offer())[0], 200)
  assert.equal((await offer())[0], 200)
  assert.equal((await offer())[0], 200)
  assert.equal((await offer())[0], 429)
  assert.match((await offer('b'))[1].error, /inventory share/)
})

test('invalid lock limits are rejected at startup', async () => {
  const { checkBtcConfig } = await import('./leaf-maker-btc.mjs')
  for (const limits of [{ max_open_locks_per_source: 0 }, { max_open_locks_total: 1.5 }, { max_open_lock_share: 1 }, { max_open_lock_share: -0.1 }, { max_open_lock_share: NaN }]) {
    assert.throws(() => checkBtcConfig({ rpc: '/unused', ...limits }), /btc.max_open/)
  }
})


test('a released offer stays released when a pending library read completes', async (t) => {
  const { d, st, offer } = await limitedDesk(t, { max_open_locks_total: 1 })
  const first = (await offer())[1]
  st.beforeRead = () => d.route('POST', '/v1/btc/release', { swap: first.swap })
  const answer = await d.route('POST', '/v1/btc/lock', { swap: first.swap, invoice: 'wallet-invoice' })
  assert.equal(answer[0], 409)
  assert.equal(d.swaps.get(first.swap).state, 'released')
  assert.equal((await offer())[0], 200)
})

test('quotes and firm share one allowance as offered coins become locked and claiming', async (t) => {
  const { d, st, offer, options } = await limitedDesk(t)
  options.cfg.btc.pairs[0].min_give = '100'
  options.cfg.btc.pairs[0].ladder = { levels: 4, step_bps: 25 }
  const depth = (margin = 0) => {
    const quotes = d.quotes(new Map([[X, st.spendable ?? 10000n]]), margin)
    return quotes.reduce((n, q) => BigInt(q.max_give) > n ? BigInt(q.max_give) : n, 0n)
  }
  assert.equal(depth(), 5000n)
  const first = (await offer('a', '3000'))[1]
  assert.equal(depth(), 2000n, 'offered counted once')
  const s = d.swaps.get(first.swap)
  s.state = 'locking'
  assert.equal(depth(), 2000n, 'locking is still in spendable')
  st.spendable = 7000n
  for (const state of ['locked', 'claiming']) {
    s.state = state
    assert.equal(depth(), 2000n, state + ' restored to inventory base')
    assert.equal(depth({ [X]: '1000' }), 1500n, 'margin deducted before share')
    assert.equal((await offer('b', '2001'))[0], 429)
  }
  assert.equal((await offer('b', '1950'))[0], 200)
  assert.equal(depth(), 0n, 'remaining 50 below minimum drops pair')
})

test('a slow BTC-to-asset receive does not queue asset-to-BTC admission', async (t) => {
  const { options } = await limitedDesk(t)
  options.cfg.btc.pairs.push({ give: 'BTC', want: X, rate_num: '1', rate_den: '1' })
  let entered, resume
  const started = new Promise((resolve) => { entered = resolve })
  const gate = new Promise((resolve) => { resume = resolve })
  options.cmd = async (name) => {
    if (name === 'lightning_receive') { entered(); await gate; return { invoice: 'operator-invoice' } }
    return {}
  }
  const d = await btcDesk(options)
  const holdings = async () => new Map([[X, 10000n]])
  const slow = d.route('POST', '/v1/btc/firm', { give_asset: 'BTC', want_asset: X, give: '1000', invoice: 'wallet' }, holdings, 0)
  await started
  let timer
  try {
    const fast = d.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '1000' }, holdings, 0)
    const answer = await Promise.race([fast, new Promise((resolve) => { timer = setTimeout(() => resolve([408]), 2000) })])
    assert.equal(answer[0], 200)
  } finally { clearTimeout(timer); resume(); await slow }
})

for (const state of ['locking', 'locked', 'released', 'lapsed', 'offered']) {
  test(`lock rechecks ${state} after a concurrent library read`, async (t) => {
    const { d, st, offer } = await limitedDesk(t)
    const first = (await offer())[1]
    const s = d.swaps.get(first.swap)
    st.beforeRead = () => { s.state = state; s.leg = 'htlc-1'; s.expires = Date.now() - 1 }
    const answer = await d.route('POST', '/v1/btc/lock', { swap: first.swap, invoice: 'wallet' })
    if (state === 'locking' || state === 'locked') {
      assert.deepEqual(answer, [200, { swap: first.swap, state, leg: 'htlc-1' }])
    } else {
      assert.equal(answer[0], 409)
      assert.equal(s.state, state)
      assert.equal((await d.route('POST', '/v1/btc/lock', { swap: first.swap, invoice: 'wallet' }))[0], 409)
    }
  })
}

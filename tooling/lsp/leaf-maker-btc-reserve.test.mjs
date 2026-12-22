// BTC the desk gives is reserved under the same per-source and total caps as an asset it gives,
// the offer ends at its own TTL, and a payment seen only after that is not paid.
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { btcDesk } from './leaf-maker-btc.mjs'

const HASH = 'cd'.repeat(32)
const X = 'aa'.repeat(32)

function fakeNode (st) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-reserve-'))
  const sock = path.join(dir, 'lightning-rpc')
  const now = () => Math.floor(Date.now() / 1000)
  const srv = net.createServer((c) => {
    let buf = ''
    c.on('data', (d) => {
      buf += d
      let req; try { req = JSON.parse(buf) } catch { return }
      const m = req.method
      if (m === 'pay' && st.failLeft > 0) {
        st.failLeft--
        st.pays.push({ status: 'failed', created_at: now() - 5 })
        return c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: 203, message: 'Ran out of routes to try' } }))
      }
      if (m === 'pay') {
        st.paid.push(req.params.bolt11)
        st.pays.push({ status: 'complete', created_at: now(), preimage: 'ee'.repeat(32) })
        return c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { status: 'complete', payment_preimage: 'ee'.repeat(32), amount_sent_msat: 1000000, amount_msat: 1000000 } }))
      }
      const result = m === 'listpeerchannels' ? { channels: [{ state: 'CHANNELD_NORMAL', spendable_msat: 400000000, receivable_msat: 300000000 }] }
        : m === 'decode' ? { valid: true, amount_msat: 1000000, payment_hash: HASH, created_at: now(), expiry: 7200, min_final_cltv_expiry: 18, payee: '02'.padEnd(66, '1'), routes: [] }
        : m === 'getroute' ? { route: [{ amount_msat: 1000000, delay: 18 }] }
        : m === 'listpays' ? { pays: st.pays }
        : m === 'invoice' ? { bolt11: 'lntb1desk', payment_hash: HASH, expires_at: now() + 14400 }
        : m === 'listinvoices' ? { invoices: [] }
        : {}
      c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }))
    })
  })
  return new Promise((ok) => srv.listen(sock, () => ok({ sock, close: () => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }) } })))
}

async function openDesk (t, limits = {}) {
  const st = { paid: [], pays: [], failLeft: 0, preimages: [], ready: false, receive: 'issuing' }
  const n = await fakeNode(st)
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'btcdesk-reserve-store-'))
  t.after(() => { n.close(); fs.rmSync(store, { recursive: true, force: true }) })
  const cmd = async (name, a) => {
    if (name === 'lightning_receive') return { invoice: 'lnsq1operator', payment_hash: HASH }
    if (name === 'lightning_receives') return { [HASH]: { state: st.receive, timeout: Math.floor(Date.now() / 1000) + 24 * 3600 } }
    if (name === 'lightning_receive_ready') return st.ready ? { ready: true } : { ready: false, why: 'the received leaf\'s round has not come' }
    if (name === 'lightning_receive_preimage') { st.preimages.push(a); return {} }
    if (name === 'lightning_payments' || name === 'locks') return name === 'locks' ? [] : {}
    return {}
  }
  const cfg = { store_dir: store, offer_ttl_seconds: 300, btc: {
    rpc: n.sock, keep_sats: '20000', ...limits,
    pairs: [{ give: 'BTC', want: X, rate_num: '1', rate_den: '1', min_give: '1000' }, { give: X, want: 'BTC', rate_num: '1', rate_den: '1', min_give: '1000' }],
  } }
  const options = { cfg, cmd, log: () => {}, liveRates: () => new Map() }
  const desk = await btcDesk(options)
  const holdings = async () => new Map([[X, 10_000_000n]])
  const giveBtc = (source = 'a', d = desk) => d.route('POST', '/v1/btc/firm', { give_asset: 'BTC', want_asset: X, give: '1000', invoice: 'lntb1wallet' }, holdings, 0, source)
  const giveAsset = (source = 'a', d = desk) => d.route('POST', '/v1/btc/firm', { give_asset: X, want_asset: 'BTC', give: '1000' }, holdings, 0, source)
  return { desk, st, options, giveBtc, giveAsset }
}

test('BTC the desk gives is capped per source and in total, and the source is kept', async (t) => {
  const { desk, giveBtc, options } = await openDesk(t)
  const replies = await Promise.all([giveBtc(), giveBtc(), giveBtc()])
  assert.deepEqual(replies.map((r) => r[0]), [200, 200, 429])
  assert.match(replies[2][1].error, /source/)
  assert.equal(desk.swaps.get(replies[0][1].swap).source, 'a')
  assert.equal((await giveBtc('b'))[0], 200)
  const restored = await btcDesk(options)
  assert.equal((await giveBtc('a', restored))[0], 429)
  const capped = await openDesk(t, { max_open_locks_total: 2 })
  assert.equal((await capped.giveBtc('a'))[0], 200)
  assert.equal((await capped.giveBtc('b'))[0], 200)
  const refused = await capped.giveBtc('c')
  assert.equal(refused[0], 429)
  assert.match(refused[1].error, /total/)
})

test('an offer of BTC and an offer of an asset do not share a reservation count', async (t) => {
  const { giveBtc, giveAsset } = await openDesk(t, { max_open_locks_per_source: 1 })
  assert.equal((await giveBtc())[0], 200)
  assert.equal((await giveAsset())[0], 200, 'an asset offer does not take a BTC slot')
  assert.equal((await giveBtc())[0], 429)
  const other = await openDesk(t, { max_open_locks_per_source: 1 })
  assert.equal((await other.giveAsset())[0], 200)
  assert.equal((await other.giveBtc())[0], 200, 'a BTC offer does not take an asset slot')
  assert.equal((await other.giveAsset())[0], 429)
})

test('a BTC offer past its price no longer reserves, and a payment seen after that is not paid', async (t) => {
  const { desk, st, giveBtc } = await openDesk(t, { max_open_locks_per_source: 1, unfinal_max_sats: '50000', unfinal_total_sats: '500000' })
  const first = (await giveBtc())[1]
  desk.swaps.get(first.swap).expires = Date.now() - 1000
  const second = await giveBtc()
  assert.equal(second[0], 200)
  assert.equal(desk.swaps.get(first.swap).state, 'lapsed')
  st.receive = 'issuing'
  desk.swaps.get(second[1].swap).expires = Date.now() - 1000
  await desk.tick()
  assert.equal(st.paid.length, 0)
  assert.equal(st.preimages.length, 0)
  assert.equal(desk.swaps.get(second[1].swap).state, 'void')
})

test('a payment still waiting after the offer lapses, and one already taken is paid after it', async (t) => {
  const waiting = await openDesk(t, { unfinal_max_sats: '50000', unfinal_total_sats: '500000' })
  const w = (await waiting.giveBtc())[1]
  waiting.st.receive = 'waiting'
  waiting.desk.swaps.get(w.swap).expires = Date.now() - 1000
  await waiting.desk.tick()
  assert.equal(waiting.st.paid.length, 0)
  assert.equal(waiting.desk.swaps.get(w.swap).state, 'lapsed')

  const live = await openDesk(t)
  const s = (await live.giveBtc())[1]
  live.st.receive = 'issuing'
  await live.desk.tick()
  assert.equal(live.st.paid.length, 0, 'without the caps the desk waits for the leaf')
  assert.equal(live.desk.swaps.get(s.swap).accepted, true)
  assert.equal(live.desk.swaps.get(s.swap).state, 'offered')
  live.desk.swaps.get(s.swap).expires = Date.now() - 1000
  live.st.ready = true
  await live.desk.tick()
  assert.equal(live.st.paid.length, 1, 'a payment taken inside the offer is paid once the leaf is final')
  assert.equal(live.st.preimages.length, 1)
})

test('a payment taken inside the offer is paid again after the offer, when the first attempt failed', async (t) => {
  const { desk, st, giveBtc } = await openDesk(t, { unfinal_max_sats: '50000', unfinal_total_sats: '500000' })
  st.failLeft = 1
  const f = (await giveBtc())[1]
  st.receive = 'issuing'
  await desk.tick()
  const s = desk.swaps.get(f.swap)
  assert.equal(s.state, 'offered')
  assert.equal(s.accepted, true)
  assert.equal(st.paid.length, 0)
  s.expires = Date.now() - 1000
  s.retry_at = Date.now() - 1000
  await desk.tick()
  assert.equal(st.paid.length, 1)
  assert.notEqual(s.state, 'void')
  assert.notEqual(s.state, 'lapsed')
})

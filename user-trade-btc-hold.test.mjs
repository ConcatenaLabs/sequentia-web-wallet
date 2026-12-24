// Web wallet hold-first BTC purchase flow (btc-ark.js, user-trade-btc.js, user-trade.js) and
// end-to-end integration against leaf-maker-btc.mjs: non-blocking pay (wait: false), desk-cancel
// recovery, htlc-1 fallback, crash recovery, and v1 backward-compatibility fallback.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createEngine, tradeSteps } from './user-trade.js'
import { mountBtcArk, arkConfig } from './btc-ark.js'
import { decodeBolt11 } from './bolt11.js'
import { btcDesk, HOLD_CLTV_DEFAULT } from './tooling/lsp/leaf-maker-btc.mjs'

const X = 'aa'.repeat(32)
const LNTB = 'lntb200u1p4wy0ptsp58klvvgcchzulj3kzftnj037meh8577j75uy903fsyfsupg2ld0sspp5u7vlrjpcpe8z952smk9zn6wefcsz55em92upm0lwsuf26e4hp3gsdq5v3snxgrrdpjkx6eqd9hqxqy9gcqcqz9c9qyysgqhy747ysgx623vxwyt83t875mje9s6kqn4j6flq8f24emqkwy7afhqpw92v23vewqxk8mxulxwg2cr86qyact8tks56v76tlzy45ps3gp87tptd'
const H = 'e799f1c8380e4e22d150dd8a29e9d94e202a533b2ab81dbfee8712ad66b70c51'
const P = 'ef'.repeat(32)
const SEND_DELTA = 258
const admitted = (pay, receive) => () => ({ pairs: { chains: { g: { pairs: [{ pay, receive, sources: ['btc-gateway'] }] } } }, genesis: 'g' })

function barkWorker (bark) {
  const w = {
    onmessage: null,
    postMessage ({ id, op, args }) {
      let value, error
      try {
        if (op !== 'open') {
          const c = args.command
          if (c === 'info') value = { network: 'testnet4', min_board_sat: '10000', max_vtxo_sat: '5000000', vtxo_exit_delta: 72, max_route_delay: 218, htlc_send_expiry_delta: SEND_DELTA }
          else if (c === 'balance') value = { spendable: '500000', total: '500000' }
          else if (c === 'pay_fee') value = { fee: '125', max_route_delay: 218, htlc_send_expiry_delta: SEND_DELTA }
          else if (c === 'pay') {
            bark.payArgs.push(args.args)
            bark.holds = bark.next === 'held'
            if (bark.onPay) bark.onPay(args.args)
            value = bark.next === 'failed-back' ? { state: 'none' }
              : bark.next === 'refused' ? { state: 'failed', reason: 'no route' }
                : bark.next === 'held' ? { state: 'pending' }
                  : { state: 'complete', preimage: bark.preimage || P }
          } else if (c === 'pay_status') {
            value = bark.holds ? { state: 'pending' }
              : bark.paid ? { state: 'complete', preimage: bark.preimage || P }
                : { state: 'none' }
          } else value = {}
        } else value = true
      } catch (e) { error = { message: e.message } }
      setTimeout(() => w.onmessage({ data: error ? { id, ok: false, error } : { id, ok: true, value } }), 0)
    },
    terminate () {},
  }
  return w
}

function walletStandIn () {
  const s = {
    locks: [], places: { instant_limit: null },
    info: { tip: { median_time: 1800000000 }, exit_delay_units: 2, server_info: { templates: { list: ['htlc-1', 'htlc-2'] }, locks: { unroll_seconds: 3600, max_seconds: 14 * 86400 }, fills: { round_interval_seconds: 60, block_seconds: 60 } } },
    calls: [], posts: [], coins: [{ leaf_id: 'c1', asset: X, value: '1000000', state: 'live', expiry: 1790000000 }],
    receives: {}, pays: {}, parts: [], ready: false,
  }
  const mem = new Map()
  s.mem = mem
  s.store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }
  s.lib = {
    command (cmd, a) {
      s.calls.push(cmd)
      switch (cmd) {
        case 'coins': return s.coins
        case 'plans': return { plans: [] }
        case 'sync': return {}
        case 'participations': return s.parts
        case 'info': return s.info
        case 'coin_places': return s.places
        case 'lightning_receive_quote': return { asset: X, amount: a.amount, fee: '200', value: String(BigInt(a.amount) - 200n), claim_margins: '416', claimed: String(BigInt(a.amount) - 616n) }
        case 'settle_quote': return { asset: X, value: a.value, fee: '3', after: String(BigInt(a.value) - 3n) }
        case 'lightning_receive': s.receives[a.hash] = { state: 'waiting' }; return { invoice: 'lnsqrt-x', fee: '200', value: String(BigInt(a.amount) - 200n) }
        case 'lightning_receives': return s.receives
        case 'lightning_receive_ready': return s.ready ? { ready: true } : { ready: false, why: 'waiting for round' }
        case 'lightning_post_preimage': s.posted = a.preimage; return {}
        case 'lightning_receive_preimage': s.receives[a.hash].preimage = a.preimage; s.receives[a.hash].state = 'received'; s.receives[a.hash].leaf = 'r1'; s.coins.push({ leaf_id: 'r1', asset: X, value: '39384', state: 'live' }); return {}
        case 'lock_request': s.lockAsked = a; s.locks.push({ role: 'payee', hash: a.hash, state: 'asked', asset: a.asset, value: a.amount }); return { kind: 'arca-lock-request', payment_hash: a.hash, asset: a.asset, value: a.amount, min_timeout: a.min_timeout, owner: 'k' }
        case 'lock_ready': {
          const l = s.locks.find((x) => x.hash === a.hash)
          return l && l.state === 'held' ? { ready: true, home_in: 99999 } : { ready: false, why: 'the lock has not come' }
        }
        case 'lock_paid': return { payment_hash: a.hash, paid: true }
        case 'lock_preimage': {
          const l = s.locks.find((x) => x.hash === a.hash)
          l.preimage = a.preimage; s.lockPosted = a.preimage; l.state = 'claimed'; l.claimed_into = ['lk1']
          s.coins.push({ leaf_id: 'lk1', asset: X, value: String(BigInt(l.value) - 416n), state: 'live' })
          return { payment_hash: a.hash, state: 'claimed' }
        }
        case 'locks': return s.locks
        case 'quote': return { coins: (a.leaves || []).map((l) => ({ leaf_id: l, fee: '3' })) }
        case 'participate': s.parts = a.leaves.map((l, i) => ({ participation: 'p' + i, state: 'pending' })); return { participations: s.parts }
        default: throw new Error('no command ' + cmd)
      }
    },
  }
  return s
}

test('btc-ark lightning().pay defaults wait: true and passes wait: false when requested', async (t) => {
  const bark = { next: 'held', payArgs: [] }
  const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark.close())
  await ark.open()
  const btc = ark.lightning()

  const r1 = await btc.pay({ invoice: LNTB, maxFeeSats: 125n, maxDelay: 366 })
  assert.equal(r1.state, 'pending')
  assert.equal(bark.payArgs[0].wait, true, 'wait defaults to true')

  const r2 = await btc.pay({ invoice: LNTB, maxFeeSats: 125n, maxDelay: 366, wait: false })
  assert.equal(r2.state, 'pending')
  assert.equal(bark.payArgs[1].wait, false, 'wait: false passed through to Bark')
})

test('user-trade-btc hold-first buy: sends hold: true, calls /v1/btc/lock then pay(wait: false), nudges /v1/btc/paid, claims and settles', async (t) => {
  const bark = { next: 'held', payArgs: [] }
  const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark.close())
  await ark.open()
  const s = walletStandIn()
  const nowMs = 1_700_000_000_000
  const btc = ark.lightning()
  // Override decode so invoice expiry is short (300s, matching hold TTL — well below v1's 2400s floor).
  const origDecode = btc.decode.bind(btc)
  btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

  const fetchJson = async (url, init) => {
    const b = init && init.body ? JSON.parse(init.body) : null
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
    s.posts.push([url.split('/v1/btc/')[1], b])
    if (url.endsWith('/v1/btc/firm')) {
      assert.equal(b.hold, true, 'wallet requests hold: true')
      return { swap: 's-hold-1', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
    }
    if (url.endsWith('/v1/btc/lock')) return { swap: 's-hold-1', state: 'awaiting_hold', leg: null }
    return {}
  }

  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  assert.ok(q.ok, q.why)

  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.hold, true)
  assert.equal(r.state, 'sent')
  assert.equal(bark.payArgs.length, 1)
  assert.equal(bark.payArgs[0].wait, false, 'non-blocking hold pay')
  const postNames = s.posts.map(([p]) => p)
  assert.ok(postNames.indexOf('lock') < postNames.indexOf('paid'), '/v1/btc/lock before /v1/btc/paid')
  const steps = tradeSteps({ r, payAsset: 'BTC', receiveAsset: X })
  assert.equal(steps.find((st) => st.state === 'now').key, 'wait-other')

  // While HTLC is held pending, advance keeps nudging /v1/btc/paid and waits.
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'sent')
  assert.equal(r.preimage, undefined)
  assert.equal(s.posts.filter(([p]) => p === 'paid').length, 2)

  // Desk locks htlc-2 and settles hold -> Bark reports complete with preimage.
  s.locks[0].state = 'held'
  bark.holds = false
  bark.paid = true
  r = await eng.advance(eng.records()[0])
  assert.equal(r.preimage, P)
  assert.equal(s.lockPosted, P, 'claimed via lock_preimage')
  assert.equal(r.receiveState, 'received')
  assert.ok(r.settle, 'claimed coin sent to settle round')

  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

test('user-trade-btc hold-first buy: desk fallback from htlc-2 to htlc-1 claims the receive cleanly', async (t) => {
  const bark = { next: 'held', payArgs: [] }
  const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark.close())
  await ark.open()
  const s = walletStandIn()
  const nowMs = 1_700_000_000_000
  const btc = ark.lightning()
  const origDecode = btc.decode.bind(btc)
  btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

  const fetchJson = async (url, init) => {
    const b = init && init.body ? JSON.parse(init.body) : null
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
    if (url.endsWith('/v1/btc/firm')) return { swap: 's-fb', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
    if (url.endsWith('/v1/btc/lock')) return { swap: 's-fb', state: 'awaiting_hold', leg: null }
    return {}
  }

  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  await eng.confirm(q.choice, q.ticket)
  assert.equal(eng.records()[0].leg, 'htlc-2')

  // Desk refused htlc-2 and locked htlc-1 instead, then settled hold.
  s.receives[H].state = 'issuing'
  bark.holds = false
  bark.paid = true
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.leg, 'htlc-1')
  assert.equal(s.posted, P)
  assert.equal(r.receiveState, 'received')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

test('user-trade-btc hold-first buy: desk cancelling hold returns trade cleanly without locking anything', async (t) => {
  const bark = { next: 'held', payArgs: [] }
  const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark.close())
  await ark.open()
  const s = walletStandIn()
  const nowMs = 1_700_000_000_000
  const btc = ark.lightning()
  const origDecode = btc.decode.bind(btc)
  btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

  let deskState = 'awaiting_hold'
  const fetchJson = async (url, init) => {
    const b = init && init.body ? JSON.parse(init.body) : null
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
    s.posts.push([url.split('/v1/btc/')[1], b])
    if (url.endsWith('/v1/btc/firm')) return { swap: 's-cancel', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
    if (url.endsWith('/v1/btc/lock')) return { swap: 's-cancel', state: 'awaiting_hold', leg: null }
    if (url.endsWith('/v1/btc/paid')) return { swap: 's-cancel', state: deskState }
    return {}
  }

  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  let r = await eng.confirm(q.choice, q.ticket)
  assert.equal(r.state, 'sent')

  // Desk cancels hold -> Bark fails back and drops payment -> payStatus returns 'none'.
  deskState = 'void'
  bark.holds = false
  bark.paid = false
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned')
  assert.equal(r.preimage, undefined)
})

test('user-trade-btc hold-first buy: refused /v1/btc/lock never calls btc.pay; v1 desk omits hold and runs v1 wait-first flow', async (t) => {
  // Refused /v1/btc/lock -> zero btc.pay calls.
  const bark1 = { next: 'held', payArgs: [] }
  const ark1 = mountBtcArk({ makeWorker: () => barkWorker(bark1), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark1.close())
  await ark1.open()
  const s1 = walletStandIn()
  const nowMs = 1_700_000_000_000
  const btc1 = ark1.lightning()
  const origDecode1 = btc1.decode.bind(btc1)
  btc1.decode = async (inv) => ({ ...(await origDecode1(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })
  const eng1 = createEngine({
    leaves: s1.lib, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s1.store, btc: btc1, now: () => nowMs,
    fetchJson: async (url, init) => {
      const b = init && init.body ? JSON.parse(init.body) : null
      if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
      if (url.endsWith('/v1/btc/firm')) return { swap: 's-ref', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
      if (url.endsWith('/v1/btc/lock')) throw new Error('the offer lapsed')
      return {}
    },
  })
  const q1 = await eng1.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  const r1 = await eng1.confirm(q1.choice, q1.ticket)
  assert.equal(r1.state, 'returned')
  assert.equal(bark1.payArgs.length, 0, 'never pays BTC if /v1/btc/lock failed')

  // v1 fallback: desk returns no hold flag -> wallet waits in 'waiting' and pays with wait: true once ready.
  const bark2 = { next: 'complete', payArgs: [] }
  const ark2 = mountBtcArk({ makeWorker: () => barkWorker(bark2), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark2.close())
  await ark2.open()
  const s2 = walletStandIn()
  const btc2 = ark2.lightning()
  const origDecode2 = btc2.decode.bind(btc2)
  btc2.decode = async (inv) => ({ ...(await origDecode2(inv)), expires_at: Math.floor(nowMs / 1000) + 7200 })
  const eng2 = createEngine({
    leaves: s2.lib, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s2.store, btc: btc2, now: () => nowMs,
    fetchJson: async (url, init) => {
      const b = init && init.body ? JSON.parse(init.body) : null
      if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
      if (url.endsWith('/v1/btc/firm')) return { swap: 's-v1', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'] }
      return {}
    },
  })
  const q2 = await eng2.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  let r2 = await eng2.confirm(q2.choice, q2.ticket)
  assert.equal(r2.hold, undefined)
  assert.equal(r2.state, 'waiting', 'v1 waits for desk lock before paying')
  assert.equal(bark2.payArgs.length, 0)
  s2.locks[0].state = 'held'
  r2 = await eng2.advance(eng2.records()[0])
  assert.equal(bark2.payArgs.length, 1)
  assert.equal(bark2.payArgs[0].wait, true, 'v1 uses blocking wait: true')
  assert.equal(r2.preimage, P)
})

test('end-to-end hold-first integration: web wallet engine <-> real btcDesk (htlc-2)', async (t) => {
  // Real btcDesk backed by mock CLN hold node, driven directly by createEngine + btc-ark.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-hold-cln-'))
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-hold-store-'))
  const sock = path.join(dir, 'lightning-rpc')
  const holds = new Map()
  const deskLocks = []
  const bark = { next: 'held', payArgs: [], holds: false, paid: false, preimage: null }
  // Track exact sats per minted hold invoice (since TPL_BOLT11 has a fixed 20,000 sat HRP).
  const mintedSats = new Map()
  const srv = net.createServer((c) => {
    let buf = ''
    c.on('data', (d) => {
      buf += d
      let req; try { req = JSON.parse(buf) } catch { return }
      const p = req.params || {}
      let result = {}
      if (req.method === 'listpeerchannels') result = { channels: [{ state: 'CHANNELD_NORMAL', spendable_msat: 400000000, receivable_msat: 300000000 }] }
      else if (req.method === 'holdinvoice') {
        holds.set(p.payment_hash, { payment_hash: p.payment_hash, state: 'waiting', amount_msat: p.amount_msat, received_msat: 0, cltv_expiry: null, blockheight: 1000 })
        mintedSats.set(p.payment_hash, BigInt(p.amount_msat) / 1000n)
        result = { payment_hash: p.payment_hash, state: 'waiting', received_msat: 0 }
      } else if (req.method === 'holdinvoicelookup') {
        result = holds.get(p.payment_hash) || { payment_hash: p.payment_hash, state: 'unknown' }
      } else if (req.method === 'holdinvoicesettle') {
        const h = holds.get(p.payment_hash)
        h.state = 'settled'; h.preimage = p.preimage
        // Simulate Lightning HTLC settling back to buyer's Bark wallet.
        bark.holds = false; bark.paid = true; bark.preimage = p.preimage
        result = { payment_hash: p.payment_hash, state: 'settled', resolved_htlcs: 1, received_msat: h.received_msat }
      } else if (req.method === 'holdinvoicecancel') {
        const h = holds.get(p.payment_hash)
        if (h) h.state = 'cancelled'
        result = { payment_hash: p.payment_hash, state: 'cancelled', failed_htlcs: 1, received_msat: 0 }
      } else if (req.method === 'invoice') {
        result = { bolt11: LNTB, payment_hash: '11'.repeat(32), expires_at: Math.floor(Date.now() / 1000) + (p.expiry || 300) }
      } else if (req.method === 'signinvoice') {
        result = { bolt11: p.invstring }
      }
      c.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }))
    })
  })
  await new Promise((ok) => srv.listen(sock, ok))
  t.after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(storeDir, { recursive: true, force: true }) })

  const s = walletStandIn()
  const opPosts = []
  const desk = await btcDesk({
    cfg: { store_dir: storeDir, offer_ttl_seconds: 300, btc: { rpc: sock, keep_sats: '20000', hold_invoice: true, pairs: [{ give: X, want: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000' }] } },
    cmd: async (name, a) => {
      if (name === 'locks') return deskLocks
      if (name === 'lightning_payments' || name === 'lightning_receives') return {}
      if (name === 'lightning_pay_quote') {
        const sw = [...desk.swaps.values()].at(-1)
        return { payment_hash: sw.hash, asset: X, amount: sw.give }
      }
      if (name === 'lock_to') {
        deskLocks.push({ role: 'payer', hash: a.request.payment_hash, state: 'locked', leaf_id: 'L1' })
        // Deliver lock to buyer's wallet too.
        const wl = s.locks.find((x) => x.hash === a.request.payment_hash)
        if (wl) wl.state = 'held'
        return { payment_hash: a.request.payment_hash, leaf_id: 'L1', inputs: ['c1'], change: '0' }
      }
      if (name === 'lightning_receive') throw new Error('probe refused')
      throw new Error('desk cmd ' + name)
    },
    log: () => {},
    liveRates: () => new Map(),
    opInfo: () => ({ templates: { list: ['htlc-1', 'htlc-2'] } }),
    postOp: async (p, b) => { opPosts.push([p, b]); return {} },
  })

  // When Bark pays the hold BOLT11, deliver the HTLC to the mock CLN hold node.
  bark.onPay = (a) => {
    const d = decodeBolt11(a.invoice)
    const h = holds.get(d.paymentHash)
    if (h) { h.state = 'accepted'; h.received_msat = h.amount_msat; h.cltv_expiry = 1000 + HOLD_CLTV_DEFAULT; h.blockheight = 1000 }
  }

  const ark = mountBtcArk({
    makeWorker: () => {
      const w = barkWorker(bark)
      const origPost = w.postMessage.bind(w)
      w.postMessage = (msg) => {
        if (msg.op === 'run' && (msg.args.command === 'info' || msg.args.command === 'pay_fee')) {
          const value = msg.args.command === 'info'
            ? { network: 'testnet4', min_board_sat: '10000', max_vtxo_sat: '5000000', vtxo_exit_delta: 12, max_route_delay: 36, htlc_send_expiry_delta: 36 }
            : { fee: '125', max_route_delay: 36, htlc_send_expiry_delta: 36 }
          setTimeout(() => w.onmessage({ data: { id: msg.id, ok: true, value } }), 0)
          return
        }
        return origPost(msg)
      }
      return w
    },
    mnemonic: () => 'x',
    config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }),
    decode: decodeBolt11,
  })
  t.after(() => ark.close())
  await ark.open()
  const btc = ark.lightning()
  // Align wallet's decoded expiry & sats with the hold minted for this hash (TPL_BOLT11 is fixed 20,000 sat).
  const origDecode = btc.decode.bind(btc)
  btc.decode = async (inv) => {
    const d = await origDecode(inv)
    const sats = mintedSats.get(d.payment_hash) ?? d.sats
    return { ...d, sats, msat: sats * 1000n, expires_at: Math.floor(Date.now() / 1000) + 300 }
  }

  const fetchJson = async (url, init) => {
    const p = new URL(url).pathname
    if (p === '/v1/quotes') return { quotes: desk.quotes(new Map([[X, 1_000_000n]]), 0) }
    const b = init && init.body ? JSON.parse(init.body) : {}
    const [code, body] = await desk.route('POST', p, b, async () => new Map([[X, 1_000_000n]]), 0, 'test')
    if (code >= 400) throw new Error(body.error || 'HTTP ' + code)
    return body
  }

  // Use a realistic tip median_time aligned with wall clock so desk's latestLockMinTimeout accepts the wallet's lock_request.
  s.info.tip.median_time = Math.floor(Date.now() / 1000)

  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  assert.ok(q.ok, q.why)

  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.hold, true)
  assert.equal(rec.state, 'sent')
  assert.equal(bark.payArgs[0].wait, false)

  // Desk stepNow sees the held HTLC, locks htlc-2, settles hold, and posts preimage!
  await desk.stepNow()
  const sw = desk.swaps.get(rec.swap)
  assert.equal(sw.state, 'settled')
  assert.equal(sw.posted, true)
  assert.equal(opPosts.length, 1)
  assert.equal(opPosts[0][0], '/v1/lock_preimage')
  assert.equal(opPosts[0][1].preimage, sw.own_preimage)

  // Wallet advances: learns preimage from Bark, claims htlc-2 lock, settles round!
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.preimage, sw.own_preimage)
  assert.equal(r.receiveState, 'received')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')

  // Desk tick sees claim -> swap done!
  deskLocks[0].state = 'claimed'
  await desk.tick()
  assert.equal(sw.state, 'done')
})

test('user-trade-btc hold-first buy: local payStatus returning none does not abandon a swap the desk already locked or settled', async (t) => {
  const bark = { next: 'held', payArgs: [] }
  const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark.close())
  await ark.open()
  const s = walletStandIn()
  const nowMs = 1_700_000_000_000
  const btc = ark.lightning()
  const origDecode = btc.decode.bind(btc)
  btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

  let deskState = 'locked'
  const fetchJson = async (url, init) => {
    const b = init && init.body ? JSON.parse(init.body) : null
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
    if (url.endsWith('/v1/btc/firm')) return { swap: 's-keep', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
    if (url.endsWith('/v1/btc/lock')) return { swap: 's-keep', state: 'awaiting_hold', leg: null }
    if (url.endsWith('/v1/btc/paid')) return { swap: 's-keep', state: deskState }
    return {}
  }

  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  await eng.confirm(q.choice, q.ticket)

  // Local Bark store reset -> payStatus returns 'none', while desk reports 'locked'.
  bark.holds = false
  bark.paid = false
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'sent', 'must not abandon while desk reports locked')

  // Operator delivers preimage via library sync -> wallet adopts preimage and claims!
  deskState = 'settled'
  s.locks[0].state = 'held'
  s.locks[0].preimage = P
  r = await eng.advance(eng.records()[0])
  assert.equal(r.preimage, P)
  assert.equal(r.receiveState, 'received')
})

test('user-trade-btc hold-first buy: payStatus none with transient /v1/btc/paid network or 5xx error keeps trade active and succeeds on next pass', async (t) => {
  const bark = { next: 'held', payArgs: [] }
  const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
  t.after(() => ark.close())
  await ark.open()
  const s = walletStandIn()
  const nowMs = 1_700_000_000_000
  const btc = ark.lightning()
  const origDecode = btc.decode.bind(btc)
  btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

  let paidMode = 'awaiting'
  let paidCalls = 0
  const fetchJson = async (url, init) => {
    const b = init && init.body ? JSON.parse(init.body) : null
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
    if (url.endsWith('/v1/btc/firm')) return { swap: 's-neterr', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
    if (url.endsWith('/v1/btc/lock')) return { swap: 's-neterr', state: 'awaiting_hold', leg: null }
    if (url.endsWith('/v1/btc/paid')) {
      paidCalls++
      if (paidMode === 'net-error') throw new Error('network timeout')
      if (paidMode === 'http-503') { const e = new Error('HTTP 503'); e.status = 503; throw e }
      if (paidMode === 'malformed') return {}
      if (paidMode === 'mismatch') return { swap: 'other-swap', state: 'void' }
      if (paidMode === 'unknown-null') return { swap: 's-neterr', state: null }
      if (paidMode === 'awaiting') return { swap: 's-neterr', state: 'awaiting_hold' }
      return { swap: 's-neterr', state: paidMode }
    }
    return {}
  }

  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs })
  const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
  await eng.confirm(q.choice, q.ticket)

  // Local payStatus returns 'none' while /v1/btc/paid suffers transient errors, inconclusive
  // answers (including null unknown-swap state), or active desk states before preimage arrives.
  bark.holds = false
  bark.paid = false
  for (const mode of ['net-error', 'http-503', 'malformed', 'mismatch', 'unknown-null', 'awaiting', 'locking', 'locked', 'settled', 'done']) {
    const beforeCalls = paidCalls
    paidMode = mode
    const r = await eng.advance(eng.records()[0])
    assert.equal(paidCalls, beforeCalls + 1, `/v1/btc/paid queried for ${mode}`)
    assert.equal(r.state, 'sent', `must stay active when /v1/btc/paid is ${mode}`)
    assert.equal(r.preimage, undefined)
  }

  // Next pass: operator delivers preimage -> trade claims and settles cleanly.
  s.locks[0].state = 'held'
  s.locks[0].preimage = P
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.preimage, P)
  assert.equal(r.receiveState, 'received')
  s.parts.forEach((p) => { p.state = 'released'; p.new_leaves = [{ state: 'live' }] })
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled')
})

test('user-trade-btc hold-first buy: payStatus none with explicit desk terminal state transitions to returned', async (t) => {
  for (const terminalState of ['lapsed', 'void', 'returned', 'released']) {
    const bark = { next: 'held', payArgs: [] }
    const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    t.after(() => ark.close())
    await ark.open()
    const s = walletStandIn()
    const nowMs = 1_700_000_000_000
    const btc = ark.lightning()
    const origDecode = btc.decode.bind(btc)
    btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

    const swapId = `s-term-${terminalState}`
    let deskState = 'awaiting_hold'
    const fetchJson = async (url, init) => {
      const b = init && init.body ? JSON.parse(init.body) : null
      if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
      if (url.endsWith('/v1/btc/firm')) return { swap: swapId, invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
      if (url.endsWith('/v1/btc/lock')) return { swap: swapId, state: 'awaiting_hold', leg: null }
      if (url.endsWith('/v1/btc/paid')) return { swap: swapId, state: deskState }
      return {}
    }

    const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs })
    const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
    await eng.confirm(q.choice, q.ticket)

    bark.holds = false
    bark.paid = false
    deskState = terminalState
    const r = await eng.advance(eng.records()[0])
    assert.equal(r.state, 'returned', `terminal desk state ${terminalState} returns trade`)
    assert.equal(r.preimage, undefined)
  }
})

test('user-trade-btc hold-first buy: malformed or mismatched /v1/btc/lock acknowledgement refuses to call btc.pay; ready states proceed', async (t) => {
  const badAcks = [
    ['null body', null],
    ['array body', []],
    ['empty object', {}],
    ['missing swap', { state: 'awaiting_hold', leg: null }],
    ['mismatched swap', { swap: 'other-swap', state: 'awaiting_hold', leg: null }],
    ['unexpected offered state', { swap: 's-bad-ack', state: 'offered', leg: null }],
    ['unexpected void state', { swap: 's-bad-ack', state: 'void', leg: null }],
    ['unexpected settled state', { swap: 's-bad-ack', state: 'settled', leg: null }],
    ['unexpected done state', { swap: 's-bad-ack', state: 'done', leg: null }],
    ['missing state', { swap: 's-bad-ack', leg: null }],
  ]
  for (const [label, ack] of badAcks) {
    const bark = { next: 'held', payArgs: [] }
    const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    t.after(() => ark.close())
    await ark.open()
    const s = walletStandIn()
    const nowMs = 1_700_000_000_000
    const btc = ark.lightning()
    const origDecode = btc.decode.bind(btc)
    btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

    const eng = createEngine({
      leaves: s.lib, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs,
      fetchJson: async (url, init) => {
        const b = init && init.body ? JSON.parse(init.body) : null
        if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
        s.posts.push([url.split('/v1/btc/')[1], b])
        if (url.endsWith('/v1/btc/firm')) return { swap: 's-bad-ack', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
        if (url.endsWith('/v1/btc/lock')) return ack
        return {}
      },
    })
    const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
    const r = await eng.confirm(q.choice, q.ticket)
    assert.equal(r.state, 'returned', `${label}: returns trade cleanly`)
    assert.equal(bark.payArgs.length, 0, `${label}: never calls btc.pay`)
    assert.ok(s.posts.some(([p, b]) => p === 'release' && b && b.swap === 's-bad-ack'), `${label}: releases offer`)
  }

  for (const readyState of ['awaiting_hold', 'locking', 'locked']) {
    const bark = { next: 'held', payArgs: [] }
    const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    t.after(() => ark.close())
    await ark.open()
    const s = walletStandIn()
    const nowMs = 1_700_000_000_000
    const btc = ark.lightning()
    const origDecode = btc.decode.bind(btc)
    btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })

    const swapId = `s-ok-${readyState}`
    const eng = createEngine({
      leaves: s.lib, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs,
      fetchJson: async (url, init) => {
        const b = init && init.body ? JSON.parse(init.body) : null
        if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
        if (url.endsWith('/v1/btc/firm')) return { swap: swapId, invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: ['htlc-2'], hold: true }
        if (url.endsWith('/v1/btc/lock')) return { swap: swapId, state: readyState, leg: readyState === 'awaiting_hold' ? null : 'htlc-2' }
        return {}
      },
    })
    const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
    const r = await eng.confirm(q.choice, q.ticket)
    assert.equal(r.state, 'sent', `${readyState}: proceeds to pay`)
    assert.equal(bark.payArgs.length, 1, `${readyState}: calls btc.pay once`)
    assert.equal(bark.payArgs[0].wait, false, `${readyState}: uses wait: false`)
  }
})

test('user-trade-btc hold-first buy: htlc-2 ticket matches exact claimed-and-settled atoms; htlc-1 keeps operator receive fee', async (t) => {
  const nowMs = 1_700_000_000_000
  const runCase = async (lockList) => {
    const bark = { next: 'held', payArgs: [] }
    const ark = mountBtcArk({ makeWorker: () => barkWorker(bark), mnemonic: () => 'x', config: arkConfig({ server: 'https://s', esplora: 'https://e', network: 'testnet4' }), decode: decodeBolt11 })
    t.after(() => ark.close())
    await ark.open()
    const s = walletStandIn()
    const btc = ark.lightning()
    const origDecode = btc.decode.bind(btc)
    btc.decode = async (inv) => ({ ...(await origDecode(inv)), expires_at: Math.floor(nowMs / 1000) + 300 })
    const fetchJson = async (url, init) => {
      const b = init && init.body ? JSON.parse(init.body) : null
      if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: X, want_asset: 'BTC', rate_num: '1', rate_den: '2', min_give: '1000', max_give: '1000000' }] }
      if (url.endsWith('/v1/btc/firm')) return { swap: 's-exact', invoice: LNTB, give: b.give, want: '20000', expires_at: Math.floor(nowMs / 1000) + 300, lock: lockList, hold: true }
      if (url.endsWith('/v1/btc/lock')) return { swap: 's-exact', state: 'awaiting_hold', leg: null }
      return {}
    }
    const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted: admitted('BTC', X), store: s.store, btc, now: () => nowMs })
    const q = await eng.quote({ payAsset: 'BTC', receiveAsset: X, amount: '20125' })
    assert.ok(q.ok, q.why)
    return { s, bark, eng, q }
  }

  // htlc-2: 20,125 sats -> size.receive = 40,250 gross X -> 40,250 - 416 - 3 = 39,831 net X (no 200-atom receive fee).
  const h2 = await runCase(['htlc-2'])
  assert.equal(h2.q.ticket.amountIn, '20125')
  assert.equal(h2.q.ticket.amountOut, String(40250n - 416n - 3n))
  assert.deepEqual(h2.q.ticket.fees, [{ asset: 'BTC', atoms: '125' }, { asset: X, atoms: '419' }])
  await h2.eng.confirm(h2.q.choice, h2.q.ticket)
  h2.s.locks[0].state = 'held'
  h2.bark.holds = false; h2.bark.paid = true
  await h2.eng.advance(h2.eng.records()[0])
  const claimed = h2.s.coins.find((c) => c.leaf_id === 'lk1')
  assert.equal(claimed.value, String(40250n - 416n))
  assert.equal(String(BigInt(claimed.value) - 3n), h2.q.ticket.amountOut, 'hold htlc-2 ticket matches actual received atoms exactly')

  // htlc-1 (no htlc-2 offered): deducts the 200-atom operator receive fee -> 39,631 net X.
  const h1 = await runCase([])
  assert.equal(h1.q.ticket.amountIn, '20125')
  assert.equal(h1.q.ticket.amountOut, String(40250n - 200n - 416n - 3n))
  assert.deepEqual(h1.q.ticket.fees, [{ asset: 'BTC', atoms: '125' }, { asset: X, atoms: '619' }])
})

// Whether the network still has a transaction is read from the transaction itself, /tx/<id>: the
// explorer answers /tx/<id>/status with {"confirmed":false} for an id nobody knows, and only /tx/<id>
// (and /hex) with 404 "Transaction not found", as the live explorer does on both chains.
// Each read here runs the page's own code against an explorer that answers as that one does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn = (sig) => { const i = html.indexOf(sig); assert.ok(i >= 0, sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
const run = (src, g) => { const sb = { Date, Map, Set, JSON, Math, Number, String, Promise, ...g }; vm.createContext(sb); vm.runInContext(src, sb); return sb }

// The explorer as it answers: known ids (`txs`: id -> { status }) and every other id unknown.
function explorer (txs) {
  const asked = []
  const fetch = async (url) => {
    const path = String(url).replace(/^.*?\/(?:testnet4\/)?api/, '')
    asked.push(path)
    const m = /^\/tx\/([0-9a-f]+)(\/status)?$/.exec(path)
    if (m && m[2]) { const v = (txs[m[1]] || {}).status || { confirmed: false }; return { ok: true, status: 200, json: async () => v } }
    if (m && txs[m[1]]) return { ok: true, status: 200, json: async () => ({ txid: m[1], ...txs[m[1]] }) }
    return { ok: false, status: 404, json: async () => null, text: async () => 'Transaction not found' }
  }
  return { fetch, asked }
}

// The page's send checks (index.html checkInMempool and what it needs), run against an explorer
// that answers GET /tx/<id> as the live one does and takes POST /tx with the answer `post` gives.
async function sendChecks ({ ring = [], known = {}, post = () => [200, 'ok'], get = null } = {}) {
  const { repostAnswer } = await import('./own-txs.js')
  const src = 'var _mempoolMiss = new Map(); var _sendVerdict = new Map(); var _rebuildNext = false; const MISS_GAP_MS = 60000;\n' +
    // (From sendVerdict to the end of checkInMempool: the words, the chain and the check, as the page has them.)
    html.slice(html.indexOf('function sendVerdict('), html.indexOf('\n}\n', html.indexOf('async function checkInMempool(')) + 3) + fn('function forgetOwnTx(') +
    '\nthis.check = checkInMempool; this.verdict = sendVerdict; this.ring = _ownTxRing; this.words = verdictWords; this.rebuild = () => _rebuildNext;'
  let now = 1_000_000
  const posted = []
  const ex = explorer(known)
  const fetch = async (url, o) => {
    if (o && o.method === 'POST') { posted.push(o.body); const [status, text] = post(o.body); if (status === 'throw') throw new TypeError('Failed to fetch'); return { ok: status < 300, status, text: async () => text } }
    if (get) { const r = get(String(url)); if (r) return r }
    return ex.fetch(url)
  }
  // Fake transactions: the hex is "tx:<id>"; their coins come from the ring's `ins`.
  class Transaction { constructor (h) { if (!/^tx:/.test(h)) throw new Error('hex'); this.h = h } txid () { const id = this.h.slice(3); return { toString: () => id } } }
  const sb = run(src, { fetch, ESPLORA: 'https://x/api', repostAnswer, txInputs: () => null, Transaction, _ownTxRing: ring,
    renderHistory () {}, renderBalance () {}, sync: async () => {}, Date: { now: () => now } })
  const twice = async (id) => { await sb.check(id); now += 61_000; await sb.check(id) }
  return { sb, twice, posted, asked: ex.asked, tick: (ms) => { now += ms } }
}
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64)
const plain = (x) => JSON.parse(JSON.stringify(x))   // (made in the page's sandbox)

test('a send the explorer stops showing is posted again at the second miss, a minute apart; taken, it stays out and nothing is said', async () => {
  const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: ['f'.repeat(64) + ':0'] }], post: () => [200, A] })
  await t.sb.check(A)
  assert.equal(t.posted.length, 0, 'one miss posts nothing')
  t.tick(61_000); await t.sb.check(A)
  assert.deepEqual(plain(t.posted), ['tx:' + A], 'the second miss posts it again')
  assert.equal(t.sb.verdict(A), null, 'taken: nothing is said')
  assert.equal(t.sb.ring.length, 1, 'and it stays in the replay')
  // The count starts over: two more misses, a minute apart, before it is posted again.
  t.tick(61_000); await t.sb.check(A)
  assert.equal(t.posted.length, 1)
  assert.ok(t.asked.every((p) => !p.endsWith('/status')), 'never asked of /status, which answers for any id')
})

test('posted again and refused because its coins are spent: it leaves the replay, with its speed-up child, and is said replaced', async () => {
  const ring = [{ hex: 'tx:' + A, at: 1, ins: ['f'.repeat(64) + ':0'] }, { hex: 'tx:' + B, at: 2, ins: [A + ':1'] }]
  const t = await sendChecks({ ring, post: () => [400, 'bad-txns-inputs-missingorspent'] })
  await t.twice(A)
  assert.deepEqual(plain(t.sb.verdict(A)), { kind: 'beaten' })
  assert.deepEqual(plain(t.sb.verdict(B)), { kind: 'beaten' }, 'the child that spends its output goes with it')
  assert.equal(t.sb.ring.length, 0)
  assert.match(t.sb.words(t.sb.verdict(A)), /^Replaced: another transaction spent its coins/)
  assert.equal(t.sb.rebuild(), true, 'and the next sync reads the wallet from empty (a scan answers nothing for a send that only left)')
})

test('posted again and refused for a reason of the node\'s own: that reason is said; "already in the chain" is out', async () => {
  let t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], post: () => [400, 'mempool min fee not met, 100 < 300'] })
  await t.twice(A)
  assert.deepEqual(plain(t.sb.verdict(A)), { kind: 'refused', words: 'mempool min fee not met, 100 < 300' })
  assert.match(t.sb.words(t.sb.verdict(A)), /^Refused by the network when the wallet sent it again \(mempool min fee not met, 100 < 300\)/)
  t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], post: () => [400, 'sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}'] })
  await t.twice(A)
  assert.equal(t.sb.verdict(A), null, 'already in the chain: there, not dropped')
  assert.equal(t.sb.ring.length, 1)
})

test('no verdict from absence: a 5xx, a timeout, an explorer failure, or a send the replay does not hold decide nothing', async () => {
  for (const post of [() => [503, 'bad gateway'], () => ['throw'], () => [400, 'Command failed: sequentia-cli sendrawtransaction (killed)']]) {
    const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], post })
    await t.twice(A)
    assert.equal(t.posted.length, 1)
    assert.equal(t.sb.verdict(A), null)
    assert.equal(t.sb.ring.length, 1, 'still in the replay')
  }
  // After a reload the replay is empty: never posted, never said dropped.
  const t = await sendChecks({ ring: [] })
  await t.twice(C)
  assert.equal(t.posted.length, 0)
  assert.equal(t.sb.verdict(C), null)
  // A 5xx on the read counts no miss.
  const u = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], get: () => ({ ok: false, status: 502, json: async () => null }) })
  await u.twice(A); await u.twice(A)
  assert.equal(u.posted.length, 0, 'a 5xx on /tx/<id> is not a miss')
})

test('a send whose parent the replay holds is posted after its parent; a parent refused decides for both', async () => {
  const ring = [{ hex: 'tx:' + A, at: 1, ins: ['f'.repeat(64) + ':0'] }, { hex: 'tx:' + B, at: 2, ins: [A + ':0'] }]
  let t = await sendChecks({ ring, post: () => [200, 'x'] })
  await t.twice(B)
  assert.deepEqual(plain(t.posted), ['tx:' + A, 'tx:' + B], 'its parent first')
  t = await sendChecks({ ring: ring.map((e) => ({ ...e })), post: (h) => h === 'tx:' + A ? [400, 'bad-txns-inputs-missingorspent'] : [200, 'x'] })
  await t.twice(B)
  assert.deepEqual(plain(t.posted), ['tx:' + A], 'the child is not posted after a refused parent')
  assert.deepEqual(plain(t.sb.verdict(B)), { kind: 'beaten' })
  assert.deepEqual(plain(t.sb.verdict(A)), { kind: 'beaten' })
})

test('a Lightning funding the network does not have is sent again; a Bitcoin close nobody has is not seen', async () => {
  // lnRebroadcastFunding: posted again only on a 404, cleared once seen or once the node refuses it.
  const { repostAnswer } = await import('./own-txs.js')
  for (const [get, post, cleared, posts] of [[200, null, true, 0], [404, [200, 'x'], false, 1], [404, [400, 'bad-txns-inputs-missingorspent'], true, 1],
    [404, [400, 'mempool min fee not met'], true, 1], [404, [502, ''], false, 1], [503, null, false, 0]]) {
    const done = [], posted = []
    const lb = run(fn('async function lnRebroadcastFunding(') + '\nthis.go = lnRebroadcastFunding;', { repostAnswer, T4_API: '/t4', ESPLORA: '/api', console: { info () {}, warn () {} },
      lnPendingFunding: () => ({ chain: 'seq', txid: '0f', hex: 'beef' }), lnClearFunding: (t) => done.push(t),
      fetch: async (url, o) => { if (o && o.method === 'POST') { posted.push(url); return { ok: post[0] < 300, status: post[0], text: async () => post[1] } } return { ok: get === 200, status: get } } })
    await lb.go()
    assert.equal(done.length > 0, cleared, `${get} ${post}`); assert.equal(posted.length, posts, `${get} ${post}`)
  }
  // lnCloseSeen: an unknown Bitcoin close is not seen.
  const src = 'const _closeSeenAt = new Map(); var _btcScanAt = 5;\n' + fn('async function lnCloseSeen(') + '\nthis.seen = lnCloseSeen;'
  const ex = explorer({ '0d': { status: { confirmed: false } } })
  const sb = run(src, { fetch: ex.fetch, T4_API: 'https://x/testnet4/api', wollet: {} })
  assert.equal(await sb.seen('BTC', '0c'), false, 'unknown to the Bitcoin explorer: not seen')
  assert.equal(typeof await sb.seen('BTC', '0d'), 'boolean')
  assert.ok(!ex.asked.some((p) => p.endsWith('/status')))
})


test('the restricted host reads where a trade stands from the transaction, and calls it gone only on a block that spends its coins elsewhere', async () => {
  const { makeRestrictedHost } = await import('./restricted-host.js')
  const T = 'd'.repeat(64), O = 'e'.repeat(64)
  const answers = {}
  let down = false
  const host = makeRestrictedHost({ esplora: async (path) => {
    if (down) throw new Error('explorer: HTTP 503')
    if (path in answers) return answers[path]
    const m = /^\/tx\/([0-9a-f]{64})\/outspend\/\d+$/.exec(path)
    if (m) return { spent: false } // as the explorer: for an output of any id at all
    throw new Error('explorer: HTTP 404')
  } })
  assert.equal(await host.status(T, [O + ':1']), 'unknown', 'not known, its coin unspent: nothing concluded')
  answers[`/tx/${O}/outspend/1`] = { spent: true, txid: 'f'.repeat(64), status: { confirmed: false } }
  assert.equal(await host.status(T, [O + ':1']), 'unknown', 'spent elsewhere in the mempool only: nothing concluded')
  answers[`/tx/${O}/outspend/1`] = { spent: true, txid: 'f'.repeat(64), status: { confirmed: true, block_height: 9 } }
  assert.equal(await host.status(T, [O + ':1']), 'gone', 'a block spends its coin in another transaction')
  answers[`/tx/${T}`] = { txid: T, status: { confirmed: false } }
  assert.equal(await host.status(T, [O + ':1']), 'pending')
  down = true
  assert.equal(await host.status(T, [O + ':1']), 'unreadable', 'a 5xx decides nothing')
})

test('the stake list keeps a bond the explorer does not show unless the node refuses it posted again', async () => {
  const { repostAnswer } = await import('./own-txs.js')
  const src = fn('async function refreshStakes(') + '\nthis.refresh = refreshStakes;'
  const store = {}
  const B1 = '1'.repeat(64), B2 = '2'.repeat(64), B3 = '3'.repeat(64)
  const answers = { [B2]: [400, 'bad-txns-inputs-missingorspent'], [B3]: [502, ''] }
  const posted = []
  const sb = run(src, {
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v } }, STAKES: 'stakes', STAKE_CSV: 1, STAKE_PERIOD_LABEL: 'x',
    stakeRecords: { STAKE_CSVS: [], findStakes: async () => [], unbondingSupported: () => false }, stakeCtx: () => ({}), tipHeight: async () => 10,
    STAKE_STATES: new Map(), renderStake () {}, renderBalance () {}, ESPLORA: '/api', repostAnswer, ownTxChain: () => [], lwk: {},
    fetch: async (url, o) => {
      if (o && o.method === 'POST') { posted.push(o.body); const [status, text] = answers[o.body.slice(3)] || [200, 'ok']; return { ok: status < 300, status, text: async () => text } }
      return { ok: false, status: 404, json: async () => null }
    },
  })
  store.stakes = JSON.stringify([B1, B2, B3].map((txid) => ({ txid, hex: 'hx:' + txid, time: 0 })).concat([{ txid: 'a'.repeat(64), time: 0 }]))
  await sb.refresh()
  const left = JSON.parse(store.stakes).map((s) => s.txid)
  assert.deepEqual(left, [B1, B3, 'a'.repeat(64)], 'taken again, a 5xx, and one without bytes are kept; the refused one is dropped')
  assert.deepEqual(posted.length, 3)
})

test('a covenant fill applies its transaction in the wallet\'s queue, never between a scan\'s read and its apply', async () => {
  const { makeCovenantHooks } = await import('./covenant-fill-host.js')
  const order = []
  let inQueue = false
  const hooks = makeCovenantHooks({
    wasm: { Transaction: class { constructor (h) { this.h = h } } },
    wollet: { applyTransaction: () => order.push(inQueue ? 'applied in the queue' : 'applied outside the queue') },
    esploraFetch: async () => ({ ok: true, text: async () => 'ab'.repeat(32) }),
    noteOwnTx: () => {}, network: {}, mnemonic: () => '', receiveAddress: () => '', fee: { asset: 'aa', atoms: 1n },
    withWollet: async (f) => { inQueue = true; try { return await f() } finally { inQueue = false } },
  })
  await hooks.broadcast('00')
  assert.deepEqual(order, ['applied in the queue'])
  for (const f of ['swap.js', 'user-onchain.js']) assert.match(readFileSync(new URL('./' + f, import.meta.url), 'utf8'), /withWollet: (C|ctx)\.withWollet/g, f)
  assert.match(html, /esploraFetch: \(path, opts\)=> fetch\(ESPLORA \+ path, opts\), noteOwnTx, withWollet,/)
})

test('a funding output reads unspent only when the explorer knows its transaction', async () => {
  const src = fn('async function fundingOnChain(') + '\nthis.read = fundingOnChain;'
  const known = new Set(['0a'])
  const sb = run(src, { T4_API: '/t4', ESPLORA: '/api', fetch: async (url) => {
    const m = /\/tx\/(\w+)(\/outspend\/\d+)?$/.exec(url)
    if (m[2]) return { ok: true, status: 200, json: async () => ({ spent: false }) } // as the explorer: for any id
    return { ok: known.has(m[1]), status: known.has(m[1]) ? 200 : 404 }
  } })
  assert.equal(await sb.read('seq', '0a', 0), 'unspent')
  assert.equal(await sb.read('seq', '0b', 0), null, 'an unknown funding is not "unspent": the channel is not called stuck')
})

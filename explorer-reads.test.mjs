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
// that answers GET /tx/<id> and /tx/<id>/outspend/<n> as the live one does ({"spent":false} for any
// id unless `spends` names a spender) and takes POST /tx with the answer `post` gives.
async function sendChecks ({ ring = [], known = {}, post = () => [200, 'ok'], get = null, spends = {} } = {}) {
  const { repostAnswer, spentElsewhere } = await import('./own-txs.js')
  const src = html.slice(html.indexOf('const _mempoolMiss = new Map();'), html.indexOf('\n}\n', html.indexOf('async function checkInMempool(')) + 3) + fn('function forgetOwnTx(') +
    '\nthis.check = checkInMempool; this.verdict = sendVerdict; this.ring = _ownTxRing; this.words = verdictWords; this.miss = (id) => _mempoolMiss.get(id);'
  let now = 1_000_000
  const posted = [], asked = []
  const ex = explorer(known)
  const fetch = async (url, o) => {
    if (o && o.method === 'POST') { posted.push(o.body); const [status, text] = post(o.body); if (status === 'throw') throw new TypeError('Failed to fetch'); return { ok: status < 300, status, text: async () => text } }
    if (get) { const r = get(String(url)); if (r) return r }
    const m = /\/tx\/([0-9a-f]+)\/outspend\/(\d+)$/.exec(String(url))
    if (m) { asked.push(m[0]); const v = spends[`${m[1]}:${m[2]}`] || { spent: false }; return { ok: true, status: 200, json: async () => v } }
    return ex.fetch(url)
  }
  // Fake transactions: the hex is "tx:<id>"; their coins come from the ring's `ins`.
  class Transaction { constructor (h) { if (!/^tx:/.test(h)) throw new Error('hex'); this.h = h } txid () { const id = this.h.slice(3); return { toString: () => id } } }
  const verdicts = new Map()
  let syncs = 0
  const sb = run(src, { fetch, ESPLORA: 'https://x/api', repostAnswer, spentElsewhere, txInputs: () => null, Transaction, _ownTxRing: ring, _sendVerdict: verdicts,
    renderHistory () {}, renderBalance () {}, sync: async () => { syncs++ }, Date: { now: () => now } })
  const twice = async (id) => { await sb.check(id); now += 61_000; await sb.check(id) }
  return { sb, twice, posted, asked: () => [...ex.asked, ...asked], tick: (ms) => { now += ms }, syncs: () => syncs }
}
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64), F = 'f'.repeat(64), X = '9'.repeat(64)
const plain = (x) => JSON.parse(JSON.stringify(x))   // (made in the page's sandbox)

test('a send the explorer stops showing is posted again at the second miss, a minute apart; taken, it stays out and nothing is said', async () => {
  const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }], post: () => [200, A] })
  await t.sb.check(A)
  assert.equal(t.posted.length, 0, 'one miss posts nothing')
  t.tick(61_000); await t.sb.check(A)
  assert.deepEqual(plain(t.posted), ['tx:' + A], 'the second miss posts it again')
  assert.equal(t.sb.verdict(A), null, 'taken: nothing is said')
  assert.equal(t.sb.ring.length, 1, 'and it stays in the replay')
  t.tick(61_000); await t.sb.check(A)
  assert.equal(t.posted.length, 1, 'the count starts over')
  assert.ok(t.asked().every((p) => !p.endsWith('/status')), 'never asked of /status, which answers for any id')
})

test('no answer to the post ends a send: whatever the node says, it stays in the replay, nothing is said over, its words are shown, and the next post waits longer', async () => {
  for (const w of ['bad-txns-inputs-missingorspent', 'missing-inputs', 'txn-mempool-conflict', 'insufficient fee, rejecting replacement ' + B, 'min relay fee not met, 1062 < 10620',
    'mempool min fee not met, 1 < 2', 'too-long-mempool-chain, too many unconfirmed ancestors [limit: 25]', 'non-BIP68-final', 'tx-size', 'dust', 'TX decode failed']) {
    const ring = [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }, { hex: 'tx:' + B, at: 2, ins: [A + ':1'] }]
    const t = await sendChecks({ ring, post: () => [400, w] })
    await t.twice(A)
    assert.equal(t.posted.length, 1, w)
    assert.equal(t.sb.verdict(A), null, w); assert.equal(t.sb.verdict(B), null, w)
    assert.equal(t.sb.ring.length, 2, 'nothing leaves the replay: ' + w)
    assert.equal(t.syncs(), 0, 'nothing is read again from empty: ' + w)
    assert.equal(t.sb.miss(A).words, w)
  }
  // The back-off: 1, 2, 4, 8, then every 10 minutes between posts.
  const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }], post: () => [400, 'min relay fee not met, 1 < 2'] })
  await t.twice(A)
  const at = [1]
  for (let minute = 1; minute <= 40; minute++) { t.tick(60_000); await t.sb.check(A); if (t.posted.length > at.length) at.push(minute + 1) }
  assert.deepEqual(at, [1, 2, 4, 8, 16, 26, 36], 'posted at minutes 1, then 1, 2, 4, 8, 10 and 10 later')
})

test('another transaction spending a coin, named by the explorer: being replaced until it is in a block; then the send and its child end, named', async () => {
  const ring = [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }, { hex: 'tx:' + B, at: 2, ins: [A + ':1'] }]
  const spends = { [F.slice(0) + ':0']: { spent: true, txid: X, status: { confirmed: false } } }
  const t = await sendChecks({ ring, spends, post: () => [400, 'bad-txns-inputs-missingorspent'] })
  await t.twice(A)
  assert.equal(t.posted.length, 0, 'being replaced: not posted again')
  assert.equal(t.sb.verdict(A), null); assert.equal(t.sb.miss(A).replacing, X)
  assert.equal(t.sb.ring.length, 2, 'nothing forgotten before a block or the scan')
  spends[F + ':0'] = { spent: true, txid: X, status: { confirmed: true, block_height: 9 } }
  t.tick(61_000); await t.sb.check(A)
  assert.deepEqual(plain(t.sb.verdict(A)), { kind: 'beaten', by: X })
  assert.deepEqual(plain(t.sb.verdict(B)), { kind: 'parent', by: A }, 'its child, in its own words')
  assert.equal(t.sb.ring.length, 0)
  assert.match(t.sb.words(t.sb.verdict(A)), /^Replaced by 99999999…: another transaction spent its coins/)
  assert.match(t.sb.words(t.sb.verdict(B)), /^It spends what payment aaaaaaaa… made, and that payment was replaced/)
  assert.equal(t.syncs(), 1, 'the scan after reads the coins as they are')
})

test('a 5xx, a timeout, or a send the replay does not hold decide nothing and post nothing', async () => {
  for (const post of [() => [503, 'bad gateway'], () => ['throw'], () => [400, 'Command failed: sequentia-cli sendrawtransaction (killed)']]) {
    const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], post })
    await t.twice(A)
    assert.equal(t.posted.length, 1)
    assert.equal(t.sb.verdict(A), null)
    assert.equal(t.sb.ring.length, 1, 'still in the replay')
  }
  const t = await sendChecks({ ring: [] })
  await t.twice(C)
  assert.equal(t.posted.length, 0, 'after a reload: never posted')
  assert.equal(t.sb.verdict(C), null)
  const u = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], get: (url) => /\/tx\/[0-9a-f]+$/.test(url) ? { ok: false, status: 502, json: async () => null } : null })
  await u.twice(A); await u.twice(A)
  assert.equal(u.posted.length, 0, 'a 5xx on /tx/<id> is not a miss')
})

test('a chain is posted parents first, each transaction once a round: k sends of one chain cost k posts, not k squared', async () => {
  const ids = ['1', '2', '3', '4', '5'].map((c) => c.repeat(64))
  const ring = ids.map((id, i) => ({ hex: 'tx:' + id, at: i, ins: [i ? ids[i - 1] + ':1' : F + ':0'] }))
  const t = await sendChecks({ ring, post: () => [200, 'x'] })
  for (const id of ids) await t.sb.check(id)
  t.tick(61_000)
  for (const id of ids) await t.sb.check(id)
  assert.equal(t.posted.length, 5, 'each of the five posted once')
  assert.deepEqual(plain(t.posted.slice(0, 1)), ['tx:' + ids[0]], 'the oldest parent first')
  // A parent not taken: the child is not posted after it, and nothing ends.
  const v = await sendChecks({ ring: ring.slice(0, 2).map((e) => ({ ...e })), post: (h) => h === 'tx:' + ids[0] ? [400, 'missing-inputs'] : [200, 'x'] })
  await v.twice(ids[1])
  assert.deepEqual(plain(v.posted), ['tx:' + ids[0]])
  assert.equal(v.sb.verdict(ids[1]), null); assert.equal(v.sb.verdict(ids[0]), null)
})

test('a Lightning funding the network does not have is sent again; a Bitcoin close nobody has is not seen', async () => {
  // lnRebroadcastFunding: posted again only on a 404; cleared once seen, or once a block holds another
  // transaction spending one of its coins; never on an answer to the post.
  const { repostAnswer, spentElsewhere, txInputs, btcTxInputs } = await import('./own-txs.js')
  const spentIn = (confirmed) => ({ spent: true, txid: 'e'.repeat(64), status: { confirmed } })
  for (const [get, post, outspend, cleared, posts] of [[200, null, null, true, 0], [404, [200, 'x'], null, false, 1],
    [404, [400, 'bad-txns-inputs-missingorspent'], null, false, 1], [404, [400, 'mempool min fee not met'], null, false, 1],
    [404, [400, 'bad-txns-inputs-missingorspent'], spentIn(false), false, 1], [404, [400, 'bad-txns-inputs-missingorspent'], spentIn(true), true, 1],
    [404, [502, ''], null, false, 1], [503, null, null, false, 0]]) {
    const done = [], posted = []
    const lb = run(fn('async function lnRebroadcastFunding(') + '\nthis.go = lnRebroadcastFunding;', { repostAnswer, spentElsewhere, txInputs: () => ['1'.repeat(64) + ':0'], btcTxInputs,
      T4_API: '/t4', ESPLORA: '/api', console: { info () {}, warn () {} },
      lnPendingFunding: () => ({ chain: 'seq', txid: '0f', hex: 'beef' }), lnClearFunding: (t) => done.push(t),
      fetch: async (url, o) => {
        if (o && o.method === 'POST') { posted.push(url); return { ok: post[0] < 300, status: post[0], text: async () => post[1] } }
        if (/outspend/.test(url)) return { ok: true, status: 200, json: async () => outspend || { spent: false } }
        return { ok: get === 200, status: get }
      } })
    await lb.go()
    const what = `${get} ${post} ${JSON.stringify(outspend)}`
    assert.equal(done.length > 0, cleared, what); assert.equal(posted.length, posts, what)
  }
  void txInputs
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

test('the stake list keeps a bond the explorer does not show, whatever the node answers, until a block spends one of its coins', async () => {
  const { repostAnswer, spentElsewhere } = await import('./own-txs.js')
  const one = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n', i) + 1) }
  const src = 'const _existsAt = new Map(); const MISS_GAP_MS = 60000;\n' + one('function existsDue(') + fn('async function refreshStakes(') + '\nthis.refresh = refreshStakes;'
  const store = {}
  const B1 = '1'.repeat(64), B2 = '2'.repeat(64), B3 = '3'.repeat(64), B4 = '4'.repeat(64)
  const answers = { [B2]: [400, 'bad-txns-inputs-missingorspent'], [B3]: [502, ''], [B4]: [400, 'min relay fee not met, 1 < 2'] }
  const posted = []
  const sb = run(src, {
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v } }, STAKES: 'stakes', STAKE_CSV: 1, STAKE_PERIOD_LABEL: 'x',
    stakeRecords: { STAKE_CSVS: [], findStakes: async () => [], unbondingSupported: () => false }, stakeCtx: () => ({}), tipHeight: async () => 10,
    STAKE_STATES: new Map(), renderStake () {}, renderBalance () {}, ESPLORA: '/api', repostAnswer, spentElsewhere, ownTxChain: () => [], lwk: {},
    txInputs: (hex) => [hex.slice(3) + ':0'], Date,
    fetch: async (url, o) => {
      if (o && o.method === 'POST') { posted.push(o.body); const [status, text] = answers[o.body.slice(3)] || [200, 'ok']; return { ok: status < 300, status, text: async () => text } }
      // B4's coin is spent by another transaction in a block; B2's by one in the mempool only.
      const m = /\/tx\/([0-9a-f]{64})\/outspend\/0$/.exec(url)
      if (m) return { ok: true, status: 200, json: async () => m[1] === B4 ? { spent: true, txid: '9'.repeat(64), status: { confirmed: true } } : m[1] === B2 ? { spent: true, txid: '9'.repeat(64), status: { confirmed: false } } : { spent: false } }
      return { ok: false, status: 404, json: async () => null }
    },
  })
  store.stakes = JSON.stringify([B1, B2, B3, B4].map((txid) => ({ txid, hex: 'hx:' + txid, time: 0 })).concat([{ txid: 'a'.repeat(64), time: 0 }]))
  await sb.refresh()
  const left = JSON.parse(store.stakes)
  assert.deepEqual(left.map((s) => s.txid), [B1, B2, B3, 'a'.repeat(64)], 'only the bond whose coin a block spends elsewhere leaves')
  assert.deepEqual(left.map((s) => !!s.unseen), [true, true, true, true], 'each said not shown by the explorer')
  assert.equal(posted.length, 4)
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

test('History speaks of the explorer only from the second miss: its index lags a send by seconds', async () => {
  const why = (misses, inReplay = true, words = null) => run(fn('async function whyWaiting(') + '\nthis.why = whyWaiting;', {
    sendVerdict: () => null, verdictWords: () => '', shortTx: (x) => x, ownTxChain: () => (inReplay ? [{ id: 'x' }] : []),
    _mempoolMiss: new Map(misses ? [['x', { misses, words }]] : []), ESPLORA: '', fetch: async (u) => (/congestion/.test(u) ? { ok: false } : { status: 404, ok: false }),
    waitReasons: () => ['Waiting for the next block.'], assetMeta: () => ({}),
  }).why({ txid: 'x' })
  assert.deepEqual([...await why(0)], ['Waiting for the next block.'], 'right after the send')
  assert.deepEqual([...await why(1)], ['Waiting for the next block.'], 'one miss')
  assert.match((await why(2))[0], /^The explorer does not show this payment right now/)
  assert.match((await why(3, true, 'min relay fee not met, 1 < 2'))[0], /it answered: min relay fee not met, 1 < 2\. The wallet sends it again, and it is still on its way/)
  assert.match((await why(0, false))[0], /^The explorer does not show this payment yet\. It ends when a block holds it/)
})

test('the read from empty keeps the wallet as it was until its scan is complete, and keeps it when the scan fails', async () => {
  const src = fn('async function rebuildFromEmpty(') + '\nthis.rebuild = rebuildFromEmpty; this.now = () => wollet;'
  let release, failScan = false
  const idb = []
  const sb = run('var wollet = { old: true }, _cacheRestored = true, _cachePersisted = true;\n' + src, {
    Wollet: class { constructor () { this.fresh = true } applyUpdate () {} }, network: {}, signer: { wpkhSlip77Descriptor: () => 'd', stakerPublicKey: () => 'k' },
    stakingWollet: () => ({ fresh: true, applyUpdate () {} }),
    client: { fullScan: () => new Promise((resolve, reject) => { release = () => (failScan ? reject(new Error('the explorer restarts')) : resolve({ u: 1 })) }) },
    idbPut: async (k) => { idb.push(k) }, wolletKey: () => 'w', reapplyOwnTxs () {},
  })
  let p = sb.rebuild()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(sb.now().old, true, 'while the scan runs, every figure and send uses the wallet as it was')
  assert.deepEqual(idb, [], 'and its cache is kept')
  release(); await p
  assert.equal(sb.now().fresh, true, 'swapped in once complete'); assert.equal(idb.length, 2, 'the cache dropped after')
  // A scan that fails leaves the wallet as it was, its cache kept.
  failScan = true
  const before = sb.now(); idb.length = 0
  p = sb.rebuild(); await new Promise((r) => setTimeout(r, 10)); release()
  await assert.rejects(p, /restarts/)
  assert.equal(sb.now(), before); assert.deepEqual(idb, [])
})

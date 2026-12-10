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

// The page's send checks (index.html, from `_mempoolMiss` to the end of checkInMempool), run against
// an explorer that answers GET /tx/<id> and /tx/<id>/outspend/<n> as the live one does ({"spent":false}
// for any id unless `spends` names a spender; a spender is shown only when `known` holds it) and takes
// POST /tx with the answer `post` gives. `inBlock`: the txids the wallet holds in a block.
async function sendChecks ({ ring = [], known = {}, post = () => [200, 'ok'], get = null, spends = {}, inBlock = [] } = {}) {
  const { repostAnswer, spentElsewhere } = await import('./own-txs.js')
  const src = html.slice(html.indexOf('const _mempoolMiss = new Map();'), html.indexOf('\n}\n', html.indexOf('async function checkInMempool(')) + 3) + fn('function forgetOwnTx(') +
    '\nthis.check = checkInMempool; this.verdict = sendVerdict; this.ring = _ownTxRing; this.words = verdictWords; this.miss = (id) => _mempoolMiss.get(id);'
  let now = 1_000_000
  const posted = [], asked = []
  const ex = explorer(known)
  const fetch = async (url, o) => {
    if (o && o.method === 'POST') { posted.push(o.body); await new Promise((r) => setTimeout(r, 1)); const [status, text] = post(o.body); if (status === 'throw') throw new TypeError('Failed to fetch'); return { ok: status < 300, status, text: async () => text } }
    if (get) { const r = get(String(url)); if (r) return r }
    const m = /\/tx\/([0-9a-f]+)\/outspend\/(\d+)$/.exec(String(url))
    if (m) { asked.push(m[0]); const v = spends[`${m[1]}:${m[2]}`] || { spent: false }; return { ok: true, status: 200, json: async () => v } }
    return ex.fetch(url)
  }
  // Fake transactions: the hex is "tx:<id>"; their coins come from the ring's `ins`.
  class Transaction { constructor (h) { if (!/^tx:/.test(h)) throw new Error('hex'); this.h = h } txid () { const id = this.h.slice(3); return { toString: () => id } } }
  const verdicts = new Map()
  let syncs = 0
  const wollet = { transactions: () => inBlock.map((id) => ({ txid: () => ({ toString: () => id }), height: () => 5 })), applyTransaction () {} }
  const sb = run(src, { fetch, ESPLORA: 'https://x/api', repostAnswer, spentElsewhere, txInputs: () => null, Transaction, _ownTxRing: ring, _sendVerdict: verdicts, wollet,
    queued: async (n, f) => f(), renderHistory () {}, renderBalance () {}, sync: async () => { syncs++ }, Date: { now: () => now } })
  const twice = async (id) => { await sb.check(id); now += 61_000; await sb.check(id) }
  return { sb, twice, posted, asked: () => [...ex.asked, ...asked], tick: (ms) => { now += ms }, syncs: () => syncs }
}
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64), F = 'f'.repeat(64), X = '9'.repeat(64)
const plain = (x) => JSON.parse(JSON.stringify(x))   // (made in the page's sandbox)

test('a send the explorer stops showing is posted again at the second miss; taken, it stays out, nothing is said, and the back-off goes on until the explorer shows it', async () => {
  const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }], post: () => [200, A] })
  await t.sb.check(A)
  assert.equal(t.posted.length, 0, 'one miss posts nothing')
  t.tick(61_000); await t.sb.check(A)
  assert.deepEqual(plain(t.posted), ['tx:' + A], 'the second miss posts it again')
  assert.equal(t.sb.verdict(A), null, 'taken: nothing is said')
  assert.equal(t.sb.ring.length, 1, 'and it stays in the replay')
  for (let i = 0; i < 3; i++) { t.tick(61_000); await t.sb.check(A) }
  assert.equal(t.posted.length, 3, 'an accepted post does not start the back-off over: posted at 1, 2 and 4 minutes')
  assert.ok(t.asked().every((p) => !p.endsWith('/status')), 'never asked of /status, which answers for any id')
})

test('no answer to the post ends a send: whatever the node says, it stays in the replay, its own words are shown, and the next post waits longer', async () => {
  for (const w of ['bad-txns-inputs-missingorspent', 'missing-inputs', 'txn-mempool-conflict', 'insufficient fee, rejecting replacement ' + B, 'min relay fee not met, 1062 < 10620',
    'mempool min fee not met, 1 < 2', 'too-long-mempool-chain, too many unconfirmed ancestors [limit: 25]', 'non-BIP68-final', 'tx-size', 'dust', 'TX decode failed']) {
    const ring = [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }, { hex: 'tx:' + B, at: 2, ins: [A + ':1'] }]
    const t = await sendChecks({ ring, post: () => [400, w] })
    await t.twice(A)
    assert.equal(t.sb.verdict(A), null, w); assert.equal(t.sb.verdict(B), null, w)
    assert.equal(t.sb.ring.length, 2, 'nothing leaves the replay: ' + w)
    assert.equal(t.syncs(), 0, w)
    assert.equal(t.sb.miss(A).words, w)
  }
  const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }], post: () => [400, 'min relay fee not met, 1 < 2'] })
  await t.twice(A)
  const at = [1]
  for (let minute = 1; minute <= 59; minute++) { t.tick(60_000); await t.sb.check(A); if (t.posted.length > at.length) at.push(minute + 1) }
  assert.deepEqual(at, [1, 2, 4, 8, 16, 26, 36, 46, 56], 'posted at minutes 1, then 1, 2, 4, 8, and every 10 later: under the cap of 10 an hour')
})

test('another device\'s spend, named by the explorer: being replaced (parked, posted on the back-off, revived when a post is taken) until the explorer SHOWS it in a block; a spender it cannot show, or this send itself in another case, is nothing', async () => {
  const ring = () => [{ hex: 'tx:' + A, at: 1, ins: [F + ':0'] }, { hex: 'tx:' + B, at: 2, ins: [A + ':1'] }]
  const spends = { [F + ':0']: { spent: true, txid: X, status: { confirmed: true } } }
  // The explorer cannot show X: no fact; the send is posted as any.
  let t = await sendChecks({ ring: ring(), spends, post: () => [400, 'bad-txns-inputs-missingorspent'] })
  await t.twice(A)
  assert.equal(t.sb.verdict(A), null); assert.equal(t.sb.ring.length, 2); assert.equal(t.posted.length, 1, 'posted as any')
  // This send itself, in another case: nothing.
  t = await sendChecks({ ring: ring(), spends: { [F + ':0']: { spent: true, txid: A.toUpperCase(), status: { confirmed: true } } }, known: { [A.toUpperCase()]: { status: { confirmed: true } } } })
  await t.twice(A)
  assert.equal(t.sb.verdict(A), null)
  // X shown, in no block (whatever the outspend said): being replaced, parked, and posted like any
  // waiting send; a refusal leaves it parked.
  const known = { [X]: { status: { confirmed: false } } }
  t = await sendChecks({ ring: ring(), spends, known, post: () => [400, 'txn-mempool-conflict'] })
  await t.twice(A)
  assert.deepEqual(plain(t.posted), ['tx:' + A], 'being replaced: still posted, on the back-off')
  assert.equal(t.sb.verdict(A), null); assert.equal(t.sb.miss(A).replacing, X)
  assert.deepEqual(plain(t.sb.ring[0].parked), { why: 'beaten', by: X })
  assert.equal(t.sb.ring.length, 2, 'nothing forgotten before a block')
  // A post that is taken (the spender has gone from that node): revived, applied again.
  { const t2 = await sendChecks({ ring: ring(), spends, known: { [X]: { status: { confirmed: false } } }, post: () => [200, A] })
    await t2.twice(A)
    assert.equal(t2.sb.ring[0].parked, undefined, 'taken: no longer parked'); assert.equal(t2.sb.verdict(A), null) }
  // The outspend is read again on the same back-off, not every minute.
  const reads = t.asked().filter((p) => /outspend/.test(p)).length
  t.tick(61_000); await t.sb.check(A)
  assert.equal(t.asked().filter((p) => /outspend/.test(p)).length, reads + 1, 'once after a minute')
  t.tick(61_000); await t.sb.check(A)
  assert.equal(t.asked().filter((p) => /outspend/.test(p)).length, reads + 1, 'not again until two minutes passed')
  // X in a block: the send and its child end, named.
  known[X] = { status: { confirmed: true, block_height: 9 } }
  t.tick(61_000); await t.sb.check(A)
  assert.deepEqual(plain(t.sb.verdict(A)), { kind: 'beaten', by: X })
  assert.deepEqual(plain(t.sb.verdict(B)), { kind: 'parent', by: A })
  assert.equal(t.sb.ring.length, 0)
  assert.match(t.sb.words(t.sb.verdict(A)), /^Replaced by 99999999…: another transaction in a block spent its coins/)
})

test('a 5xx, a timeout, or a send the replay does not hold decide nothing; after a reload nothing is posted', async () => {
  for (const post of [() => [503, 'bad gateway'], () => ['throw'], () => [400, 'Command failed: sequentia-cli sendrawtransaction (killed)']]) {
    const t = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], post })
    await t.twice(A)
    assert.equal(t.posted.length, 1); assert.equal(t.sb.verdict(A), null); assert.equal(t.sb.ring.length, 1)
  }
  const t = await sendChecks({ ring: [] })
  await t.twice(C)
  assert.equal(t.posted.length, 0); assert.equal(t.sb.verdict(C), null)
  const u = await sendChecks({ ring: [{ hex: 'tx:' + A, at: 1, ins: [] }], get: (url) => /\/tx\/[0-9a-f]+$/.test(url) ? { ok: false, status: 502, json: async () => null } : null })
  await u.twice(A); await u.twice(A)
  assert.equal(u.posted.length, 0, 'a 5xx on /tx/<id> is not a miss')
})

test('a chain is posted parents first, every transaction once a round whatever a parent answers, never one the wallet holds in a block; concurrent checks post each once', async () => {
  const ids = ['1', '2', '3', '4', '5'].map((c) => c.repeat(64))
  const ring = () => ids.map((id, i) => ({ hex: 'tx:' + id, at: i, ins: [i ? ids[i - 1] + ':1' : F + ':0'] }))
  // The oldest is in a block with every output spent (it answers "missing or spent"): never posted;
  // the other four are, each once, though a parent was not taken.
  let t = await sendChecks({ ring: ring(), inBlock: [ids[0]], post: (h) => (h === 'tx:' + ids[1] ? [400, 'bad-txns-inputs-missingorspent'] : [400, 'min relay fee not met, 1 < 2']) })
  for (const id of ids) await t.sb.check(id)
  t.tick(61_000)
  await Promise.all(ids.map((id) => t.sb.check(id)))   // as History draws its rows: all at once
  assert.deepEqual(plain(t.posted).sort(), ids.slice(1).map((id) => 'tx:' + id).sort(), 'each of the four once, the one in a block never')
  assert.equal(t.sb.miss(ids[4]).words, 'min relay fee not met, 1 < 2', 'the send\'s OWN answer, not its parent\'s')
  // An hour of concurrent checks while the index lags: at most 10 posts a transaction an hour.
  t = await sendChecks({ ring: ring(), post: () => [200, 'x'] })
  for (const id of ids) await t.sb.check(id)
  for (let minute = 1; minute <= 60; minute++) { t.tick(60_000); await Promise.all(ids.map((id) => t.sb.check(id))) }
  const per = new Map(); for (const h of t.posted) per.set(h, (per.get(h) || 0) + 1)
  assert.ok([...per.values()].every((n) => n <= 10), JSON.stringify([...per.values()]))
  assert.ok(t.posted.length <= 50, `${t.posted.length} posts in an hour for five sends`)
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
      T4_API: '/t4', ESPLORA: '/api', console: { info () {}, warn () {} }, $: () => null, LN_FUNDING_KEY: 'ln', localStorage: { setItem () {} },
      lnPendingFunding: () => ({ chain: 'seq', txid: '0f', hex: 'beef' }), lnClearFunding: (t) => done.push(t),
      fetch: async (url, o) => {
        if (o && o.method === 'POST') { posted.push(url); return { ok: post[0] < 300, status: post[0], text: async () => post[1] } }
        if (/outspend/.test(url)) return { ok: true, status: 200, json: async () => outspend || { spent: false } }
        // The spender itself, as the explorer shows it.
        if (url.endsWith('/tx/' + 'e'.repeat(64))) return { ok: true, status: 200, json: async () => ({ txid: 'e'.repeat(64), status: outspend.status }) }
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
  assert.equal(await host.status(T, [O + ':1']), 'unknown', 'the outspend says in a block, but the explorer cannot show that spender: nothing')
  answers[`/tx/${'f'.repeat(64)}`] = { txid: 'f'.repeat(64), status: { confirmed: false } }
  assert.equal(await host.status(T, [O + ':1']), 'unknown', 'the spender shown, in no block: nothing yet')
  answers[`/tx/${'f'.repeat(64)}`] = { txid: 'f'.repeat(64), status: { confirmed: true, block_height: 9 } }
  const out = {}
  assert.equal(await host.status(T, [O + ':1'], out), 'gone', 'a block holds the spender')
  assert.deepEqual(out, { by: 'f'.repeat(64), height: 9 })
  answers[`/tx/${T}`] = { txid: T, status: { confirmed: false } }
  assert.equal(await host.status(T, [O + ':1']), 'pending')
  down = true
  assert.equal(await host.status(T, [O + ':1']), 'unreadable', 'a 5xx decides nothing')
})

test('the stake list keeps a bond the explorer does not show, whatever the node answers; one a block ends is kept apart, and comes back when that block leaves the chain', async () => {
  const { repostAnswer, spentElsewhere, inBlockNow, ENDED_KEEP_BLOCKS } = await import('./own-txs.js')
  const one = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n', i) + 1) }
  const src = 'const _existsAt = new Map(); const MISS_GAP_MS = 60000;\n' + one('function existsDue(') + one('const STAKES_ENDED =') + fn('function endStake(') +
    one('const POST_BACKOFF_MIN =') + one('const _stakePost =') + fn('async function rederiveEndedStakes(') + fn('async function refreshStakes(') + '\nthis.refresh = refreshStakes;'
  const store = {}
  let now = 1_000_000
  const B1 = '1'.repeat(64), B2 = '2'.repeat(64), B3 = '3'.repeat(64), B4 = '4'.repeat(64), S2 = '8'.repeat(64), S4 = '9'.repeat(64)
  const answers = { [B2]: [400, 'bad-txns-inputs-missingorspent'], [B3]: [502, ''], [B4]: [400, 'min relay fee not met, 1 < 2'] }
  const spender = { [S2]: { confirmed: false }, [S4]: { confirmed: true, block_height: 9 } }
  const posted = []
  let existsReset = () => {}
  const sb = run(src, {
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v } }, STAKES: 'stakes', STAKE_CSV: 1, STAKE_PERIOD_LABEL: 'x',
    stakeRecords: { STAKE_CSVS: [], findStakes: async () => [], unbondingSupported: () => false }, stakeCtx: () => ({}), tipHeight: async () => 10,
    STAKE_STATES: new Map(), renderStake () {}, renderBalance () {}, ESPLORA: '/api', repostAnswer, spentElsewhere, inBlockNow, ENDED_KEEP_BLOCKS, ownTxChain: () => [], lwk: {},
    txInputs: (hex) => [hex.slice(3) + ':0'], Date: class extends Date { static now () { return now } }, console: { warn () {}, log () {} },
    fetch: async (url, o) => {
      if (o && o.method === 'POST') { posted.push(o.body); const [status, text] = answers[o.body.slice(3)] || [200, 'ok']; return { ok: status < 300, status, text: async () => text } }
      if (url === '/api/blocks/tip/height') return { ok: true, status: 200, text: async () => '20' }
      // B4's coin spent by S4 (in a block); B2's by S2 (shown, in no block).
      const m = /\/tx\/([0-9a-f]{64})\/outspend\/0$/.exec(url)
      if (m) return { ok: true, status: 200, json: async () => m[1] === B4 ? { spent: true, txid: S4, status: { confirmed: true } } : m[1] === B2 ? { spent: true, txid: S2, status: { confirmed: true } } : { spent: false } }
      const t = /\/tx\/([0-9a-f]{64})$/.exec(url)
      if (t && spender[t[1]]) return { ok: true, status: 200, json: async () => ({ txid: t[1], status: spender[t[1]] }) }
      return { ok: false, status: 404, json: async () => null }
    },
  })
  store.stakes = JSON.stringify([B1, B2, B3, B4].map((txid) => ({ txid, hex: 'hx:' + txid, time: 0 })).concat([{ txid: 'a'.repeat(64), time: 0 }]))
  await sb.refresh()
  let left = JSON.parse(store.stakes)
  assert.deepEqual(left.map((s) => s.txid), [B1, B2, B3, 'a'.repeat(64)], 'only the bond whose coin a block spends leaves the list')
  assert.deepEqual(left.map((s) => !!s.unseen), [true, true, true, true], 'each said not shown by the explorer')
  assert.equal(posted.length, 4)
  const ended = JSON.parse(store['stakes.ended'])
  assert.deepEqual(ended.map((e) => [e.txid, e.endedBy]), [[B4, { by: S4, height: 9 }]], 'kept apart, with its bytes and the block that ended it')
  assert.equal(ended[0].hex, 'hx:' + B4)
  // That block leaves the chain (a Bitcoin reorganisation): the bond is back on the list, live.
  spender[S4] = { confirmed: false }
  await sb.refresh()
  left = JSON.parse(store.stakes)
  assert.ok(left.some((s) => s.txid === B4 && !s.endedBy), 'back on the list')
  assert.deepEqual(JSON.parse(store['stakes.ended']), [])
  // The re-post goes on the sends' back-off: B1 was posted once above, so a refresh every minute for an
  // hour posts it at minutes 0, 2, 6, 14, 24, 34, 44, 54 of it, never more than ten times.
  posted.length = 0
  const atB1 = []
  for (let m = 0; m < 60; m++) { now = 10_000_000 + m * 60_000 + 1; const c = posted.filter((h) => h === 'hx:' + B1).length; await sb.refresh(); if (posted.filter((h) => h === 'hx:' + B1).length > c) atB1.push(m) }
  assert.ok(atB1.length <= 10 && atB1.length >= 8, 'B1 posted ' + atB1.length + ' times in an hour: ' + atB1.join(','))
  assert.deepEqual(atB1.map((m, i) => i ? m - atB1[i - 1] : m), [0, 2, 4, 8, 10, 10, 10, 10], 'waiting 2, 4, 8 minutes (1 was used above), then 10')
  void existsReset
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
    sendVerdict: () => null, verdictWords: () => '', shortTx: (x) => x, ownTxChain: () => (inReplay ? [{ id: 'x' }] : []), ringEntry: () => null,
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

test('a channel funding a block ended is kept with its bytes; read again, it is pending again once that block leaves the chain', async () => {
  const { inBlockNow, ENDED_KEEP_BLOCKS } = await import('./own-txs.js')
  const S = 'e'.repeat(64)
  const store = { 'ln.ended': JSON.stringify({ chain: 'seq', txid: '0f', hex: 'beef', endedBy: { by: S, height: 9 } }) }
  let status = { confirmed: true, block_height: 9 }, tip = '20'
  const sb = run(fn('async function lnRederiveFunding(') + '\nthis.go = lnRederiveFunding;', { inBlockNow, ENDED_KEEP_BLOCKS, LN_FUNDING_KEY: 'ln', T4_API: '/t4', ESPLORA: '/api', console: { warn () {} },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v }, removeItem: (k) => { delete store[k] } },
    lnPendingFunding: () => (store.ln ? JSON.parse(store.ln) : null),
    fetch: async (url) => url.endsWith('/blocks/tip/height') ? { ok: true, status: 200, text: async () => tip } : { ok: true, status: 200, json: async () => ({ txid: S, status }) } })
  await sb.go()
  assert.ok(store['ln.ended'] && !store.ln, 'still in a block: ended, kept')
  status = { confirmed: false }
  await sb.go()
  assert.deepEqual(JSON.parse(store.ln), { chain: 'seq', txid: '0f', hex: 'beef' }, 'that block left the chain: pending again, its bytes back')
  assert.equal(store['ln.ended'], undefined)
  // Past ten thousand blocks over the block that ended it, the record goes.
  store['ln.ended'] = JSON.stringify({ chain: 'seq', txid: '0f', hex: 'beef', endedBy: { by: S, height: 9 } }); delete store.ln
  status = { confirmed: true, block_height: 9 }; tip = String(9 + 10_081)
  await sb.go()
  assert.equal(store['ln.ended'], undefined); assert.equal(store.ln, undefined)
})

test('the funding is read again after each sync on the sends\' back-off: 1, 2, 4, 8, then every 10 minutes; a new funding starts over', async () => {
  const one = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n', i) + 1) }
  let now = 0, calls = 0, pending = { txid: 'a' }
  const sb = run(one('const POST_BACKOFF_MIN =') + one('const _lnFundCheck =') + fn('function lnFundingCheck(') + '\nthis.go = lnFundingCheck;', {
    Date: { now: () => now }, lnPendingFunding: () => pending, lnRederiveFunding: async () => { calls++ }, lnRebroadcastFunding: async () => {} })
  const at = []
  for (let m = 0; m < 60; m++) { now = m * 60_000 + 1; const c = calls; sb.go(); if (calls > c) at.push(m) }
  assert.deepEqual(at, [0, 1, 3, 7, 15, 25, 35, 45, 55], 'never more than ten an hour')
  pending = { txid: 'b' }; const c = calls; sb.go()
  assert.equal(calls, c + 1, 'another funding: read at once')
})

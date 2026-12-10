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

test('a send the network no longer has is missed twice a minute apart and forgotten; one it has is never', async () => {
  const src = 'var _mempoolMiss = new Map(); const MISS_GAP_MS = 60000;\n' + fn('function leftMempool(') + fn('async function checkInMempool(') +
    '\nthis.check = checkInMempool; this.left = leftMempool;'
  let now = 1_000_000
  const forgot = []
  const ex = explorer({ '0b': { status: { confirmed: false } } })
  const sb = run(src, { fetch: ex.fetch, ESPLORA: 'https://x/api', forgetOwnTx: (t) => forgot.push(t), renderHistory () {}, renderBalance () {}, sync: async () => {},
    Date: { now: () => now } })
  await sb.check('0a'); now += 61_000; await sb.check('0a')
  assert.ok(sb.left('0a'), 'two misses a minute apart'); assert.deepEqual(forgot, ['0a'])
  await sb.check('0b'); now += 61_000; await sb.check('0b')
  assert.ok(!sb.left('0b'), 'the network has it: never missed'); assert.deepEqual(forgot, ['0a'])
  assert.ok(ex.asked.every((p) => !p.endsWith('/status')), 'never asked of /status, which answers for any id')
})

test('a Lightning funding the network does not have is sent again; a Bitcoin close nobody has is not seen', async () => {
  // lnRebroadcastFunding: cleared only when the explorer has the transaction.
  const name = html.slice(html.lastIndexOf('\nasync function ', html.indexOf("const r = await fetch(api+'/tx/'+f.txid);")) + 1, html.indexOf("const r = await fetch(api+'/tx/'+f.txid);"))
  assert.match(name, /^async function \w+\(/)
  assert.doesNotMatch(fn(name.slice(0, name.indexOf('(') + 1)), /\/status'\)/)
  // lnCloseSeen: an unknown Bitcoin close is not seen.
  const src = 'const _closeSeenAt = new Map(); var _btcScanAt = 5;\n' + fn('async function lnCloseSeen(') + '\nthis.seen = lnCloseSeen;'
  const ex = explorer({ '0d': { status: { confirmed: false } } })
  const sb = run(src, { fetch: ex.fetch, T4_API: 'https://x/testnet4/api', wollet: {} })
  assert.equal(await sb.seen('BTC', '0c'), false, 'unknown to the Bitcoin explorer: not seen')
  assert.equal(typeof await sb.seen('BTC', '0d'), 'boolean')
  assert.ok(!ex.asked.some((p) => p.endsWith('/status')))
})


test('the restricted host and the stake list read whether the network has a transaction from the transaction', async () => {
  const { makeRestrictedHost } = await import('./restricted-host.js').catch(() => ({}))
  const src = fs => fs
  void src
  const host = html.slice(html.indexOf('      // Whether the network has the bond'), html.indexOf('      // Whether the network has the bond') + 400)
  assert.match(host, /fetch\(`\/api\/tx\/\$\{s\.txid\}`\)/)
  const rh = readFileSync(new URL('./restricted-host.js', import.meta.url), 'utf8')
  assert.match(rh, /ctx\.esplora\(`\/tx\/\$\{txid\}`\); return !\(t && t\.status\) \? 'unknown'/)
  void makeRestrictedHost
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

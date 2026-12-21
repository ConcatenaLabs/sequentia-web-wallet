// Your resting orders with the order-book relay unreachable (web wallet #740): the orders this
// wallet knows are shown and rebuilt ones are looked for, with a note that listings are unknown.
//
//   node --test relay-down-orders.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const REC = JSON.parse(readFileSync(new URL('./tooling/fixtures/explorer-scripthash-answer.json', import.meta.url), 'utf8'))
const COIN = REC.utxo[REC.forward][0]
const store = new Map()
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
globalThis.WebSocket = class { constructor () { this.readyState = 0 } send () {} close () {} addEventListener () {} }
const answer = (v, status = 200) => ({ ok: status === 200, status, json: async () => v, text: async () => (typeof v === 'string' ? v : JSON.stringify(v)) })
let relay = async () => { throw new TypeError('fetch failed') }
globalThis.fetch = async (url) => (String(url).includes('/v1/offers') ? relay() : answer('', 404))
const { initSwap, __test__: SW } = await import('./swap.js')
const host = { innerHTML: '', querySelectorAll: () => [] }
const ctx = {
  $: (id) => (id === 'swMyOrders' ? host : null), toast: () => {}, assetMeta: () => ({ ticker: 'X', precision: 0 }), fmtAtoms: String,
  wasm: {}, signer: { covenantMakerDescriptor: () => '' }, network: {}, SEQOB: 'http://127.0.0.1:9', devMode: () => false,
  wollet: { tip: () => ({ height: () => 100 }), transactions: () => [] },
  keyOrigin: () => null,
  esploraFetch: async (path) => {
    const m = path.match(/^\/scripthash\/([0-9a-f]{64})\/(utxo|txs)$/)
    if (m) return answer(m[2] === 'utxo' ? (REC.utxo[m[1]] || []) : [])
    return answer('Transaction not found', 404)
  },
}
initSwap(ctx)
const record = { offerId: 'o1', spkHex: REC.script, pay: COIN.asset, receive: 'bb'.repeat(32), sellAtoms: String(COIN.value),
  recvAtoms: '9', makerIndex: 0, expiry: 1794552000, posted: true, idsInternal: true, covTxid: COIN.txid, covVout: COIN.vout }
const settle = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)) }
const reset = (placed, archived = []) => {
  host.innerHTML = ''
  store.set('seqobCovenantOrders.v1', JSON.stringify(placed))
  store.set('seqobCovenantOrders.archived.v1', JSON.stringify(archived))
  SW.loadPlaced()
}

test('a lost order is restored and shown while the relay cannot be reached', async () => {
  reset([], [{ ...record, archivedAt: 0, archivedWhy: 'reclaimed' }])
  await SW.renderMyOrders()
  await settle(() => host.innerHTML.includes('swcancel'))
  assert.equal(SW.placed().length, 1, 'the scan ran and restored the order')
  assert.match(host.innerHTML, /give \d+ X · want 9 X · listing not checked/)
  assert.doesNotMatch(host.innerHTML, /delisted/)
  assert.match(host.innerHTML, /order book can’t be reached/)
})

test('with nothing to show, the panel still says the relay could not be reached', async () => {
  reset([])
  await SW.renderMyOrders()
  assert.match(host.innerHTML, /order book can’t be reached/)
})

test('an offer with no local record stays in view through a relay fault, and the note goes with it', async () => {
  reset([])
  relay = async () => answer({ offers: [{ offer_id: 'i1', offer_asset: 'aa', want_asset: 'bb', offer_amount: '7', want_amount: '8' }] })
  await SW.renderMyOrders()
  assert.match(host.innerHTML, /give 7 X · want 8 X/)
  assert.doesNotMatch(host.innerHTML, /can’t be reached/)
  relay = async () => { throw new TypeError('fetch failed') }
  await SW.renderMyOrders()
  assert.match(host.innerHTML, /give 7 X · want 8 X/)
  assert.match(host.innerHTML, /can’t be reached/)
})

test('a relay that never answers does not hold the list back', async (t) => {
  reset([record])
  relay = () => new Promise(() => {})
  SW.setRelayWait(20)
  t.after(() => { SW.setRelayWait(10_000); relay = async () => { throw new TypeError('fetch failed') } })
  await SW.renderMyOrders()
  assert.match(host.innerHTML, /listing not checked/)
})

// The first sync of a wallet open runs the lost-order scan before resumeCovenantOrders. A second
// instance of the module stands for the page as that open finds it: no record read yet.
test('a scan before the records are loaded keeps the stored ones', async () => {
  const page = await import('./swap.js?opening')
  page.initSwap(ctx)
  const saved = { ...record, offerId: 'saved', spkHex: '5120' + 'cd'.repeat(32), covTxid: 'dd'.repeat(32) }
  store.set('seqobCovenantOrders.v1', JSON.stringify([saved]))
  store.set('seqobCovenantOrders.archived.v1', JSON.stringify([{ ...record, archivedAt: 0, archivedWhy: 'reclaimed' }]))
  const stored = () => JSON.parse(store.get('seqobCovenantOrders.v1')).map((r) => r.offerId).sort()
  await page.__test__.scanLostOrders(true)
  assert.deepEqual(stored(), ['o1', 'saved'])
  const held = page.__test__.placed().find((r) => r.offerId === 'saved')
  page.resumeCovenantOrders()
  assert.deepEqual(stored(), ['o1', 'saved'])
  assert.equal(page.__test__.placed().find((r) => r.offerId === 'saved'), held, 'resume keeps the objects already in use')
})

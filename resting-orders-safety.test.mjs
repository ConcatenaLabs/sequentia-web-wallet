// Your resting orders against unreadable storage, a change of signer with reads in flight, and a
// relay outage (web wallet #739-#741 review).
//
//   node --test resting-orders-safety.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const REC = JSON.parse(readFileSync(new URL('./tooling/fixtures/explorer-scripthash-answer.json', import.meta.url), 'utf8'))
const COIN = REC.utxo[REC.forward][0]
const KEY = 'seqobCovenantOrders.v1', ARCHIVE = 'seqobCovenantOrders.archived.v1'
const store = new Map()
let unreadable = false
globalThis.localStorage = {
  getItem: (k) => { if (unreadable && k === KEY) throw new Error('SecurityError'); return store.has(k) ? store.get(k) : null },
  setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
}
globalThis.WebSocket = class { constructor () { this.readyState = 0 } send () {} close () {} addEventListener () {} }
const answer = (v, status = 200) => ({ ok: status === 200, status, json: async () => v, text: async () => (typeof v === 'string' ? v : JSON.stringify(v)) })
const down = async () => { throw new TypeError('fetch failed') }
let relay = down
globalThis.fetch = async (url) => (String(url).includes('/v1/offers') ? relay() : answer('', 404))
const host = { innerHTML: '', querySelectorAll: () => [] }
let explorerHold = null   // while set, the explorer's answers wait for it
let asked = 0
const context = () => ({
  $: (id) => (id === 'swMyOrders' ? host : null), toast: () => {}, assetMeta: () => ({ ticker: 'X', precision: 0 }), fmtAtoms: String,
  wasm: {}, signer: { covenantMakerDescriptor: () => '' }, network: {}, SEQOB: 'http://127.0.0.1:9', devMode: () => false,
  wollet: { tip: () => ({ height: () => 100 }), transactions: () => [] },
  keyOrigin: () => null,
  esploraFetch: async (path) => {
    asked++
    if (explorerHold) await explorerHold
    const m = path.match(/^\/scripthash\/([0-9a-f]{64})\/(utxo|txs)$/)
    if (m) return answer(m[2] === 'utxo' ? (REC.utxo[m[1]] || []) : [])
    return answer('Transaction not found', 404)
  },
})
const record = { offerId: 'o1', spkHex: REC.script, pay: COIN.asset, receive: 'bb'.repeat(32), sellAtoms: String(COIN.value),
  recvAtoms: '9', makerIndex: 0, expiry: 1794552000, posted: true, idsInternal: true, covTxid: COIN.txid, covVout: COIN.vout }
const archivedRecord = { ...record, archivedAt: 0, archivedWhy: 'reclaimed' }
const offer = (id, extra = {}) => ({ offer_id: id, offer_asset: 'aa', want_asset: 'bb', offer_amount: '7', want_amount: '8', ...extra })
const hold = () => { let release; const promise = new Promise((r) => { release = r }); return { promise, release } }
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok()) }

// A page of its own for each test: a second instance of the module has its own state.
let pages = 0
let lastPage = null
async function open ({ placed = '[]', archived = [] } = {}) {
  // Bump the previous page's signer so any background render/scan from it aborts cleanly.
  if (lastPage) lastPage.initSwap(context(0xfe))
  store.clear(); unreadable = false; relay = down; explorerHold = null; host.innerHTML = ''
  store.set(KEY, placed)
  store.set(ARCHIVE, JSON.stringify(archived))
  const page = await import('./swap.js?safety' + pages++)
  lastPage = page
  page.initSwap(context())
  return { page, SW: page.__test__ }
}

for (const [name, text, broken] of [['a read that throws', JSON.stringify([record]), true],
  ['text that is not JSON', '[{"offerId":', false], ['an object', '{}', false], ['a string', '"x"', false], ['null', 'null', false]]) {
  test(`stored records unreadable (${name}): nothing throws and nothing is written over them`, async () => {
    const { SW } = await open({ placed: text, archived: [archivedRecord] })
    unreadable = broken
    await SW.scanLostOrders(true)
    await SW.renderMyOrders()
    assert.equal(SW.savePlaced(), false)
    assert.equal(store.get(KEY), text)
    assert.equal(JSON.parse(store.get(ARCHIVE)).length, 1, 'the archived copy stays while the list cannot be saved')
    assert.equal(SW.placed().length, 1, 'the order found on the chain is still shown')
    await SW.renderMyOrders()
    assert.match(host.innerHTML, /swcancel/)
  })
}

test('a list that reads again keeps the stored records and what was found meanwhile', async () => {
  const saved = { ...record, offerId: 'saved', spkHex: '5120' + 'cd'.repeat(32), covTxid: null }
  const { SW } = await open({ placed: JSON.stringify([saved]), archived: [archivedRecord] })
  unreadable = true
  await SW.scanLostOrders(true)
  unreadable = false
  assert.equal(SW.savePlaced(), true)
  assert.deepEqual(JSON.parse(store.get(KEY)).map((r) => r.offerId), ['saved', 'o1'])
})

test('entries that are not records are passed over', async () => {
  const { SW } = await open({ placed: '[null]' })
  await SW.scanLostOrders(true)
  await SW.renderMyOrders()
  assert.deepEqual(SW.placed(), [])
  store.set(KEY, JSON.stringify([null, 5, {}, { offerId: '' }, record]))
  SW.loadPlaced()
  assert.deepEqual(SW.placed().map((r) => r.offerId), ['o1'])
})

for (const [how, respond] of [['answers', (h) => h.release(answer({ offers: [offer('old')] }))], ['fails', (h) => h.release(answer('', 500))]]) {
  test(`a render in flight when the signer changes is dropped once the relay ${how}`, async () => {
    const { page, SW } = await open()
    const held = hold()
    relay = () => held.promise
    const done = SW.renderMyOrders()
    page.initSwap(context())
    host.innerHTML = 'new signer'
    respond(held)
    await done
    assert.deepEqual(SW.lastListed(), [])
    assert.deepEqual(SW.placed(), [])
    assert.equal(host.innerHTML, 'new signer')
  })
}

test('an older render does not paint over a newer one', async () => {
  const { SW } = await open()
  const held = hold()
  relay = () => held.promise
  const older = SW.renderMyOrders()
  relay = async () => answer({ offers: [offer('new', { offer_amount: '42' })] })
  await SW.renderMyOrders()
  held.release(answer({ offers: [offer('old')] }))
  await older
  assert.match(host.innerHTML, /give 42 X/)
  assert.deepEqual(SW.lastListed().map((o) => o.offer_id), ['new'])
})

test('a scan in flight when the signer changes restores and saves nothing', async () => {
  const { page, SW } = await open({ archived: [archivedRecord] })
  const held = hold()
  explorerHold = held.promise
  const before = asked
  const done = SW.scanLostOrders(true)
  await until(() => asked > before)
  page.initSwap(context())
  held.release()
  await done
  assert.deepEqual(SW.placed(), [])
  assert.equal(store.get(KEY), '[]')
  assert.equal(JSON.parse(store.get(ARCHIVE)).length, 1)
  await SW.scanLostOrders(true)
  assert.equal(SW.placed().length, 1, 'the new signer\'s scan is not held up by the old one')
})

test('with the relay down, a listed covenant offer with no record stays, and one with a record shows once', async () => {
  const { SW } = await open({ placed: JSON.stringify([record]) })
  relay = async () => answer({ offers: [offer('o1', { covenant: { covenant_txid: COIN.txid, covenant_vout: COIN.vout } }),
    offer('elsewhere', { covenant: { covenant_txid: 'ee'.repeat(32), covenant_vout: 0 } })] })
  await SW.renderMyOrders()
  relay = down
  await SW.renderMyOrders()
  assert.match(host.innerHTML, /data-id="elsewhere"/)
  assert.equal(host.innerHTML.match(/class="ghost swcancel" data-id="o1"/g).length, 1)
  assert.match(host.innerHTML, /listing not checked/)
})

const PAY = 'aa'.repeat(32), OTHER = 'bb'.repeat(32)
const blinded = (asset) => ({ unblinded: () => ({ asset: () => asset, isExplicit: () => false, value: () => 1000n }) })

test('with every fee asset supervised one is still chosen, and a choice made by hand stands', async () => {
  const { page, SW } = await open()
  page.initSwap({ ...context(), assetSupervised: () => true, feeRates: { AA: { rate: 1 }, BB: { rate: 1 } },
    assetMeta: (h) => ({ ticker: h.slice(0, 2).toUpperCase(), precision: 0 }), balObj: () => ({ [PAY]: '1000', [OTHER]: '1000' }),
    feeRateFor: () => 100000000n, refValueStr: () => '', wollet: { utxos: () => [blinded(PAY), blinded(OTHER)] } })
  SW.setFeeState({ payAsset: PAY, payRail: 'chain', feeAsset: null, feeAssetTouched: false })
  assert.equal(SW.feeAssetPolicy().asset, PAY)
  SW.setFeeState({ feeAsset: OTHER, feeAssetTouched: true })
  assert.equal(SW.feeAssetPolicy().asset, OTHER)
})

test('Send: with every fee asset supervised the asset sent pays, and a choice made by hand stands', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const start = html.indexOf('function holdsBlinded(')
  const sel = { value: '', options: [{ value: OTHER }, { value: PAY }] }
  const ctx = vm.createContext({ $: () => sel, feeAssetManual: false, sentAssetHex: () => PAY, POLICY_HEX: OTHER,
    assetSupervised: () => true, spendableCoins: () => [blinded(PAY), blinded(OTHER)], updateFeeAssetHint: () => {} })
  vm.runInContext(html.slice(start, html.indexOf('function updateFeeForSendType(', start)), ctx)
  ctx.defaultFeeAssetToSent()
  assert.equal(sel.value, PAY)
  sel.value = OTHER; ctx.feeAssetManual = true
  ctx.defaultFeeAssetToSent()
  assert.equal(sel.value, OTHER)
})

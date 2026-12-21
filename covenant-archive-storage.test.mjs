// The archive of put-away covenant orders when storage cannot be read, or holds something that is
// not a list: it is never written over, and a record it cannot take stays with the resting orders.
//
//   node --test covenant-archive-storage.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const REC = JSON.parse(readFileSync(new URL('./tooling/fixtures/explorer-scripthash-answer.json', import.meta.url), 'utf8'))
const COIN = REC.utxo[REC.forward][0]
const PLACED = 'seqobCovenantOrders.v1', ARCHIVE = 'seqobCovenantOrders.archived.v1'
const store = new Map()
let unreadable = false
globalThis.localStorage = {
  getItem: (k) => { if (unreadable && k === ARCHIVE) throw new Error('SecurityError'); return store.has(k) ? store.get(k) : null },
  setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
}
globalThis.WebSocket = class { constructor () { this.readyState = 0 } send () {} close () {} addEventListener () {} }
const { initSwap, __test__: SW } = await import('./swap.js')
const answer = (v, status = 200) => ({ ok: status === 200, status, json: async () => v, text: async () => (typeof v === 'string' ? v : JSON.stringify(v)) })
let spent = false
initSwap({
  $: () => null, toast: () => {}, assetMeta: () => ({ ticker: 'X', precision: 8 }), fmtAtoms: String,
  wasm: {}, signer: {}, network: {}, SEQOB: 'http://127.0.0.1:9', devMode: () => false,
  wollet: { tip: () => ({ height: () => 100 }), transactions: () => [] },
  esploraFetch: async (path) => {
    const m = path.match(/^\/scripthash\/([0-9a-f]{64})\/(utxo|txs)$/)
    if (m) return answer(m[2] === 'utxo' && !spent ? (REC.utxo[m[1]] || []) : [])
    return answer('Transaction not found', 404)
  },
})
const order = (extra = {}) => ({ offerId: 'o1', spkHex: REC.script, pay: COIN.asset, receive: 'bb'.repeat(32), sellAtoms: String(COIN.value),
  recvAtoms: '9', makerIndex: 0, expiry: 1794552000, posted: true, idsInternal: true, covTxid: COIN.txid, covVout: COIN.vout, ...extra })
const BAD = [['corrupt JSON', '[{"offerId":"old"', false], ['an object', '{"offerId":"old"}', false], ['null', 'null', false],
  ['unreadable', '[{"offerId":"old","spkHex":"00"}]', true]]
const set = (placed, archive, fails) => {
  unreadable = false
  store.set(PLACED, JSON.stringify(placed)); store.set(ARCHIVE, archive)
  SW.loadPlaced(); unreadable = fails
}

for (const [what, text, fails] of BAD) {
  test(`an archive that is ${what} is not written over by a restore`, async () => {
    set([], text, fails)
    assert.deepEqual(SW.archived(), [])
    assert.equal(await SW.restoreArchived(), 0)
    assert.equal(store.get(ARCHIVE), text)
  })

  test(`an order never funded stays with the resting orders while the archive is ${what}`, async () => {
    spent = true
    set([order({ covTxid: null, covVout: null, created: 1, absentAt: 1 })], text, fails)
    await SW.reconcileUnfundedPlaced()
    assert.equal(store.get(ARCHIVE), text)
    assert.equal(SW.placed().length, 1)
    assert.equal(SW.placed()[0]._orphan, undefined)
    assert.equal(JSON.parse(store.get(PLACED)).length, 1)
    spent = false
  })
}

test('an order never funded is put away once the archive reads again, after what it held', async () => {
  spent = true
  set([order({ covTxid: null, covVout: null, created: 1, absentAt: 1 })], JSON.stringify([{ offerId: 'old' }]), false)
  await SW.reconcileUnfundedPlaced()
  assert.equal(SW.placed().length, 0)
  assert.deepEqual(SW.archived().map((r) => r.offerId), ['old', 'o1'])
  spent = false
})

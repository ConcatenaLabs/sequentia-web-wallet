// The archive of put-away covenant orders when storage cannot be read, or holds something that is
// not a list: it is never written over, and a record it cannot take stays with the resting orders.
//
//   node --test covenant-archive-storage.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { HDKey, mnemonicToSeedSync, secp256k1 } from './btc.js'
import { planPlaceOrder } from './covenant-order.js'
import { computeRate, covenantMinLot, covenantDerivationIds } from './covenant-flow.js'
import { explorerScriptHash } from './explorer-script-hash.js'
import { noteKey, sealNote } from './order-note.js'
import { elementsTxHex } from './test-fixtures/elements-tx.mjs'

const REC = JSON.parse(readFileSync(new URL('./tooling/fixtures/explorer-scripthash-answer.json', import.meta.url), 'utf8'))
const COIN = REC.utxo[REC.forward][0]
const PLACED = 'seqobCovenantOrders.v1', ARCHIVE = 'seqobCovenantOrders.archived.v1'
const store = new Map()
let unreadable = false, full = null, during = null
globalThis.localStorage = {
  getItem: (k) => { if (unreadable && k === ARCHIVE) throw new Error('SecurityError'); return store.has(k) ? store.get(k) : null },
  setItem: (k, v) => { if (k === full) throw new Error('QuotaExceededError'); store.set(k, String(v)) }, removeItem: (k) => store.delete(k),
}
globalThis.WebSocket = class { constructor () { this.readyState = 0 } send () {} close () {} addEventListener () {} }
const { initSwap, __test__: SW } = await import('./swap.js')
const answer = (v, status = 200) => ({ ok: status === 200, status, json: async () => v, text: async () => (typeof v === 'string' ? v : JSON.stringify(v)) })
let spent = false, spends = []
const ROOT = HDKey.fromMasterSeed(mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'))   // public, test only
const held = new Map(), coins = new Map(), asked = []   // txid -> the bytes the wallet holds; script hash -> coins
const MAKER = Buffer.from(secp256k1.getPublicKey(new Uint8Array(32).fill(9), true)).subarray(1).toString('hex')
initSwap({
  $: () => null, toast: () => {}, assetMeta: () => ({ ticker: 'X', precision: 8 }), fmtAtoms: String,
  wasm: {}, network: {},
  signer: { covenantMakerAddress: () => ({ program: MAKER, internalKey: MAKER, spkHex: '5120' + MAKER }), covenantMakerDescriptor: () => 'eltr()' },
  SEQOB: 'http://127.0.0.1:9', devMode: () => false,
  wollet: { tip: () => ({ height: () => 100 }), transactions: () => spends.map((id) => ({ txid: () => id, balance: () => ({ toJSON: () => ({ a: -1 }) }),
    ...(held.has(id) ? { tx: () => ({ toString: () => held.get(id) }) } : {}) })) },
  keyRoot: () => ROOT,
  esploraFetch: async (path) => {
    asked.push(path)
    const m = path.match(/^\/scripthash\/([0-9a-f]{64})\/(utxo|txs)$/)
    if (during) { const f = during; during = null; f() }
    if (path.startsWith('/tx/') && spends.includes(path.slice(4))) return answer({ txid: path.slice(4), vout: [] })
    if (m) return answer(m[2] === 'utxo' && !spent ? (coins.get(m[1]) || REC.utxo[m[1]] || []) : [])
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

const ids = () => JSON.parse(store.get(ARCHIVE)).map((r) => r.offerId)
const NOTES_READ = 'seqobCovenantNoteScan.v1'

test('a restore keeps what was archived while it read the chain', async () => {
  set([], JSON.stringify([order()]), false)
  during = () => store.set(ARCHIVE, JSON.stringify([order(), { offerId: 'meanwhile' }]))
  assert.equal(await SW.restoreArchived(), 1)
  assert.deepEqual(ids(), ['meanwhile'])
  assert.deepEqual(SW.placed().map((r) => r.offerId), ['o1'])
})

test('a restore that could not read the archive at first, or at its write, takes nothing out of it', async () => {
  const text = JSON.stringify([order()])
  set([], text, true)
  assert.equal(await SW.restoreArchived(), 0)
  assert.equal(store.get(ARCHIVE), text)
  unreadable = false
  during = () => { unreadable = true }
  assert.equal(await SW.restoreArchived(), 1)
  unreadable = false
  assert.equal(store.get(ARCHIVE), text)
})

test('notes read are not marked while the orders or the archive cannot be read or written', async () => {
  set([], '[]', false); spends = ['f1']; store.delete(NOTES_READ)
  full = PLACED
  await SW.restoreFromNotes()
  assert.equal(store.has(NOTES_READ), false)
  full = null
  await SW.restoreFromNotes()
  assert.deepEqual(JSON.parse(store.get(NOTES_READ)), ['f1'])

  set([], '[{"offerId":"old"}]', true); spends = ['f2']; store.delete(NOTES_READ)
  assert.equal(await SW.restoreFromNotes(), 0)
  assert.equal(store.has(NOTES_READ), false)
  unreadable = false
  await SW.restoreFromNotes()
  assert.deepEqual(JSON.parse(store.get(NOTES_READ)), ['f2'])
  spends = []
})

test('a scan reads the fundings the wallet holds with no explorer read, noted ones every time', async () => {
  const A = COIN.asset, B = 'bb'.repeat(32), expiry = 1794552000
  const note = await sealNote(await noteKey(ROOT), { receive: B, recvAtoms: 7000n, expiry, makerIndex: 0, idsInternal: true })
  const { rateNum, rateDen } = computeRate(500_000n, 7000n)
  const { spkHex } = planPlaceOrder({ ...covenantDerivationIds(A, B, true), sellAtoms: 500_000n, rateNum, rateDen,
    minLot: covenantMinLot(500_000n), expiryLocktime: expiry, makerProg: MAKER, makerX: MAKER })
  held.set('aa', elementsTxHex([{ scriptpubkey: spkHex, value: 500_000, asset: A }, { scriptpubkey: '6a3b' + Buffer.from(note).toString('hex'), value: 0, asset: A }]))
  held.set('bb', elementsTxHex([{ scriptpubkey: '0014' + '22'.repeat(20), value: 1, asset: A }]))
  coins.set(await explorerScriptHash(spkHex), [{ txid: 'aa', vout: 0, value: 500_000, asset: A, status: { confirmed: true } }])
  set([], '[]', false); spends = ['aa', 'bb']; store.delete(NOTES_READ); asked.length = 0
  assert.equal(await SW.restoreFromNotes(), 1)
  assert.deepEqual(SW.placed().map((r) => [r.spkHex, r.fundTxid]), [[spkHex, 'aa']])
  assert.equal(await SW.restoreFromNotes(), 0)
  set([], '[]', false)   // its record gone: the noted funding rebuilds it
  assert.equal(await SW.restoreFromNotes(), 1)
  assert.deepEqual(JSON.parse(store.get(NOTES_READ)), ['bb'])
  assert.deepEqual(asked.filter((p) => p.startsWith('/tx/')), [])
  held.clear(); coins.clear(); spends = []; set([], '[]', false)
})

test('the archive keeps every record, and the oldest still counts for the next payout key', async () => {
  const old = Array.from({ length: 250 }, (_, i) => ({ offerId: 'old' + i, makerIndex: i === 0 ? 999 : i }))
  spent = true
  set([order({ covTxid: null, covVout: null, created: 1, absentAt: 1 })], JSON.stringify(old), false)
  await SW.reconcileUnfundedPlaced()
  assert.equal(SW.archived().length, 251)
  assert.equal(SW.archived()[0].offerId, 'old0')
  assert.equal(SW.nextMakerIndex(), 1000)
  spent = false
})

for (const [what, text, fails] of BAD) {
  test(`no payout key and no new order while the archive is ${what}`, async () => {
    set([], text, fails)
    assert.throws(() => SW.nextMakerIndex(), /cannot be read/)
    await assert.rejects(SW.placeCovenant(COIN.asset, 'bb'.repeat(32), 1000n, 1000n, null, {}), /cannot be read/)
    assert.equal(SW.placed().length, 0)
    assert.equal(store.get(ARCHIVE), text)
  })
}

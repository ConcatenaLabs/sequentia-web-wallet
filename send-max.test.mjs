// Max of tSEQ, its fee paid in tSEQ, the only row, to an address in the clear: the Send tab builds
// the kit's drain of exactly the coins the row counts (sendCoins: in a block, and the wallet's own
// change), shows what the drain pays, and the review shows the same. Run as index.html runs them:
// availableFor, sendCoins, buildSendPset, collectRows and drainedAtoms, against a stand-in wallet
// and a stand-in kit that records what it is asked to build.
//
//   node --test send-max.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn = (name) => { const i = html.search(new RegExp('\\n(async )?function ' + name + '\\(')); assert.ok(i > 0, name); return html.slice(i + 1, html.indexOf('\n}', i + 1) + 2) }
// availableFor is three lines ending in "}" on its last line.
const availableFor = () => { const i = html.indexOf('\nfunction availableFor('); assert.ok(i > 0); return html.slice(i + 1, html.indexOf(' }\n', i) + 3) }

const T = 'aa'.repeat(32), X = 'bb'.repeat(32)
const CLEAR = 'ert1clear', BLIND = 'el1blinded'

// A stand-in wallet: its coins ({ id, asset, atoms, height }) and its transactions ({ id, spent }:
// `spent` true for one that spends a coin of the wallet, its own).
function wallet (coins, txs = []) {
  return {
    utxos: () => coins.map((c) => ({
      unblinded: () => ({ asset: () => ({ toString: () => c.asset }), value: () => c.atoms }),
      height: () => c.height,
      outpoint: () => ({ id: c.id, atoms: c.atoms, txid: () => ({ toString: () => c.id.split(':')[0] }) }),
    })),
    transactions: () => txs.map((t) => ({ txid: () => ({ toString: () => t.id }), balance: () => ({ toJSON: () => ({ [T]: t.spent ? '-5' : '5' }) }) })),
  }
}
// A stand-in kit: what the builder is asked, and a drain's outputs: the coins handed less the fee.
function kit (fee = 10_000n) {
  const calls = []
  let handed = null, to = null
  const b = {
    setWalletUtxos (o) { handed = o; calls.push(['coins', o.map((x) => x.id).join(',')]); return b },
    drainLbtcWallet () { calls.push(['drainWallet']); return b },
    drainLbtcTo (a) { to = a.s; calls.push(['drainTo', a.s]); return b },
    addExplicitRecipient (a, sats, asset) { calls.push(['explicit', a.s, sats, asset.h]); return b },
    addLbtcRecipient (a, sats) { calls.push(['lbtc', a.s, sats]); return b },
    addRecipient (a, sats, asset) { calls.push(['blinded', a.s, sats, asset.h]); return b },
    finish () {
      return { outputs: () => (to ? [out(to, T, handed.reduce((s, x) => s + x.atoms, 0n) - fee), out('fee', T, fee)] : []) }
    },
  }
  class Address {
    constructor (s) { this.s = s }
    isMainnet () { return false }
    isBlinded () { return this.s === BLIND }
    scriptPubkey () { const s = this.s; return { toString: () => 'spk:' + s } }
  }
  class AssetId { constructor (h) { this.h = h } }
  return { calls, b, Address, AssetId }
}
const out = (addr, asset, amount) => ({ scriptPubkey: () => ({ toString: () => 'spk:' + addr }), asset: () => ({ toString: () => asset }), amount: () => amount })

function run (k, w, extra = {}) {
  const src = availableFor() + fn('sendCoins') + fn('buildSendPset') + fn('drainedAtoms') + fn('collectRows') +
    '\nthis.avail = availableFor; this.coins = sendCoins; this.build = buildSendPset; this.drained = drainedAtoms; this.rows = collectRows;'
  const sb = {
    BigInt, Map, Set, Error, String, Number, Object,
    network: { txBuilder: () => k.b }, wollet: w, Address: k.Address, AssetId: k.AssetId,
    POLICY_HEX: T, POLICY: { h: T }, sendPrecision: () => 8, isOampAsset: () => false,
    parseAtoms: (s) => BigInt(Math.round(Number(s) * 1e8)),
    applyFee: (b) => b, applyFeeUnits: (b) => b, $: () => null, REF: 'USD',
    assetAmountOf: (input) => input.value, ...extra,
  }
  vm.createContext(sb)
  vm.runInContext(src, sb)
  return sb
}

// In a block (two coins), the wallet's own change not in a block yet, a payment from someone else
// not in a block yet, and another asset's coin.
const COINS = [
  { id: 'mined1:0', asset: T, atoms: 100_000_000n, height: 5 },
  { id: 'mined2:1', asset: T, atoms: 30_000_000n, height: 7 },
  { id: 'mysend:1', asset: T, atoms: 49_000_000n, height: undefined },
  { id: 'theirs:0', asset: T, atoms: 30_000_000n, height: undefined },
  { id: 'other:0', asset: X, atoms: 5n, height: 3 },
]
const TXS = [{ id: 'mysend', spent: true }, { id: 'theirs', spent: false }]

test('the row counts the coins in a block and the wallet\'s own change, never a payment from someone else not in a block yet', () => {
  const sb = run(kit(), wallet(COINS, TXS))
  assert.strictEqual(sb.coins(T).map((u) => u.outpoint().id).join(' '), 'mined1:0 mined2:1 mysend:1')
  assert.strictEqual(sb.avail(T), 179_000_000n, 'the row\'s figure is their sum')
  // Right after the wallet's own send, all it holds is that send's change: all of it counts.
  const after = run(kit(), wallet([{ id: 'mysend:1', asset: T, atoms: 149_999_486n, height: undefined }], [{ id: 'mysend', spent: true }]))
  assert.strictEqual(after.avail(T), 149_999_486n)
  // Once someone else's payment is in a block it counts.
  const mined = run(kit(), wallet(COINS.map((c) => (c.id === 'theirs:0' ? { ...c, height: 9 } : c)), TXS))
  assert.strictEqual(mined.avail(T), 209_000_000n)
})

test('Max drains exactly the coins the row counts: what it pays is the row\'s figure less the fee', () => {
  for (const [coins, txs] of [[COINS, TXS], [[{ id: 'mysend:1', asset: T, atoms: 149_999_486n, height: undefined }], [{ id: 'mysend', spent: true }]]]) {
    const k = kit(10_000n), sb = run(k, wallet(coins, txs))
    const pset = sb.build([{ addr: CLEAR, asset: T, amtS: '1', drain: true }], { hex: T, unitsPerVb: 0 })
    const handed = sb.coins(T).map((u) => u.outpoint().id).join(',')
    assert.deepStrictEqual(k.calls.map((c) => c.join(' ')), ['coins ' + handed, 'drainWallet', 'drainTo ' + CLEAR], 'the drain over the row\'s coins and no other')
    assert.strictEqual(sb.drained(pset, CLEAR) + 10_000n, sb.avail(T))
  }
  // Without the mark, the same row is an ordinary payment of its amount.
  const k2 = kit()
  run(k2, wallet(COINS, TXS)).build([{ addr: CLEAR, asset: T, amtS: '0.0999' }], { hex: T, unitsPerVb: 0 })
  assert.deepStrictEqual(k2.calls.map((c) => c[0]), ['explicit'])
  // A drain mark on another asset is not a drain: the kit's drain moves tSEQ only.
  const k4 = kit()
  run(k4, wallet(COINS, TXS)).build([{ addr: CLEAR, asset: X, amtS: '5', drain: true }], { hex: T, unitsPerVb: 0 })
  assert.deepStrictEqual(k4.calls.map((c) => c[0]), ['explicit'])
})

test('what a drain pays is read from the transaction: the tSEQ outputs to that address', () => {
  const sb = run(kit(), wallet([]))
  const pset = { outputs: () => [out(CLEAR, T, 9_990_000n), out(CLEAR, X, 7n), out('fee', T, 10_000n)] }
  assert.strictEqual(sb.drained(pset, CLEAR), 9_990_000n)
  assert.throws(() => sb.drained({ outputs: () => [out('fee', T, 10_000n)] }, CLEAR), /nothing left to send after the fee/)
})

test('a row is a drain only while it is the Max it was: the only row, same address, same amount, tSEQ', () => {
  const row = (addr, asset, amount, d) => {
    const q = { '.raddr': { value: addr }, '.rasset': { value: asset }, '.ramt': { value: amount } }
    return { querySelector: (s) => q[s], _drainFor: d }
  }
  const d = { addr: CLEAR, amtS: '0.0999' }
  const box = (...rs) => ({ children: rs })
  const rowsOf = (...rs) => run(kit(), wallet([]), { $: (id) => (id === 'recipients' ? box(...rs) : null) }).rows()
  assert.strictEqual(rowsOf(row(CLEAR, T, '0.0999', d))[0].drain, true)
  assert.strictEqual(rowsOf(row(CLEAR, T, '0.0999', d), row(CLEAR, X, '1', undefined))[0].drain, undefined, 'not with another row beside it')
  assert.strictEqual(rowsOf(row(CLEAR, T, '0.05', d))[0].drain, undefined, 'the amount changed: an ordinary payment')
  assert.strictEqual(rowsOf(row('ert1other', T, '0.0999', d))[0].drain, undefined, 'the address changed')
  assert.strictEqual(rowsOf(row(CLEAR, X, '0.0999', d))[0].drain, undefined, 'another asset')
  assert.strictEqual(rowsOf(row(CLEAR, T, '0.0999', undefined))[0].drain, undefined, 'never Max')
})

test('Max drains only for tSEQ with its fee in tSEQ, the only row, to an address in the clear; the review shows what the drain pays', () => {
  const max = fn('fillMax')
  assert.ok(max.indexOf('drain:true') > 0)
  assert.match(max, /if\(!inTree && sendFee && sendFee\.hex===hex && hex===POLICY_HEX && \$\('recipients'\)\.children\.length===1 && !isConfidentialAddress\(r\.querySelector\('\.raddr'\)\.value\)\)\{/)
  assert.match(max, /max = drainedAtoms\(buildSendPset\(rows, \{ hex, unitsPerVb: sendFee\.unitsPerVb \}\), addr\);/)
  const review = html.slice(html.indexOf("$('btnReview').onclick"), html.indexOf("$('btnReview').onclick") + 20000)
  assert.match(review, /atoms: r\.drain \? drainedAtoms\(pset, r\.addr\) : parseAtoms\(r\.amtS, sendPrecision\(r\.asset\)\)/)
})

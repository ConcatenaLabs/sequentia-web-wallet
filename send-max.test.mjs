// Max of tSEQ, its fee paid in tSEQ, to an address in the clear: the Send tab builds the kit's drain
// (every tSEQ coin in, all of it less the fee to the address, no change), shows what the drain pays,
// and the review shows the same. Run as index.html runs them: buildSendPset, collectRows and
// drainedAtoms, against a stand-in kit that records what it is asked to build.
//
//   node --test send-max.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn = (name) => { const i = html.search(new RegExp('\\n(async )?function ' + name + '\\(')); assert.ok(i > 0, name); return html.slice(i + 1, html.indexOf('\n}', i + 1) + 2) }

const T = 'aa'.repeat(32), X = 'bb'.repeat(32)
const CLEAR = 'ert1clear', BLIND = 'el1blinded'

// A stand-in kit: what the builder is asked, and the outputs a finished build has.
function kit (outputs = []) {
  const calls = []
  const b = {
    drainLbtcWallet () { calls.push(['drainWallet']); return b },
    drainLbtcTo (a) { calls.push(['drainTo', a.s]); return b },
    addExplicitRecipient (a, sats, asset) { calls.push(['explicit', a.s, sats, asset.h]); return b },
    addLbtcRecipient (a, sats) { calls.push(['lbtc', a.s, sats]); return b },
    addRecipient (a, sats, asset) { calls.push(['blinded', a.s, sats, asset.h]); return b },
    finish () { return { outputs: () => outputs } },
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

function run (k, extra = {}) {
  const src = fn('buildSendPset') + fn('drainedAtoms') + fn('collectRows') +
    '\nthis.build = buildSendPset; this.drained = drainedAtoms; this.rows = collectRows;'
  const sb = {
    BigInt, Map, Set, Error, String, Number,
    network: { txBuilder: () => k.b }, wollet: {}, Address: k.Address, AssetId: k.AssetId,
    POLICY_HEX: T, POLICY: { h: T }, sendPrecision: () => 8,
    parseAtoms: (s) => BigInt(Math.round(Number(s) * 1e8)),
    applyFee: (b) => b, applyFeeUnits: (b) => b, $: () => null, REF: 'USD',
    assetAmountOf: (input) => input.value, ...extra,
  }
  vm.createContext(sb)
  vm.runInContext(src, sb)
  return sb
}

test('a drained row is built with the kit\'s drain, never as an amount with change', () => {
  const k = kit([out(CLEAR, T, 9_990_000n), out('fee', T, 10_000n)])
  const sb = run(k)
  sb.build([{ addr: CLEAR, asset: T, amtS: '0.0999', drain: true }], { hex: T, unitsPerVb: 0 })
  assert.deepStrictEqual(k.calls.map((c) => c.join(' ')), ['drainWallet', 'drainTo ' + CLEAR])
  // Without the mark, the same row is an ordinary payment of its amount.
  const k2 = kit()
  run(k2).build([{ addr: CLEAR, asset: T, amtS: '0.0999' }], { hex: T, unitsPerVb: 0 })
  assert.deepStrictEqual(k2.calls.map((c) => c[0]), ['explicit'])
  // Another asset's row beside a drain is paid as it is.
  const k3 = kit()
  run(k3).build([{ addr: CLEAR, asset: X, amtS: '5' }, { addr: CLEAR, asset: T, amtS: '1', drain: true }], { hex: T, unitsPerVb: 0 })
  assert.deepStrictEqual(k3.calls.map((c) => c[0]), ['explicit', 'drainWallet', 'drainTo'])
  // A drain mark on another asset is not a drain: the kit's drain moves tSEQ only.
  const k4 = kit()
  run(k4).build([{ addr: CLEAR, asset: X, amtS: '5', drain: true }], { hex: T, unitsPerVb: 0 })
  assert.deepStrictEqual(k4.calls.map((c) => c[0]), ['explicit'])
})

test('what a drain pays is read from the transaction: the tSEQ outputs to that address', () => {
  const sb = run(kit())
  const pset = { outputs: () => [out(CLEAR, T, 9_990_000n), out(CLEAR, X, 7n), out('fee', T, 10_000n)] }
  assert.strictEqual(sb.drained(pset, CLEAR), 9_990_000n)
  assert.throws(() => sb.drained({ outputs: () => [out('fee', T, 10_000n)] }, CLEAR), /nothing left to send after the fee/)
})

test('a row is a drain only while it is the Max it was: same address, same amount, tSEQ', () => {
  const row = (addr, asset, amount, d) => {
    const q = { '.raddr': { value: addr }, '.rasset': { value: asset }, '.ramt': { value: amount } }
    return { querySelector: (s) => q[s], _drainFor: d }
  }
  const d = { addr: CLEAR, amtS: '0.0999' }
  const box = (...rs) => ({ children: rs })
  const rowsOf = (...rs) => run(kit(), { $: (id) => (id === 'recipients' ? box(...rs) : null) }).rows()
  assert.strictEqual(rowsOf(row(CLEAR, T, '0.0999', d))[0].drain, true)
  assert.strictEqual(rowsOf(row(CLEAR, T, '0.05', d))[0].drain, undefined, 'the amount changed: an ordinary payment')
  assert.strictEqual(rowsOf(row('ert1other', T, '0.0999', d))[0].drain, undefined, 'the address changed')
  assert.strictEqual(rowsOf(row(CLEAR, X, '0.0999', d))[0].drain, undefined, 'another asset')
  assert.strictEqual(rowsOf(row(CLEAR, T, '0.0999', undefined))[0].drain, undefined, 'never Max')
})

test('Max drains only for tSEQ with its fee in tSEQ, to an address in the clear, alone; the review shows what the drain pays', () => {
  const max = fn('fillMax')
  const a = max.indexOf('drain:true')
  assert.ok(a > 0)
  assert.match(max, /if\(!inTree && sendFee && sendFee\.hex===hex && hex===POLICY_HEX && others===0n && !isConfidentialAddress\(r\.querySelector\('\.raddr'\)\.value\)\)\{/)
  assert.match(max, /max = drainedAtoms\(buildSendPset\(rows, \{ hex, unitsPerVb: sendFee\.unitsPerVb \}\), addr\);/)
  const review = html.slice(html.indexOf("$('btnReview').onclick"), html.indexOf("$('btnReview').onclick") + 20000)
  assert.match(review, /atoms: r\.drain \? drainedAtoms\(pset, r\.addr\) : parseAtoms\(r\.amtS, sendPrecision\(r\.asset\)\)/)
})

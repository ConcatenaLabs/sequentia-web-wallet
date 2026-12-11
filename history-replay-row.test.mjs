// The row History draws for a send of the replay that is not applied (index.html replayRowAmounts):
// its amount, asset and direction come from the send's own bytes, read with the page's own code.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { readTxBytes } from './own-txs.js'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }
const realTxs = JSON.parse(readFileSync(new URL('./test-fixtures/replay-txs.json', import.meta.url), 'utf8'))
const policy = realTxs[0].vout[0].asset

// A wallet with the same keys recognises the outputs `mine` (their vouts) of the transaction given;
// the wallet already holds outputs with the scripts `known`.
const rowOf = (hex, mine, known = []) => {
  const sb = { readTxBytes, String, Map, Set, BigInt,
    Transaction: class { constructor (h) { this.h = h } },
    Wollet: class { applyTransaction () {} utxos () { return mine.map((v) => ({ outpoint: () => ({ vout: () => v }) })) } },
    network: {}, wollet: { descriptor: () => ({}), txos: () => known.map((s) => ({ scriptPubkey: () => ({ toString: () => s }) })) } }
  vm.createContext(sb)
  vm.runInContext(fn('function replayRowAmounts(') + '\nthis.row = replayRowAmounts;', sb)
  return JSON.parse(JSON.stringify(sb.row(hex)))
}

test('a payment out: the row shows what left the wallet, in its asset, and the fee', () => {
  const t = realTxs.find((x) => x.name === 'an ordinary send')   // 0.2 to a payee, the change, the fee
  assert.deepEqual(rowOf(t.hex, [1]), { self: false, out: [{ hex: policy, atoms: '20000000' }], fee: { hex: policy, atoms: '788' } })
  // The change known by its script instead (the wallet holds an output with it): the same row.
  assert.deepEqual(rowOf(t.hex, [], [t.vout[1].script]), { self: false, out: [{ hex: policy, atoms: '20000000' }], fee: { hex: policy, atoms: '788' } })
})

test('a payment to the wallet itself: SELF, nothing out but the fee', () => {
  const t = realTxs.find((x) => x.name === 'an ordinary send')
  assert.deepEqual(rowOf(t.hex, [0, 1]), { self: true, out: [], fee: { hex: policy, atoms: '788' } })
})

test('a payment out of two assets, and one whose payee output is blinded', () => {
  const m = realTxs.find((x) => x.name === 'a multi-asset send')   // 100 of an asset and 0.1 out; 400 and change back
  const asset = m.vout[0].asset
  assert.deepEqual(rowOf(m.hex, [1, 3]), { self: false, out: [{ hex: asset, atoms: '100' }, { hex: policy, atoms: '10000000' }], fee: { hex: policy, atoms: '918' } })
  const c = realTxs.find((x) => x.name === 'a confidential send')   // its payee output's amount and asset are hidden
  assert.deepEqual(rowOf(c.hex, [1]), { self: false, out: [{ hex: null, atoms: null }], fee: { hex: policy, atoms: '516' } })
})

test('the row is drawn from these amounts: SELF or OUT, and the amounts shown', () => {
  const draw = html.slice(html.indexOf('  for(const q of unapplied.slice().reverse()){'), html.indexOf('  // A speed-up is drawn right under the transaction it speeds up'))
  assert.match(draw, /const p = replayRowAmounts\(/)
  assert.match(draw, /self\?'SELF':'OUT'/)
  assert.match(draw, /histAmounts\(p\.out\.filter\(o=>o\.atoms!=null\)/)
  assert.doesNotMatch(draw, /_pendingSends/)
})

const run = (src, ctx) => { const sb = { Map, Set, String, ...ctx }; vm.createContext(sb); vm.runInContext(src, sb); return sb }
const fn1 = (sig) => { const i = html.indexOf(sig); return html.slice(i, html.indexOf('\n}\n', i) + 3) }

test('a chain of three under a spent send: the row names the send at the root and the transaction that spends its coins', () => {
  const sb = run(fn1('function parentWords(') + '\nthis.words = parentWords;', {})
  const X = 'x'.repeat(64), A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64)
  const plan = [{ id: A, why: 'spent', by: X, byHeight: null }, { id: B, why: 'parent', by: A }, { id: C, why: 'parent', by: B }]
  assert.equal(sb.words(plan[2], plan), 'Another transaction is spending the coins of aaaaaaaa…, on which this payment is built: xxxxxxxx…')
  assert.equal(sb.words(plan[1], plan), 'Another transaction is spending the coins of aaaaaaaa…, on which this payment is built: xxxxxxxx…')
  plan[0].byHeight = 7
  assert.equal(sb.words(plan[2], plan), 'Replaced by xxxxxxxx… in a block: it spent the coins of aaaaaaaa…, on which this payment is built')
})

test('the wallet\'s own payment is named by what it is: its fee bump faster, a replacement new, else later or earlier', () => {
  const sb = run(fn1('function ownKindOf(') + '\nthis.kind = ownKindOf;', {})
  const at = new Map([['a', 0], ['b', 1], ['c', 2]])
  assert.equal(sb.kind('a', 'b', at, { b: { kind: 'bump', of: 'a' } }), 'faster')
  assert.equal(sb.kind('a', 'b', at, { b: { kind: 'replace', of: 'a' } }), 'new')
  assert.equal(sb.kind('a', 'c', at, {}), 'later')
  assert.equal(sb.kind('c', 'a', at, {}), 'earlier')
  assert.equal(sb.kind('a', 'x', at, {}), null, 'not one of the page\'s sends')
})

test('the balance leaves a pending send the replay does not apply out of its pending figure, as History does', () => {
  const sb = run(fn1('function notAppliedNow(') + '\nthis.na = notAppliedNow;', { _scannedOnce: true,
    replayView: () => ({ plan: [{ id: 'a', why: 'spent' }, { id: 'b', why: 'held' }, { id: 'c', why: 'apply' }, { id: 'd', why: 'parent' }, { id: 'e', why: 'replay' }] }) })
  assert.deepEqual([...sb.na()].sort(), ['a', 'd', 'e'])
  const bal = fn1('function renderBalance(')
  assert.match(bal, /const na=notAppliedNow\(\), pend=livePending\(\)\.filter\(p => !na\.has\(p\.txid\)\);/)
})

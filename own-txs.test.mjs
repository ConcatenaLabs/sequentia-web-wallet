// reapplyUnseen: the page's own broadcasts are put back after a scan only when the scan did
// not return them. The fake wollet keeps unspent outputs the way the kit's applyTransaction
// does: every output of the transaction it is given goes back into the unspent set.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reapplyUnseen, OWN_TX_MAX_AGE_MS, heldView, replayNow } from './own-txs.js'

const tx = (id, spends = [], outs = 1) => ({ id, spends, outs, txid: () => ({ toString: () => id }) })

function fakeWollet (held) {
  const txs = new Map(held.map((t) => [t.id, t]))
  const unspent = () => {
    const spent = new Set([...txs.values()].flatMap((t) => t.spends))
    const out = new Set()
    for (const t of txs.values()) for (let i = 0; i < t.outs; i++) if (!spent.has(`${t.id}:${i}`)) out.add(`${t.id}:${i}`)
    return out
  }
  const extra = new Set()
  return {
    applied: [],
    transactions: () => [...txs.values()],
    // As the kit: the given transaction's outputs are unspent from now on, whatever spends them.
    applyTransaction (t) { this.applied.push(t.id); txs.set(t.id, t); for (let i = 0; i < t.outs; i++) extra.add(`${t.id}:${i}`) },
    utxos: () => new Set([...unspent(), ...extra])
  }
}

const byHex = (all) => (hex) => all[hex]

test('a transaction the scan returned is not applied again, so a coin spent since stays spent', () => {
  const send = tx('send', [], 2) // the page's own send: output 1 is its change
  const board = tx('board', ['send:1']) // the leaf wallet's board spends that change
  const w = fakeWollet([send, board])
  assert.deepEqual([...w.utxos()].sort(), ['board:0', 'send:0'])
  const ring = [{ hex: 'send', at: 1000 }]
  const applied = reapplyUnseen(w, ring, byHex({ send }), 2000)
  assert.deepEqual(applied, [])
  assert.deepEqual(w.applied, [])
  assert.ok(!w.utxos().has('send:1'), 'the boarded change is not spendable again')
})

test('the old behaviour, applying it anyway, brings the spent change back (what the guard prevents)', () => {
  const send = tx('send', [], 2)
  const board = tx('board', ['send:1'])
  const w = fakeWollet([send, board])
  w.applyTransaction(send)
  assert.ok(w.utxos().has('send:1'))
})

test('a broadcast the scan has not returned yet is applied again', () => {
  const fresh = tx('fresh', ['old:0'])
  const old = tx('old')
  const w = fakeWollet([old]) // the scan predates the broadcast of `fresh`
  const applied = reapplyUnseen(w, [{ hex: 'fresh', at: 1000 }], byHex({ fresh }), 2000)
  assert.deepEqual(applied, ['fresh'])
  assert.ok(!w.utxos().has('old:0'), 'its input reads as spent')
})

test('entries older than an hour are dropped from the ring and not applied', () => {
  const a = tx('a'), b = tx('b')
  const w = fakeWollet([])
  const now = 10 * OWN_TX_MAX_AGE_MS
  const ring = [{ hex: 'a', at: now - OWN_TX_MAX_AGE_MS - 1 }, { hex: 'b', at: now - 5 }]
  const applied = reapplyUnseen(w, ring, byHex({ a, b }), now)
  assert.deepEqual(applied, ['b'])
  assert.deepEqual(ring.map((e) => e.hex), ['b'])
})

test('one transaction that cannot be read does not stop the others', () => {
  const b = tx('b')
  const w = fakeWollet([])
  const toTx = (hex) => { if (hex === 'bad') throw new Error('HexToBytes'); return b }
  assert.deepEqual(reapplyUnseen(w, [{ hex: 'bad', at: 5 }, { hex: 'b', at: 5 }], toTx, 10), ['b'])
})

// replayPlan: which of the replay's sends are applied now, from what the wallet holds now and the
// sends' own bytes only. The same inputs always give the same answer.
import { replayPlan } from './own-txs.js'
const H = (id, ins, height = null) => ({ id, ins, height })
const E = (id, ins) => ({ id, ins })
const why = (plan) => plan.map((p) => [p.id, p.why, p.by || null, p.byHeight ?? null])

test('a send whose coin another transaction the wallet holds spends is not applied, whether that one is in a block or not', () => {
  const entries = [E('a', ['c0:0'])]
  assert.deepEqual(why(replayPlan([H('x', ['c0:0'])], entries)), [['a', 'spent', 'x', null]])
  assert.deepEqual(why(replayPlan([H('x', ['c0:0'], 9)], entries)), [['a', 'spent', 'x', 9]])
  // That one gone from the scan (it left, or its block was taken back): applied again, nothing remembered.
  assert.deepEqual(why(replayPlan([], entries)), [['a', 'apply', null, null]])
  // The send itself in the scan: held, nothing to apply; the same id in other letters is the same send.
  assert.deepEqual(why(replayPlan([H('A', ['c0:0'])], entries)), [['a', 'held', null, null]])
})

test('a send on the change of one that is not applied is not applied either, and so on down the chain', () => {
  const entries = [E('a', ['c0:0']), E('b', ['a:1']), E('c', ['b:0'])]
  assert.deepEqual(why(replayPlan([H('x', ['c0:0'])], entries)), [['a', 'spent', 'x', null], ['b', 'parent', 'a', null], ['c', 'parent', 'b', null]])
  // A parent the wallet holds is no reason: its child is applied.
  assert.deepEqual(why(replayPlan([H('a', ['c0:0'])], entries)), [['a', 'held', null, null], ['b', 'apply', null, null], ['c', 'apply', null, null]])
})

test('of two of the replay\'s sends that spend a coin in common, the later is applied; the earlier names it', () => {
  const entries = [E('a', ['c0:0']), E('fast', ['c0:0'])]
  assert.deepEqual(why(replayPlan([], entries)), [['a', 'replay', 'fast', null], ['fast', 'apply', null, null]])
  // The scan holds the faster one: the earlier is spent by it; a block holding the earlier one instead
  // makes the faster one the one spent.
  assert.deepEqual(why(replayPlan([H('fast', ['c0:0'])], entries)), [['a', 'spent', 'fast', null], ['fast', 'held', null, null]])
  assert.deepEqual(why(replayPlan([H('a', ['c0:0'], 7)], entries)), [['a', 'held', null, null], ['fast', 'spent', 'a', 7]])
})

test('two spenders of two inputs: the one in a block is named', () => {
  const entries = [E('a', ['c0:0', 'c1:0'])]
  assert.deepEqual(why(replayPlan([H('x1', ['c0:0']), H('x2', ['c1:0'], 5)], entries)), [['a', 'spent', 'x2', 5]])
})

test('a send whose coins cannot be read from its bytes is applied, as before; ids and coins fold case', () => {
  assert.deepEqual(why(replayPlan([H('x', ['c0:0'])], [E('a', null)])), [['a', 'apply', null, null]])
  assert.deepEqual(why(replayPlan([H('x', ['C0:0'])], [E('a', ['c0:0'])])), [['a', 'spent', 'x', null]])
})

test('a later send left out only because its parent is not applied does not leave out the earlier send it shares a coin with', () => {
  // x (held) spends p's coin p0; l spends c0 and p's output; a spends c0. l is out (its parent p is),
  // so a is the one applied.
  const entries = [E('a', ['c0:0']), E('p', ['p0:0']), E('l', ['c0:0', 'p:1'])]
  assert.deepEqual(why(replayPlan([H('x', ['p0:0'])], entries)), [['a', 'apply', null, null], ['p', 'spent', 'x', null], ['l', 'parent', 'p', null]])
  // The mirror: p applied, so l is applied and a, the earlier one sharing c0, is left out.
  assert.deepEqual(why(replayPlan([], entries)), [['a', 'replay', 'l', null], ['p', 'apply', null, null], ['l', 'apply', null, null]])
})

test('a child of a send left out by a later own send is left out with it, to the end of the chain', () => {
  const entries = [E('a', ['c0:0']), E('b', ['a:1']), E('c', ['b:0']), E('fast', ['c0:0'])]
  assert.deepEqual(why(replayPlan([], entries)), [['a', 'replay', 'fast', null], ['b', 'parent', 'a', null], ['c', 'parent', 'b', null], ['fast', 'apply', null, null]])
})

// doubleCounted and doubleCountCauses, on a wallet shaped as the kit's: transactions with the wallet's
// coins they spend (inputs()), and the unspent coins (utxos()).
import { doubleCounted, doubleCountCauses } from './own-txs.js'
const kitWallet = (txs, unspent) => ({
  transactions: () => txs.map(([id, ins]) => ({ txid: () => ({ toString: () => id }), height: () => null,
    inputs: () => ins.map((k) => ({ get: () => ({ outpoint: () => ({ txid: () => ({ toString: () => k.split(':')[0] }), vout: () => Number(k.split(':')[1]) }) }) })) })),
  utxos: () => unspent.map((k) => ({ outpoint: () => ({ txid: () => ({ toString: () => k.split(':')[0] }), vout: () => Number(k.split(':')[1]) }) })),
})
test('doubleCounted: a coin counted unspent that a held transaction spends; nothing else', () => {
  assert.deepEqual(doubleCounted(kitWallet([['x', ['c0:0']]], ['c0:0', 'x:0'])), ['c0:0'])
  assert.deepEqual(doubleCounted(kitWallet([['x', ['c0:0']]], ['x:0'])), [])
  assert.deepEqual(doubleCounted(kitWallet([], ['c0:0'])), [])
  assert.deepEqual(doubleCounted({ transactions () { throw new Error('kit') } }), [], 'a wallet that cannot be read: nothing said')
})
test('doubleCounted: a coin two held transactions both spend (both counted), even when the coin itself is not counted', () => {
  assert.deepEqual(doubleCounted(kitWallet([['x', ['c0:0']], ['y', ['c0:0']]], ['x:0', 'y:0'])), ['c0:0'])
  assert.deepEqual(doubleCounted(kitWallet([['x', ['c0:0']], ['y', ['c1:0']]], ['x:0', 'y:0'])), [])
  assert.deepEqual(doubleCounted(kitWallet([['x', ['c0:0']], ['y', ['c0:0']]], ['c0:0'])), ['c0:0'], 'named once')
})
test('doubleCountCauses: the coin with every held transaction and every replay send that spends it; a new spender is a new cause', () => {
  const w = kitWallet([['x', ['c0:0']]], ['c0:0'])
  const ring = [{ hex: 'a' }], toTx = (h) => ({ txid: () => ({ toString: () => h }) })
  assert.deepEqual(doubleCountCauses(w, [], toTx), ['c0:0|x'])
  // The replay's send `a` (its bytes cannot be read here: no coins) adds nothing; a send that spends c0 does.
  assert.deepEqual(doubleCountCauses(w, ring, toTx), ['c0:0|x'])
  assert.deepEqual(doubleCountCauses(kitWallet([['x', ['c0:0']], ['y', ['c0:0']]], ['c0:0']), [], toTx), ['c0:0|x,y'])
  assert.deepEqual(doubleCountCauses(kitWallet([['x', ['c0:0']]], ['x:0']), ring, toTx), [])
})

// The reader against the node: real transactions from a regtest chain (tooling/replay-regtest.mjs,
// case FX), each with the node's own decoderawtransaction beside it as the expected value.
import { readFileSync } from 'node:fs'
import { txInputs, readTxBytes } from './own-txs.js'
const realTxs = JSON.parse(readFileSync(new URL('./test-fixtures/replay-txs.json', import.meta.url), 'utf8'))
test('txInputs and readTxBytes read real transactions as the node decodes them: an ordinary send, an issuance, a reissuance, a confidential send, a multi-asset send, a fee in another asset', () => {
  assert.deepEqual(realTxs.map((t) => t.name), ['an ordinary send', 'an issuance', 'a reissuance', 'a confidential send', 'a multi-asset send', 'a fee in another asset'])
  for (const t of realTxs) {
    assert.deepEqual(txInputs(t.hex), t.vin, t.name + ': the coins it spends')
    const outs = readTxBytes(t.hex).outs.map((o) => ({ asset: o.asset, value: o.value == null ? null : String(o.value), script: o.script }))
    assert.deepEqual(outs, t.vout, t.name + ': its outputs')
  }
  // The issuance and the reissuance carry Sequentia's denomination byte after their amounts: read
  // without it, what follows the input is read wrong.
  assert.ok(realTxs.filter((t) => /issuance/.test(t.name)).every((t) => txInputs(t.hex).length === t.vin.length))
  assert.equal(txInputs('00'), null, 'bytes that cannot be read: null')
})

test('more orders: a send nothing conflicts with is applied whatever order the others come in; a copy of a send decides nothing', () => {
  // X holds c0: A is spent by it, B (on A's change, and c1) follows A out, so C (c1) is applied.
  assert.deepEqual(why(replayPlan([H('x', ['c0:0'])], [E('a', ['c0:0']), E('c', ['c1:0']), E('b', ['a:1', 'c1:0'])])),
    [['a', 'spent', 'x', null], ['c', 'apply', null, null], ['b', 'parent', 'a', null]])
  // R, the latest, takes c0 from P; D (on P's change, and c1) follows P out; so E (c1) is applied.
  assert.deepEqual(why(replayPlan([], [E('p', ['c0:0']), E('e', ['c1:0']), E('d', ['p:1', 'c1:0']), E('r', ['c0:0'])])),
    [['p', 'replay', 'r', null], ['e', 'apply', null, null], ['d', 'parent', 'p', null], ['r', 'apply', null, null]])
  // The same send noted twice: the second entry is a copy, and the send and its child are applied.
  assert.deepEqual(why(replayPlan([], [E('a', ['c0:0']), E('a', ['c0:0']), E('b', ['a:1'])])),
    [['a', 'apply', null, null], ['a', 'copy', 'a', null], ['b', 'apply', null, null]])
})

test('the cross of four: the newest send stands with the send it is built on; the two that conflict with them are left out', () => {
  // A spends x; P spends y; L spends x and P's output; M spends y and A's output. M, the newest, stands
  // with A; L (x, taken by A) and P (y, taken by M) are left out.
  const cross = [E('a', ['x:0']), E('p', ['y:0']), E('l', ['x:0', 'p:0']), E('m', ['y:0', 'a:0'])]
  assert.deepEqual(why(replayPlan([], cross)), [['a', 'apply', null, null], ['p', 'replay', 'm', null], ['l', 'replay', 'a', null], ['m', 'apply', null, null]])
  // The mirror: L the newest, so L stands with P; M and A are left out.
  const mirror = [E('a', ['x:0']), E('p', ['y:0']), E('m', ['y:0', 'a:0']), E('l', ['x:0', 'p:0'])]
  assert.deepEqual(why(replayPlan([], mirror)), [['a', 'replay', 'l', null], ['p', 'apply', null, null], ['m', 'replay', 'p', null], ['l', 'apply', null, null]])
})

// rowFigures: a row's figures from the send's bytes and the wallet's own net change for it.
import { rowFigures } from './own-txs.js'
test('rowFigures: what leaves the wallet beyond the fee, from the wallet\'s own change; nothing said when the change is not known', () => {
  const send = realTxs.find((t) => t.name === 'an ordinary send'), pol = send.vout[0].asset
  // 0.2 to a payee, fee 788: the wallet's change is -(0.2 + fee).
  assert.deepEqual(rowFigures(send.hex, { [pol]: String(-(20000000 + 788)) }), { readable: true, known: true, self: false, out: [{ hex: pol, atoms: '20000000' }], in: [], fee: { hex: pol, atoms: '788' } })
  // The same bytes as a payment to the wallet itself: only the fee leaves.
  assert.deepEqual(rowFigures(send.hex, { [pol]: '-788' }), { readable: true, known: true, self: true, out: [], in: [], fee: { hex: pol, atoms: '788' } })
  // A confidential payee: what left is known from the wallet's side all the same.
  const conf = realTxs.find((t) => t.name === 'a confidential send')
  assert.deepEqual(rowFigures(conf.hex, { [pol]: String(-(10000000 + 516)) }).out, [{ hex: pol, atoms: '10000000' }])
  // The change not given: the bytes are read, nothing is said about what it pays.
  assert.deepEqual(rowFigures(send.hex, null), { readable: true, known: false, fee: { hex: pol, atoms: '788' } })
  assert.deepEqual(rowFigures('zz', { [pol]: '-1' }), { readable: false })
})

test('readTxBytes reads an output with a null asset or a nonce in the clear', () => {
  const le = (n, len) => n.toString(16).padStart(len * 2, '0').match(/../g).reverse().join('')
  const input = 'ab'.repeat(32) + le(1, 4) + '00' + 'ffffffff'
  const explicitNonce = '01' + 'cd'.repeat(32) + '01' + le(5000, 8).match(/../g).reverse().join('') + '01' + '11'.repeat(32) + '16' + '0014' + '22'.repeat(20)
  const nullAsset = '00' + '00' + '00' + '00'
  const hex = le(2, 4) + '00' + '01' + input + '02' + explicitNonce + nullAsset + le(0, 4)
  const t = readTxBytes(hex)
  assert.ok(t, 'read')
  assert.deepEqual(t.ins, ['ab'.repeat(32) + ':1'])
  // So the replay reads its coins, and a transaction the wallet holds spending one leaves it out.
  assert.deepEqual(txInputs(hex), ['ab'.repeat(32) + ':1'])
  assert.deepEqual(t.outs.map((o) => [o.asset, o.value == null ? null : String(o.value), o.script]), [['cd'.repeat(32), '5000', '0014' + '22'.repeat(20)], [null, null, '']])
})

test('rowFigures: a change with no entry is not known (never SELF); a trade has its leg in and its leg out', () => {
  const send = realTxs.find((t) => t.name === 'an ordinary send'), pol = send.vout[0].asset
  const multi = realTxs.find((t) => t.name === 'a multi-asset send'), other = multi.vout[0].asset
  // Nothing recognised: nothing is said about what it pays.
  assert.deepEqual(rowFigures(send.hex, {}), { readable: true, known: false, fee: { hex: pol, atoms: '788' } })
  // A trade: 0.2 of the fee asset out, 500 of another asset in, the fee paid by this wallet.
  const trade = rowFigures(send.hex, { [pol]: String(-(20000000 + 788)), [other]: '500' })
  assert.deepEqual([trade.self, trade.out, trade.in], [false, [{ hex: pol, atoms: '20000000' }], [{ hex: other, atoms: '500' }]])
  // The other way, the other side paying the fee: the fee asset in as the wallet counts it, no fee.
  const back = rowFigures(send.hex, { [pol]: '30000000', [other]: '-500' })
  assert.deepEqual([back.self, back.out, back.in, back.fee], [false, [{ hex: other, atoms: '500' }], [{ hex: pol, atoms: '30000000' }], null])
  // Nothing out beyond the fee but something in: not SELF.
  const got = rowFigures(send.hex, { [pol]: '-788', [other]: '1000' })
  assert.deepEqual([got.self, got.out, got.in], [false, [], [{ hex: other, atoms: '1000' }]])
  // Several assets out, the fee in the asset sent: each asset once, the fee apart.
  const many = rowFigures(multi.hex, { [other]: '-100', [pol]: String(-(10000000 + 918)) })
  assert.deepEqual([many.self, many.out, many.in, many.fee], [false, [{ hex: other, atoms: '100' }, { hex: pol, atoms: '10000000' }], [], { hex: pol, atoms: '918' }])
})

import { storeChange } from './own-txs.js'
test('storeChange: a change with no entry never replaces one with entries', () => {
  const st = new Map()
  storeChange(st, 'a', { x: '-5' })
  storeChange(st, 'a', {})
  assert.deepEqual(st.get('a'), { x: '-5' })
  storeChange(st, 'a', { x: '-7' })
  assert.deepEqual(st.get('a'), { x: '-7' })
  storeChange(st, 'b', {}); assert.deepEqual(st.get('b'), {})
  storeChange(st, 'b', null); storeChange(st, 'b', undefined); assert.deepEqual(st.get('b'), {})
  storeChange(st, 'b', { y: '3' }); assert.deepEqual(st.get('b'), { y: '3' })
})

test('replayPlan: a send built on two parents that cannot both stand names the parent that is not applied', () => {
  const X = 'f'.repeat(64)
  const A = { id: 'a'.repeat(64), ins: [X + ':0'] }, B = { id: 'b'.repeat(64), ins: [X + ':0'] }
  const C = { id: 'c'.repeat(64), ins: [A.id + ':0', B.id + ':0'] }
  const plan = replayPlan([], [A, B, C])
  assert.deepEqual(plan.map((q) => [q.apply, q.why]), [[false, 'replay'], [true, 'apply'], [false, 'parent']])
  assert.equal(plan[2].by, A.id, 'the parent named is the one left out, not the one applied')
  // The other order: A newer than B.
  const p2 = replayPlan([], [B, A, C])
  assert.equal(p2[2].by, B.id)
})

test('rowFigures: the fee is this wallet\'s only when its entry for the fee asset is at most minus the fee', () => {
  const send = realTxs.find((t) => t.name === 'an ordinary send'), pol = send.vout[0].asset
  const multi = realTxs.find((t) => t.name === 'a multi-asset send'), other = multi.vout[0].asset
  const fee = { hex: pol, atoms: '788' }
  // Paid by this wallet: taken out of the entry and shown.
  assert.deepEqual(rowFigures(send.hex, { [pol]: '-1788' }), { readable: true, known: true, self: false, out: [{ hex: pol, atoms: '1000' }], in: [], fee })
  // Something came in and someone else paid the fee: shown as the wallet counts it, never fee + it.
  assert.deepEqual(rowFigures(send.hex, { [pol]: '5000' }), { readable: true, known: true, self: false, out: [], in: [{ hex: pol, atoms: '5000' }], fee: null })
  // A small payment out, someone else paying the fee: still OUT of what left, never turned into IN.
  assert.deepEqual(rowFigures(send.hex, { [pol]: '-300' }), { readable: true, known: true, self: false, out: [{ hex: pol, atoms: '300' }], in: [], fee: null })
  // The fee asset not in the change at all: not this wallet's fee.
  assert.deepEqual(rowFigures(send.hex, { [other]: '-40' }), { readable: true, known: true, self: false, out: [{ hex: other, atoms: '40' }], in: [], fee: null })
  // Exactly minus the fee: a payment to oneself (it cannot be told from someone else paying exactly that).
  assert.deepEqual(rowFigures(send.hex, { [pol]: '-788' }), { readable: true, known: true, self: true, out: [], in: [], fee })
  // Asset ids in another letter case are the same asset.
  const upper = rowFigures(send.hex, { [pol.toUpperCase()]: '-1788' })
  assert.deepEqual([upper.fee, upper.out, upper.in], [fee, [{ hex: pol.toUpperCase(), atoms: '1000' }], []])
})

test('replayPlan: a send whose parents all stand but which spends a coin one of them spends names that one, never as its parent', () => {
  const X = 'f'.repeat(64)
  const P = { id: 'a'.repeat(64), ins: [X + ':0'] }
  const C = { id: 'c'.repeat(64), ins: [X + ':0', P.id + ':0'] }
  const plan = replayPlan([], [P, C])
  assert.deepEqual([plan[0].apply, plan[1].apply, plan[1].why, plan[1].by], [true, false, 'replay', P.id])
})

test('replayPlan: of two parents, one held and one left out, the one left out is named', () => {
  const X = 'f'.repeat(64), Y = 'e'.repeat(64)
  const H = { id: 'a'.repeat(64), ins: [Y + ':0'] }   // held by the wallet
  const A = { id: 'b'.repeat(64), ins: [X + ':0'] }, B = { id: 'd'.repeat(64), ins: [X + ':0'] }
  const C = { id: 'c'.repeat(64), ins: [H.id + ':0', A.id + ':0', B.id + ':0'] }
  const plan = replayPlan([{ id: H.id, ins: H.ins, height: null }], [H, A, B, C])
  assert.deepEqual(plan.map((q) => q.why), ['held', 'replay', 'apply', 'parent'])
  assert.equal(plan[3].by, A.id, 'not the held parent, not the applied one')
})

test('heldView: a wallet that cannot be read throws rather than reading as empty', () => {
  assert.throws(() => heldView({ transactions () { throw new Error('busy') } }), /busy/)
  assert.throws(() => replayNow({ transactions () { throw new Error('busy') } }, [], () => null), /busy/)
})

test('replayNow: a send exactly an hour old is dropped', () => {
  const now = 10_000_000
  const ring = [{ hex: 'aa', at: now - OWN_TX_MAX_AGE_MS }, { hex: 'bb', at: now - OWN_TX_MAX_AGE_MS + 1 }]
  replayNow({ transactions: () => [] }, ring, () => ({ txid: () => ({ toString: () => 'x' }) }), now)
  assert.deepEqual(ring.map((e) => e.hex), ['bb'])
})

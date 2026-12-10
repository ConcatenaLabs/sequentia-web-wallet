// reapplyUnseen: the page's own broadcasts are put back after a scan only when the scan did
// not return them. The fake wollet keeps unspent outputs the way the kit's applyTransaction
// does: every output of the transaction it is given goes back into the unspent set.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reapplyUnseen, OWN_TX_MAX_AGE_MS } from './own-txs.js'
import * as OWN from './own-txs.js'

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

test('the replay drops a send at once when a scan shows a coin of it spent by another transaction', () => {
  const op = (k) => ({ txid: () => ({ toString: () => k.split(':')[0] }), vout: () => Number(k.split(':')[1]) })
  const wtx = (id, ins) => ({ txid: () => ({ toString: () => id }), inputs: () => ins.map((k) => ({ get: () => ({ outpoint: () => op(k) }) })) })
  const applied = []
  const mk = (held) => ({ transactions: () => held, applyTransaction: (t) => applied.push(t.txid().toString()) })
  const tx = (id) => ({ txid: () => ({ toString: () => id }) })
  assert.deepEqual(OWN.walletInputs(wtx('send', ['c:0', 'c:1'])), ['c:0', 'c:1'])
  // Sent and held: its coins are recorded from the wallet.
  const ring = [{ hex: 'send', at: 10 }, { hex: 'other', at: 10, ins: ['d:0'] }]
  reapplyUnseen(mk([wtx('send', ['c:0'])]), ring, tx, 20)
  assert.deepEqual(ring[0].ins, ['c:0'])
  // A scan that no longer returns it, and shows c:0 spent by another transaction: dropped, not applied.
  reapplyUnseen(mk([wtx('beater', ['c:0'])]), ring, tx, 30)
  assert.deepEqual(ring.map((e) => e.hex), ['other'], 'the beaten send left the replay')
  assert.deepEqual(applied, ['other', 'other'], 'never the beaten send: only the send nothing else spent, applied again by each scan')
  // One whose coins nothing else spends is applied again, as before.
  reapplyUnseen(mk([]), ring, tx, 40)
  assert.deepEqual(applied, ['other', 'other', 'other'])
})

// ---------------------------------------------------------------- the coins a send spends, before it is held

// A wallet as the kit's: wallet transactions with their wallet inputs and a height, and the unspent set.
const op = (k) => ({ txid: () => ({ toString: () => k.split(':')[0] }), vout: () => Number(k.split(':')[1]) })
const wtx = (id, ins, height) => ({ txid: () => ({ toString: () => id }), height: () => height, inputs: () => ins.map((k) => ({ get: () => ({ outpoint: () => op(k) }) })) })
const kitTx = (id) => ({ txid: () => ({ toString: () => id }) })
const wallet = (held, utxos = []) => {
  const applied = []
  return { applied, transactions: () => held, applyTransaction: (t) => applied.push(t.txid().toString()), utxos: () => utxos.map((k) => ({ outpoint: () => op(k) })) }
}
const ins = (m) => (hex) => m[hex] || null

test('the coins a transaction spends are read from its own bytes, an issuance and Sequentia\'s denomination byte included', () => {
  const le = (n) => [0, 1, 2, 3].map((i) => ((n >>> (8 * i)) & 255).toString(16).padStart(2, '0')).join('')
  const h1 = '11'.repeat(31) + '01', h2 = '22'.repeat(32)
  const rev = (h) => h.match(/../g).reverse().join('')
  // version, witness flag, two inputs: the first an issuance (explicit amount, no tokens, a denomination byte).
  const hex = '02000000' + '01' + '02' +
    h1 + le(0x80000003) + '00' + 'fdffffff' + '00'.repeat(32) + 'ab'.repeat(32) + '01' + '0000000000000064' + '00' + '08' +
    h2 + le(7) + '00' + 'ffffffff' + '01' // (outputs follow; they are not read)
  assert.deepEqual(OWN.txInputs(hex), [rev(h1) + ':3', rev(h2) + ':7'])
  assert.equal(OWN.txInputs('zz'), null)
  assert.equal(OWN.txInputs('02000000'), null)
})

test('a send noted before the wallet holds it, beaten before any scan returned it, is never applied over its beater', () => {
  // Noted first, as the Send card and Speed up do: the wallet does not hold it, its coins come from its bytes.
  const ring = [{ hex: 'send', at: 10 }]
  const dropped = []
  const w = wallet([wtx('beater', ['c:0'], 5)]) // the scan shows c:0 spent by another transaction
  const applied = reapplyUnseen(w, ring, kitTx, 20, undefined, { insOf: ins({ send: ['c:0', 'c:1'] }), dropped })
  assert.deepEqual(applied, [])
  assert.deepEqual(w.applied, [], 'not applied')
  assert.deepEqual(ring, [])
  assert.deepEqual(dropped, [{ txid: 'send', why: 'beaten', by: 'beater' }])
})

test('the page\'s own replacement is kept and applied; the send it replaces leaves; once the first is in a block, the replacement is beaten', () => {
  const insOf = ins({ first: ['c:0'], again: ['c:0', 'c:2'] })
  const ring = [{ hex: 'first', at: 10 }, { hex: 'again', at: 11 }]
  let dropped = []
  let w = wallet([wtx('first', ['c:0'], undefined)]) // the scan still shows the first, unconfirmed
  reapplyUnseen(w, ring, kitTx, 20, undefined, { insOf, dropped })
  assert.deepEqual(ring.map((e) => e.hex), ['again'])
  assert.deepEqual(w.applied, ['again'], 'the replacement is applied over the first it replaces')
  assert.deepEqual(dropped, [{ txid: 'first', why: 'replaced', by: 'again' }])
  // The first was mined after all: the replacement can never be.
  dropped = []
  w = wallet([wtx('first', ['c:0'], 7)])
  reapplyUnseen(w, ring, kitTx, 30, undefined, { insOf, dropped })
  assert.deepEqual(ring, [])
  assert.deepEqual(w.applied, [])
})

test('a speed-up child of a beaten send leaves the replay with it, even when its row is never drawn', () => {
  const ring = [{ hex: 'parent', at: 10 }, { hex: 'child', at: 11 }, { hex: 'grandchild', at: 12 }, { hex: 'other', at: 13 }]
  const dropped = []
  const w = wallet([wtx('beater', ['c:0'], undefined)])
  reapplyUnseen(w, ring, kitTx, 20, undefined, { insOf: ins({ parent: ['c:0'], child: ['parent:1'], grandchild: ['child:0'], other: ['d:0'] }), dropped })
  assert.deepEqual(ring.map((e) => e.hex), ['other'])
  assert.deepEqual(dropped.map((d) => d.why), ['beaten', 'parent', 'parent'])
  assert.deepEqual(w.applied, ['other'])
})

test('an empty replay reads nothing of the wallet', () => {
  let read = 0
  const w = { transactions: () => { read++; return [] }, applyTransaction () {} }
  assert.deepEqual(reapplyUnseen(w, [], kitTx, 10), [])
  assert.equal(read, 0)
  // An entry whose coins could not be read is read again at the next replay (never left empty for good).
  const ring = [{ hex: 'late', at: 5, ins: [] }]
  reapplyUnseen(wallet([]), ring, kitTx, 10, undefined, { insOf: ins({ late: ['e:0'] }) })
  assert.deepEqual(ring[0].ins, ['e:0'])
})

test('coins counted unspent that a transaction the wallet holds spends are found (what a scan leaves after a beaten send)', () => {
  const w = wallet([wtx('beater', ['c:0'], 5), wtx('pay', ['d:0'], 6)], ['c:0', 'beater:1', 'pay:0'])
  assert.deepEqual(OWN.doubleCounted(w), ['c:0'])
  assert.deepEqual(OWN.doubleCounted(wallet([wtx('pay', ['d:0'], 6)], ['pay:0'])), [])
})

test('the node\'s answer to a send posted again', () => {
  const k = (s, t) => OWN.repostAnswer(s, t).kind
  assert.equal(k(200, 'a'.repeat(64)), 'live')
  assert.equal(k(400, 'bad-txns-inputs-missingorspent'), 'beaten')
  assert.equal(k(400, 'txn-mempool-conflict'), 'beaten')
  assert.equal(k(400, 'insufficient fee, rejecting replacement 1a2b; new feerate 0.0001 <= old feerate 0.0002'), 'beaten')
  assert.deepEqual(OWN.repostAnswer(400, 'min relay fee not met, 100 < 120'), { kind: 'refused', words: 'min relay fee not met, 100 < 120' })
  assert.deepEqual(OWN.repostAnswer(400, 'sendrawtransaction RPC error: {"code":-26,"message":"mempool min fee not met, 1 < 2"}'), { kind: 'refused', words: 'mempool min fee not met, 1 < 2' })
  assert.equal(k(400, 'sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}'), 'live')
  assert.equal(k(400, 'txn-already-in-mempool'), 'live')
  assert.equal(k(400, 'broadcast accepted but txid unavailable'), 'live')
  for (const [s, t] of [[502, 'bad gateway'], [500, ''], [400, 'Command failed: sequentia-cli (killed)'], [400, 'invalid transaction hex'], [404, 'not found']]) assert.equal(k(s, t), 'none', `${s} ${t}`)
})

test('dropBeaten(wollet, ring, toTx): removes in place what can never be mined, answers [{ txid, by }], never throws', () => {
  const ring = [{ hex: 'send', at: 1, ins: ['c:0'] }, { hex: 'child', at: 2, ins: ['send:1'] }, { hex: 'fine', at: 3, ins: ['d:0'] }, { hex: 'unreadable', at: 4 }]
  const toTx = (h) => { if (h === 'unreadable') throw new Error('hex'); return kitTx(h) }
  const out = OWN.dropBeaten(wallet([wtx('beater', ['c:0'], 9)]), ring, toTx)
  assert.deepEqual(out.map(({ txid, by }) => ({ txid, by })), [{ txid: 'send', by: 'beater' }, { txid: 'child', by: 'send' }])
  assert.deepEqual(ring.map((e) => e.hex), ['fine', 'unreadable'], 'an entry it cannot read is left in place')
  assert.deepEqual(OWN.dropBeaten({ transactions () { throw new Error('busy') } }, ring, toTx), [])
  assert.deepEqual(OWN.dropBeaten(null, ring, null), [])
  assert.equal(ring.length, 2)
})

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

// A stand-in wallet: its coins ({ id, asset, atoms, height }) and its transactions ({ id, ins }:
// each input the wallet's own coin, { parent, height } (height null: its parent is not in a block),
// or someone else's, null).
function wallet (coins, txs = []) {
  return {
    utxos: () => coins.map((c) => ({
      unblinded: () => ({ asset: () => ({ toString: () => c.asset }), value: () => c.atoms }),
      height: () => c.height,
      outpoint: () => ({ id: c.id, atoms: c.atoms, txid: () => ({ toString: () => c.id.split(':')[0] }), vout: () => Number(c.id.split(':')[1]) }),
    })),
    transactions: () => txs.map((t) => ({
      txid: () => ({ toString: () => t.id }),
      inputs: () => t.ins.map((i) => ({ get: () => (i ? { height: () => i.height, outpoint: () => ({ txid: () => ({ toString: () => i.parent }) }) } : undefined) })),
    })),
  }
}
const mine = (parent, height = 4) => ({ parent, height })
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
  const src = availableFor() + fn('sendCoins') + fn('spendableCoins') + fn('ownUnconfirmed') + fn('chainDeposits') + fn('refillDrains') + fn('drainFee') + fn('buildSendPset') + fn('drainedAtoms') + fn('collectRows') +
    '\nthis.avail = availableFor; this.coins = sendCoins; this.build = buildSendPset; this.drained = drainedAtoms; this.rows = collectRows;' +
    ' this.deposits = chainDeposits; this.refill = refillDrains; this.fee = drainFee;'
  const sb = {
    BigInt, Map, Set, Error, String, Number, Object,
    network: { txBuilder: () => k.b }, wollet: w, Address: k.Address, AssetId: k.AssetId,
    POLICY_HEX: T, POLICY: { h: T }, sendPrecision: () => 8, isOampAsset: () => false,
    parseAtoms: (s) => BigInt(Math.round(Number(s) * 1e8)),
    applyFee: (b) => b, applyFeeUnits: (b) => b, $: () => null, REF: 'USD', devMode: () => false,
    fmtInput: (n) => (Number(n) / 1e8).toFixed(8),
    fmtAtoms: (n) => (Number(n) / 1e8).toFixed(8),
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
const TXS = [{ id: 'mysend', ins: [mine('old')] }, { id: 'theirs', ins: [null] }]

test('the row counts the coins in a block and the wallet\'s own change, never a payment from someone else not in a block yet', () => {
  const sb = run(kit(), wallet(COINS, TXS))
  assert.strictEqual(sb.coins(T).map((u) => u.outpoint().id).join(' '), 'mined1:0 mined2:1 mysend:1')
  assert.strictEqual(sb.avail(T), 179_000_000n, 'the row\'s figure is their sum')
  // Right after the wallet's own send, all it holds is that send's change: all of it counts.
  const after = run(kit(), wallet([{ id: 'mysend:1', asset: T, atoms: 149_999_486n, height: undefined }], [{ id: 'mysend', ins: [mine('old')] }]))
  assert.strictEqual(after.avail(T), 149_999_486n)
  // Once someone else's payment is in a block it counts.
  const mined = run(kit(), wallet(COINS.map((c) => (c.id === 'theirs:0' ? { ...c, height: 9 } : c)), TXS))
  assert.strictEqual(mined.avail(T), 209_000_000n)
})

test('the wallet\'s own change is a transaction nobody else can replace: every input the wallet\'s, down to a block', () => {
  const c = (id, atoms) => ({ id, asset: T, atoms, height: undefined })
  const sb = run(kit(), wallet(
    [c('send:1', 10n), c('swap:0', 20n), c('child:0', 30n), c('badchild:0', 40n), c('nested:0', 50n)],
    [
      { id: 'send', ins: [mine('old'), mine('older')] }, // its own send: counted
      { id: 'swap', ins: [mine('old2'), null] }, // a swap: someone else's input, not counted
      { id: 'child', ins: [mine('send', null)] }, // spends its own change, itself its own: counted
      { id: 'badchild', ins: [mine('swap', null)] }, // spends a swap's coin not in a block: not counted
      { id: 'nested', ins: [mine('child', null)] }, // two levels of its own: counted
    ]))
  assert.strictEqual(sb.coins(T).map((u) => u.outpoint().id).join(' '), 'send:1 child:0 nested:0')
  assert.strictEqual(sb.avail(T), 90n)
  // Default mode says the rest is arriving: the swap's coin and what spends it.
  assert.strictEqual(sb.deposits().map((d) => d.leaf_id).join(' '), 'chain:swap:0 chain:badchild:0')
  // A transaction the wallet does not know, or one with no input of its own: not counted.
  assert.strictEqual(run(kit(), wallet([c('lost:0', 5n)], [])).avail(T), 0n)
  assert.strictEqual(run(kit(), wallet([c('gift:0', 5n)], [{ id: 'gift', ins: [null] }])).avail(T), 0n)
  assert.strictEqual(run(kit(), wallet([c('none:0', 5n)], [{ id: 'none', ins: [] }])).avail(T), 0n, 'no input known to be its own')
})

test('at Review a drain is read again: a field that is no longer what it pays takes the new figure, and the review says so', () => {
  const field = { value: '0.99999618' }
  const el = { querySelector: () => field, _drainFor: { addr: CLEAR, amtS: '0.99999618' } }
  let resized = 0
  const sb = run(kit(), wallet([]), { $: () => ({ children: [el] }), sendFeeResize: () => { resized++ } })
  const rows = [{ addr: CLEAR, asset: T, amtS: '0.99999618', drain: true }]
  assert.strictEqual(sb.refill(rows, [{ atoms: 99_999_618n }]), false, 'the same figure: nothing changes')
  assert.strictEqual(resized, 0)
  assert.strictEqual(sb.refill(rows, [{ atoms: 139_999_482n }]), true)
  assert.strictEqual(resized, 1, 'the fee line is sized again for the new payment')
  assert.deepStrictEqual([field.value, el._drainFor.amtS, rows[0].amtS], ['1.39999482', '1.39999482', '1.39999482'], 'the field, the drain mark and the row take what it pays')
  // Not a drain: never touched.
  const plain = [{ addr: CLEAR, asset: T, amtS: '0.5' }]
  assert.strictEqual(sb.refill(plain, [{ atoms: 1n }]), false)
  const review = html.slice(html.indexOf("$('btnReview').onclick"), html.indexOf("$('btnReview').onclick") + 20000)
  assert.match(review, /const maxAgain = refillDrains\(rows, reviewRows\) \? \[\['', MAX_CHANGED\]\] : \[\];/)
  assert.match(review, /extra:\[\.\.\.maxAgain, /)
})

test('the fee line under a Max row is the drain\'s own fee', async () => {
  const { totalFromPerKvb } = await import('./fee-panel.js')
  const sb = run(kit(), wallet([]))
  const feeOut = (n) => ({ outputs: () => [out(CLEAR, T, 1000n), { scriptPubkey: () => ({ toString: () => '' }), asset: () => ({ toString: () => T }), amount: () => n }] })
  assert.strictEqual(sb.fee(feeOut(382n)), 382n)
  // The size given to the panel makes its total exactly that fee, at any rate.
  for (const perKvb of [1000, 2000, 2345.6, 100000]) for (const fee of [1n, 378n, 382n, 518n, 12345n]) {
    const v = (Number(fee) - 0.5) * 1000 / perKvb
    assert.strictEqual(totalFromPerKvb(perKvb, v), Number(fee), `${perKvb} ${fee}`)
  }
  const vs = fn('sendVsize')
  assert.match(vs, /if\(hex===POLICY_HEX && sendFee && sendFee\.perKvb>0 && rows\.some\(r=>r\.drain && r\.asset===POLICY_HEX\)\)\{\n\s*const fee=drainFee\(buildSendPset\(rows, \{ hex, unitsPerVb: sendFee\.unitsPerVb \}\)\);\n\s*if\(fee>0n\) return \(Number\(fee\) - 0\.5\) \* 1000 \/ sendFee\.perKvb;/)
})

test('Max drains exactly the coins the row counts: what it pays is the row\'s figure less the fee', () => {
  for (const [coins, txs] of [[COINS, TXS], [[{ id: 'mysend:1', asset: T, atoms: 149_999_486n, height: undefined }], [{ id: 'mysend', ins: [mine('old')] }]]]) {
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

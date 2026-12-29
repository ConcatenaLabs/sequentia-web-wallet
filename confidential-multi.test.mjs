// Multi-recipient confidential sends wired through index.html's confidentialReview,
// buildConfidentialPset, pickConfidentialFeeAsset, and otherConfidentialCoins (#597).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as cp from './confidential-pay.js'
import { DEFAULT_WORDS } from './default-arca.js'
import { forbiddenIn } from './user-trade.js'

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')

function extractFn (name) {
  const idx = html.indexOf(`function ${name}(`)
  const asyncIdx = html.indexOf(`async function ${name}(`)
  const start = asyncIdx >= 0 && (idx < 0 || asyncIdx < idx) ? asyncIdx : idx
  assert.ok(start >= 0, `missing ${name} in index.html`)
  let pDepth = 0; let i = html.indexOf('(', start)
  for (; i < html.length; i++) {
    if (html[i] === '(') pDepth++
    else if (html[i] === ')') { pDepth--; if (pDepth === 0) break }
  }
  let depth = 0; i = html.indexOf('{', i); let inStr = null; let esc = false
  for (; i < html.length; i++) {
    const ch = html[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === inStr) inStr = null
      continue
    }
    if (ch === '/' && html[i + 1] === '/') { i = html.indexOf('\n', i); if (i < 0) break; continue }
    if (ch === '/' && html[i + 1] === '*') { i = html.indexOf('*/', i + 2) + 1; if (i <= 0) break; continue }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return html.slice(start, i + 1) }
  }
  throw new Error(`unclosed ${name}`)
}

const POLICY_HEX = '11'.repeat(32)
const USDX = 'aa'.repeat(32)
const OILX = 'bb'.repeat(32)
const SILVR = 'cc'.repeat(32)
const UNPRICED = 'dd'.repeat(32)
const U = 100000000n

function makeHarness ({
  coins = [],
  instant = {},
  onItsWay = {},
  rates = { [USDX]: 100000000n, [OILX]: 100000000n, [POLICY_HEX]: 100000000n },
  supervised = new Set(),
  minLeaf = {},
  sendFee = null,
  offboardQuote = async () => ({ fee: { amount: '0' }, change: '0' }),
  ensureOnChainImpl = null,
} = {}) {
  const walletCoins = coins.map((c) => ({ height: 100, ...c }))
  const movesAsked = []
  const reviews = []
  const builtCalls = []
  const metas = {
    [POLICY_HEX]: { ticker: 'tSEQ', precision: 8 },
    [USDX]: { ticker: 'USDX', precision: 8 },
    [OILX]: { ticker: 'OILX', precision: 8 },
    [SILVR]: { ticker: 'SILVR', precision: 8 },
    [UNPRICED]: { ticker: 'UNPR', precision: 8 },
  }

  class MockAddress {
    constructor (s) { this.s = String(s) }
    isMainnet () { return this.s.startsWith('sq1') || this.s.startsWith('sqb1') }
    isBlinded () { return this.s.startsWith('tsqb1') }
    toUnconfidential () { return new MockAddress(this.s.replace(/^tsqb1/, 'tb1')) }
    toString () { return this.s }
  }
  class MockAssetId {
    constructor (hex) { this.hex = hex }
    toString () { return this.hex }
  }

  const wrapCoin = (c) => ({
    height: () => c.height ?? 100,
    outpoint: () => ({ txid: () => ({ toString: () => c.txid }), vout: c.vout ?? 0, id: `${c.txid}:${c.vout ?? 0}` }),
    unblinded: () => ({
      isExplicit: () => !c.confidential,
      asset: () => ({ toString: () => c.asset }),
      value: () => c.value,
    }),
  })

  const network = {
    txBuilder () {
      const rec = { blinded: [], explicit: [], utxos: null, feeHex: null }
      const b = {
        addLbtcRecipient (addr, atoms) { rec.blinded.push({ addr: addr.toString(), atoms, hex: POLICY_HEX, lbtc: true }); return b },
        addRecipient (addr, atoms, assetId) { rec.blinded.push({ addr: addr.toString(), atoms, hex: assetId.toString(), lbtc: false }); return b },
        addExplicitRecipient (addr, atoms, assetId) { rec.explicit.push({ addr: addr.toString(), atoms, hex: assetId.toString() }); return b },
        setWalletUtxos (list) { rec.utxos = list.map((o) => o.id); return b },
        finish () { builtCalls.push(rec); return { _rec: rec } },
      }
      return b
    },
  }

  const sendCoins = (hex) => walletCoins
    .filter((c) => c.asset === hex && (c.height != null || c.ownUnconfirmed))
    .map(wrapCoin)
  const availableFor = (hex) => sendCoins(hex).reduce((n, u) => n + BigInt(u.unblinded().value()), 0n)

  const deps = {
    ...cp,
    confidentialMargin: cp.feeMarginAtoms,
    DEFAULT_WORDS,
    POLICY_HEX,
    POLICY: new MockAssetId(POLICY_HEX),
    Address: MockAddress,
    AssetId: MockAssetId,
    network,
    sendFee,
    $: () => ({ className: '', textContent: '' }),
    devMode: () => false,
    findingStalled: () => false,
    walletOpening: async () => null,
    assetMeta: (h) => metas[h] || { ticker: h.slice(0, 4), precision: 8 },
    sendPrecision: (h) => (metas[h]?.precision ?? 8),
    parseAtoms: (s, prec) => {
      const [i, f = ''] = String(s).split('.')
      return BigInt(i || '0') * 10n ** BigInt(prec) + BigInt(f.padEnd(prec, '0').slice(0, prec))
    },
    fmtAmount: (a, prec) => `${Number(a) / 10 ** prec}`,
    feeRateFor: (h) => {
      if (!(rates[h] > 0n)) throw new Error('no fee rate')
      return rates[h]
    },
    assetSupervised: (h) => supervised.has(h),
    holdsBlinded: (h) => walletCoins.some((c) => c.asset === h && c.confidential),
    spendableCoins: () => walletCoins.map(wrapCoin),
    sendCoins,
    availableFor,
    ownUnconfirmed: () => (txid) => walletCoins.some((c) => c.txid === txid && c.ownUnconfirmed),
    instantAtoms: (h) => instant[h] ?? 0n,
    onItsWay: (h) => onItsWay[h] ?? 0n,
    leavesApi: {
      isOpen: () => true,
      treeRoute: () => false,
      minLeaf: (h) => minLeaf[h] ?? 0n,
      leafAtoms: (h) => (instant[h] ?? 0n) + (onItsWay[h] ?? 0n),
      offboardQuote,
    },
    wollet: {
      address: (i) => {
        const idx = i === undefined ? 0 : i
        return {
          index: () => idx,
          address: () => new MockAddress(`tsqb1ownwallet${String(idx).padStart(4, '0')}`),
        }
      },
    },
    ensureOnChain: async (needs) => {
      movesAsked.push(needs.map((n) => ({ ...n })))
      if (ensureOnChainImpl) return ensureOnChainImpl(needs, walletCoins)
      for (const n of needs) {
        const cur = availableFor(n.hex)
        if (n.atoms > cur) {
          walletCoins.push({ txid: `move_${n.hex.slice(0, 6)}`, vout: 0, asset: n.hex, value: n.atoms - cur, confidential: false, height: 101 })
        }
      }
      return true
    },
    applyFee: (b, feeHex) => { b._feeHex = feeHex; return b },
    reviewBroadcast: async (pset, title, reset, feeAssetHex, review) => {
      reviews.push({ pset, title, feeAssetHex, review })
    },
  }

  const src = [
    extractFn('recipientProblem'),
    extractFn('joinTickers'),
    extractFn('selectCoinsForNeed'),
    extractFn('isCoinBlinded'),
    extractFn('planConfidentialForFee'),
    extractFn('pickConfidentialFeeAsset'),
    extractFn('confidentialReview'),
    extractFn('otherConfidentialCoins'),
    extractFn('confidentialOwnAddresses'),
    extractFn('buildConfidentialPset'),
    'return { recipientProblem, joinTickers, selectCoinsForNeed, isCoinBlinded, planConfidentialForFee, pickConfidentialFeeAsset, confidentialReview, otherConfidentialCoins, confidentialOwnAddresses, buildConfidentialPset }',
  ].join('\n')

  const api = new Function(...Object.keys(deps), src)(...Object.values(deps))
  return { api, builtCalls, reviews, movesAsked, walletCoins }
}

test('new default-mode copy has no forbidden jargon and matches the contract', () => {
  assert.deepEqual(forbiddenIn(DEFAULT_WORDS.confidentialMixedHidden), [])
  assert.deepEqual(forbiddenIn(DEFAULT_WORDS.confidentialMixedAmountHidden('USDX')), [])
  assert.deepEqual(forbiddenIn(DEFAULT_WORDS.confidentialMixedAmountHidden('USDX and OILX')), [])
  assert.deepEqual(forbiddenIn(DEFAULT_WORDS.supervisedConfidential('USDX')), [])
})

test('btnReview routes multi-recipient confidential sends through confidentialReview and keeps all-explicit sends untouched', () => {
  assert.match(html, /if\(!devMode\(\) && !rows\.some\(r=>r\.asset==='BTC'\) && rows\.some\(r=>isConfidentialAddress\(r\.addr\)\)\)\{\s*await confidentialReview\(rows, reset, nameHold, byAddressNote\(false\)\);\s*return;\s*\}/)
  // Mixed BTC + Sequentia is rejected before confidentialReview.
  const btcMix = html.indexOf("Bitcoin and Sequentia assets can't be sent in the same transaction")
  const confRoute = html.indexOf('await confidentialReview(rows, reset, nameHold, byAddressNote(false))')
  assert.ok(btcMix > 0 && confRoute > btcMix)
})

test('multi-recipient same-asset all-confidential: blinds every recipient + own share and hides amounts', async () => {
  const h = makeHarness({
    coins: [{ txid: 'c1', asset: USDX, value: 10n * U, confidential: false }],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tsqb1bob', asset: USDX, amtS: '2' },
    { addr: 'tsqb1carol', asset: USDX, amtS: '1.5' },
  ], () => {}, null)

  assert.equal(h.builtCalls.length, 1)
  const tx = h.builtCalls[0]
  assert.equal(tx.explicit.length, 0)
  // 3 recipients + 1 wallet-owned blinded share
  assert.equal(tx.blinded.length, 4)
  const own = tx.blinded.find((o) => o.addr === 'tsqb1ownwallet0000')
  assert.ok(own && own.hex === USDX && own.atoms > 5n * U)
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('USDX'))
  assert.equal(h.reviews[0].review.plain.amt, '4.5')
})

test('multi-recipient same-asset mixed confidential + explicit: blinds confidential + own share and reports truthful mixed copy', async () => {
  const h = makeHarness({
    coins: [{ txid: 'c1', asset: USDX, value: 10n * U, confidential: false }],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: USDX, amtS: '2' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.equal(tx.explicit.length, 1)
  assert.equal(tx.explicit[0].addr, 'tb1bob')
  assert.equal(tx.explicit[0].atoms, 2n * U)
  // Alice (blinded) + wallet own share (blinded)
  assert.equal(tx.blinded.length, 2)
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1alice' && o.atoms === U))
  const own = tx.blinded.find((o) => o.addr === 'tsqb1ownwallet0000')
  assert.ok(own && own.hex === USDX && own.atoms > 6n * U)
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('multi-recipient mixed confidential + explicit with decoy coin: hides confidential asset and amount, keeps explicit honest', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'c1', asset: USDX, value: 10n * U, confidential: false },
      { txid: 'd1', asset: SILVR, value: 3n * U, confidential: true },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: USDX, amtS: '2' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.equal(tx.explicit.length, 1)
  // Alice + own USDX + decoy SILVR, with distinct wallet confidential addresses!
  assert.equal(tx.blinded.length, 3)
  const ownUsdx = tx.blinded.find((o) => o.hex === USDX && o.addr.startsWith('tsqb1ownwallet'))
  const ownSilvr = tx.blinded.find((o) => o.hex === SILVR && o.atoms === 3n * U)
  assert.ok(ownUsdx && ownSilvr)
  assert.notEqual(ownUsdx.addr, ownSilvr.addr, 'wallet own and decoy outputs must not reuse one address')
  assert.deepEqual(tx.utxos, ['c1:0', 'd1:0'])
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedHidden)
})

test('multi-asset: confidential in asset A + explicit in asset B moves round bucket for A and exact need for B', async () => {
  const h = makeHarness({
    coins: [],
    instant: { [USDX]: 500n * U, [OILX]: 500n * U },
    minLeaf: { [USDX]: 1000000n, [OILX]: 1000000n },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '3' },
  ], () => {}, null)

  assert.equal(h.movesAsked.length, 1)
  const moveUsdx = h.movesAsked[0].find((m) => m.hex === USDX)
  const moveOilx = h.movesAsked[0].find((m) => m.hex === OILX)
  assert.equal(moveUsdx.atoms, 10n * U) // round bucket for confidential USDX
  assert.equal(moveOilx.atoms, 3n * U) // exact need for explicit OILX

  const tx = h.builtCalls[0]
  assert.equal(tx.explicit.length, 1)
  assert.equal(tx.explicit[0].hex, OILX)
  assert.equal(tx.blinded.length, 2) // alice USDX + own USDX (no own OILX!)
  assert.ok(!tx.blinded.some((o) => o.hex === OILX))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
  assert.equal(h.reviews[0].review.plain, null)
})

test('multi-asset: confidential in both A and B creates own blinded outputs for both A and B', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'a1', asset: USDX, value: 10n * U, confidential: false },
      { txid: 'b1', asset: OILX, value: 20n * U, confidential: false },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '2' },
    { addr: 'tsqb1bob', asset: OILX, amtS: '5' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.equal(tx.explicit.length, 0)
  // alice USDX + bob OILX + own USDX + own OILX (distinct wallet addresses!)
  assert.equal(tx.blinded.length, 4)
  const ownUsdx = tx.blinded.find((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === USDX)
  const ownOilx = tx.blinded.find((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === OILX)
  assert.ok(ownUsdx && ownUsdx.atoms > 7n * U)
  assert.equal(ownOilx.atoms, 15n * U) // non-fee confidential asset: full remaining onchain balance
  assert.notEqual(ownUsdx.addr, ownOilx.addr, 'multi-asset own outputs must use distinct confidential addresses')
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('USDX and OILX'))
})

test('multi-asset: if one confidential asset is exact-spend (own === 0), review truthfully warns confidentialSeen', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'a1', asset: USDX, value: 10n * U, confidential: false },
      { txid: 'b1', asset: OILX, value: 5n * U, confidential: false }, // exact spend of OILX
      { txid: 'd1', asset: SILVR, value: 2n * U, confidential: true },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '2' },
    { addr: 'tsqb1bob', asset: OILX, amtS: '5' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  // OILX has no own share -> review MUST say confidentialSeen, and no decoy wasted.
  assert.ok(!tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === OILX))
  assert.ok(!tx.blinded.some((o) => o.hex === SILVR))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialSeen)
})

test('exact-spend same-asset multi-recipient confidential: own === 0 and review truthfully warns confidentialSeen', async () => {
  const margin = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes([
    { asset: USDX, confidential: true },
    { asset: USDX, confidential: true },
  ], { inputs: 1 }) })
  const h = makeHarness({
    coins: [{ txid: 'a1', asset: USDX, value: 3n * U + margin, confidential: false }],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tsqb1bob', asset: USDX, amtS: '2' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.equal(tx.blinded.length, 2) // no own share
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialSeen)
})

test('amount hiding takes priority over optional decoy when decoy margin would zero own share', async () => {
  const baseVb = cp.confidentialVbytes([{ asset: USDX, confidential: true }], { inputs: 1, decoy: false })
  const baseMargin = cp.feeMarginAtoms(100000000n, { vbytes: baseVb })
  // Exactly enough for amount hiding without decoy (U + 2 * baseMargin), not enough with decoy.
  const h = makeHarness({
    coins: [
      { txid: 'a1', asset: USDX, value: U + 2n * baseMargin, confidential: false },
      { txid: 'd1', asset: SILVR, value: 5n * U, confidential: true },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX && o.atoms === baseMargin))
  assert.ok(!tx.blinded.some((o) => o.hex === SILVR), 'decoy omitted rather than breaking amount hiding')
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('USDX'))
})

test('supervised assets are rejected upfront before any offboard in confidential sends and excluded as fee assets', async () => {
  // 1. recipientProblem rejects supervised asset to a confidential address.
  const h1 = makeHarness({ supervised: new Set([USDX]) })
  assert.equal(h1.api.recipientProblem('tsqb1alice', USDX), DEFAULT_WORDS.supervisedConfidential('USDX'))
  assert.equal(h1.api.recipientProblem('tb1alice', USDX), null)

  // 2. Supervised recipient row (even to an explicit address!) alongside a confidential recipient
  //    is rejected before any offboard move occurs.
  const h2 = makeHarness({
    coins: [],
    instant: { [USDX]: 50n * U, [OILX]: 50n * U },
    supervised: new Set([USDX]),
  })
  await assert.rejects(
    () => h2.api.confidentialReview([
      { addr: 'tsqb1alice', asset: OILX, amtS: '1' },
      { addr: 'tb1bob', asset: USDX, amtS: '2' },
    ], () => {}, null),
    (e) => e.message === DEFAULT_WORDS.supervisedConfidential('USDX'),
  )
  assert.equal(h2.movesAsked.length, 0, 'must not offboard before rejecting supervised asset')

  // 3. Supervised fee-only sendFee.hex is excluded even when all inputs are explicit; falls back
  //    to non-supervised POLICY_HEX or refuses cleanly if none is priced.
  const SUP = 'ee'.repeat(32)
  const h3 = makeHarness({
    coins: [
      { txid: 'u1', asset: UNPRICED, value: 10n * U, confidential: false },
      { txid: 's1', asset: SUP, value: 1n * U, confidential: false },
    ],
    rates: { [SUP]: 100000000n },
    supervised: new Set([SUP]),
    sendFee: { hex: SUP },
  })
  await assert.rejects(
    () => h3.api.confidentialReview([{ addr: 'tsqb1alice', asset: UNPRICED, amtS: '2' }], () => {}, null),
    (e) => e.message === DEFAULT_WORDS.addressShort,
  )
  assert.equal(h3.movesAsked.length, 0)
})

test('unpriced confidential asset pays fee in held priced asset and hides confidential output', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: UNPRICED, value: 10n * U, confidential: false },
      { txid: 'f1', asset: POLICY_HEX, value: 1n * U, confidential: false },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: UNPRICED, amtS: '3' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.equal(h.reviews[0].feeAssetHex, POLICY_HEX)
  assert.equal(tx.blinded.length, 2)
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === UNPRICED && o.atoms === 7n * U))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('UNPR'))
})

test('multi-asset liveFromRefusal re-plans only the constrained asset and still hides', async () => {
  const msg = "refused: the wallet's live coins of asset " + OILX + " hold 400000088 and an offboard of 1000000000 and its fee need 1000000088 (refresh 0, offboard 88)"
  const h = makeHarness({
    coins: [{ txid: 'a1', asset: USDX, value: 10n * U, confidential: false }],
    instant: { [OILX]: 20n * U },
    minLeaf: { [OILX]: 1000000n },
    offboardQuote: async ({ asset, amount }) => {
      if (asset === OILX && BigInt(amount) > 4n * U) throw new Error(msg)
      return { fee: { amount: '88' }, change: '0' }
    },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tsqb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.movesAsked.length, 1)
  assert.deepEqual(h.movesAsked[0], [{ hex: OILX, atoms: 400000000n }])
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === OILX && o.atoms === 3n * U))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('USDX and OILX'))
})

test('fee asset selection skips an asset held at exact send amount and picks a funded asset instead', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'o1', asset: OILX, value: 5n * U, confidential: false }, // exact send amount
      { txid: 'u1', asset: USDX, value: 100n * U, confidential: false }, // plenty for payment + fee
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tb1bob', asset: OILX, amtS: '5' },
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.reviews.length, 1)
  assert.equal(h.reviews[0].feeAssetHex, USDX)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === USDX && o.atoms > 98n * U))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('optional decoy is omitted when a separate fee-only asset only covers the baseline fee margin', async () => {
  const baseVb = cp.confidentialVbytes([{ asset: UNPRICED, confidential: true }], { feeAsset: POLICY_HEX, inputs: 2, decoy: false })
  const baseMargin = cp.feeMarginAtoms(100000000n, { vbytes: baseVb })
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: UNPRICED, value: 10n * U, confidential: false },
      { txid: 'f1', asset: POLICY_HEX, value: baseMargin, confidential: false }, // exact baseline fee reserve
      { txid: 'd1', asset: SILVR, value: 5n * U, confidential: true },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: UNPRICED, amtS: '3' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.ok(!tx.blinded.some((o) => o.hex === SILVR), 'decoy omitted so fee reserve is not exceeded')
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === UNPRICED && o.atoms === 7n * U))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('UNPR'))
})

test('offboarding from instant holdings accounts for the added UTXO input so own share stays hidden', async () => {
  const m2 = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes([{ asset: USDX, confidential: true }], { feeAsset: USDX, inputs: 2 }) })
  const m3 = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes([{ asset: USDX, confidential: true }], { feeAsset: USDX, inputs: 3 }) })
  // Wallet holds 2 existing UTXOs totaling U + m2, plus enough instant to reach U + 2*m3.
  const instNeed = 2n * m3 - m2
  const h = makeHarness({
    coins: [
      { txid: 'c1', asset: USDX, value: U / 2n, confidential: false },
      { txid: 'c2', asset: USDX, value: U / 2n + m2, confidential: false },
    ],
    instant: { [USDX]: instNeed },
    minLeaf: { [USDX]: 1000n },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.movesAsked.length, 1)
  assert.equal(h.movesAsked[0][0].atoms, U + 2n * m3)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === USDX && o.atoms === m3))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('USDX'))
})

test('fee selection prefers a funded candidate that preserves hiding over one that would expose the confidential asset', async () => {
  const m = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(
    [{ asset: USDX, confidential: true }, { asset: OILX, confidential: false }],
    { feeAsset: USDX, inputs: 2 },
  ) })
  // Confidential USDX has m + 2000 surplus (enough for hideMargin if OILX pays fee, NOT enough for 2*m if USDX pays fee).
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + m + 2000n, confidential: false },
      { txid: 'o1', asset: OILX, value: U + 100000n, confidential: false },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.reviews[0].feeAssetHex, OILX)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === USDX && o.atoms === m + 2000n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('input-count replanning iterates to fixed point when a second offboard is triggered', async () => {
  const recips = [{ asset: USDX, confidential: true }, { asset: OILX, confidential: false }]
  const m2 = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(recips, { feeAsset: USDX, inputs: 2 }) })
  const m3 = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(recips, { feeAsset: USDX, inputs: 3 }) })
  const m4 = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(recips, { feeAsset: USDX, inputs: 4 }) })
  // Surplus between 2*m2 and 2*m3; instant brings it between 2*m3 and 2*m4 -> at 4 inputs USDX
  // still cannot hide, so USDX must NOT be pointlessly offboarded.
  const surplus = 2n * m2 + 200n
  const inst = 2n * m3 - surplus + 200n
  assert.ok(surplus + inst < 2n * m4)
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + surplus, confidential: false },
      { txid: 'o1', asset: OILX, value: U / 2n, confidential: false },
    ],
    instant: { [USDX]: inst, [OILX]: 10n * U },
    minLeaf: { [USDX]: 100n, [OILX]: 100n },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.movesAsked.length, 1)
  assert.deepEqual(h.movesAsked[0].map((m) => m.hex), [OILX])
})

test('multi-pass offboardQuote probe catches newly introduced fee-asset move and falls back to on-chain POLICY_HEX', async () => {
  const zeroFor = (hex) => "refused: the wallet's live coins of asset " + hex + " hold 0 and an offboard of 1000000000 and its fee need 1000000088 (refresh 0, offboard 88)"
  const probedAssets = []
  const m = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(
    [{ asset: USDX, confidential: true }, { asset: OILX, confidential: false }],
    { feeAsset: USDX, inputs: 2 },
  ) })
  // Pass 1 picks USDX (needs offboard to hide), probe returns 0 live -> replans to OILX (needs
  // offboard for fee), Pass 2 probes OILX -> 0 live -> replans to on-chain POLICY_HEX (no move)!
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + m + 5000n, confidential: false },
      { txid: 'o1', asset: OILX, value: U, confidential: false },
      { txid: 'p1', asset: POLICY_HEX, value: 1n * U, confidential: false },
    ],
    instant: { [USDX]: 10n * U, [OILX]: 10n * U },
    offboardQuote: async ({ asset }) => {
      probedAssets.push(asset)
      if (asset === USDX) throw new Error(zeroFor(USDX))
      if (asset === OILX) throw new Error(zeroFor(OILX))
      return { fee: { amount: '88' }, change: '0' }
    },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.deepEqual(probedAssets, [USDX, OILX])
  assert.equal(h.movesAsked.length, 0)
  assert.equal(h.reviews[0].feeAssetHex, POLICY_HEX)
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('fee selection respects minLeaf: unmovable instant balance below minLeaf does not block single- or multi-recipient sends', async () => {
  const m1 = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes([{ asset: USDX, confidential: true }], { feeAsset: USDX, inputs: 1 }) })
  // Single-recipient regression: USDX has U + m1 on-chain; tSEQ has 500,000 instant < minLeaf 1,000,000.
  const h1 = makeHarness({
    coins: [{ txid: 'u1', asset: USDX, value: U + m1, confidential: false }],
    instant: { [POLICY_HEX]: 500000n },
    minLeaf: { [POLICY_HEX]: 1000000n },
  })
  await h1.api.confidentialReview([{ addr: 'tsqb1alice', asset: USDX, amtS: '1' }], () => {}, null)
  assert.equal(h1.reviews.length, 1)
  assert.equal(h1.reviews[0].feeAssetHex, USDX)
  assert.equal(h1.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialSeen)

  // Multi-recipient: explicit OILX (first row) has exact on-chain + instant < minLeaf; USDX has ample on-chain.
  const h2 = makeHarness({
    coins: [
      { txid: 'o1', asset: OILX, value: 5n * U, confidential: false },
      { txid: 'u1', asset: USDX, value: 10n * U, confidential: false },
    ],
    instant: { [OILX]: 60000n },
    minLeaf: { [OILX]: 100000n },
  })
  await h2.api.confidentialReview([
    { addr: 'tb1bob', asset: OILX, amtS: '5' },
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
  ], () => {}, null)
  assert.equal(h2.reviews.length, 1)
  assert.equal(h2.reviews[0].feeAssetHex, USDX)
  assert.equal(h2.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('unused UTXOs of an explicit-only asset do not inflate fee margin or reject an affordable send', async () => {
  const m = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(
    [{ asset: USDX, confidential: true }, { asset: UNPRICED, confidential: false }],
    { feeAsset: USDX, inputs: 2 },
  ) })
  const dustCoins = Array.from({ length: 100 }, (_, i) => ({ txid: `d${i}`, asset: UNPRICED, value: 1000n, confidential: false }))
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + 2n * m + 1000n, confidential: false },
      { txid: 'big', asset: UNPRICED, value: 10n * U, confidential: false },
      ...dustCoins,
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: UNPRICED, amtS: '5' },
  ], () => {}, null)

  assert.equal(h.reviews.length, 1)
  assert.equal(h.reviews[0].feeAssetHex, USDX)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === USDX && o.atoms >= m))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('explicit fee candidate with exact on-chain margin and small unused instant balance still preserves confidential hiding', async () => {
  const m = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(
    [{ asset: USDX, confidential: true }, { asset: OILX, confidential: false }],
    { feeAsset: OILX, inputs: 2 },
  ) })
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + m + 2000n, confidential: false },
      { txid: 'o1', asset: OILX, value: U + m, confidential: false },
    ],
    instant: { [OILX]: 100n },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.reviews[0].feeAssetHex, OILX)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === USDX && o.atoms === m + 2000n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('fee selection re-evaluates after liveFromRefusal and switches to an asset that still preserves hiding', async () => {
  const zeroLive = "refused: the wallet's live coins of asset " + USDX + " hold 0 and an offboard of 1000000000 and its fee need 1000000088 (refresh 0, offboard 88)"
  const m = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(
    [{ asset: USDX, confidential: true }, { asset: OILX, confidential: false }],
    { feeAsset: USDX, inputs: 2 },
  ) })
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + m + 2000n, confidential: false },
      { txid: 'o1', asset: OILX, value: U + 100000n, confidential: false },
    ],
    instant: { [USDX]: 10n * U },
    offboardQuote: async ({ asset }) => {
      if (asset === USDX) throw new Error(zeroLive)
      return { fee: { amount: '88' }, change: '0' }
    },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.movesAsked.length, 0)
  assert.equal(h.reviews[0].feeAssetHex, OILX)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr.startsWith('tsqb1ownwallet') && o.hex === USDX && o.atoms === m + 2000n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('input-count convergence handles >2 small coins in the fee asset without stopping early', async () => {
  const m2 = cp.feeMarginAtoms(100000000n, { vbytes: cp.confidentialVbytes(
    [{ asset: USDX, confidential: true }, { asset: OILX, confidential: false }],
    { feeAsset: OILX, inputs: 2 },
  ) })
  const smalls = Array.from({ length: 6 }, (_, i) => ({ txid: `s${i}`, asset: OILX, value: 400n, confidential: false }))
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: 10n * U, confidential: false },
      { txid: 'o0', asset: OILX, value: U + m2 - 400n, confidential: false },
      ...smalls,
      { txid: 'oExtra', asset: OILX, value: 100000n, confidential: false },
    ],
    sendFee: { hex: OILX },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)
  assert.equal(h.reviews.length, 1)
  assert.equal(h.reviews[0].feeAssetHex, OILX)
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

// ---------- real lwk_wasm verification (runs when ./pkg or LWK_PKG is available) ----------
const LWK_DIR = process.env.LWK_PKG || join(fileURLToPath(new URL('.', import.meta.url)), 'pkg')
const HAVE_LWK = existsSync(join(LWK_DIR, 'lwk_wasm.js')) && existsSync(join(LWK_DIR, 'lwk_wasm_bg.wasm'))

test('real lwk_wasm: confidentialVbytes + buildConfidentialPset succeed with distinct own addresses and sufficient fee margin across all shapes', { skip: !HAVE_LWK && 'needs pkg/ or LWK_PKG (lwk_wasm build)' }, async () => {
  const lwk = await import(pathToFileURL(join(LWK_DIR, 'lwk_wasm.js')).href)
  await lwk.default({ module_or_path: readFileSync(join(LWK_DIR, 'lwk_wasm_bg.wasm')) })
  const net = lwk.Network.sequentiaTestnet()
  const policyHex = net.policyAsset().toString()
  const assetB = 'bb'.repeat(32)
  const assetC = 'cc'.repeat(32)

  const writeVarInt = (n) => {
    if (n < 0xfd) return Buffer.from([n])
    const b = Buffer.alloc(3); b[0] = 0xfd; b.writeUInt16LE(n, 1); return b
  }
  const u64be = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(v)); return b }
  const revHex = (h) => Buffer.from(h, 'hex').reverse()
  const explicitOut = (assetHex, value, spkHex) => {
    const spk = Buffer.from(spkHex, 'hex')
    return Buffer.concat([Buffer.from([0x01]), revHex(assetHex), Buffer.from([0x01]), u64be(value), Buffer.from([0x00]), writeVarInt(spk.length), spk])
  }
  const makeFundingTx = (outs, tag = 0x42) => new lwk.Transaction(Buffer.concat([
    Buffer.from([0x02, 0x00, 0x00, 0x00]), Buffer.from([0x00]), Buffer.from([0x01]),
    Buffer.alloc(32, tag), Buffer.from([0x00, 0x00, 0x00, 0x00]), Buffer.from([0x00]), Buffer.from([0xff, 0xff, 0xff, 0xff]),
    writeVarInt(outs.length), ...outs, Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]).toString('hex'))

  const makeFundedWollet = async (outsSpec) => {
    const mn = new lwk.Mnemonic('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')
    const signer = new lwk.Signer(mn, net)
    const wollet = new lwk.Wollet(net, signer.wpkhSlip77Descriptor())
    const addr0 = wollet.address(0).address().toUnconfidential().toString()
    const spk0 = wollet.address(0).address().scriptPubkey().toString()
    const ftx = makeFundingTx(outsSpec.map(([h, v]) => explicitOut(h, v, spk0)))
    const ftxid = ftx.txid().toString()
    const ftxBuf = Buffer.from(ftx.toString(), 'hex')
    const fakeHeader = Buffer.alloc(170, 0)
    fakeHeader.writeUInt32LE(0x20000000, 0)
    const srv = http.createServer((req, res) => {
      if (req.url === '/blocks/tip/hash' || req.url.startsWith('/block-height/')) { res.end('00'.repeat(32)); return }
      if (req.url === '/blocks/tip/height') { res.end('0'); return }
      if (req.url.startsWith('/block/') && req.url.endsWith('/header')) { res.end(fakeHeader.toString('hex')); return }
      if (req.url === `/address/${addr0}/txs`) {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify([{ txid: ftxid, status: { confirmed: false } }]))
        return
      }
      if (req.url.startsWith('/address/') && req.url.endsWith('/txs')) { res.setHeader('content-type', 'application/json'); res.end('[]'); return }
      if (req.url === `/tx/${ftxid}/raw`) { res.end(ftxBuf); return }
      res.statusCode = 404; res.end('not found')
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    try {
      const client = new lwk.EsploraClient(net, `http://127.0.0.1:${srv.address().port}`, false, 1, false)
      const upd = await client.fullScan(wollet)
      if (upd) wollet.applyUpdate(upd)
    } finally { srv.close() }
    return { wollet, signer }
  }

  const buildFromIndex = (wollet) => {
    const sendCoins = (hex) => wollet.spendableUtxos().filter((u) => u.unblinded().asset().toString() === hex)
    const deps = {
      network: net,
      wollet,
      Address: lwk.Address,
      AssetId: lwk.AssetId,
      POLICY_HEX: policyHex,
      POLICY: net.policyAsset(),
      spendableCoins: () => wollet.spendableUtxos(),
      sendCoins,
      applyFee: (b, feeHex) => feeHex === policyHex ? b.feeRate(2000) : b.feeRate(2000).feeAsset(new lwk.AssetId(feeHex), 100000000n),
    }
    const src = [
      extractFn('selectCoinsForNeed'),
      extractFn('confidentialOwnAddresses'),
      extractFn('buildConfidentialPset'),
      'return { buildConfidentialPset }',
    ].join('\n')
    return new Function(...Object.keys(deps), src)(...Object.values(deps)).buildConfidentialPset
  }

  const psetFee = (pset) => {
    for (const o of pset.outputs()) {
      if (o.scriptPubkey().toString() === '' && o.asset() && o.amount() != null) return BigInt(o.amount())
    }
    return 0n
  }

  const recSigner = new lwk.Signer(new lwk.Mnemonic('zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong'), net)
  const recWollet = new lwk.Wollet(net, recSigner.wpkhSlip77Descriptor())
  const confAddr = (i) => recWollet.address(i).address().toString()
  const expAddr = (i) => recWollet.address(i).address().toUnconfidential().toString()

  const explicitCases = [
    { name: '1 conf + 1 own', fund: [[policyHex, 10n * U]], recips: [{ addr: confAddr(0), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: true }], feeAsset: policyHex },
    { name: '2 conf + 1 own', fund: [[policyHex, 10n * U]], recips: [{ addr: confAddr(0), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: true }, { addr: confAddr(1), hex: policyHex, asset: policyHex, atoms: 2n * U, amount: 2n * U, confidential: true }], feeAsset: policyHex },
    { name: '3 conf + 1 own', fund: [[policyHex, 10n * U]], recips: [{ addr: confAddr(0), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: true }, { addr: confAddr(1), hex: policyHex, asset: policyHex, atoms: 2n * U, amount: 2n * U, confidential: true }, { addr: confAddr(2), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: true }], feeAsset: policyHex },
    { name: '2 conf across 2 assets + 2 own', fund: [[policyHex, 10n * U], [assetB, 10n * U]], recips: [{ addr: confAddr(0), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: true }, { addr: confAddr(1), hex: assetB, asset: assetB, atoms: 2n * U, amount: 2n * U, confidential: true }], feeAsset: policyHex },
    { name: 'mixed conf A + exp B', fund: [[policyHex, 10n * U], [assetB, 10n * U]], recips: [{ addr: confAddr(0), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: true }, { addr: expAddr(1), hex: assetB, asset: assetB, atoms: 2n * U, amount: 2n * U, confidential: false }], feeAsset: policyHex },
    { name: 'mixed exp A + conf B', fund: [[policyHex, 10n * U], [assetB, 10n * U]], recips: [{ addr: expAddr(0), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: false }, { addr: confAddr(1), hex: assetB, asset: assetB, atoms: 2n * U, amount: 2n * U, confidential: true }], feeAsset: policyHex },
  ]

  for (const c of explicitCases) {
    const { wollet, signer } = await makeFundedWollet(c.fund)
    const bal = wollet.balance().toJSON()
    const vb = cp.confidentialVbytes(c.recips, { feeAsset: c.feeAsset, inputs: c.fund.length, decoy: false, blindedInputs: false })
    const margin = cp.feeMarginAtoms(100000000n, { vbytes: vb })
    const assets = {}
    for (const [h] of c.fund) assets[h] = { onchain: BigInt(bal[h]), margin }
    const shares = cp.confidentialOwnShares({ recipients: c.recips, feeAsset: c.feeAsset, assets })
    const pset = buildFromIndex(wollet)(c.recips, { feeHex: c.feeAsset, ownByAsset: shares.ownByAsset, others: [], feeMargin: margin })
    const fee = psetFee(pset)
    assert.ok(fee > 0n && margin >= fee, `${c.name}: margin ${margin} must cover actual fee ${fee}`)
    // Every blinded output must have a distinct scriptPubKey (no own-address reuse!).
    const blindedSpks = pset.outputs().filter((o) => o.blinderIndex() != null).map((o) => o.scriptPubkey().toString())
    assert.equal(new Set(blindedSpks).size, blindedSpks.length, `${c.name}: blinded outputs must not reuse scriptPubKeys`)
    // Signing and finalizing must succeed.
    const fin = wollet.finalize(signer.sign(pset))
    assert.ok(fin.extractTx().vsize() > 0)
  }

  // Now verify confidential input + decoy coin (causing SWK to blind change outputs as well!).
  {
    const { wollet, signer } = await makeFundedWollet([[policyHex, 10n * U], [assetB, 10n * U], [assetC, 5n * U]])
    const prep = net.txBuilder()
      .addRecipient(wollet.address(1).address(), 5n * U, new lwk.AssetId(assetC))
      .addLbtcRecipient(wollet.address(2).address(), 4n * U)
      .feeRate(2000)
      .finish(wollet)
    wollet.applyTransaction(wollet.finalize(signer.sign(prep)).extractTx())

    const coins = wollet.spendableUtxos()
    const decoyCoin = coins.find((u) => u.unblinded().asset().toString() === assetC && !u.unblinded().isExplicit())
    assert.ok(decoyCoin, 'created real blinded decoy coin')
    const recips = [
      { addr: confAddr(0), hex: policyHex, asset: policyHex, atoms: U, amount: U, confidential: true },
      { addr: expAddr(1), hex: assetB, asset: assetB, atoms: 2n * U, amount: 2n * U, confidential: false },
    ]
    const polCoins = coins.filter((u) => u.unblinded().asset().toString() === policyHex)
    const vb = cp.confidentialVbytes(recips, { feeAsset: policyHex, inputs: polCoins.length + 1, decoy: true, blindedInputs: true })
    const margin = cp.feeMarginAtoms(100000000n, { vbytes: vb })
    const bal = wollet.balance().toJSON()
    const shares = cp.confidentialOwnShares({
      recipients: recips,
      feeAsset: policyHex,
      assets: { [policyHex]: { onchain: BigInt(bal[policyHex]), margin }, [assetB]: { onchain: BigInt(bal[assetB]), margin } },
    })
    const others = [{ outpoint: decoyCoin.outpoint(), hex: assetC, atoms: BigInt(decoyCoin.unblinded().value()) }]
    const pset = buildFromIndex(wollet)(recips, { feeHex: policyHex, ownByAsset: shares.ownByAsset, others, feeMargin: margin })
    const fee = psetFee(pset)
    assert.ok(fee > 0n && margin >= fee, `decoy + blindedInputs: margin ${margin} must cover actual fee ${fee}`)
    const blindedSpks = pset.outputs().filter((o) => o.blinderIndex() != null).map((o) => o.scriptPubkey().toString())
    assert.equal(new Set(blindedSpks).size, blindedSpks.length, 'decoy + own + blinded change must all have distinct scriptPubKeys')
    const fin = wollet.finalize(signer.sign(pset))
    assert.ok(fin.extractTx().vsize() > 0)
  }
})

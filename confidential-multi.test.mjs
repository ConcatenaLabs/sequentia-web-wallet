// Multi-recipient confidential sends wired through index.html's confidentialReview,
// buildConfidentialPset, pickConfidentialFeeAsset, and otherConfidentialCoins (#597).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
      minLeaf: (h) => minLeaf[h] ?? 0n,
      leafAtoms: (h) => (instant[h] ?? 0n) + (onItsWay[h] ?? 0n),
      offboardQuote,
    },
    wollet: {
      address: () => ({ address: () => new MockAddress('tsqb1ownwallet0000') }),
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
    extractFn('joinTickers'),
    extractFn('selectCoinsForNeed'),
    extractFn('planConfidentialForFee'),
    extractFn('pickConfidentialFeeAsset'),
    extractFn('confidentialReview'),
    extractFn('otherConfidentialCoins'),
    extractFn('buildConfidentialPset'),
    'return { joinTickers, selectCoinsForNeed, planConfidentialForFee, pickConfidentialFeeAsset, confidentialReview, otherConfidentialCoins, buildConfidentialPset }',
  ].join('\n')

  const api = new Function(...Object.keys(deps), src)(...Object.values(deps))
  return { api, builtCalls, reviews, movesAsked, walletCoins }
}

test('new default-mode copy has no forbidden jargon and matches the contract', () => {
  assert.deepEqual(forbiddenIn(DEFAULT_WORDS.confidentialMixedHidden), [])
  assert.deepEqual(forbiddenIn(DEFAULT_WORDS.confidentialMixedAmountHidden('USDX')), [])
  assert.deepEqual(forbiddenIn(DEFAULT_WORDS.confidentialMixedAmountHidden('USDX and OILX')), [])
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
  // Alice + own USDX + decoy SILVR
  assert.equal(tx.blinded.length, 3)
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === SILVR && o.atoms === 3n * U))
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
  // alice USDX + bob OILX + own USDX + own OILX
  assert.equal(tx.blinded.length, 4)
  const ownUsdx = tx.blinded.find((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX)
  const ownOilx = tx.blinded.find((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === OILX)
  assert.ok(ownUsdx && ownUsdx.atoms > 7n * U)
  assert.equal(ownOilx.atoms, 15n * U) // non-fee confidential asset: full remaining onchain balance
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

test('supervised fee asset does not attach blinded decoy inputs', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'a1', asset: USDX, value: 10n * U, confidential: false },
      { txid: 'd1', asset: SILVR, value: 5n * U, confidential: true },
    ],
    supervised: new Set([USDX]),
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tsqb1bob', asset: USDX, amtS: '2' },
  ], () => {}, null)

  const tx = h.builtCalls[0]
  assert.ok(!tx.blinded.some((o) => o.hex === SILVR))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('USDX'))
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
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === OILX && o.atoms === 3n * U))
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
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX && o.atoms > 98n * U))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('supervised fee asset is not chosen when ANY sent asset holds a blinded coin; falls back to non-supervised fee asset', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: 10n * U, confidential: true }, // blinded input!
      { txid: 'o1', asset: OILX, value: 10n * U, confidential: false }, // supervised, no blinded coin of its own
      { txid: 'p1', asset: POLICY_HEX, value: 1n * U, confidential: false }, // non-supervised
    ],
    supervised: new Set([USDX, OILX]),
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '2' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.reviews.length, 1)
  assert.equal(h.reviews[0].feeAssetHex, POLICY_HEX)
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
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === UNPRICED && o.atoms === 7n * U))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('UNPR'))
})

test('offboarding from instant holdings accounts for the added UTXO input so own share stays hidden', async () => {
  // Wallet holds 2 existing UTXOs of USDX totaling 1 U + 4000n, plus 4800n instant (enough for
  // 3-input margin 4400n * 2 = 8800n). Planning must account for the 3rd input before moving!
  const h = makeHarness({
    coins: [
      { txid: 'c1', asset: USDX, value: U / 2n, confidential: false },
      { txid: 'c2', asset: USDX, value: U / 2n + 4000n, confidential: false },
    ],
    instant: { [USDX]: 4800n },
    minLeaf: { [USDX]: 1000n },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.movesAsked.length, 1)
  assert.equal(h.movesAsked[0][0].atoms, U + 8800n) // moved all 4800n to cover 3-input hidden threshold
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX && o.atoms === 4400n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialAmountHidden('USDX'))
})

test('fee selection prefers a funded candidate that preserves hiding over one that would expose the confidential asset', async () => {
  // Confidential USDX has 6000 surplus before fees (enough for hideMargin 4800 if not paying fees,
  // but NOT enough for 2 * 4800 = 9600 if paying fees). Explicit OILX has 100,000 surplus.
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + 6000n, confidential: false },
      { txid: 'o1', asset: OILX, value: U + 100000n, confidential: false },
    ],
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.reviews[0].feeAssetHex, OILX)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX && o.atoms === 6000n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('input-count replanning iterates to fixed point when a second offboard is triggered', async () => {
  // 1 conf USDX (surplus 10,000 + 800 instant) + 1 exp OILX (needs offboard).
  // 2-input margin = 4800 (only OILX moves -> 3 inputs).
  // 3-input margin = 5200 (USDX hidden = 10,400 -> USDX also moves -> 4 inputs).
  // 4-input margin = 5600 (USDX hidden = 11,200 > 10,800 -> USDX stays on-chain, no wasted USDX move!).
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + 10000n, confidential: false },
      { txid: 'o1', asset: OILX, value: U / 2n, confidential: false },
    ],
    instant: { [USDX]: 800n, [OILX]: 10n * U },
    minLeaf: { [USDX]: 100n, [OILX]: 100n },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  // Only OILX is moved; USDX is not pointlessly offboarded for a margin it still cannot hide at 4 inputs.
  assert.equal(h.movesAsked.length, 1)
  assert.deepEqual(h.movesAsked[0].map((m) => m.hex), [OILX])
})

test('eligible funded supervised fee-only asset (sendFee.hex) is used when all inputs are explicit', async () => {
  const SUP = 'ee'.repeat(32)
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: UNPRICED, value: 10n * U, confidential: false },
      { txid: 'o1', asset: OILX, value: 5n * U, confidential: false }, // exact explicit send
      { txid: 's1', asset: SUP, value: 1n * U, confidential: false }, // supervised, explicit-only
    ],
    rates: { [OILX]: 100000000n, [SUP]: 100000000n },
    supervised: new Set([SUP]),
    sendFee: { hex: SUP },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: UNPRICED, amtS: '2' },
    { addr: 'tb1bob', asset: OILX, amtS: '5' },
  ], () => {}, null)

  assert.equal(h.reviews.length, 1)
  assert.equal(h.reviews[0].feeAssetHex, SUP)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === UNPRICED && o.atoms === 8n * U))
})

test('fee selection respects minLeaf: unmovable instant balance below minLeaf does not block single- or multi-recipient sends', async () => {
  // Single-recipient regression: USDX has U + 4000 on-chain; tSEQ has 500,000 instant < minLeaf 1,000,000.
  const h1 = makeHarness({
    coins: [{ txid: 'u1', asset: USDX, value: U + 4000n, confidential: false }],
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
    instant: { [OILX]: 6000n },
    minLeaf: { [OILX]: 10000n },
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
  const dustCoins = Array.from({ length: 100 }, (_, i) => ({ txid: `d${i}`, asset: UNPRICED, value: 1000n, confidential: false }))
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + 10000n, confidential: false },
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
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX && o.atoms >= 4800n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('explicit fee candidate with exact on-chain margin and small unused instant balance still preserves confidential hiding', async () => {
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + 6000n, confidential: false },
      { txid: 'o1', asset: OILX, value: U + 4800n, confidential: false },
    ],
    instant: { [OILX]: 100n },
  })
  await h.api.confidentialReview([
    { addr: 'tsqb1alice', asset: USDX, amtS: '1' },
    { addr: 'tb1bob', asset: OILX, amtS: '1' },
  ], () => {}, null)

  assert.equal(h.reviews[0].feeAssetHex, OILX)
  const tx = h.builtCalls[0]
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX && o.atoms === 6000n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('fee selection re-evaluates after liveFromRefusal and switches to an asset that still preserves hiding', async () => {
  const zeroLive = "refused: the wallet's live coins of asset " + USDX + " hold 0 and an offboard of 1000000000 and its fee need 1000000088 (refresh 0, offboard 88)"
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: U + 6000n, confidential: false },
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
  assert.ok(tx.blinded.some((o) => o.addr === 'tsqb1ownwallet0000' && o.hex === USDX && o.atoms === 6000n))
  assert.equal(h.reviews[0].review.extra[0][1], DEFAULT_WORDS.confidentialMixedAmountHidden('USDX'))
})

test('input-count convergence handles >2 small coins in the fee asset without stopping early', async () => {
  const smalls = Array.from({ length: 6 }, (_, i) => ({ txid: `s${i}`, asset: OILX, value: 400n, confidential: false }))
  const h = makeHarness({
    coins: [
      { txid: 'u1', asset: USDX, value: 10n * U, confidential: false },
      { txid: 'o0', asset: OILX, value: U + 4400n, confidential: false },
      ...smalls,
      { txid: 'oExtra', asset: OILX, value: 10000n, confidential: false },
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

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  feeMarginAtoms,
  bucketAtoms,
  confidentialPlan,
  ownShare,
  liveFromRefusal,
  confidentialVbytes,
  confidentialMultiPlan,
  confidentialOwnShares,
  confidentialVisibility,
} from './confidential-pay.js'

const U = 100000000n // one unit of an asset of 8 decimals
const M = 4000n // the fee margin at a rate of 1e8
const A = 'aa'.repeat(32)
const B = 'bb'.repeat(32)
const C = 'cc'.repeat(32)
const F = 'ff'.repeat(32)

test('the fee margin: twice 1,000 vB at 2 per vB, in the asset\'s own atoms', () => {
  assert.equal(feeMarginAtoms(100000000n), 4000n)
  assert.equal(feeMarginAtoms(10000000000n), 40n)
  assert.equal(feeMarginAtoms(300000000n), 1334n)
  assert.throws(() => feeMarginAtoms(0n))
})

test('the round amount: the smallest power of ten above the need, at least one unit', () => {
  assert.equal(bucketAtoms(1n, 8), U)
  assert.equal(bucketAtoms(U + 8000n, 8), 10n * U)
  assert.equal(bucketAtoms(10n * U, 8), 10n * U)
  assert.equal(bucketAtoms(37n * U, 8), 100n * U)
  assert.equal(bucketAtoms(3n, 0), 10n)
})

test('instant holdings: a round amount moves out, never the payment\'s own', () => {
  // 1 USDX from 500,000 held for instant payments: 10 USDX move, not 1.00004.
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: 0n, instant: 500000n * U, minLeaf: 1000000n }), { move: 10n * U, hides: true })
  // Holding less than the round amount: all of it.
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: 0n, instant: 3n * U, minLeaf: 1000000n }), { move: 3n * U, hides: true })
  // What the chain holds counts toward the round amount.
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: 4n * U, instant: 100n * U }), { move: 0n, hides: true })
  assert.deepEqual(confidentialPlan({ amount: 5n * U, margin: M, onchain: 4n * U, instant: 100n * U }), { move: 6n * U, hides: true })
})

test('too little beside the payment: paid, and said that the amount shows; too little in all: refused', () => {
  // Exactly the payment and its fee, nothing more anywhere.
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: U + M, instant: 0n }), { move: 0n, hides: false })
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: 0n, instant: U + M }), { move: U + M, hides: false })
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: 0n, instant: U }), { short: M })
  // Less than the operator's least coin cannot be moved.
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: U, instant: 10n * U, minLeaf: 1000000n }), { move: 9n * U, hides: true })
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: U + M, instant: 100n, minLeaf: 1000000n }), { move: 0n, hides: false })
})

test('the wallet\'s own output takes the rest, or nothing when that could not hide the amount', () => {
  assert.equal(ownShare({ amount: U, margin: M, onchain: 10n * U }), 9n * U - M)
  assert.equal(ownShare({ amount: U, margin: M, onchain: U + 2n * M }), M)
  assert.equal(ownShare({ amount: U, margin: M, onchain: U + 2n * M - 1n }), 0n)
})

test('on the chain the amount cannot be worked out: two outputs share what the inputs hold', () => {
  // Inputs 10 USDX in the clear, a fee f and a small change c in the clear; the payment and the
  // wallet's own output are both blinded. Every split of the rest fits the chain alike.
  const inputs = 10n * U, f = 517n, own = ownShare({ amount: U, margin: M, onchain: inputs })
  const c = inputs - U - own - f
  assert.ok(own > 0n && c >= 0n)
  const visible = inputs - f - c // all anyone reading the chain learns: payment + own
  for (const guess of [1n, U / 2n, U, 5n * U, visible - 1n]) assert.ok(guess > 0n && guess < visible)
})

test('what can be moved now, by the library\'s own refusal of a larger move', () => {
  const msg = "refused: the wallet's live coins of asset 2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de hold 399999981 and an offboard of 799999961 and its fee need 800000049 (refresh 0, offboard 88), with any change at least the operator's smallest leaf of 1000000: board or receive more, or pay less"
  assert.equal(liveFromRefusal(msg), 399999981n - 88n)
  assert.equal(liveFromRefusal("the wallet's live coins of asset ab hold 0 and an offboard of 5 and its fee need 93 (refresh 0, offboard 88)"), 0n)
  assert.equal(liveFromRefusal('the operator is unreachable'), null)
  // Planned again on what can move: 4 USDX of 8 held, the rest in a channel.
  assert.deepEqual(confidentialPlan({ amount: U, margin: M, onchain: 0n, instant: liveFromRefusal(msg), minLeaf: 1000000n }), { move: 399999893n, hides: true })
})

test('confidentialVbytes: accounts for non-discounted Elements CT rangeproofs, blinded change, and extra inputs', () => {
  // 1 conf + 1 own = 2 blinded outputs, 1 input: 350 + 2*1250 = 2850 vB
  assert.equal(confidentialVbytes([{ asset: A, confidential: true }]), 2850)
  // 2 conf + 1 own = 3 blinded outputs, 1 input: 350 + 3*1250 = 4100 vB
  assert.equal(confidentialVbytes([{ asset: A, confidential: true }, { asset: A, confidential: true }]), 4100)
  // 3 conf + 1 own = 4 blinded outputs, 1 input: 350 + 4*1250 = 5350 vB
  assert.equal(confidentialVbytes([
    { asset: A, confidential: true },
    { asset: A, confidential: true },
    { asset: A, confidential: true },
  ]), 5350)
  // 1 conf + 1 exp same asset: 350 + 2*1250 + 80 = 2930 vB
  assert.equal(confidentialVbytes([{ asset: A, confidential: true }, { asset: A, confidential: false }]), 2930)
  // 2 conf across 2 assets + 2 own = 4 blinded outputs, 2 inputs: 350 + 4*1250 + 100 = 5450 vB
  assert.equal(confidentialVbytes([{ asset: A, confidential: true }, { asset: B, confidential: true }], { feeAsset: A, inputs: 2 }), 5450)
  // Decoy adds 1 blinded decoy output + 1 blinded fee change + 1 decoy input: 350 + 4*1250 + 100 = 5450 vB
  assert.equal(confidentialVbytes([{ asset: A, confidential: true }], { feeAsset: A, inputs: 1, decoy: true }), 5450)
  // Blinded input on mixed 2-asset send blinds both fee change and explicit non-fee asset change:
  // conf(1) + own(1) + blindedChange(1 fee + 1 explicit non-fee B) = 4 blinded + 1 exp + 2 inputs = 5530 vB
  assert.equal(confidentialVbytes(
    [{ asset: A, confidential: true }, { asset: B, confidential: false }],
    { feeAsset: A, inputs: 2, blindedInputs: true },
  ), 5530)
})

test('multi-recipient same-asset: all-confidential and mixed confidential + explicit hide amounts via own blinded share', () => {
  // 3 confidential recipients in asset A: moves round bucket 10 U, hides all three and their sum.
  const pAll = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: A, amount: 2n * U, confidential: true },
      { asset: A, amount: U, confidential: true },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 0n, instant: 500n * U, margin: M, minLeaf: 1000000n, precision: 8 } },
  })
  assert.equal(pAll.short, null)
  assert.equal(pAll.hides, true)
  assert.deepEqual(pAll.moves, [{ asset: A, move: 10n * U }])

  // Verify on-chain deduction equation after move: neither outside observer nor any recipient
  // (nor 2 colluding recipients) can deduce the third recipient's amount or the total paid.
  const inputs = 10n * U
  const sAll = confidentialOwnShares({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: A, amount: 2n * U, confidential: true },
      { asset: A, amount: U, confidential: true },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: inputs, margin: M } },
  })
  assert.equal(sAll.allHidden, true)
  assert.equal(sAll.hasExplicit, false)
  assert.equal(sAll.ownByAsset[A], 6n * U - M)
  const fee = 900n
  const expChange = inputs - 4n * U - sAll.ownByAsset[A] - fee
  assert.ok(expChange >= 0n)
  const visible = inputs - fee - expChange // conf_1 + conf_2 + conf_3 + own
  assert.equal(visible, 4n * U + sAll.ownByAsset[A])
  // Even if recipients 1 and 2 collude (knowing 3 U), residual for conf_3 + own is 7 U - M:
  // conf_3 could be any value in (0, 7 U - M).
  const colludingResidual = visible - 3n * U
  assert.ok(colludingResidual > U && sAll.ownByAsset[A] > 0n)

  // Mixed: 1 confidential + 2 explicit in same asset A.
  const pMix = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: A, amount: 2n * U, confidential: false },
      { asset: A, amount: U, confidential: false },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 10n * U, instant: 0n, margin: M, precision: 8 } },
  })
  assert.equal(pMix.hides, true)
  assert.deepEqual(pMix.moves, [])
  const sMix = confidentialOwnShares({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: A, amount: 2n * U, confidential: false },
      { asset: A, amount: U, confidential: false },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 10n * U, margin: M } },
  })
  assert.equal(sMix.allHidden, true)
  assert.equal(sMix.hasExplicit, true)
  assert.equal(sMix.ownByAsset[A], 6n * U - M)
  // On chain: inputs - explicit_outs (3 U) - fee - expChange = U + own (> U), hiding conf_1.
  const mixChange = 10n * U - 4n * U - sMix.ownByAsset[A] - fee
  const mixResidual = 10n * U - 3n * U - fee - mixChange
  assert.equal(mixResidual, U + sMix.ownByAsset[A])
  assert.ok(mixResidual > U)
})

test('multi-recipient multi-asset: confidential A + explicit B, explicit A + confidential B, and confidential in both A and B', () => {
  // Case 1: confidential A (fee asset) + explicit B.
  const p1 = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: B, amount: 3n * U, confidential: false },
    ],
    feeAsset: A,
    assets: {
      [A]: { onchain: 0n, instant: 50n * U, margin: M, minLeaf: 1000000n, precision: 8 },
      [B]: { onchain: 0n, instant: 50n * U, margin: M, minLeaf: 1000000n, precision: 8 },
    },
  })
  assert.equal(p1.hides, true)
  assert.deepEqual(p1.moves, [
    { asset: A, move: 10n * U }, // round bucket for confidential A
    { asset: B, move: 3n * U }, // exact missing amount for explicit B
  ])
  const s1 = confidentialOwnShares({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: B, amount: 3n * U, confidential: false },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 10n * U, margin: M }, [B]: { onchain: 3n * U, margin: M } },
  })
  assert.equal(s1.allHidden, true)
  assert.deepEqual(s1.ownByAsset, { [A]: 9n * U - M })
  assert.equal(s1.hasExplicit, true)

  // Case 2: explicit A (fee asset) + confidential B (non-fee asset, feeMargin = 0n).
  const p2 = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: 2n * U, confidential: false },
      { asset: B, amount: 5n * U, confidential: true },
    ],
    feeAsset: A,
    assets: {
      [A]: { onchain: 2n * U + M, instant: 0n, margin: M, precision: 8 },
      [B]: { onchain: 5n * U, instant: 50n * U, margin: M, minLeaf: 1000000n, precision: 8 },
    },
  })
  assert.equal(p2.hides, true)
  // B is exact on-chain (5 U), so it moves 5 U more to reach round 10 U and hide B!
  assert.deepEqual(p2.moves, [{ asset: B, move: 5n * U }])
  const s2 = confidentialOwnShares({
    recipients: [
      { asset: A, amount: 2n * U, confidential: false },
      { asset: B, amount: 5n * U, confidential: true },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 2n * U + M, margin: M }, [B]: { onchain: 10n * U, margin: M } },
  })
  assert.equal(s2.allHidden, true)
  assert.deepEqual(s2.ownByAsset, { [B]: 5n * U }) // full remainder on non-fee asset: zero explicit change

  // Case 3: confidential in both A and B.
  const p3 = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: B, amount: 2n * U, confidential: true },
    ],
    feeAsset: A,
    assets: {
      [A]: { onchain: 10n * U, instant: 0n, margin: M, precision: 8 },
      [B]: { onchain: 10n * U, instant: 0n, margin: M, precision: 8 },
    },
  })
  assert.equal(p3.hides, true)
  assert.deepEqual(p3.moves, [])
  const s3 = confidentialOwnShares({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: B, amount: 2n * U, confidential: true },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 10n * U, margin: M }, [B]: { onchain: 10n * U, margin: M } },
  })
  assert.equal(s3.allHidden, true)
  assert.deepEqual(s3.ownByAsset, { [A]: 9n * U - M, [B]: 8n * U })
  assert.equal(s3.hasExplicit, false)
})

test('exact-spend, low-change, unpriced asset with separate fee asset, and short edge cases', () => {
  // Exact spend of 1 conf + 1 explicit in asset A: own === 0n -> hides: false (truthful!).
  const pExact = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: A, amount: 2n * U, confidential: false },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 3n * U + M, instant: 0n, margin: M } },
  })
  assert.equal(pExact.short, null)
  assert.equal(pExact.hides, false)
  const sExact = confidentialOwnShares({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: A, amount: 2n * U, confidential: false },
    ],
    feeAsset: A,
    assets: { [A]: { onchain: 3n * U + M, margin: M } },
  })
  assert.equal(sExact.allHidden, false)
  assert.equal(sExact.ownByAsset[A], 0n)
  assert.deepEqual(sExact.exposedAssets, [A])

  // Two confidential assets: A hides, B is exact spend -> overall hides: false!
  const pPartial = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: B, amount: 2n * U, confidential: true },
    ],
    feeAsset: A,
    assets: {
      [A]: { onchain: 10n * U, instant: 0n, margin: M },
      [B]: { onchain: 2n * U, instant: 0n, margin: M },
    },
  })
  assert.equal(pPartial.short, null)
  assert.equal(pPartial.hides, false)
  assert.equal(pPartial.byAsset[A].hides, true)
  assert.equal(pPartial.byAsset[B].hides, false)

  // Unpriced confidential asset C (margin = 0n), fee paid in separate asset F.
  // Minimum own share is 2n (never 1n, which would uniquely deduce a 1-atom payment from 2 atoms).
  const pUnpriced = confidentialMultiPlan({
    recipients: [{ asset: C, amount: 4n * U, confidential: true }],
    feeAsset: F,
    assets: {
      [C]: { onchain: 4n * U + 2n, instant: 0n, margin: 0n },
      [F]: { onchain: 0n, instant: 5n * U, margin: M, minLeaf: 1000000n },
    },
  })
  assert.equal(pUnpriced.short, null)
  assert.equal(pUnpriced.hides, true)
  assert.deepEqual(pUnpriced.moves, [{ asset: F, move: 1000000n }]) // fee-only asset respects minLeaf
  const sUnpriced = confidentialOwnShares({
    recipients: [{ asset: C, amount: 4n * U, confidential: true }],
    feeAsset: F,
    assets: { [C]: { onchain: 4n * U + 2n, margin: 0n }, [F]: { onchain: 1000000n, margin: M } },
  })
  assert.equal(sUnpriced.allHidden, true)
  assert.equal(sUnpriced.ownByAsset[C], 2n)

  // Unpriced 1-atom confidential payment from 2-atom input: own share of 1n would leave (1, 1)
  // as the unique positive partition -> MUST NOT hide!
  const pUniquePartition = confidentialMultiPlan({
    recipients: [{ asset: C, amount: 1n, confidential: true }],
    feeAsset: F,
    assets: {
      [C]: { onchain: 2n, instant: 0n, margin: 0n },
      [F]: { onchain: 1000000n, instant: 0n, margin: M },
    },
  })
  assert.equal(pUniquePartition.hides, false)
  const sUniquePartition = confidentialOwnShares({
    recipients: [{ asset: C, amount: 1n, confidential: true }],
    feeAsset: F,
    assets: { [C]: { onchain: 2n, margin: 0n }, [F]: { onchain: 1000000n, margin: M } },
  })
  assert.equal(sUniquePartition.allHidden, false)
  assert.equal(sUniquePartition.ownByAsset[C], 0n)
  // Even if someone passes ownByAsset={C:1n} directly to confidentialVisibility, (1, 1) is detected as seen!
  assert.equal(confidentialVisibility({
    recipients: [{ asset: C, amount: 1n, confidential: true }, { asset: F, amount: U, confidential: false }],
    ownByAsset: { [C]: 1n },
    hasDecoy: false,
  }).kind, 'seen')

  // Unpriced two 1-atom confidential recipients from 4-atom input: own share of 2n with known
  // minOwn=2n yields unique partition (1, 1, 2) -> MUST NOT hide; 5-atom input (own=3n) DOES hide.
  const twoOnes = [
    { asset: C, amount: 1n, confidential: true },
    { asset: C, amount: 1n, confidential: true },
  ]
  const sFour = confidentialOwnShares({ recipients: twoOnes, feeAsset: F, assets: { [C]: { onchain: 4n, margin: 0n }, [F]: { onchain: 1000000n, margin: M } } })
  assert.equal(sFour.allHidden, false)
  assert.equal(sFour.ownByAsset[C], 0n)
  assert.equal(confidentialVisibility({ recipients: twoOnes, ownByAsset: { [C]: 2n }, hideMarginByAsset: { [C]: 2n } }).kind, 'seen')
  const sFive = confidentialOwnShares({ recipients: twoOnes, feeAsset: F, assets: { [C]: { onchain: 5n, margin: 0n }, [F]: { onchain: 1000000n, margin: M } } })
  assert.equal(sFive.allHidden, true)
  assert.equal(sFive.ownByAsset[C], 3n)
  assert.equal(confidentialVisibility({ recipients: twoOnes, ownByAsset: sFive.ownByAsset, hideMarginByAsset: sFive.hideMarginByAsset }).kind, 'amount_hidden')

  // Recipient-collusion 1-atom case: (1n, 2n) with margin 5400n and own=5400n would let recipient 2
  // subtract 2n and deduce recipient 1 = 1n under own >= 5400n -> requires own >= 5401n!
  const oneAndTwo = [
    { asset: A, amount: 1n, confidential: true },
    { asset: A, amount: 2n, confidential: true },
  ]
  const sCollude = confidentialOwnShares({ recipients: oneAndTwo, feeAsset: A, assets: { [A]: { onchain: 10803n, margin: 5400n } } })
  assert.equal(sCollude.allHidden, false)
  assert.equal(confidentialVisibility({ recipients: oneAndTwo, ownByAsset: { [A]: 5400n }, hideMarginByAsset: { [A]: 5400n } }).kind, 'seen')
  const sSafe = confidentialOwnShares({ recipients: oneAndTwo, feeAsset: A, assets: { [A]: { onchain: 10804n, margin: 5400n } } })
  assert.equal(sSafe.allHidden, true)
  assert.equal(sSafe.ownByAsset[A], 5401n)
  assert.equal(confidentialVisibility({ recipients: oneAndTwo, ownByAsset: sSafe.ownByAsset, hideMarginByAsset: sSafe.hideMarginByAsset }).kind, 'amount_hidden')

  // Short on explicit asset B when instant < minLeaf.
  const pShortExp = confidentialMultiPlan({
    recipients: [
      { asset: A, amount: U, confidential: true },
      { asset: B, amount: 2n * U, confidential: false },
    ],
    feeAsset: A,
    assets: {
      [A]: { onchain: 10n * U, instant: 0n, margin: M },
      [B]: { onchain: U, instant: 500000n, margin: M, minLeaf: 1000000n },
    },
  })
  assert.ok(pShortExp.short && pShortExp.short.asset === B && pShortExp.hides === false)
})

test('confidentialVisibility truthfully classifies all combinations without overclaiming', () => {
  const allConf = [
    { asset: A, amount: U, confidential: true },
    { asset: B, amount: U, confidential: true },
  ]
  const mixed = [
    { asset: A, amount: U, confidential: true },
    { asset: B, amount: U, confidential: false },
  ]
  assert.equal(confidentialVisibility({ recipients: allConf, ownByAsset: { [A]: U, [B]: U }, hasDecoy: true }).kind, 'hidden')
  assert.equal(confidentialVisibility({ recipients: allConf, ownByAsset: { [A]: U, [B]: U }, hasDecoy: false }).kind, 'amount_hidden')
  // One confidential asset exposed -> MUST be 'seen', even with decoy!
  assert.equal(confidentialVisibility({ recipients: allConf, ownByAsset: { [A]: U, [B]: 0n }, hasDecoy: true }).kind, 'seen')
  // Mixed confidential + explicit -> NEVER claims 'hidden' or 'amount_hidden' for the whole tx!
  assert.equal(confidentialVisibility({ recipients: mixed, ownByAsset: { [A]: U }, hasDecoy: true }).kind, 'mixed_hidden')
  assert.equal(confidentialVisibility({ recipients: mixed, ownByAsset: { [A]: U }, hasDecoy: false }).kind, 'mixed_amount_hidden')
  assert.equal(confidentialVisibility({ recipients: mixed, ownByAsset: { [A]: 0n }, hasDecoy: true }).kind, 'seen')
})

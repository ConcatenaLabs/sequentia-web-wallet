// A payment to a confidential address that hides its amount (docs/DEFAULT_MODE.md, Send).
//
// A blinded output hides nothing by itself: when every other value of the transaction is in the
// clear (its inputs, its change, its fee), the payment is what is left. So the payment is made with
// a second blinded output, to the wallet's own confidential address, which takes what the inputs
// hold beyond the payment and its fee: anyone reading the chain then knows only the two together.
//
// What the wallet holds for instant payments is paid out only in the clear, so when the chain does
// not hold enough the wallet first moves coins out to its own address, in an amount that does not
// give the payment away: all it holds of the asset there, or the smallest power of ten above what
// the payment needs (at least one whole unit), whichever is smaller. The chain then shows the coin
// moved and, later, that some part of it was paid; never which part.
//
// The asset is hidden only among the assets of the inputs: a confidential coin of another asset,
// spent to the wallet's own confidential address in the same transaction, hides which of the two
// was paid. Without one, anyone can see the asset.
//
// The same arithmetic in every wallet: Ambra browser copies this file, Ambra mobile ports it
// (app/lib/src/data/confidential_pay.dart). Node (confidential-pay.test.mjs).

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }

// A margin for the network fees of `vbytes` of transactions, in atoms of an asset whose published
// rate is `rate` (reference atoms per 1e8 of the asset), at the wallet's default fee rate, twice
// over: what is moved for them is never short, and what is left stays the wallet's.
export function feeMarginAtoms (rate, { vbytes = 1000, feeRate = 2000, scale = 100000000 } = {}) {
  const R = big(rate)
  if (R <= 0n) throw new Error('no rate')
  const rfa = BigInt(feeRate) * BigInt(vbytes) * 2n / 1000n
  return (rfa * BigInt(scale) + R - 1n) / R
}

// The smallest power of ten of atoms at least `need`, and at least one whole unit of an asset of
// `precision` decimals.
export function bucketAtoms (need, precision = 8) {
  let b = 10n ** BigInt(Math.max(0, Number(precision) || 0))
  while (b < big(need)) b *= 10n
  return b
}

// What to do for a confidential payment of `amount` atoms whose fee needs `margin`, with `onchain`
// held on the chain (spendable) and `instant` held for instant payments; `minLeaf` is the least the
// operator pays out of the asset. The wallet's own confidential output must take at least
// `hideMargin` (defaults to `margin`) for the amount to be hidden.
//   { move, hides: true }    move `move` out first (0: none), then pay: the amount is hidden;
//   { move, hides: false }   the same, but the most the wallet holds leaves too little beside the
//                            payment to hide it: the review says the amount can be worked out;
//   { short }                the wallet holds `short` too little in all.
export function confidentialPlan ({ amount, margin, hideMargin = margin, onchain, instant = 0n, minLeaf = 0n, precision = 8 }) {
  const a = big(amount); const m = big(margin); const hm = big(hideMargin)
  const on = big(onchain); const inst = big(instant); const least = big(minLeaf)
  const pays = a + m // the payment and its fee
  const hidden = pays + hm // and the least the wallet's own output takes beside it
  if (on >= hidden) return { move: 0n, hides: true }
  const total = on + inst
  const canMove = (x) => x > 0n && x <= inst && x >= least
  if (total >= hidden) {
    const bucket = bucketAtoms(hidden, precision)
    const cap = total < bucket ? total : bucket // all of it, or the round amount, whichever is smaller
    const target = cap > hidden ? cap : hidden
    let move = target - on
    if (move < least) move = least
    if (canMove(move)) return { move, hides: true }
  }
  if (on >= pays) return { move: 0n, hides: false }
  if (total >= pays && canMove(inst)) return { move: inst, hides: total >= hidden }
  if (total >= pays && canMove(least) && on + least >= pays) return { move: least, hides: on + least >= hidden }
  return { short: pays - total > 0n ? pays - total : 1n }
}

// The wallet's own confidential output beside the payment: what the chain holds of the asset
// beyond the payment and the fee margin (0n when that is too little to hide the amount).
export function ownShare ({ amount, margin, hideMargin = margin, onchain }) {
  const x = big(onchain) - big(amount) - big(margin)
  const hm = big(hideMargin)
  return x >= hm && x > 0n ? x : 0n
}

// Conservative transaction size in vbytes for a confidential payment (single or multi-recipient).
// Sequentia nodes count full witness weight for CT rangeproofs (~4,174 B) and surjection proofs
// (ct_discount = false), so each blinded output weighs ~1,184-1,250 vB. Whenever any input is
// confidential (decoy or existing blinded UTXO), SWK also blinds wallet change outputs.
export function confidentialVbytes (recipients, { feeAsset = null, inputs = 0, decoy = false, blindedInputs = false } = {}) {
  const list = Array.isArray(recipients) ? recipients : []
  let conf = 0; let exp = 0
  const confAssets = new Set()
  const allAssets = new Set()
  if (feeAsset) allAssets.add(feeAsset)
  for (const r of list) {
    if (!r) continue
    if (r.asset) allAssets.add(r.asset)
    if (r.confidential) { conf++; if (r.asset) confAssets.add(r.asset) }
    else exp++
  }
  const anyBlindedIn = Boolean(decoy || blindedInputs)
  const explicitOnlyNonFee = [...allAssets].filter((h) => h !== feeAsset && !confAssets.has(h)).length
  const blindedChange = anyBlindedIn ? (1 + explicitOnlyNonFee) : 0
  const blinded = conf + confAssets.size + (decoy ? 1 : 0) + blindedChange
  const nInputs = Math.max(1, Number(inputs) || 0) + (decoy ? 1 : 0)
  return 350 + blinded * 1250 + exp * 80 + Math.max(0, nInputs - 1) * 100
}

function assetSpec (assets, hex) {
  if (!assets) return {}
  return assets instanceof Map ? (assets.get(hex) || {}) : (assets[hex] || {})
}

function groupRecipients (recipients, feeAsset) {
  const list = Array.isArray(recipients) ? recipients : []
  const order = []
  const byAsset = new Map()
  for (const r of list) {
    if (!r || !r.asset) continue
    const h = r.asset
    const amt = big(r.amount)
    if (amt <= 0n) throw new Error('amount must be greater than zero')
    let g = byAsset.get(h)
    if (!g) {
      g = { asset: h, totalOut: 0n, confOut: 0n, explicitOut: 0n, confCount: 0, explicitCount: 0, minConf: null }
      byAsset.set(h, g)
      order.push(h)
    }
    g.totalOut += amt
    if (r.confidential) {
      g.confOut += amt
      g.confCount++
      if (g.minConf === null || amt < g.minConf) g.minConf = amt
    } else {
      g.explicitOut += amt
      g.explicitCount++
    }
  }
  if (feeAsset && !byAsset.has(feeAsset)) {
    byAsset.set(feeAsset, { asset: feeAsset, totalOut: 0n, confOut: 0n, explicitOut: 0n, confCount: 0, explicitCount: 0 })
    order.push(feeAsset)
  }
  return { order, byAsset }
}

// Plan a multi-recipient payment containing at least one confidential recipient (same asset or
// multiple assets, mixed confidential and explicit recipients).
// - Each asset with >=1 confidential recipient uses `confidentialPlan` (round bucket move out of
//   instant holdings when needed so a wallet-owned blinded output hides the confidential outputs).
//   For the fee asset, `margin` covers the fee and serves as the minimum own share; for a non-fee
//   confidential asset, no fee is deducted (`feeMargin = 0n`) and the minimum own share is its
//   `margin` when positive or `1n` when unpriced.
// - Each explicit-only (or fee-only) asset moves only what is missing on-chain (at least `minLeaf`).
export function confidentialMultiPlan ({ recipients, feeAsset, assets }) {
  const { order, byAsset } = groupRecipients(recipients, feeAsset)
  const planByAsset = {}
  const moves = []
  let short = null
  let allConfHide = true
  let anyConf = false
  for (const h of order) {
    const g = byAsset.get(h)
    const info = assetSpec(assets, h)
    const on = big(info.onchain)
    const inst = big(info.instant)
    const least = big(info.minLeaf)
    const prec = info.precision ?? 8
    const rawMargin = big(info.margin)
    const paysFee = h === feeAsset
    const feeMargin = paysFee ? rawMargin : 0n
    const hasConf = g.confCount > 0
    const baseHide = hasConf ? (rawMargin >= 2n ? rawMargin : 2n) : 0n
    // When any confidential recipient in this asset receives 1 atom (minConf === 1n), an own share
    // equal to `baseHide` still lets another recipient subtract their own amount and deduce the
    // 1-atom recipient under known `own >= baseHide`: require one extra atom so multiple valid
    // splits always exist for every recipient.
    const hideMargin = hasConf ? (g.minConf === 1n ? baseHide + 1n : baseHide) : 0n
    const pays = g.totalOut + feeMargin
    let p
    if (hasConf) {
      anyConf = true
      p = confidentialPlan({ amount: g.totalOut, margin: feeMargin, hideMargin, onchain: on, instant: inst, minLeaf: least, precision: prec })
    } else if (on >= pays) {
      p = { move: 0n, hides: true }
    } else {
      const total = on + inst
      const need = pays - on
      let move = need < least ? least : need
      if (total >= pays && move > 0n && move <= inst && move >= least) p = { move, hides: true }
      else p = { short: pays - total > 0n ? pays - total : 1n }
    }
    const entry = {
      asset: h,
      totalOut: g.totalOut,
      confOut: g.confOut,
      explicitOut: g.explicitOut,
      hasConf,
      paysFee,
      feeMargin,
      hideMargin,
      pays,
      move: p.short ? 0n : p.move,
      hides: p.short ? false : p.hides,
      ...(p.short ? { short: p.short } : {}),
    }
    planByAsset[h] = entry
    if (p.short && !short) short = { asset: h, short: p.short, pays }
    if (!p.short && p.move > 0n) moves.push({ asset: h, move: p.move })
    if (hasConf && (!entry.hides || p.short)) allConfHide = false
  }
  return { byAsset: planByAsset, moves, short, hides: !short && anyConf && allConfHide }
}

// Compute the wallet's own blinded output for every asset that has a confidential recipient, using
// live on-chain balances (after any moves out of the Ark).
export function confidentialOwnShares ({ recipients, feeAsset, assets }) {
  const { order, byAsset } = groupRecipients(recipients, feeAsset)
  const ownByAsset = {}
  const hideMarginByAsset = {}
  const confAssets = []
  const exposedAssets = []
  let hasExplicit = false
  for (const h of order) {
    const g = byAsset.get(h)
    if (g.explicitCount > 0) hasExplicit = true
    if (g.confCount === 0) continue
    confAssets.push(h)
    const info = assetSpec(assets, h)
    const rawMargin = big(info.margin)
    const feeMargin = h === feeAsset ? rawMargin : 0n
    const baseHide = rawMargin >= 2n ? rawMargin : 2n
    const hideMargin = g.minConf === 1n ? baseHide + 1n : baseHide
    hideMarginByAsset[h] = baseHide
    const own = ownShare({ amount: g.totalOut, margin: feeMargin, hideMargin, onchain: big(info.onchain) })
    ownByAsset[h] = own
    if (own <= 0n) exposedAssets.push(h)
  }
  return {
    ownByAsset,
    hideMarginByAsset,
    confAssets,
    exposedAssets,
    allHidden: confAssets.length > 0 && exposedAssets.length === 0,
    hasExplicit,
  }
}

// Classify what the built transaction actually hides on the chain, so the review never claims more
// than the transaction hides:
//   'hidden'              all recipients confidential, every confidential asset has own > 0, and a decoy hides the asset
//   'amount_hidden'       all recipients confidential, every confidential asset has own > 0, no decoy
//   'mixed_hidden'        confidential + explicit recipients, every confidential asset has own > 0, decoy hides confidential asset
//   'mixed_amount_hidden' confidential + explicit recipients, every confidential asset has own > 0, no decoy
//   'seen'                any confidential asset has own === 0 (its confidential amount or sum can be worked out)
export function confidentialVisibility ({ recipients, ownByAsset, hideMarginByAsset = null, hasDecoy = false }) {
  const list = Array.isArray(recipients) ? recipients : []
  const confAssets = []
  const confStats = new Map()
  let hasExplicit = false
  for (const r of list) {
    if (!r || !r.asset) continue
    if (r.confidential) {
      const amt = big(r.amount)
      let s = confStats.get(r.asset)
      if (!s) { s = { count: 0, sum: 0n, min: null }; confStats.set(r.asset, s); confAssets.push(r.asset) }
      s.count++
      s.sum += amt
      if (amt > 0n && (s.min === null || amt < s.min)) s.min = amt
    } else {
      hasExplicit = true
    }
  }
  const ownOf = (h) => ownByAsset instanceof Map ? big(ownByAsset.get(h)) : big(ownByAsset && ownByAsset[h])
  const minOwnOf = (h) => {
    if (!hideMarginByAsset) return 2n
    const v = hideMarginByAsset instanceof Map ? big(hideMarginByAsset.get(h)) : big(hideMarginByAsset[h])
    return v >= 2n ? v : 2n
  }
  // A positive own share hides every confidential recipient's amount only when neither an outside
  // observer nor other recipients subtracting their own amounts can deduce a 1-atom recipient
  // under known `own >= minOwn`: if any recipient is 1 atom and `own <= minOwn`, it is exposed.
  const exposedAssets = confAssets.filter((h) => {
    const own = ownOf(h)
    const s = confStats.get(h)
    const minOwn = minOwnOf(h)
    if (own <= 0n) return true
    if (s.min === 1n && own <= minOwn) return true
    if (s.sum > 0n && s.sum + own <= BigInt(s.count) + minOwn) return true
    return false
  })
  const allHidden = confAssets.length > 0 && exposedAssets.length === 0
  let kind = 'seen'
  if (allHidden) {
    if (hasExplicit) kind = hasDecoy ? 'mixed_hidden' : 'mixed_amount_hidden'
    else kind = hasDecoy ? 'hidden' : 'amount_hidden'
  }
  return { kind, confAssets, exposedAssets, hasExplicit }
}

// What the wallet can move out now, by the leaf library's own refusal of a larger move: "the
// wallet's live coins of asset … hold <n> and an offboard of <a> and its fee need <need> …". Coins
// the library holds but cannot pay out (a channel's balance, a coin not final yet) count in the
// balance and not here. -> atoms (the coins less the fee such a move pays), or null when the
// refusal says something else.
export function liveFromRefusal (message) {
  const m = /live coins of asset \S+ hold (\d+) and an offboard of (\d+) and its fee need (\d+)/.exec(String(message || ''))
  if (!m) return null
  const hold = BigInt(m[1]); const fee = BigInt(m[3]) - BigInt(m[2])
  return hold > fee ? hold - fee : 0n
}

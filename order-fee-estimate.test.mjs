// The network fee a resting order's review states, what is said when the fee asset runs short
// (web wallet #739), and the fee asset chosen by default beside blinded coins (#741).
//
//   node --test order-fee-estimate.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { shortfallText } from './node-reject.js'

const { initSwap, __test__: SW } = await import('./swap.js')
const PAY = 'aa'.repeat(32), FEE = 'bb'.repeat(32), SUP = 'cc'.repeat(32), RECV = 'dd'.repeat(32)
const coin = (asset, explicit = true) => ({ unblinded: () => ({ asset: () => asset, isExplicit: () => explicit, value: () => 1000000n }) })
let coins = []
let modal = null
initSwap({
  $: () => null, devMode: () => false, wasm: {}, signer: {}, network: {},
  DEFAULT_FEERATE: 1000, EXCHANGE_RATE_SCALE: 100000000,   // 1 atom per vB at par
  feeRateFor: () => 100000000n,
  assetMeta: (h) => ({ ticker: h.slice(0, 2).toUpperCase(), precision: 0 }), fmtAtoms: String,
  balObj: () => ({ [PAY]: '1000', [FEE]: '1000', [SUP]: '100000' }),
  assetSupervised: (h) => h === SUP,
  refValueStr: () => '', feeRates: { AA: { rate: 1 }, BB: { rate: 1 }, CC: { rate: 1 } },
  wollet: { utxos: () => coins },
  modalRows: (m) => { modal = m; return { m: { querySelector: () => null }, ok: {}, st: {} } },
})

test('a funding from one coin of each asset is priced at its real size', () => {
  coins = [coin(PAY), coin(FEE)]
  assert.equal(SW.fundingFeeAtoms(PAY, FEE), 500n)
  assert.equal(SW.fundingFeeAtoms(PAY, PAY), 500n)
})

test('each further coin spent, and blinded coins, add to it', () => {
  coins = [coin(PAY), coin(PAY), coin(PAY), coin(FEE), coin(RECV)]
  assert.equal(SW.fundingFeeAtoms(PAY, FEE), 640n)
  coins = [coin(PAY, false), coin(FEE)]
  assert.equal(SW.fundingFeeAtoms(PAY, FEE), 1700n)
})

test('the composer prices a Limit order as a funding, and a market order as before', () => {
  coins = [coin(PAY)]
  SW.setFeeState({ mode: 'post' })
  assert.equal(SW.composeFeeAtoms(PAY, PAY), 500n)
  SW.setFeeState({ mode: 'take' })
  assert.equal(SW.composeFeeAtoms(PAY, PAY), 1500n)
})

test('the order review states the funding fee', async () => {
  coins = [coin(PAY), coin(FEE)]
  SW.setFeeState({ mode: 'post', payAsset: PAY, receiveAsset: RECV, payRail: 'chain', feeAsset: FEE, feeAssetTouched: true })
  await SW.placeCovenantReview({ pay: PAY, receive: RECV, payAtoms: 100n, recvAtoms: 100n })
  const fee = modal.kv.find(([k]) => k === 'Network fee')[1]
  assert.match(fee, /(^|\D)500 BB/)
  assert.doesNotMatch(fee, /1500/)
})

const META = (h) => ({ ticker: h.slice(0, 2).toUpperCase(), precision: 0 })
const short = (asset) => `Insufficient funds: missing 7 units for asset ${asset}`

test('a short fee asset other than the one sold is named, without advising a lower amount', () => {
  const t = shortfallText(short(FEE), META, { soldAsset: PAY, feeAsset: FEE })
  assert.equal(t, 'You need a little more BB for the network fee: 7 BB short. Receive a little more BB, or pay the fee in another asset.')
  assert.doesNotMatch(t, /Lower the amount/)
})

test('a short asset that is being sold still advises lowering the amount', () => {
  assert.match(shortfallText(short(PAY), META, { soldAsset: PAY, feeAsset: PAY }), /Lower the amount/)
  assert.match(shortfallText(short(PAY), META, { soldAsset: PAY, feeAsset: FEE }), /Lower the amount/)
})

test('the order review hands the sold and fee assets to the error wording', () => {
  const src = readFileSync(new URL('./swap.js', import.meta.url), 'utf8')
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  assert.match(src, /'Could not place order: ' \+ C\.prettyErr\(e, \{ soldAsset: pay, feeAsset \}\)/)
  assert.match(html, /function prettyErrWords\(e, spend\)\{[\s\S]{0,120}balanceShortText\(m, spend\)/)
})

test('a supervised asset is not the default fee beside a blinded coin of the asset paid', () => {
  SW.setFeeState({ payAsset: SUP, payRail: 'chain', feeAssetTouched: false })
  coins = [coin(SUP)]
  assert.equal(SW.feeAssetPolicy().asset, SUP)
  coins = [coin(SUP, false)]
  assert.notEqual(SW.feeAssetPolicy().asset, SUP)
  SW.setFeeState({ feeAsset: SUP, feeAssetTouched: true })
  assert.equal(SW.feeAssetPolicy().asset, SUP, 'a choice made by hand stands')
})

test('Send: the default fee asset passes over a supervised one when a blinded coin is spent', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const start = html.indexOf('function holdsBlinded(')
  const code = html.slice(start, html.indexOf('function updateFeeForSendType(', start))
  const sel = { value: '', options: [{ value: SUP }, { value: FEE }] }
  const ctx = vm.createContext({ $: () => sel, feeAssetManual: false, sentAssetHex: () => SUP, POLICY_HEX: PAY,
    assetSupervised: (h) => h === SUP, spendableCoins: () => coins, updateFeeAssetHint: () => {} })
  vm.runInContext(code, ctx)
  coins = [coin(SUP)]
  ctx.defaultFeeAssetToSent(); assert.equal(sel.value, SUP)
  coins = [coin(SUP, false)]
  ctx.defaultFeeAssetToSent(); assert.equal(sel.value, FEE)
})

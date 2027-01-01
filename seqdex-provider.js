// The SeqDEX methods a site of this origin may ask once the wallet page has hooks for them
// (docs/PAGE_API.md, "SeqDEX Bitcoin fills and perpetuals"): PayLock fills, confidential BTC
// swaps, fee credits and perpetuals. The order of checks is the browser extension's
// (its src/seqdex-provider.js).
//
// `backend` holds the optional hooks, keyed by method. A read takes { origin, method, params }.
// A signing hook's `prepare` takes the same and returns { params, review, commitment } from the
// wallet's independent reading, without signing, reserving coins or changing the vault. `confirm`
// receives all five fields and the approval digest. It must rebuild the operation, check the
// wallet commitment and consume the quote once. The digest is a receipt for the review, never a
// signing request. `origin` is the site's page on this origin, without its query.
import { sha256 } from './btc.js'
import { normalize, hex, codedError, approvalDisplay, creditResult, accountResult } from './seqdex-terms.js'

const GROUPS = {
  'paylock': ['dexFillPayLock'],
  'confidential-btc': ['dexSwapConfidentialBtc'],
  'fee-credit': ['getFeeCreditStatus'],
  'perp-vault': ['getPerpAccount', 'openPerpAccount', 'placePerpOrder', 'splicePerpAccount', 'pledgePerpBtc', 'exitPerpAccount'],
  'perp-btc-pairs': ['placePerpOrder'],
}
const READS = new Set(['getPerpAccount', 'getFeeCreditStatus'])
export const SEQDEX_METHODS = Object.freeze([...new Set(Object.values(GROUPS).flat())])
export const SEQDEX_FEATURES = Object.freeze(Object.keys(GROUPS))

function mismatch (why) {
  throw codedError('SEQDEX_MISMATCH', why + '. Nothing was signed.')
}

function digest (payload, display) {
  const bytes = sha256(new TextEncoder().encode(JSON.stringify([payload, display])))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

// A wallet error can contain private transaction data. Only fixed messages and validated result
// fields go back to the site.
async function walletCall (run, project = (r) => r, confirming = false) {
  try {
    const result = await run()
    if (!result || result.ok === false || result.error) throw new Error('no result')
    return project(result)
  } catch (e) {
    if (e?.code === 'SEQDEX_UNAVAILABLE') throw codedError('SEQDEX_UNAVAILABLE', 'This operation is unavailable in this wallet.')
    if (e?.code === 'SEQDEX_MISMATCH') mismatch('The wallet refused a change to the terms')
    throw codedError('SEQDEX_FAILED', confirming
      ? 'The wallet could not confirm the outcome. Check your wallet before trying again.'
      : 'The wallet could not verify the request.')
  }
}

function receipt (method, params, review, result) {
  if (method === 'placePerpOrder') {
    const filled = result.filled
    const stateSeq = result.state_seq
    if (filled !== params.size || stateSeq !== String(BigInt(review.state_seq) + 1n)) throw new Error('wrong receipt')
    return { filled, state_seq: stateSeq }
  }
  if (params.paylock || params.paylock_covenant) {
    const state = result.state
    if (!['pending', 'settled'].includes(state)) throw new Error('wrong receipt')
    return { swapId: hex(result.swapId, 'swap id'), state }
  }
  return { txid: hex(result.txid, 'transaction id') }
}

// deps:
//   backend            the hooks above; optional
//   siteName(page)     the site's name in the dialog
//   assetMeta(hex)     -> { ticker, precision, unnamed? }
//   requireSite(page)  throws unless the page is connected and the wallet unlocked
//   walletGen()        a value that changes when the wallet is locked or another one opens
//   exclusive(fn)      runs one dialog's work at a time
//   approve(display)   resolves once the person approves the dialog, and throws otherwise
export function createSeqdexProvider ({ backend, siteName, assetMeta, requireSite, walletGen, exclusive, approve }) {
  const supported = (method) => {
    const hook = backend?.[method]
    return READS.has(method) ? typeof hook === 'function'
      : typeof hook?.prepare === 'function' && typeof hook.confirm === 'function'
  }
  const methods = SEQDEX_METHODS.filter(supported)
  const features = SEQDEX_FEATURES.filter((key) => GROUPS[key].every(supported))

  async function request (page, method, raw) {
    requireSite(page)
    const params = normalize(method, raw)
    if (!supported(method)) throw codedError('SEQDEX_UNAVAILABLE', method + ' is unavailable in this wallet.')
    const generation = walletGen()
    const checkWallet = () => {
      requireSite(page)
      if (walletGen() !== generation) mismatch('The wallet changed')
    }
    const hook = backend[method]
    const intent = { origin: page, method, params }
    if (READS.has(method)) {
      const result = await walletCall(() => hook(structuredClone(intent)),
        method === 'getFeeCreditStatus' ? (r) => creditResult(params, r) : accountResult)
      checkWallet()
      return result
    }

    return exclusive(async () => {
      checkWallet()   // it may have waited behind another dialog
      const plan = await walletCall(() => hook.prepare(structuredClone(intent)))
      let display, payload
      try {
        const terms = normalize(method, plan.params)
        if (JSON.stringify(terms) !== JSON.stringify(params)) mismatch('The wallet quote differs from the request')
        const commitment = hex(plan.commitment, 'wallet commitment')
        const review = structuredClone(plan.review)
        display = approvalDisplay({ page, siteName: siteName(page), assetMeta }, method, params, review)
        payload = { ...intent, review, commitment }
      } catch (e) {
        if (e?.code === 'SEQDEX_MISMATCH') throw e
        mismatch(e?.code === 'INVALID_PARAMS' ? e.message.slice('INVALID_PARAMS: '.length) : 'Unreadable wallet quote')
      }
      checkWallet()
      const expected = digest(payload, display)
      await approve(display)
      checkWallet()
      if (digest(payload, display) !== expected) mismatch('The approval differs from the terms shown')
      return walletCall(() => hook.confirm({ ...structuredClone(payload), digest: expected }),
        (r) => receipt(method, params, payload.review, r), true)
    })
  }
  return { methods, features, request }
}

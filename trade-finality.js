// Shared by the two on-chain trade adapters. Older hosts expose confirmation only;
// explicit finality evidence, or a supplied check, always takes precedence.
import { blockFinality } from './swap-lock-finality.js'

export async function tradeChainStatus (status, checkFinality, txid, legacy = 'final') {
  if (!status?.confirmed) return 'pending'
  let final = null
  if ('final' in status) final = status.final === true
  else if ('certified' in status || 'anchor_buried' in status) final = status.certified === true && status.anchor_buried === true
  else if ('posfinal' in status || 'poscertified' in status) final = blockFinality(status) === true
  if (checkFinality) {
    const checked = await checkFinality(txid, status)
    final = final !== false && checked === true
  }
  return final == null ? legacy : final ? 'final' : 'pending'
}

// /lsp/anchor exposes the node's live PoS verdict and Bitcoin anchor status.
export function tradeAnchorFinal (evidence, depth = 0) {
  return evidence?.ok === true && evidence.on_active_chain !== false &&
    evidence.anchor_height != null && evidence.anchor_status === 'ok' &&
    blockFinality(evidence) === true && Number.isSafeInteger(depth) && depth >= 0 &&
    (depth === 0 || (Number.isSafeInteger(evidence.anchordepth) && evidence.anchordepth >= depth))
}

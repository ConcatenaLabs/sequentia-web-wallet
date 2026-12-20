// Shared by the two on-chain trade adapters. Older hosts expose confirmation only;
// explicit finality evidence, or a supplied check, always takes precedence.
import { blockFinality } from './swap-lock-finality.js'

export async function tradeChainStatus (status, checkFinality, txid, legacy = 'final') {
  if (!status?.confirmed) return 'pending'
  let final = null
  if ('final' in status) final = status.final === true
  else if ('certified' in status || 'anchor_buried' in status) final = status.certified === true && status.anchor_buried === true
  else if ('posfinal' in status || 'poscertified' in status) final = blockFinality(status) === true
  if (final === false) return 'pending'
  if (checkFinality) {
    const checked = await checkFinality(txid, status)
    final = final !== false && checked === true
  }
  return final == null ? legacy : final ? 'final' : 'pending'
}

// /lsp/anchor exposes the node's live PoS verdict and Bitcoin anchor status.
export function tradeAnchorFinal (evidence, depth = null) {
  return evidence?.ok === true && evidence.on_active_chain !== false &&
    evidence.anchor_height != null && evidence.anchor_status === 'ok' &&
    blockFinality(evidence) === true && ((depth == null && evidence.posfinal === true) ||
    (Number.isSafeInteger(depth) && depth >= 0 &&
    (depth === 0 || (Number.isSafeInteger(evidence.anchordepth) && evidence.anchordepth >= depth))))
}

// Persist retry timing with the record so reloads do not restart a failing poll.
export function chainBackoff(rec, now) {
  rec.chainRetries = (rec.chainRetries || 0) + 1
  rec.chainNextCheck = now + Math.min(600_000, 30_000 * 4 ** Math.min(rec.chainRetries - 1, 3))
}
export async function cancelledByOutspend(read, finality, txid, rec) {
  const inputs = rec.ownInputs || (rec.inputOutpoint ? [rec.inputOutpoint] : [])
  for (const input of inputs) {
    if (!input?.txid || !Number.isInteger(input.vout) || input.vout < 0) continue
    const spent = await read(`/tx/${input.txid}/outspend/${input.vout}`)
    if (spent?.spent !== true || !spent.txid || spent.txid === txid || spent.status?.confirmed !== true) continue
    if (!finality || await tradeChainStatus(spent.status, finality, spent.txid) === 'final') return true
  }
  return false
}

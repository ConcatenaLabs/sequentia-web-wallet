// Why a trade with a resting offer did not start, in words. The left side is what SeqDEX's relay
// (internal/seqob/api) and its makers (cmd/seqob-maker) say; nothing was committed in any of them.
// docs/MESSAGES.md, "Swap".
const RULES = [
  ['size', /partly_taken|exceeds active_amount/i, 'Someone else has just taken part of this offer, so less is left than you asked for. Check the amount still on offer and try again.'],
  ['gone', /offer_filled|already (?:filled|taken)/i, 'Someone else has just taken this offer. Choose another one.'],
  ['busy', /lift in progress|another lift is in flight|\bbusy\b/i, 'This offer is taken by another trade until it settles, usually after one Bitcoin block. Try again then.'],
  ['changed', /stale_offer|draining|offer not found|not open|terms didn't match/i, 'This offer is no longer there: someone else took it, or its price has changed. Look at what is on offer now and try again.'],
  ['small', /below_min_fill|amount_too_small/i, 'This amount is smaller than the offer accepts. Enter a larger one.'],
  ['late', /confirmed in time|the lift: expired\b/i, 'The time to confirm ran out. Try again to get a fresh price.'],
  ['service', /took the refund/i, 'The service that keeps your asset safe did not answer, so the sale did not start. Try again in a minute.'],
  ['lock', /lock_failed|could not lock the asset/i, 'The seller could not set the asset aside just now. Try again in a minute.'],
  ['relay', /order-book relay|relay connection|courier (?:socket|connection)/i, 'The order book cannot be reached just now. Check your connection and try again.'],
  ['explorer', /explorer (?:answered|did not answer)|failed to fetch|networkerror|load failed/i, 'The wallet cannot read the network just now. Check your connection and try again in a minute.'],
  ['silent', /timed? ?out|timeout|no response|closed before/i, 'The other side did not answer. Try again in a moment, or choose another offer.'],
];
// { kind, text }, or null when the refusal is none of these.
export function tradeRefusal(e){
  const m = String((e && e.message) || e || '');
  for (const [kind, re, text] of RULES) if (re.test(m)) return { kind, text };
  return null;
}
export const TRADE_REFUSALS = Object.freeze(Object.fromEntries(RULES.map(([k, , t]) => [k, t])));

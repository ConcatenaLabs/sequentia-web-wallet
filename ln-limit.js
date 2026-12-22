// The device's daily Lightning payment limit, in the reference unit.
//
// The device signer approves a payment only within what its limit leaves for the day. The limit
// is one value in the reference unit (the unit the node's fee exchange rates are quoted in, the
// price feed's US dollar on the testnet), 1,000 a day (seqln.js DEFAULT_PAYMENT_LIMIT), held in
// each asset at that asset's rate, so it is worth the same in every asset and privileges none.
// The device needs the rates; the wallet gives them from its own feeds (/feerates, and /prices
// for Bitcoin, which the node's table does not list), never from the hosted node. An asset it has
// no rate for is held to 10,000,000 of its own atoms a day.
//
// The limit is what a day's payments can take from a channel when something other than the
// person asks the hosted node to pay: the node is commanded over the network, the device only
// answers it.

export const LN_DAILY_LIMIT_REFERENCE = 1000;
const REFERENCE_ATOMS = 100_000_000;

// The rates the device converts its limit at: { <asset id>: rate, btc: rate }, each in the node's
// convention (reference atoms per 10^8 atoms). `rateOf(hex)` is the node's published rate for an
// asset (or nothing); `btcUsd` Bitcoin's price in the reference unit.
export function lnRatesFor (hexes, rateOf, btcUsd) {
  const out = {};
  for (const h of new Set(hexes || [])) {
    if (!/^[0-9a-f]{64}$/i.test(String(h))) continue;
    const r = Number(rateOf(h));
    if (Number.isSafeInteger(r) && r > 0) out[String(h).toLowerCase()] = r;
  }
  const b = Number(btcUsd);
  if (Number.isFinite(b) && b > 0) out.btc = Math.round(b * 1e8);
  return out;
}

// The daily limit of `limits` (the signer's payment limits, seqln.js) in whole reference units,
// or null when they do not set one in the reference unit (none at all, or the same atoms of
// every asset).
export function lnLimitReference (limits) {
  const l = limits || {};
  if (l.default !== undefined) return null;
  if (l.reference === undefined) return LN_DAILY_LIMIT_REFERENCE;
  const r = Number(l.reference);
  return l.reference !== null && Number.isFinite(r) && r > 0 ? r / REFERENCE_ATOMS : null;
}

// The plain words for a payment the device declined over its limit, or null for any other
// failure. `reference` is the limit in whole reference units (lnLimitReference), null to name no
// figure.
export function lnLimitRefusal (message, reference = LN_DAILY_LIMIT_REFERENCE) {
  if (!/Your device declined|invoice was declined/i.test(String(message || ''))) return null;
  const about = reference != null && Number(reference) > 0
    ? ` (about ${Number(reference).toLocaleString('en-US', { maximumFractionDigits: 2 })} USD a day)` : '';
  return `This payment is over the daily limit your device sets for payments like it${about}. Nothing was sent.`;
}

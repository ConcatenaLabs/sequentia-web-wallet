// Vendored from ConcatenaLabs/sequentia-extension src/psetscope.js at 8b4d275e976aed8d72ec479ad49080d68cf9fa95, unchanged below this line: edit it there, then vendor it again (pset-scope.test.mjs).
// What the approval of a site's transaction says, in either wallet and in either mode.
//
// The facts come from the kit, never from here: `Wollet.signingScope(pset, allowSighash)` reads
// the transaction the signer will sign and the wallet's own records (its coins by outpoint, its
// scripts and blinding keys), refuses what the wallet does not sign, and answers what each of the
// wallet's signatures covers. `Signer.signScoped(wollet, pset, allowSighash, digest)` signs only
// that. This module turns the kit's answer into the approval's rows, so the extension and the web
// wallet say the same thing for the same transaction. Its words carry none of default mode's
// developer words (the web wallet's `forbiddenIn`): an input is "a coin it spends", an output "a
// payment".
//
// Pure: no imports, so the web wallet vendors this file as it is.

export const UNREADABLE = 'this wallet cannot read that transaction, so it signs nothing';

export const SCOPE_WORDS = Object.freeze({
  signature: 'Your signature',
  coin: 'Your coin it spends',
  payment: 'The one payment it covers',
  toYou: 'to this wallet',
  to: (address) => 'to ' + address,
  feePayment: 'network fee',
  note: 'Note',
  youSend: 'You send',
  youReceive: 'You receive',
  fee: 'Network fee',
  feeNotYours: ', paid by the transaction, not from your coins',
  counts: 'What you send and receive here counts only what all of your signatures cover.',
  feeFree: 'not covered by your signature: whoever completes the transaction sets it',
  feeUnknown: 'this wallet cannot tell how much it is or in which asset',
  staysValid: 'It stays valid until you spend this coin: whoever holds it can complete the transaction at any time before that.',
  unopened: 'A payment to this wallet is hidden by a key this wallet does not hold, so it is counted as paid away.',
  otherIssues: 'Another coin in this transaction creates new units of an asset; none of yours are used for it.',
  lockHeight: (h) => 'It cannot be confirmed before block ' + h + '.',
  lockTime: (iso) => 'It cannot be confirmed before ' + iso + '.',
});

// What one signature narrower than "all" leaves free.
export function scopeWords(s) {
  if (s.output != null && s.thisInputOnly) {
    return 'covers only this coin and this one payment. Everything else in the transaction can still change after you sign: other coins and payments can be added, removed or replaced.';
  }
  if (s.output != null) {
    return 'covers every coin in the transaction but only this one payment. The other payments can still change after you sign.';
  }
  return 'covers every payment but only this coin. Other coins can be added to the transaction or taken out after you sign.';
}

/**
 * The approval's rows for the kit's signing scope (`JSON.parse(wollet.signingScope(...))`).
 *
 *   amount(atoms, asset) -> "1.5 GOLD": the wallet's own formatting
 *   address(scriptHex)   -> an address, or null
 *
 * Every amount is absolute; the fee has its own row and is taken out of "You send" when the
 * wallet's coins pay it.
 */
export function approvalLines(scope, { amount, address }) {
  const W = SCOPE_WORDS;
  const rows = [];
  const byIndex = new Map(scope.outputs.map((o) => [o.index, o]));
  for (const s of scope.signed) {
    if (s.sighash === 1) continue;
    rows.push([W.signature, scopeWords(s)]);
    rows.push([W.coin, amount(s.value, s.asset)]);
    if (s.output != null) {
      const o = byIndex.get(s.output);
      const what = o.asset != null && o.value != null ? amount(o.value, o.asset) : 'an amount this wallet cannot see';
      const to = o.fee ? W.feePayment : o.mine ? W.toYou : W.to((address && address(o.script)) || o.script);
      rows.push([W.payment, what + ' ' + to]);
    }
    if (s.thisInputOnly) rows.push([W.note, W.staysValid]);
  }
  if (scope.signed.some((s) => s.sighash !== 1)) rows.push([W.note, W.counts]);

  const d = {};
  for (const [a, v] of Object.entries(scope.balance)) d[a] = BigInt(v);
  const fee = scope.fee ? { asset: scope.fee.asset, atoms: BigInt(scope.fee.value) } : null;
  const yoursPaysFee = fee != null && (d[fee.asset] || 0n) <= -fee.atoms;
  if (yoursPaysFee) d[fee.asset] += fee.atoms;
  const deltas = Object.entries(d).filter(([, v]) => v !== 0n);
  for (const [a, v] of deltas) if (v < 0n) rows.push([W.youSend, amount(-v, a)]);
  for (const [a, v] of deltas) if (v > 0n) rows.push([W.youReceive, amount(v, a)]);
  if (fee) rows.push([W.fee, amount(fee.atoms, fee.asset) + (yoursPaysFee ? '' : W.feeNotYours)]);
  else rows.push([W.fee, scope.feeCovered ? W.feeUnknown : W.feeFree]);

  if (scope.covered.some((n) => byIndex.get(n).mineUnopened)) rows.push([W.note, W.unopened]);
  if (scope.otherIssuances.length) rows.push([W.note, W.otherIssues]);
  if (scope.lockTime) {
    rows.push([W.note, scope.lockTime < 500000000 ? W.lockHeight(scope.lockTime)
      : W.lockTime(new Date(scope.lockTime * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'))]);
  }
  return rows;
}

// The request's `allowSighash` as the kit takes it: a list of names.
export function allowList(allowSighash) {
  if (allowSighash == null || allowSighash === '') return [];
  return (Array.isArray(allowSighash) ? allowSighash : [allowSighash]).map(String);
}

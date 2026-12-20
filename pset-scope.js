// Vendored from ConcatenaLabs/sequentia-extension src/psetscope.js at 44831d6b2564b11015215a1c9a9d2bef19993845, unchanged below this line: edit it there, then vendor it again (pset-scope.test.mjs).
// What the approval of a site's transaction says, in either wallet and in either mode.
//
// The facts come from the kit, never from here: `Wollet.signingScope(pset, allowSighash)` reads
// the transaction the signer will sign, witnesses aside, and the wallet's own records (its coins by
// outpoint, its scripts), refuses what the wallet does not sign with a code, and answers what each
// of the wallet's signatures covers. `Signer.signScoped(wollet, pset, allowSighash, digest)` signs
// only that. This module puts the wallets' words on the kit's answer and on its refusal codes, so
// the extension and the web wallet say the same thing for the same transaction. Its words carry none of default mode's
// developer words (the web wallet's `forbiddenIn`): an input is "a coin it spends", an output "a
// payment".
//
// Pure: no imports, so the web wallet vendors this file as it is.

export const UNREADABLE = 'this wallet cannot read that transaction, so it signs nothing';

// Group an integer's digits in threes with plain spaces (deterministic across locales, exact for BigInt).
export function groupDigits(n) {
  const s = String(n);
  const neg = s.startsWith('-');
  const d = neg ? s.slice(1) : s;
  if (!/^\d+$/.test(d)) return s;
  return (neg ? '-' : '') + d.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function isDataScript(script) {
  return typeof script === 'string' && /^6a([0-9a-f]{2})*$/i.test(script);
}

function readableAddress(script, address) {
  if (!script || typeof address !== 'function') return null;
  const a = address(script);
  if (typeof a !== 'string' || !a || a.startsWith('the script ')) return null;
  return a;
}

export const SCOPE_WORDS = Object.freeze({
  signature: 'Your signature',
  coin: 'Your coin it spends',
  payment: 'The one payment it covers',
  paymentAll: 'Payment',
  dataOutput: 'Data',
  toYou: 'to this wallet',
  to: (address) => 'to ' + address,
  toUnreadable: 'to an address this wallet cannot read',
  toUnspendable: 'to an unspendable data record (cannot be spent)',
  hiddenAmount: 'a hidden amount (amount and asset cannot be read)',
  unreadableAssetAmount: (atoms) => groupDigits(atoms) + ' of the smallest units of an asset this wallet cannot read',
  dataRecord: 'data record (no coins)',
  feePayment: 'network fee',
  note: 'Note',
  youSend: 'You send',
  youReceive: 'You receive',
  fee: 'Network fee',
  feeOf: (amount) => amount + ' for the whole transaction; what your coins pay of it is in You send',
  feeOfReceive: (amount) => amount + ' for the whole transaction; what your coins pay of it comes out of what you receive (You receive is already net of it)',
  feeOfOther: (amount) => amount + ' for the whole transaction; none of it comes out of your balance',
  feeInPayment: (amount) => amount + ' in the one payment your signature covers; whoever completes the transaction can add more',
  counts: 'What you send and receive here counts only what all of your signatures cover.',
  feeFree: 'not covered by your signature: whoever completes the transaction sets it',
  feeNone: 'none: this transaction pays no network fee',
  staysValid: (ticker) => 'It stays valid until this coin is spent: to cancel the order, send all ' + (ticker ? 'your ' + ticker : 'of that asset') + ' to yourself, which spends this coin too.',
  hidden: 'A hidden payment to this wallet is not counted: whoever built this transaction can make it one this wallet can never read or spend.',
  issues: (what) => 'Another coin in this transaction creates ' + what + '; none of yours are used for it.',
  unnamed: (atoms, asset) => groupDigits(atoms) + ' of the smallest units of an asset this wallet has no name for (' + asset.slice(0, 8) + '…)',
  unnamedAsset: (asset) => 'an asset this wallet has no name for (' + asset.slice(0, 8) + '…)',
  lockBlocks: (n, coin) => 'This transaction cannot confirm until ' + n + (n === 1 ? ' block' : ' blocks') + ' after your coin of ' + coin + ' confirmed.',
  lockTime: (span, coin) => 'This transaction cannot confirm until about ' + span + ' after your coin of ' + coin + ' confirmed.',
  lockHeight: (h) => 'It cannot be confirmed until after block ' + h + '.',
  lockUntil: (iso) => 'It cannot be confirmed until after ' + iso + '.',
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
 *   ticker(asset)        -> "GOLD": the asset's name in the wallet's own record, or null when
 *                           the wallet has no record of it
 *
 * Every amount is absolute. You send is everything that leaves the wallet, its part of the fee
 * included; the fee row states the transaction's fee in its asset.
 */
export function approvalLines(scope, { amount, address, ticker }) {
  const W = SCOPE_WORDS;
  const rows = [];
  const outputs = scope.outputs || [];
  const byIndex = new Map(outputs.map((o) => [o.index, o]));
  const covered = new Set(scope.covered || []);
  // The asset's name, or null when the wallet has no record of it (the caller says which).
  const nameOf = (asset) => (ticker && ticker(asset)) || null;
  // An amount in the wallet's own words, or, for an asset with no name, in its smallest units and
  // said so.
  const units = (atoms, asset) => (nameOf(asset) ? amount(atoms, asset) : W.unnamed(String(atoms), asset));
  const toOther = (o) => {
    if (isDataScript(o.script)) return W.toUnspendable;
    const addr = readableAddress(o.script, address);
    return addr ? W.to(addr) : W.toUnreadable;
  };
  for (const s of scope.signed) {
    if (s.sighash !== 1) {
      rows.push([W.signature, scopeWords(s)]);
      rows.push([W.coin, units(s.value, s.asset)]);
      if (s.output != null) {
        const o = byIndex.get(s.output);
        if (o) {
          if (!o.fee && !o.mine && !o.hiddenToWallet && isDataScript(o.script) && o.asset != null && o.value != null && BigInt(o.value) === 0n) {
            rows.push([W.payment, W.dataRecord]);
          } else {
            const what = o.asset != null && o.value != null ? units(o.value, o.asset) : 'a hidden amount';
            const to = o.fee ? W.feePayment : (o.mine || o.hiddenToWallet) ? W.toYou : toOther(o);
            rows.push([W.payment, what + ' ' + to]);
          }
        }
      }
      if (s.thisInputOnly) rows.push([W.note, W.staysValid(nameOf(s.asset))]);
    }
    // A relative lock on the coin: every signature on it commits to its sequence.
    const lock = s.relativeLock;
    if (lock && lock.blocks != null) rows.push([W.note, W.lockBlocks(lock.blocks, units(s.value, s.asset))]);
    if (lock && lock.seconds != null) rows.push([W.note, W.lockTime(span(lock.seconds), units(s.value, s.asset))]);
  }
  if (scope.signed.some((s) => s.sighash !== 1)) rows.push([W.note, W.counts]);

  // What leaves the wallet and what reaches it, each in its asset, as the kit counts them: whatever
  // the wallet's coins pay of the fee is in what leaves it (or already taken out of what it
  // receives). The fee rows say the fee the signatures cover, one row per asset, and never guess
  // who paid it.
  const deltas = Object.entries(scope.balance).map(([a, v]) => [a, BigInt(v)]).filter(([, v]) => v !== 0n);
  const deltaByAsset = new Map(deltas);
  for (const [a, v] of deltas) if (v < 0n) rows.push([W.youSend, units(-v, a)]);
  for (const [a, v] of deltas) if (v > 0n) rows.push([W.youReceive, units(v, a)]);

  // When every output is covered, list each covered non-wallet payment (outputs that neither
  // return to this wallet nor pay the fee) with its amount, asset, and address.
  if (scope.coversAllOutputs) {
    for (const o of outputs) {
      if (!covered.has(o.index) || o.fee || o.mine || o.hiddenToWallet) continue;
      if (isDataScript(o.script) && o.asset != null && o.value != null && BigInt(o.value) === 0n) {
        rows.push([W.dataOutput, W.dataRecord]);
        continue;
      }
      const what = o.asset != null && o.value != null
        ? units(o.value, o.asset)
        : o.asset != null
          ? 'a hidden amount of ' + (nameOf(o.asset) || W.unnamedAsset(o.asset))
          : o.value != null
            ? W.unreadableAssetAmount(o.value)
            : W.hiddenAmount;
      rows.push([W.paymentAll, what + ' ' + toOther(o)]);
    }
  }

  // No fee output among those covered: none at all when the signatures cover every output (nobody
  // can add one), otherwise whoever completes the transaction sets it.
  if (!scope.fees.length) rows.push([W.fee, scope.coversAllOutputs ? W.feeNone : W.feeFree]);
  for (const f of scope.fees) {
    const amt = units(f.value, f.asset);
    let line;
    if (!scope.coversAllOutputs) line = W.feeInPayment(amt);
    else {
      const d = deltaByAsset.get(f.asset) ?? 0n;
      line = d < 0n ? W.feeOf(amt) : d > 0n ? W.feeOfReceive(amt) : W.feeOfOther(amt);
    }
    rows.push([W.fee, line]);
  }

  // Notes only on what the signatures commit to.
  if (outputs.some((o) => o.hiddenToWallet && covered.has(o.index))) rows.push([W.note, W.hidden]);
  for (const i of scope.issuances) {
    const what = i.amount != null ? units(i.amount, i.asset) : 'a hidden amount of ' + (nameOf(i.asset) || W.unnamedAsset(i.asset));
    const token = i.tokenAmount != null && i.tokenAmount !== '0' ? ' and ' + units(i.tokenAmount, i.token) : '';
    rows.push([W.note, W.issues(what + token)]);
  }
  // A lock time is a delay only when a node enforces it: when every signature commits to a sequence
  // that is not final (the kit's lockTimeBinds). Otherwise nothing is said about it.
  if (scope.lockTime && scope.lockTimeBinds) {
    rows.push([W.note, scope.lockTime < 500000000 ? W.lockHeight(scope.lockTime)
      : W.lockUntil(new Date(scope.lockTime * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'))]);
  }
  return rows;
}

// A relative lock's span in plain words, rounded.
function span(seconds) {
  const m = Math.round(seconds / 60);
  if (m < 120) return m + (m === 1 ? ' minute' : ' minutes');
  const h = Math.round(seconds / 3600);
  if (h < 48) return h + ' hours';
  return Math.round(seconds / 86400) + ' days';
}

// The request's `allowSighash` as the kit takes it: a list of names.
export function allowList(allowSighash) {
  if (allowSighash == null || allowSighash === '') return [];
  return (Array.isArray(allowSighash) ? allowSighash : [allowSighash]).map(String);
}

// The wallets' words for the kit's refusal codes (`refusal` as the kit gives it: { code, input,
// sighash, sighashName, name, message }): what a site is told when the wallet signs nothing.
export function refusalWords(refusal) {
  const r = refusal || {};
  const i = r.input, name = r.sighashName, at = `input ${i} asks for a signature with hash type ${name}`;
  switch (r.code) {
    case 'unreadable': return UNREADABLE;
    case 'no-own-input': return 'this wallet holds none of the inputs in that transaction';
    case 'coin-not-held': return `input ${i} spends a coin of this wallet that it does not hold unspent; it signs only coins it holds`;
    case 'witness-utxo-mismatch': return `input ${i} describes this wallet's coin differently from the coin the wallet holds; it signs nothing`;
    case 'issuance-on-own-coin': return `input ${i} would issue an asset with this wallet's coin; this wallet does not sign that for a site`;
    case 'pegin-on-own-coin': return `input ${i} claims this wallet's coin is a peg-in; it signs nothing`;
    case 'sighash-covers-no-output': return `${at}: it would cover none of the outputs, so anyone could send the coin anywhere; this wallet never signs that`;
    case 'sighash-no-output-at-index': return `${at}, and the transaction has no output ${i}: the signature would cover no output; this wallet never signs that`;
    case 'sighash-not-allowed': return `${at}, which the site did not declare (allowSighash: "${name}")`;
    case 'sighash-rangeproof-flag': return `${at} (the rangeproof flag), which this wallet does not sign with`;
    case 'sighash-unsupported': return `${at}, which this wallet does not sign with`;
    case 'sighash-name-covers-no-output': return `allowSighash: "${r.name}" covers no output, and this wallet never signs it`;
    case 'sighash-name-unknown': return `allowSighash: "${r.name}" is not a hash type name (all, single, all|anyonecanpay, single|anyonecanpay)`;
    case 'fee-not-explicit': return `output ${i} is a network fee whose amount this wallet cannot read; it signs nothing`;
    case 'digest-mismatch': return 'the transaction is not the one shown; nothing was signed';
    case 'not-all-signed': return 'this wallet could not sign every coin it showed; nothing was signed';
    default: return String(r.message || UNREADABLE);
  }
}

// The kit's refusal inside an error it threw (its message is JSON `{ refusal }`), or null.
export function kitRefusal(e) {
  try { const j = JSON.parse(String((e && e.message) || e)); return j && j.refusal ? j.refusal : null; } catch { return null; }
}

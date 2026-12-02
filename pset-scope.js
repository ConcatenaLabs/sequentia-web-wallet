// Vendored from ConcatenaLabs/sequentia-extension src/psetscope.js at b9b7637a129da974c0bda449779f5c07773f6cb5, unchanged below this line: edit it there, then vendor it again (pset-scope.test.mjs).
// What each of the wallet's signatures on a site's PSET covers, and what the approval may show.
//
// A signature commits to the parts of the transaction its hash type names, and to nothing else.
// The approval shows the effect of signing, so it counts only what every one of the wallet's
// signatures commits to, and the wallet refuses, before any prompt, a signature whose meaning it
// cannot show:
//
//   all (0x01; absent)        every input and output: signed as asked
//   all|anyonecanpay (0x81)   every output, this input only: signed only when declared
//   single (0x03)             every input, the output at this input's index: declared only
//   single|anyonecanpay (0x83) this input and the output at its index: declared only
//   none, none|anyonecanpay   no output at all: never, declared or not
//   single with no output at the input's index: commits to no output: never
//   the Elements rangeproof flag (0x40), "default" (0x00) on a key this wallet signs with
//   (segwit v0), and every other value: types the wallet does not sign with
//
// "Declared" is the request's `allowSighash`: one name, or a list of names, spelt as the kit
// spells them (`signTapscript`'s `allowSighash`). The hash type is the one the kit's parsed PSET
// carries for the input (`PsetInput.sighash()`), read from the same object the signer signs.
//
// Pure: no imports, so the web wallet vendors this file as it is.

export const UNREADABLE = 'this wallet cannot read that transaction, so it signs nothing';
export const NOTHING_OF_YOURS = 'this wallet holds none of the inputs in that transaction';

// The kit's names (lwk_signer `sighash_name`) and their values.
const NAMES = {
  all: 0x01, none: 0x02, single: 0x03,
  'all|anyonecanpay': 0x81, 'none|anyonecanpay': 0x82, 'single|anyonecanpay': 0x83,
};
const NAME_OF = Object.fromEntries(Object.entries(NAMES).map(([k, v]) => [v, k]));

export function sighashName(t) {
  return NAME_OF[t] || ('0x' + Number(t).toString(16).padStart(2, '0'));
}

// The request's `allowSighash` as the set of values it declares. "all" needs no declaring; a
// name for "none" is refused here, since nothing would sign it.
export function readAllow(allowSighash) {
  const allow = new Set();
  if (allowSighash == null || allowSighash === '') return allow;
  const list = Array.isArray(allowSighash) ? allowSighash : [allowSighash];
  for (const raw of list) {
    const name = String(raw).trim().toLowerCase();
    if (!(name in NAMES)) {
      throw new Error(`allowSighash: "${raw}" is not a hash type name (all, single, all|anyonecanpay, single|anyonecanpay)`);
    }
    if ((NAMES[name] & 0x1f) === 0x02) {
      throw new Error(`allowSighash: "${name}" covers no output, and this wallet never signs it`);
    }
    allow.add(NAMES[name]);
  }
  return allow;
}

// Why one input's hash type is refused, or null when the wallet signs it.
function refusal(i, t, nOut, allow) {
  const at = `input ${i} asks for a signature with hash type ${sighashName(t)}`;
  if (!Number.isInteger(t) || t < 0 || t > 0xff || (t & ~0xc3) !== 0 || ![1, 2, 3].includes(t & 0x1f)) {
    return `${at}, which this wallet does not sign with`;
  }
  if ((t & 0x1f) === 0x02) return `${at}: it would cover none of the outputs, so anyone could send the coin anywhere; this wallet never signs that`;
  if (t & 0x40) return `${at} (the rangeproof flag), which this wallet does not sign with`;
  if ((t & 0x1f) === 0x03 && i >= nOut) return `${at}, and the transaction has no output ${i}: the signature would cover no output; this wallet never signs that`;
  if (t !== 0x01 && !allow.has(t)) return `${at}, which the site did not declare (allowSighash: "${sighashName(t)}")`;
  return null;
}

/**
 * The plan of a signature over a site's PSET, or a refusal (an Error) before any prompt.
 *
 *   inputs   [{ mine, asset, atoms, blinded }]  the PSET read with only the wallet's own key
 *            origins on it, so `mine` is exactly an input the signer signs
 *   outputs  [{ mine, asset, atoms, fee, script }]
 *   sighash  the kit's hash type per input (`PsetInput.sighash()`, 1 when absent)
 *   allow    the declared set (`readAllow`)
 *
 * Returns { signed: [{ index, sighash, name, outputs: 'all' | [index], inputs: 'all' | 'this' }],
 *   covered: [output index], narrow, readable, deltas: { asset: BigInt }, fee: { asset, atoms } |
 *   null, feeCovered, feeAssetKnown, scope: [{ index, input, output }] }. `readable` is false when an
 *   amount the plan needs is blinded; the caller may then read the balances another way only when
 *   every signature covers everything (`narrow` false), and otherwise refuses with UNREADABLE.
 */
export function scopePlan({ inputs, outputs, sighash, allow = new Set() }) {
  if (!Array.isArray(inputs) || !Array.isArray(outputs) || !Array.isArray(sighash) || sighash.length !== inputs.length) {
    throw new Error(UNREADABLE);
  }
  const signed = [];
  for (const [i, inp] of inputs.entries()) {
    if (!inp.mine) continue;
    const t = Number(sighash[i]);
    const why = refusal(i, t, outputs.length, allow);
    if (why) throw new Error(why);
    const base = t & 0x1f;
    signed.push({
      index: i, sighash: t, name: sighashName(t),
      outputs: base === 0x03 ? [i] : 'all',
      inputs: t & 0x80 ? 'this' : 'all',
    });
  }
  if (!signed.length) throw new Error(NOTHING_OF_YOURS);

  // What every one of the wallet's signatures covers.
  let covered = outputs.map((_, n) => n);
  for (const s of signed) if (s.outputs !== 'all') covered = covered.filter((n) => s.outputs.includes(n));
  const narrow = signed.some((s) => s.sighash !== 0x01);

  const known = (x) => x && x.asset != null && x.atoms != null && !x.blinded;
  const readable = signed.every((s) => known(inputs[s.index])) && covered.every((n) => known(outputs[n]));

  const deltas = {};
  if (readable) {
    for (const s of signed) {
      const inp = inputs[s.index];
      deltas[inp.asset] = (deltas[inp.asset] || 0n) - BigInt(inp.atoms);
    }
    for (const n of covered) {
      const o = outputs[n];
      if (!o.mine || o.fee) continue;
      deltas[o.asset] = (deltas[o.asset] || 0n) + BigInt(o.atoms);
    }
    for (const k of Object.keys(deltas)) if (deltas[k] === 0n) delete deltas[k];
  }
  const feeAt = outputs.findIndex((o) => o.fee);
  const feeOut = feeAt >= 0 ? outputs[feeAt] : null;
  const feeCovered = feeAt >= 0 && covered.includes(feeAt);
  const feeAssetKnown = !!(feeOut && feeOut.asset != null && feeOut.atoms != null);
  const fee = feeCovered && feeAssetKnown ? { asset: feeOut.asset, atoms: BigInt(feeOut.atoms) } : null;
  const scope = signed.filter((s) => s.outputs !== 'all' || s.inputs !== 'all').map((s) => ({
    index: s.index,
    name: s.name,
    input: inputs[s.index],
    output: s.outputs === 'all' ? null : { index: s.outputs[0], ...outputs[s.outputs[0]] },
    otherInputsFree: s.inputs === 'this',
    otherOutputsFree: s.outputs !== 'all',
  }));
  return { signed, covered, narrow, readable, deltas, fee, feeCovered, feeAssetKnown, scope };
}

// A plan as one string, to tell the plan the approval showed from the one the signer meets.
export function planKey(plan) {
  return JSON.stringify({
    signed: plan.signed.map((s) => [s.index, s.sighash]),
    covered: plan.covered,
    deltas: Object.entries(plan.deltas).sort().map(([k, v]) => [k, String(v)]),
    fee: plan.fee ? [plan.fee.asset, String(plan.fee.atoms)] : null,
  });
}

// The words the approval shows, in either wallet and in either mode: plain words, none of
// default mode's developer words (the web wallet's `forbiddenIn`). An input is "a coin it
// spends", an output "a payment".
export const SCOPE_WORDS = Object.freeze({
  signature: 'Your signature',
  coin: 'Your coin it spends',
  payment: 'The one payment it covers',
  toYou: 'to this wallet',
  to: (address) => 'to ' + address,
  feePayment: 'network fee',
  counts: 'What you pay and receive here counts only what all of your signatures cover.',
  feeFree: 'not covered by your signature: whoever completes the transaction sets it',
  feeUnknown: 'this wallet cannot tell which asset pays it',
});

// What one signature narrower than "all" leaves free, in those words.
export function scopeWords(s) {
  if (s.otherOutputsFree && s.otherInputsFree) {
    return 'covers only this coin and this one payment. Everything else in the transaction can still change after you sign: other coins and payments can be added, removed or replaced.';
  }
  if (s.otherOutputsFree) {
    return 'covers every coin in the transaction but only this one payment. The other payments can still change after you sign.';
  }
  return 'covers every payment but only this coin. Other coins can be added to the transaction or taken out after you sign.';
}

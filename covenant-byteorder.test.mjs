// BYTE-ORDER regression tests for the covenant PLACE path (and the fill host seam).
//
// THE BUG: placeCovenant fed planPlaceOrder the DISPLAY-hex asset ids the UI holds, but the
// covenant leaf bakes the ids in INTERNAL byte order (what on-chain introspection compares, and
// what the relay convention requires in CovenantTerms: pair = display, terms = internal). A
// display-order leaf derives an spk the relay watcher (Go expectFromTerms), the settler, and
// consensus itself can never match — every wallet-placed covenant was unfillable/ghost-held.
//
// These tests pin, against the SAME Go/Python golden vector as covenant.test.mjs
// (seqdex/daemon/pkg/covenant/leaf_test.go fixedOrder: asset_a = bytes 0..31,
// asset_b = bytes 32..63, rate 3/7, min_lot 5e8, maker_prog 0x11*32, expiry 400,
// maker_x 0x22*32, NUMS internal key):
//   (a) the place path fed DISPLAY ids now derives the INTERNAL-order golden spk, and the
//       CovenantTerms it posts carry internal-order asset_a/asset_b (the seeder's proven idiom);
//   (b) a LEGACY record (no idsInternal marker) still re-derives the OLD display-order taptree
//       byte-for-byte — its refund/cancel depends on reproducing the buggy derivation;
//   (c) a NEW record (idsInternal: true) re-derives the internal-order spk;
//   (d) the fill host seam flips the recipe's internal-order ids to DISPLAY for coin selection +
//       the wasm assembler, without touching the consensus leaf/control-block bytes.
//
// Run: node covenant-byteorder.test.mjs

import { planPlaceOrder, buildCovenantTerms, planFillFromMatched, __test__ as covOrderTest } from './covenant-order.js';
import { bytesToHex, deriveTaptree, deriveLegacyTaptree, deriveTaptreeForSpk, hexToBytes, orderFromTerms, serializeExplicitTx } from './covenant.js';
import { makeCovenantHooks, revHexStr, chainOf } from './covenant-fill-host.js';

// swap.js reads `localStorage` at module load; a no-op shim is all the import needs.
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { __test__: swapTest } = await import('./swap.js');
const { revHex, covenantDerivationIds, covenantLocksAsset, orderFromPlaced, isLegacyPlacedRecord, isGen2PlacedRecord } = swapTest;

let fails = 0;
function check(name, got, want){
  if (got !== want){ fails++; console.error(`FAIL ${name}\n  got  ${got}\n  want ${want}`); }
  else console.log(`ok   ${name}`);
}
function ok(name, cond, msg){ if (cond) console.log(`ok   ${name}`); else { fails++; console.error(`FAIL ${name}: ${msg||''}`); } }

// --- the golden fixture, in BOTH byte orders --------------------------------
const A_INTERNAL = bytesToHex(Uint8Array.from({length:32},(_,i)=>i));      // leaf_test.go asset_a
const B_INTERNAL = bytesToHex(Uint8Array.from({length:32},(_,i)=>32+i));   // leaf_test.go asset_b
const A_DISPLAY = revHex(A_INTERNAL);   // what the UI/wallet/registry hold
const B_DISPLAY = revHex(B_INTERNAL);
// The Go golden spk (leaf_test.go, pinned by covenant.test.mjs) — derived from INTERNAL ids + issuance guard.
const GOLD_SPK = '5120e2efa7e374b19b18b9ec28957013aa2dd746e581e2ba83e850607e0f8f45f15d';
// The pre-issuance-guard internal-order spk — pinned so legacy refunds can never drift.
const PRE_GUARD_SPK = '5120b22544534c99090050a06eece12231a2321f4144661ab3964408d5780821afaa';
// The spk the OLD buggy place path derived (same fixture, DISPLAY-order ids, pre-issuance-guard).
const LEGACY_SPK = '5120a341bed2f0f11047494999730a05c06e2fac29576638aa6b95e4b4267d77468b';

const FIXED = { sellAtoms: 90n*100000000n, rateNum: 3n, rateDen: 7n, minLot: 500000000n,
                expiryLocktime: 400, makerProg: '11'.repeat(32), makerX: '22'.repeat(32) };

// --- revHex is a byte reversal (involution, txid convention) ----------------
check('revhex_reverses', revHex('001122'), '221100');
check('revhex_involution', revHex(revHex(A_DISPLAY)), A_DISPLAY);
check('revhex_matches_host_copy', revHexStr(A_INTERNAL), revHex(A_INTERNAL));
// The kit's extInt() answers the Chain enum's number (0 External, 1 Internal); a change coin must
// be signed on the internal chain, or the fill is refused as a wrong derivation.
check('chain_internal_number', chainOf({ extInt: () => 1 }), 1);
check('chain_external_number', chainOf({ extInt: () => 0 }), 0);
check('chain_internal_name', chainOf({ extInt: () => 'Internal' }), 1);
check('chain_external_name', chainOf({ extInt: () => 'External' }), 0);
check('chain_absent', chainOf({}), 0);

// --- (a) place path: DISPLAY ids in -> INTERNAL golden derivation out -------
{
  // Exactly what placeCovenant now builds: display ids through the conversion boundary.
  const plan = planPlaceOrder({ ...covenantDerivationIds(A_DISPLAY, B_DISPLAY, true), ...FIXED });
  check('place_display_in_golden_spk_out', plan.spkHex, GOLD_SPK);

  // Byte-identical to the seeder's proven idiom: internal ids fed directly.
  const seeder = planPlaceOrder({ assetA: A_INTERNAL, assetB: B_INTERNAL, ...FIXED });
  check('place_equals_seeder_derivation', plan.spkHex, seeder.spkHex);
  check('place_fill_leaf_equals_seeder', bytesToHex(plan.tap.fillLeaf), bytesToHex(seeder.tap.fillLeaf));
  check('place_ctrl_block_equals_seeder', bytesToHex(plan.tap.controlBlock), bytesToHex(seeder.tap.controlBlock));

  // The CovenantTerms the wallet posts now carry INTERNAL-order ids (the relay contract the Go
  // watcher reverseHex()es back to display).
  const ct = buildCovenantTerms(plan.order, 'ab'.repeat(32), 0, plan.tap);
  check('terms_asset_a_internal', ct.asset_a, A_INTERNAL);
  check('terms_asset_b_internal', ct.asset_b, B_INTERNAL);
  check('terms_asset_a_is_rev_of_display', ct.asset_a, revHex(A_DISPLAY));
}

// --- (b) LEGACY records (display-order and pre-guard internal-order): refund-compatible --
{
  const rec = { pay: A_DISPLAY, receive: B_DISPLAY };   // pre-fix record shape: no idsInternal
  const ids = covenantDerivationIds(rec.pay, rec.receive, !!rec.idsInternal);
  check('legacy_ids_stay_display_a', ids.assetA, A_DISPLAY);
  check('legacy_ids_stay_display_b', ids.assetB, B_DISPLAY);
  const legOrder = { ...ids, ...FIXED, makerVer: 1, legacyFillLeaf: true };
  const legTap = deriveLegacyTaptree(legOrder);
  check('legacy_rec_rederives_old_spk', bytesToHex(legTap.scriptPubKey), LEGACY_SPK);
  const refund = covOrderTest.planRefund(legOrder, { txid: 'cd'.repeat(32), vout: 0, locked: FIXED.sellAtoms });
  check('legacy_refund_spk_unchanged', refund.covenantSpkHex, LEGACY_SPK);

  const preGuardOrder = { ...covenantDerivationIds(A_DISPLAY, B_DISPLAY, true), ...FIXED, makerVer: 1, legacyFillLeaf: true };
  const preGuardRefund = covOrderTest.planRefund(preGuardOrder, { txid: 'cd'.repeat(32), vout: 0, locked: FIXED.sellAtoms });
  check('pre_guard_refund_spk_unchanged', preGuardRefund.covenantSpkHex, PRE_GUARD_SPK);
}

// --- (c) NEW record (idsInternal: true): internal-order derivation ----------
{
  const rec = { pay: A_DISPLAY, receive: B_DISPLAY, idsInternal: true };
  const plan = planPlaceOrder({ ...covenantDerivationIds(rec.pay, rec.receive, !!rec.idsInternal), ...FIXED });
  check('new_rec_rederives_internal_spk', plan.spkHex, GOLD_SPK);
  const refund = covOrderTest.planRefund(plan.order, { txid: 'cd'.repeat(32), vout: 0, locked: FIXED.sellAtoms });
  check('new_refund_spk_internal', refund.covenantSpkHex, GOLD_SPK);
  // ...and the two generations really are different covenants (the whole point of the marker).
  ok('generations_differ', GOLD_SPK !== LEGACY_SPK, 'legacy and internal derivations must differ');
}

// --- W5 guard convention: expected id passed in the terms' (internal) order --
{
  // Mirrors peggedCovenantLocksSbtc/isPeggedFillToRedeem: terms internal, registry display.
  check('locks_guard_internal_order', String(covenantLocksAsset({ covenant: { asset_a: A_INTERNAL } }, revHex(A_DISPLAY))), 'true');
  check('locks_guard_rejects_display_mixup', String(covenantLocksAsset({ covenant: { asset_a: A_INTERNAL } }, A_DISPLAY)), 'false');
}

// --- (d) fill host seam: internal recipe ids -> DISPLAY wasm/coin-selection --
{
  // End-to-end: relay CovenantTerms (internal, as the seeder posts) -> planFillFromMatched ->
  // makeCovenantHooks.buildCovenantFillTx. The wallet's UTXOs and the wasm assembler speak
  // DISPLAY hex; the consensus leaf/control-block bytes must pass through untouched.
  const plan = planPlaceOrder({ assetA: A_INTERNAL, assetB: B_INTERNAL, ...FIXED });
  const ct = buildCovenantTerms(plan.order, 'ab'.repeat(32), 1, plan.tap);
  const matched = { offer_id: 'o1', resting_is_covenant: true, covenant: ct,
                    covenant_locked: String(FIXED.sellAtoms), fill_base_amount: String(FIXED.sellAtoms) };
  const recipe = planFillFromMatched(matched, plan.spkHex);
  check('recipe_credit_asset_internal', recipe.creditAsset, B_INTERNAL);   // recipe stays terms-order

  const FEE_DISPLAY = 'cc'.repeat(32);
  const mkUtxo = (assetDisp, value, txid, vout, idx) => ({
    unblinded: () => ({ asset: () => ({ toString: () => assetDisp }), value: () => value }),
    outpoint: () => ({ txid: () => ({ toString: () => txid }), vout: () => vout }),
    scriptPubkey: () => ({ toString: () => '0014' + 'ab'.repeat(20) }),
    extInt: () => 'External',
    wildcardIndex: () => idx,
  });
  let captured = null;
  const hooks = makeCovenantHooks({
    wasm: { buildCovenantFillTx: (full) => { captured = full; return { rawHex: 'aa', txid: 't' }; } },
    wollet: { utxos: () => [ mkUtxo(B_DISPLAY, 10n**12n, '11'.repeat(32), 0, 0),
                             mkUtxo(FEE_DISPLAY, 10n**9n, '22'.repeat(32), 1, 1) ],
              address: () => ({ address: () => ({ toString: () => 'addr' }) }) },
    network: null, mnemonic: 'x', esploraFetch: async () => { throw new Error('unused'); },
    receiveAddress: () => 'addr', fee: { asset: FEE_DISPLAY, atoms: 1000n },
  });
  await hooks.buildCovenantFillTx(recipe);
  ok('seam_called_wasm', captured !== null, 'wasm assembler must be called');
  check('seam_credit_asset_display', captured.creditAsset, B_DISPLAY);
  check('seam_covenant_asset_display', captured.covenantAsset, A_DISPLAY);
  check('seam_funding_selected_by_display', String(captured.takerFundingUtxos.length), '2');
  ok('seam_funds_credit_in_display', captured.takerFundingUtxos.some(u => u.asset === B_DISPLAY), 'credit funded from display-keyed utxos');
  ok('seam_funds_fee_in_display', captured.takerFundingUtxos.some(u => u.asset === FEE_DISPLAY), 'fee funded from display-keyed utxos');
  // NO double reversal: the consensus bytes are the golden ones, untouched.
  check('seam_leaf_untouched', captured.fillLeafHex, bytesToHex(plan.tap.fillLeaf));
  check('seam_ctrl_untouched', captured.controlBlockHex, bytesToHex(plan.tap.controlBlock));
}

// --- (e) orderFromPlaced & planRefund across Gen 0 (all-or-nothing + minLot), Gen 1, Gen 2 --
{
  const payout = { program: FIXED.makerProg, internalKey: FIXED.makerX };
  const sell = 5000n, recv = 7n;
  const { rateNum, rateDen } = { rateNum: 7n, rateDen: 5000n };
  const minLotStd = 5n; // 5000 / 1000
  const baseRec = { pay: A_DISPLAY, receive: B_DISPLAY, sellAtoms: String(sell), recvAtoms: String(recv), expiry: 400, makerIndex: 0 };

  // Gen 0 earliest (display-order ids, pre-guard leaf, minLot = sellAtoms)
  const g0aOrder = { assetA: A_DISPLAY, assetB: B_DISPLAY, rateNum, rateDen, minLot: sell, makerProg: payout.program, makerVer: 1, expiryLocktime: 400, makerX: payout.internalKey };
  const g0aTap = deriveLegacyTaptree(g0aOrder);
  const g0aRec = { ...baseRec, spkHex: bytesToHex(g0aTap.scriptPubKey) };
  const g0aBuilt = orderFromPlaced(g0aRec, payout);
  ok('orderFromPlaced_gen0_allornothing_legacy', g0aBuilt.order.legacyFillLeaf === true && g0aBuilt.order.minLot === sell);
  const g0aRef = covOrderTest.planRefund(g0aBuilt.order, { txid: 'cd'.repeat(32), vout: 0, locked: sell, spkHex: g0aRec.spkHex });
  check('gen0_allornothing_refund_cb', g0aRef.controlBlockHex, bytesToHex(g0aTap.refundControlBlock));
  ok('gen0_is_legacy_record', isLegacyPlacedRecord(g0aRec) === true);

  // Gen 0 standard (display-order ids, pre-guard leaf, minLot = sellAtoms/1000)
  const g0bOrder = { ...g0aOrder, minLot: minLotStd };
  const g0bTap = deriveLegacyTaptree(g0bOrder);
  const g0bRec = { ...baseRec, spkHex: bytesToHex(g0bTap.scriptPubKey) };
  const g0bBuilt = orderFromPlaced(g0bRec, payout);
  ok('orderFromPlaced_gen0_std_legacy', g0bBuilt.order.legacyFillLeaf === true && g0bBuilt.order.minLot === minLotStd);
  const g0bRef = covOrderTest.planRefund(g0bBuilt.order, { txid: 'cd'.repeat(32), vout: 0, locked: sell, spkHex: g0bRec.spkHex });
  check('gen0_std_refund_cb', g0bRef.controlBlockHex, bytesToHex(g0bTap.refundControlBlock));

  // Gen 1 (internal-order ids, pre-guard leaf, NO legacyFillLeaf stored in record)
  const g1Order = { assetA: A_INTERNAL, assetB: B_INTERNAL, rateNum, rateDen, minLot: minLotStd, makerProg: payout.program, makerVer: 1, expiryLocktime: 400, makerX: payout.internalKey };
  const g1Tap = deriveLegacyTaptree(g1Order);
  const g1Rec = { ...baseRec, idsInternal: true, spkHex: bytesToHex(g1Tap.scriptPubKey) };
  const g1Built = orderFromPlaced(g1Rec, payout);
  ok('orderFromPlaced_gen1_legacy', g1Built.order.legacyFillLeaf === true);
  ok('isLegacyPlacedRecord_gen1', isLegacyPlacedRecord(g1Rec, payout) === true && isGen2PlacedRecord(g1Rec, payout) === false);
  ok('isLegacyPlacedRecord_no_signer_safe', isLegacyPlacedRecord(g1Rec) === false && isGen2PlacedRecord(g1Rec) === false);
  const g1Ref = covOrderTest.planRefund(g1Built.order, { txid: 'cd'.repeat(32), vout: 0, locked: sell, spkHex: g1Rec.spkHex });
  check('gen1_refund_cb', g1Ref.controlBlockHex, bytesToHex(g1Tap.refundControlBlock));
  // Auto-detection via utxo.spkHex works even without caller setting legacyFillLeaf (extension/connect seam)
  const g1AutoRef = covOrderTest.planRefund(g1Order, { txid: 'cd'.repeat(32), vout: 0, locked: sell, spkHex: g1Rec.spkHex });
  check('gen1_auto_refund_cb', g1AutoRef.controlBlockHex, bytesToHex(g1Tap.refundControlBlock));

  // Gen 2 (internal-order ids, guarded leaf)
  const g2Tap = deriveTaptree(g1Order);
  const g2Rec = { ...baseRec, idsInternal: true, spkHex: bytesToHex(g2Tap.scriptPubKey) };
  const g2Built = orderFromPlaced(g2Rec, payout);
  ok('orderFromPlaced_gen2_guarded', !g2Built.order.legacyFillLeaf);
  ok('isGen2PlacedRecord_gen2', isLegacyPlacedRecord(g2Rec, payout) === false && isGen2PlacedRecord(g2Rec, payout) === true);
  const g2Ref = covOrderTest.planRefund(g2Built.order, { txid: 'cd'.repeat(32), vout: 0, locked: sell, spkHex: g2Rec.spkHex });
  check('gen2_refund_cb', g2Ref.controlBlockHex, bytesToHex(g2Tap.refundControlBlock));
  ok('gen1_and_gen2_refund_cb_differ', g1Ref.controlBlockHex !== g2Ref.controlBlockHex);

  // Maker's own non-NUMS order remains refundable when spkHex is supplied
  const nonNumsOrder = { ...g1Order, internalKey: FIXED.makerX };
  const nonNumsTap = deriveTaptree(nonNumsOrder);
  const nonNumsRef = covOrderTest.planRefund(nonNumsOrder, { txid: 'cd'.repeat(32), vout: 0, locked: sell, spkHex: bytesToHex(nonNumsTap.scriptPubKey) });
  check('non_nums_refund_cb', nonNumsRef.controlBlockHex, bytesToHex(nonNumsTap.refundControlBlock));

  // Tampered or missing spkHex must fail closed
  let threwTampered = false;
  try { orderFromPlaced({ ...g2Rec, spkHex: '5120' + 'ff'.repeat(32) }, payout); } catch { threwTampered = true; }
  ok('orderFromPlaced_rejects_tampered_spk', threwTampered);
  let threwMissing = false;
  try { orderFromPlaced({ ...baseRec, idsInternal: true }, payout); } catch { threwMissing = true; }
  ok('orderFromPlaced_rejects_missing_spk', threwMissing);

  // Validation hardening checks in covenant.js and covenant-order.js
  const mustThrow = (name, fn, re) => {
    let msg = '';
    try { fn(); } catch (e) { msg = String((e && e.message) || e); }
    ok(name, re.test(msg), `got ${JSON.stringify(msg)}, expected ${re}`);
  };
  mustThrow('hexToBytes_rejects_nonhex', () => hexToBytes('zz00'), /invalid hex/i);
  check('orderFromTerms_preserves_ver0', String(orderFromTerms({ maker_prog_ver: 0 }).makerVer), '0');
  mustThrow('serializeExplicitTx_rejects_issuance_vout_flag',
    () => serializeExplicitTx(2, [{ txid: '11'.repeat(32), vout: 0x80000000 }], [], 0),
    /invalid outpoint vout/i);
  mustThrow('serializeExplicitTx_rejects_pegin_vout_flag',
    () => serializeExplicitTx(2, [{ txid: '11'.repeat(32), vout: 0x40000000 }], [], 0),
    /invalid outpoint vout/i);
  mustThrow('serializeExplicitTx_rejects_short_txid',
    () => serializeExplicitTx(2, [{ txid: '11'.repeat(31), vout: 0 }], [], 0),
    /txid length/i);
  mustThrow('serializeExplicitTx_rejects_null_vout',
    () => serializeExplicitTx(2, [{ txid: '11'.repeat(32), vout: null }], [], 0),
    /invalid outpoint vout/i);
  mustThrow('planRefund_rejects_null_vout',
    () => covOrderTest.planRefund(g2Built.order, { txid: '11'.repeat(32), vout: null, locked: 1000n, spkHex: g2Rec.spkHex }),
    /invalid refund outpoint vout/i);
  mustThrow('planRefund_rejects_pegin_vout',
    () => covOrderTest.planRefund(g2Built.order, { txid: '11'.repeat(32), vout: 0x40000000, locked: 1000n, spkHex: g2Rec.spkHex }),
    /invalid refund outpoint vout/i);
  mustThrow('planRefund_rejects_issuance_vout',
    () => covOrderTest.planRefund(g2Built.order, { txid: '11'.repeat(32), vout: 0x80000000, locked: 1000n, spkHex: g2Rec.spkHex }),
    /invalid refund outpoint vout/i);
  mustThrow('deriveTaptreeForSpk_rejects_non_nums',
    () => deriveTaptreeForSpk({ ...g1Order, internalKey: FIXED.makerX }, bytesToHex(nonNumsTap.scriptPubKey)),
    /NUMS/i);

  // settleFill must fail closed when hooks.fetchUtxoSpk rejects or returns null/empty.
  const { settleFill } = await import('./covenant-order.js');
  const dummyMatched = {
    offer_id: 'test-offer',
    fill_amount: '1000',
    covenant: {
      covenant_txid: '11'.repeat(32), covenant_vout: 0,
      asset_a: g1Order.assetA, asset_b: g1Order.assetB,
      rate_num: '9', rate_den: '10', min_lot: '1000',
      maker_prog: FIXED.makerProg, maker_prog_ver: 1,
      expiry_locktime: 100, maker_x: FIXED.makerX,
      internal_key: '50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0',
    },
  };
  let errThrow = '';
  try {
    await settleFill(dummyMatched, { fetchUtxoSpk: async () => { throw new Error('esplora down'); } });
  } catch (e) { errThrow = String((e && e.message) || e); }
  ok('settleFill_fails_closed_on_fetchUtxoSpk_throw', /could not verify covenant output on-chain/i.test(errThrow), errThrow);
  let errNull = '';
  try {
    await settleFill(dummyMatched, { fetchUtxoSpk: async () => null });
  } catch (e) { errNull = String((e && e.message) || e); }
  ok('settleFill_fails_closed_on_fetchUtxoSpk_null', /could not verify covenant output on-chain/i.test(errNull), errNull);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);

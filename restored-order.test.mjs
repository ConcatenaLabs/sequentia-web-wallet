import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(new URL('./swap.js', import.meta.url), 'utf8');
test('empty pre-sync pass permits immediate history scan, then enforces cooldown', async () => {
  let spends = [], scans = 0, rebuilt = 0, now = 1000000;
  const ctx = vm.createContext({ Date: { now: () => now }, ownSpendTxids: () => spends,
    restoreArchived: async () => 0, restoreFromNotes: async () => { scans++; if (spends.length) rebuilt++; return spends.length; },
    devModeNow: () => false, renderMyOrders: () => {}, console, _signerGen: 0 });
  vm.runInContext('const LOST_SCAN_MS = 600000; let _lostLocks=[], _lostScanAt=0, _lostScanning=false, _lostHadSpends=false;\n' +
    src.slice(src.indexOf('export async function scanLostOrders('), src.indexOf('function lostRowsHtml(')).replace('export ', ''), ctx);
  await ctx.scanLostOrders();
  assert.equal(scans, 1); assert.equal(rebuilt, 0);
  spends = [{ txid: 'funding' }];
  await ctx.scanLostOrders();
  assert.equal(scans, 2); assert.equal(rebuilt, 1);
  await ctx.scanLostOrders(); assert.equal(scans, 2);
  now += 600000; await ctx.scanLostOrders(); assert.equal(scans, 3);
});
test('unlisted restored row shows price, listing action and wired cancellation', () => {
  const start = src.indexOf('if (!r.posted && !r.delisted && canList && locked) return');
  assert.ok(start >= 0, 'unlisted row template present');
  const template = src.slice(src.indexOf('`', start), src.indexOf('`;', start) + 1);
  const row = vm.runInNewContext(template, { relayDown: false, wantText: ' · want 9 B', r: { offerId: 'restored', recvAtoms: '9' }, rest: 10n,
    give: { ticker: 'A' }, want: { ticker: 'B' }, esc: String, C: { fmtAtoms: String } });
  assert.match(row, /want 9 B/); assert.match(row, /List it/); assert.match(row, /swcancel.*data-id="restored">Cancel/);
  assert.match(src, /host.querySelectorAll\('\.swcancel'\)/);
});
test('Cancel on a rebuilt locked order confirms, delists and preserves the refund record', async () => {
  const rec = { offerId: 'restored', posted: true, covTxid: 'funding', covVout: 0, pay: 'asset', expiry: 999 };
  const button = { dataset: { id: rec.offerId } };
  let cancelled, saved = 0, rendered = 0;
  const start = src.indexOf("host.querySelectorAll('.swcancel').forEach");
  const end = src.indexOf('\n}\n', start);
  vm.runInNewContext(src.slice(start, end), {
    host: { querySelectorAll: () => [button] }, PLACED: [rec], gen: 0, _signerGen: 0,
    covTipNow: async () => ({ height: 1 }), lockState: () => ({ known: true, open: false, until: 'expiry' }),
    confirmDelist: async () => true, seqob: { signAndCancel: async id => { cancelled = id; } },
    makerPriv: () => 'key', savePlaced: () => saved++, renderSwap: () => rendered++, esc: String,
    C: { assetMeta: () => ({ ticker: 'A' }), toast: () => {}, prettyErr: String }
  });
  await button.onclick();
  assert.equal(cancelled, 'restored'); assert.equal(rec.delisted, true);
  assert.equal(rec.covTxid, 'funding'); assert.equal(saved, 1); assert.equal(rendered, 1);
});
test('a restored record adopts the listed outpoint identity for Cancel', () => {
  const rec = { offerId: 'new-local-id', covTxid: 'funding', covVout: 2, posted: false, pay: 'A', receive: 'B', sellAtoms: '10', recvAtoms: '9' };
  const orders = [{ offer_id: 'book-id', offer_asset: 'A', want_asset: 'B', offer_amount: '10', want_amount: '9', covenant: { covenant_txid: 'funding', covenant_vout: 2 } }];
  let saved = 0;
  const status = { 'new-local-id': { active: 5n } };
  const start = src.indexOf('  let matchedRestored = false;');
  const end = src.indexOf('  const relayIds', start);
  vm.runInNewContext(src.slice(start, end), { _ordStatus: status, PLACED: [rec], orders, savePlaced: () => saved++ });
  assert.equal(rec.offerId, 'book-id'); assert.equal(rec.posted, true); assert.equal(saved, 1);
  assert.equal(status['book-id'].active, 5n); assert.equal(status['new-local-id'], undefined);
});

test('partial local records omit invalid wanted amounts', () => {
  const start = src.indexOf('    const wantText =');
  const end = src.indexOf(';', start) + 1;
  for (const recvAtoms of [undefined, null, '1.5', 'bad', '-1', '9']) {
    const text = vm.runInNewContext(src.slice(start, end) + '\nwantText', { r: { recvAtoms }, want: { ticker: 'B' }, esc: String, C: { fmtAtoms: String } });
    assert.equal(text, recvAtoms === '9' ? ' · want 9 B' : '');
  }
});
test('mismatched book terms cannot replace local identity', () => {
  const start = src.indexOf('  let matchedRestored = false;');
  const code = src.slice(start, src.indexOf('  const relayIds', start));
  for (const mismatch of [{offer_asset:'X'}, {want_asset:'X'}, {offer_amount:'11'}, {want_amount:'8'}, {maker:'other'}]) {
    const rec = {offerId:'local', covTxid:'fund', covVout:0, pay:'A', receive:'B', sellAtoms:'10', recvAtoms:'9', maker:'mine'};
    const order = {offer_id:'relay', covenant:{covenant_txid:'fund', covenant_vout:0}, offer_asset:'A', want_asset:'B', offer_amount:'10', want_amount:'9', maker:'mine', ...mismatch};
    vm.runInNewContext(code, {PLACED:[rec], orders:[order], _ordStatus:{}, savePlaced:()=>assert.fail('saved mismatch')});
    assert.equal(rec.offerId, 'local');
  }
});
test('wallet change resets the post-sync scan latch and cooldown', () => {
  const start = src.indexOf('  if (!C || C.signer !== ctx.signer)');
  const ctx = vm.createContext({C:{signer:{}}, ctx:{signer:{}}, _lostHadSpends:true, _lostScanAt:123, _signerGen:0});
  vm.runInContext(src.slice(start, src.indexOf('  C = ctx;', start)), ctx);
  assert.equal(ctx._lostHadSpends,false); assert.equal(ctx._lostScanAt,0); assert.equal(ctx._signerGen,1);
});
test('relay failure leaves the record listed and retryable', async () => {
  const rec = { offerId: 'restored', posted: true, covTxid: 'funding', covVout: 0, pay: 'asset', expiry: 999 };
  const button = { dataset: { id: rec.offerId } };
  let cancelled, saved = 0, rendered = 0;
  const start = src.indexOf("host.querySelectorAll('.swcancel').forEach");
  const end = src.indexOf('\n}\n', start);
  vm.runInNewContext(src.slice(start, end), {
    host: { querySelectorAll: () => [button] }, PLACED: [rec], gen: 0, _signerGen: 0,
    covTipNow: async () => ({ height: 1 }), lockState: () => ({ known: true, open: false, until: 'expiry' }),
    confirmDelist: async () => true, seqob: { signAndCancel: async id => { cancelled = id; throw new Error('relay unavailable'); } },
    makerPriv: () => 'key', savePlaced: () => saved++, renderSwap: () => rendered++, esc: String,
    C: { assetMeta: () => ({ ticker: 'A' }), toast: () => {}, prettyErr: String }
  });
  await button.onclick();
  assert.equal(cancelled, 'restored'); assert.equal(rec.delisted, undefined);
  assert.equal(rec.covTxid, 'funding'); assert.equal(saved, 0); assert.equal(rendered, 0); assert.equal(button.disabled, false);
});

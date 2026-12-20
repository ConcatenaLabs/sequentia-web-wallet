import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(new URL('./swap.js', import.meta.url), 'utf8');
test('empty pre-sync pass permits immediate history scan, then enforces cooldown', async () => {
  let spends = [], scans = 0, rebuilt = 0, now = 1000000;
  const ctx = vm.createContext({ Date: { now: () => now }, ownSpendTxids: () => spends,
    restoreArchived: async () => 0, restoreFromNotes: async () => { scans++; if (spends.length) rebuilt++; return spends.length; },
    devModeNow: () => false, renderMyOrders: () => {}, console });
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
  const start = src.indexOf('if (!r.posted && !r.delisted && locked) return');
  const template = src.slice(src.indexOf('`', start), src.indexOf('`;', start) + 1);
  const row = vm.runInNewContext(template, { r: { offerId: 'restored', recvAtoms: '9' }, rest: 10n,
    give: { ticker: 'A' }, want: { ticker: 'B' }, esc: String, C: { fmtAtoms: String } });
  assert.match(row, /want 9 B/); assert.match(row, /List it/); assert.match(row, /swcancel.*data-id="restored">Cancel/);
  assert.match(src, /host.querySelectorAll\('\.swcancel'\)/);
});
test('Cancel on a rebuilt locked order confirms, delists and preserves the refund record', async () => {
  const rec = { offerId: 'restored', covTxid: 'funding', covVout: 0, pay: 'asset', expiry: 999 };
  const button = { dataset: { id: rec.offerId } };
  let cancelled, saved = 0, rendered = 0;
  const start = src.indexOf("host.querySelectorAll('.swcancel').forEach");
  const end = src.indexOf('\n}\n', start);
  vm.runInNewContext(src.slice(start, end), {
    host: { querySelectorAll: () => [button] }, PLACED: [rec],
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
  const rec = { offerId: 'new-local-id', covTxid: 'funding', covVout: 2, posted: false };
  const orders = [{ offer_id: 'book-id', covenant: { covenant_txid: 'funding', covenant_vout: 2 } }];
  let saved = 0;
  const start = src.indexOf('  let matchedRestored = false;');
  const end = src.indexOf('  const relayIds', start);
  vm.runInNewContext(src.slice(start, end), { PLACED: [rec], orders, savePlaced: () => saved++ });
  assert.equal(rec.offerId, 'book-id'); assert.equal(rec.posted, true); assert.equal(saved, 1);
});

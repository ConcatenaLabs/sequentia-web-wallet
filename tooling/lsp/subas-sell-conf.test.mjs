// Unit tests for #872: xsubas-sell must NEVER accept an unconfirmed (or < 2 conf) on-chain lock.
// Run: node --test tooling/lsp/subas-sell-conf.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MIN_SUBAS_SELL_BTC_CONF,
  DEFAULT_SUBAS_MIN_BTC_CONF,
  resolveSubasSellMinConf,
  resolveSubasMinBtcConf,
  buildSubasSellArgs,
} from './subas-sell-recovery.mjs';

test('resolveSubasSellMinConf enforces hard floor >= 2 for every unsafe or missing input', () => {
  assert.equal(MIN_SUBAS_SELL_BTC_CONF, 2);
  const clamped = [
    undefined, null, '', '   ', '0', 0, '1', 1, '-1', -1, '-5', -5,
    'NaN', NaN, Infinity, -Infinity, 'abc', false, true, {}, [], '1.9', 1.9,
  ];
  for (const input of clamped) {
    const got = resolveSubasSellMinConf(input);
    assert.ok(got >= 2, `input ${String(input)} must clamp to >= 2, got ${got}`);
    assert.equal(got, 2, `input ${String(input)} clamps to floor 2`);
  }
});

test('resolveSubasSellMinConf preserves valid values >= 2 (floored to integer)', () => {
  assert.equal(resolveSubasSellMinConf('2'), 2);
  assert.equal(resolveSubasSellMinConf(2), 2);
  assert.equal(resolveSubasSellMinConf('3'), 3);
  assert.equal(resolveSubasSellMinConf(3), 3);
  assert.equal(resolveSubasSellMinConf('6'), 6);
  assert.equal(resolveSubasSellMinConf(6), 6);
  assert.equal(resolveSubasSellMinConf('3.7'), 3);
  assert.equal(resolveSubasSellMinConf(' 4 '), 4);
});

test('resolveSubasMinBtcConf defaults to 0 for xsubas buy and honors explicit non-negative values', () => {
  assert.equal(DEFAULT_SUBAS_MIN_BTC_CONF, 0);
  for (const d of [undefined, null, '', '   ', 'NaN', NaN, -1, '-5', Infinity, 'abc']) {
    assert.equal(resolveSubasMinBtcConf(d), 0, `buy default for ${String(d)} must be 0`);
  }
  assert.equal(resolveSubasMinBtcConf('0'), 0);
  assert.equal(resolveSubasMinBtcConf(0), 0);
  assert.equal(resolveSubasMinBtcConf('1'), 1);
  assert.equal(resolveSubasMinBtcConf('2'), 2);
  assert.equal(resolveSubasMinBtcConf('3'), 3);
  assert.equal(resolveSubasMinBtcConf(6), 6);
});

test('xsubas buy defaults to 0 while xsubas-sell always enforces >= 2 even when SUBAS_MIN_BTC_CONF=0', () => {
  const buyConfUnset = resolveSubasMinBtcConf(undefined);
  const sellConfUnset = resolveSubasSellMinConf(undefined ?? undefined);
  assert.equal(buyConfUnset, 0);
  assert.equal(sellConfUnset, 2);

  const buyConfZero = resolveSubasMinBtcConf('0');
  const sellConfFromZero = resolveSubasSellMinConf(undefined ?? '0');
  assert.equal(buyConfZero, 0);
  assert.equal(sellConfFromZero, 2);

  const sellConfOverride = resolveSubasSellMinConf('4' ?? '0');
  assert.equal(sellConfOverride, 4);
  const sellConfUnsafeOverride = resolveSubasSellMinConf('0' ?? '4');
  assert.equal(sellConfUnsafeOverride, 2);
});

test('buildSubasSellArgs never passes -min-btc-conf < 2 on Bitcoin HTLC path', () => {
  const base = {
    assetId: 'aa'.repeat(32),
    relay: 'http://127.0.0.1:9955',
    quoteAsset: '',
    btcRpc: 'http://127.0.0.1:18332',
    btcChain: 'testnet4',
    assetLnSocket: '/tmp/user-ln.sock',
    btcClaimPub: '02' + 'bb'.repeat(32),
    stateFile: '/tmp/xsubas-sell-test.json',
    offerId: 'offer-1',
    makerPubkey: '02' + 'cc'.repeat(32),
    assetAmount: 50000,
  };

  for (const bad of [0, '0', 1, '1', undefined, '', NaN, 'NaN', -1, '-5']) {
    const args = buildSubasSellArgs({ ...base, minBtcConf: bad });
    assert.equal(args[0], 'xsubas-sell');
    const idx = args.indexOf('-min-btc-conf');
    assert.ok(idx >= 0, '-min-btc-conf flag must be present');
    const conf = Number(args[idx + 1]);
    assert.ok(conf >= 2, `minBtcConf=${String(bad)} must yield >= 2, got ${args[idx + 1]}`);
    assert.equal(args[idx + 1], '2');
  }

  for (const good of [2, '2', 3, '3', 6, '6']) {
    const args = buildSubasSellArgs({ ...base, minBtcConf: good });
    const idx = args.indexOf('-min-btc-conf');
    assert.equal(args[idx + 1], String(good));
  }
});

test('buildSubasSellArgs also enforces -min-btc-conf >= 2 on mixed same-chain Sequentia quote-asset HTLC path', () => {
  const args = buildSubasSellArgs({
    assetId: 'aa'.repeat(32),
    relay: 'http://127.0.0.1:9955',
    quoteAsset: 'dd'.repeat(32),
    seqRpc: 'http://127.0.0.1:18884',
    seqWallet: 'w1',
    assetLnSocket: '/tmp/user-ln.sock',
    btcClaimPub: '02' + 'bb'.repeat(32),
    minBtcConf: 0,
    stateFile: '/tmp/xsubas-sell-quote.json',
  });
  assert.equal(args[0], 'xsubas-sell');
  assert.ok(args.includes('-quote-asset'));
  assert.ok(args.includes('-xseq-rpc'));
  assert.ok(!args.includes('-btc-rpc'));
  const idx = args.indexOf('-min-btc-conf');
  assert.ok(idx >= 0);
  assert.equal(args[idx + 1], '2', 'quote-asset HTLC on xsubas-sell must never pass 0 or 1');
});

test('lsp-server.mjs wires xsubas buy default 0 and xsubas-sell >= 2 floor via buildSubasSellArgs', () => {
  const src = fs.readFileSync(new URL('./lsp-server.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /LP fronts the reorg risk/, 'misleading comment must not remain');
  assert.match(src, /subasMinBtcConf:\s*resolveSubasMinBtcConf\(process\.env\.SUBAS_MIN_BTC_CONF\)/);
  assert.match(src, /subasSellMinBtcConf:\s*resolveSubasSellMinConf\(process\.env\.SUBAS_SELL_MIN_BTC_CONF\s*\?\?\s*process\.env\.SUBAS_MIN_BTC_CONF\)/);
  assert.match(src, /buildSubasSellArgs\(/);
});

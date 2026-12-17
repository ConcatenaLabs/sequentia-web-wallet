// Unit tests for #875: verify inaccurate "reorg undoes both sides together" /
// "can't outlive your BTC" claims are absent from user-facing UI, code, and docs.
// Run: node --test swap-reorg-wording.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const FILES = [
  'index.html',
  'xswap.js',
  'xmaker.js',
  'xrswap.js',
  'swap.js',
  'README.md',
  'CLAUDE.md',
  'tooling/lsp/lsp-server.mjs',
  'tooling/lsp/leg-bridge.mjs',
];

const FORBIDDEN = [
  /reorg undoes both together/i,
  /can't outlive your BTC/i,
  /could outlive your BTC/i,
  /could outlive the BTC/i,
  /cannot outlive the Bitcoin leg/i,
  /can never outlive the Bitcoin block/i,
  /reverts both legs of an on-chain swap together/i,
  /also undoes the asset leg/i,
  /also reorg away the block holding its asset lock/i,
  /could outlive the taker's BTC leg/i,
  /could outlive the maker's BTC leg/i,
];

test('inaccurate "reorg undoes both together" and "outlive BTC" claims are removed from UI, code, and docs', () => {
  for (const rel of FILES) {
    const text = fs.readFileSync(new URL('./' + rel, import.meta.url), 'utf8');
    for (const pat of FORBIDDEN) {
      assert.doesNotMatch(text, pat, `${rel} must not contain inaccurate reorg claim matching ${pat}`);
    }
  }
});

test('user-facing FAQ and anchor card explain that reorgs drop blocks while valid transactions return to the mempool', () => {
  const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /valid transactions return to the mempool/i);
  assert.match(html, /lowers the risk rather than eliminating it/i);

  const xswap = fs.readFileSync(new URL('./xswap.js', import.meta.url), 'utf8');
  assert.match(xswap, /lowering reorg mismatch risk; valid transactions still return to the mempool/i);
});

// Unit tests for #875: verify inaccurate "reorg undoes both sides together",
// "can't outlive your BTC", and "reverts only if Bitcoin reorgs/reverts" claims are absent
// from user-facing UI, code, and docs, and that swap protection copy is accurate.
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
  'subswap.js',
  'README.md',
  'docs/ARCHITECTURE.md',
  'tooling/lsp/lsp-server.mjs',
  'tooling/lsp/leg-bridge.mjs',
];

const FORBIDDEN = [
  /reorg undoes both together/i,
  /undoes both together/i,
  /reverts only if Bitcoin re(org|vert)s?/i,
  /reverts only if its Bitcoin anchor is reorged/i,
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
  /replaceable or timelocked locks are refused/i,
  /cannot be RBF-replaced/i,
];

test('inaccurate reorg and finality claims are removed from UI, code, and docs', () => {
  for (const rel of FILES) {
    const text = fs.readFileSync(new URL('./' + rel, import.meta.url), 'utf8');
    for (const pat of FORBIDDEN) {
      assert.doesNotMatch(text, pat, `${rel} must not contain inaccurate claim matching ${pat}`);
    }
  }
});

test('user-facing FAQ, swap table, README, and anchor card explain block reorgs and mempool return accurately', () => {
  const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /Sequentia blocks follow their Bitcoin anchor/i);
  assert.match(html, /valid transactions return to the mempool and can be mined again/i);
  assert.match(html, /lowers the risk rather than eliminating it/i);
  assert.match(html, /sends its own Sequentia swap locks non-replaceable with zero locktime/i);
  assert.match(html, /honest BIP-125 mempools[\s/]+do not treat it as opt-in replaceable/i);

  const readme = fs.readFileSync(new URL('./README.md', import.meta.url), 'utf8');
  assert.match(readme, /valid transactions\s+return to the mempool and can be mined again/i);
  assert.match(readme, /sends its own Sequentia swap locks non-replaceable/i);

  const xswap = fs.readFileSync(new URL('./xswap.js', import.meta.url), 'utf8');
  assert.match(xswap, /lowering reorg mismatch risk; valid transactions still return to the mempool/i);

  const swap = fs.readFileSync(new URL('./swap.js', import.meta.url), 'utf8');
  assert.match(swap, /const ANCHOR_FINAL = 'its block follows its Bitcoin anchor';/);

  const subswap = fs.readFileSync(new URL('./subswap.js', import.meta.url), 'utf8');
  assert.match(subswap, /confirmed on Sequentia; its block follows its Bitcoin anchor/);
});

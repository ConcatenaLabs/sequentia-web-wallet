// Receive's address by itself (More options, default mode): the one the receive code names, so
// whichever of the two a payer uses, the wallet finds the payment.
// Run: node --test receive-address.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_WORDS } from './default-arca.js';

const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const body = (name) => { const i = page.indexOf(`function ${name}(`); assert.ok(i > 0, name); return page.slice(i, page.indexOf('\n}', i)); };

test('the code and the address shown by itself are one address, never the blinded one', () => {
  const at = (index, wollet) => new Function('wollet', 'addrIndex', body('bareAddress') + '\n}; return bareAddress();')(wollet, index);
  const wollet = { address: (i) => ({ address: () => ({ toString: () => 'tsqb1' + i, toUnconfidential: () => ({ toString: () => 'tb1' + i }) }) }) };
  assert.equal(at(3, wollet), 'tb13');
  assert.equal(at(null, null), null, 'no wallet open yet');
  assert.match(body('payCodeText'), /const address = bareAddress\(\)/);
  assert.match(body('paintRecvSimple'), /const bare = _codeConf \? null : bareAddress\(\)/);
});

test('it says what the address takes', () => {
  assert.match(DEFAULT_WORDS.bareAddress, /BTC and any Sequentia asset/);
  assert.equal(DEFAULT_WORDS.copyAddress, 'Copy address');
});

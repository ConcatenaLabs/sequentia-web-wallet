import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { inputText, addressProblem, btcDustOf, INPUT_WORDS } from './input-help.js';
import { btc } from './btc.js';

const good = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const said = (a) => { try { btc.Address(btc.TEST_NETWORK).decode(a); return null; } catch (e) { return e.message; } };

test('whatever is wrong with an address, the words say so and never which characters to type', () => {
  assert.equal(said(good), null);
  for (const a of ['', 'hello', good.slice(0, -1) + 'q', good.slice(0, -3), good.toUpperCase().replace('Q', 'q'), 'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRf0'])
    assert.equal(inputText(said(a)), INPUT_WORDS.badAddress, a + ': ' + said(a));
  assert.equal(addressProblem('  '), INPUT_WORDS.noRecipient);
  for (const a of ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'])
    assert.equal(addressProblem(a), INPUT_WORDS.mainnet, a);
  assert.equal(addressProblem(good), null);
});

test('a typed amount that cannot be used', () => {
  assert.equal(inputText('enter a valid amount', '1.5'), 'This is not an amount. Write a number, like 1.5.');
  assert.match(inputText('max 2 decimals for this asset'), /at most 2 decimal places/);
  assert.match(inputText('max 0 decimals for this asset'), /whole units/);
  assert.equal(inputText('something else entirely'), null);
});

test('the least amount follows the address type', () => {
  assert.equal(btcDustOf(good), 294n);
  assert.equal(btcDustOf('tb1p' + 'q'.repeat(58)), 330n);
  assert.equal(btcDustOf('mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn'), 546n);
});

test('the page puts these words before anything else', () => {
  const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /function plainErr\(e\)\{[^\n]*inputText\(m\)/);
  assert.match(html, /const problem = addressProblem\(r\.addr\)/);
  assert.match(html, /btcDustOf\(r\.addr\)/);
});

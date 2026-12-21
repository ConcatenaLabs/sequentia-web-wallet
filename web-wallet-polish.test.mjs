import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const leaves = readFileSync(new URL('./leaves.js', import.meta.url), 'utf8');
function functionSource(name) {
  const start = page.indexOf(`function ${name}(`);
  assert.ok(start >= 0);
  return page.slice(start, page.indexOf('\n}', start) + 2);
}

test('#886: blank recovery phrases have a useful error before seed detection', () => {
  assert.ok(page.includes('Recovery phrase (12, 15, 18, 21, or 24 words, or an Electrum seed)'));
  const context = vm.createContext({ Signer: { electrumSeedType: () => { throw new Error('unexpected detection'); } } });
  vm.runInContext(functionSource('importSeedKind'), context);
  for (const phrase of ['', '   ', '\t\n ']) {
    context.phrase = phrase;
    assert.throws(() => vm.runInContext('importSeedKind(phrase)', context), /Enter your recovery phrase/);
  }
  context.Signer.electrumSeedType = () => null;
  for (const count of [12, 15, 18, 21, 24]) {
    context.phrase = Array(count).fill('word').join(' ');
    assert.equal(vm.runInContext('importSeedKind(phrase)', context), 'bip39');
  }
});

test('#864: missing recipients are rejected before requesting an offboard quote', async () => {
  let quotes = 0;
  const context = vm.createContext({
    assetMeta: () => ({ precision: 0 }), parseAtoms: () => 1n,
    leavesApi: { offboardQuote: () => { quotes++; throw new Error('unexpected quote'); } },
  });
  vm.runInContext('async ' + functionSource('offboardReview'), context);
  for (const addr of ['', ' \t\n ', undefined]) {
    context.row = { asset: 'SEQ', amtS: '1', addr };
    await assert.rejects(vm.runInContext('offboardReview(row)', context), /enter a recipient address/);
  }
  assert.equal(quotes, 0);
});

const priceFunctions = page.slice(page.indexOf('const _BTC_KEYS ='), page.indexOf('// True when the chosen reference'));
test('#808: reference options collapse aliases and keep alias-only prices usable', () => {
  for (const PRICES of [
    { 'USDC.E': 1, USDC: 1, 'EURC.E': 1.1, EURC: 1.1, TSEQ: 2, SEQ: 2, SBTC: 100, TBTC: 100 },
    { 'USDC.E': 1, 'EURC.E': 1.1, TSEQ: 2, SBTC: 100 },
  ]) {
    const context = vm.createContext({ PRICES });
    vm.runInContext(priceFunctions, context);
    assert.deepEqual(Array.from(vm.runInContext('refOptions()', context)), ['USD', 'BTC', 'USDC', 'EURC', 'SEQ']);
    for (const [ticker, price] of Object.entries({ USDC: 1, EURC: 1.1, SEQ: 2, BTC: 100 })) {
      context.ticker = ticker;
      assert.equal(vm.runInContext('priceOf(ticker)', context), price);
    }
  }
});

test('#808: a saved alias cannot reappear as an extra picker option', () => {
  const options = [];
  const sel = { appendChild: op => options.push(op), classList: { toggle() {} } };
  const context = vm.createContext({ PRICES: { USDC: 1 }, REF: 'USDC.E', $: () => sel,
    el: () => ({}), refName: t => t, refUnpriced: () => false });
  vm.runInContext(priceFunctions + '\n' + functionSource('initRefSelector') + '\ninitRefSelector();', context);
  assert.deepEqual(options.map(o => o.value), ['USD', 'USDC']);
  assert.equal(options.find(o => o.selected).value, 'USDC');
});

test('#759: the developer coin state uses plain words for held coins', () => {
  const line = leaves.split('\n').find(l => l.includes("d.appendChild(kv('State', co.standing"));
  assert.ok(line);
  for (const [co, expected] of [
    [{ state: 'live', standing: 'spent_elsewhere' }, 'live (held aside)'],
    [{ state: 'live', standing: 'live' }, 'live'],
    [{ state: 'live' }, 'live'],
    [{ state: 'live', standing: 'locked' }, 'live (locked)'],
  ]) {
    let rendered;
    vm.runInNewContext(line, { co, d: { appendChild: value => { rendered = value; } }, kv: (key, value) => value });
    assert.equal(rendered, expected);
  }
});

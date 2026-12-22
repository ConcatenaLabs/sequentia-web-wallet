// A payment name's key is kept when the payment is confirmed. A store that cannot be read is not
// a first payment, a lookup does not write the key, and a later lookup keeps the key that was
// confirmed.
//   node --test test/lnaddr-pin.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { NAME_WORDS, nameKey, signCode, resolveLnAddress, commitNamePin, readNamePinStore, namePinOf, storedNamePin, readStoredPin, namePinMark } from '../lnaddr.js';
import { buildPayCode, bech32mEncode } from '../pay-code.js';
import { forbiddenIn } from '../user-trade.js';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const NAME = 'alice@sequentiatestnet.com';
const ADDR = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

function shortRequest (until) {
  const b = [1, 0, 1, 2, 3, 4, 5, 6, 7, 8, ...new Array(96).fill(7), 0, 144, (until >>> 24) & 255, (until >>> 16) & 255, (until >>> 8) & 255, until & 255];
  return bech32mEncode('sqr', b);
}

function table (rows) {
  return async (url) => {
    const hit = Object.entries(rows).find(([k]) => String(url).startsWith(k));
    if (!hit) throw new Error('offline');
    const [status, body] = hit[1];
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

// The page's pin record: one JSON object. `get` reads it the way namePins does, and `set` counts
// every write.
function jsonPins (raw0 = null) {
  let raw = raw0;
  let writes = 0;
  const pins = {
    get (addr) { return namePinOf(readNamePinStore(raw), addr); },
    set (addr, key) {
      const m = readNamePinStore(raw);
      m[addr] = storedNamePin(key);
      raw = JSON.stringify(m);
      writes++;
    },
  };
  return { pins, writes: () => writes, raw: () => raw };
}

function world () {
  const k = nameKey(PHRASE);
  const thief = nameKey(OTHER);
  const now = 1_900_000_000;
  const code = buildPayCode({ address: ADDR, ark: 'tark1qexample', sequentia: shortRequest(now + 86_400) });
  const ours = { domain: 'sequentiatestnet.com', base: 'https://sequentiatestnet.com/lsp' };
  const at = (who, priv) => table({
    'https://sequentiatestnet.com/lsp/lnaddr/alice': [200, { ok: true, pubkey: who, ...signCode(priv, 'sequentiatestnet.com', 'alice', code), fresh: true }],
  });
  const look = (pins, fetch = at(k.pub, k.priv)) => resolveLnAddress({
    ...ours, text: NAME, asset: 'BTC', fetch, pins, nowS: () => now,
  });
  return { k, thief, look, at };
}

test('a pin store that cannot be read or parsed is not a first payment', async () => {
  const { k, look } = world();
  const pending = { address: NAME, key: k.pub };
  for (const raw of ['', '{', '[]', 'null', '"hello"', '42', '   ', '{"not":"json"', { nope: true }]) {
    const store = jsonPins(raw);
    await assert.rejects(look(store.pins), (e) => e.message === NAME_WORDS.pinsUnreadable, String(raw));
    assert.throws(() => commitNamePin(store.pins, pending), (e) => e.message === NAME_WORDS.pinsUnreadable);
    assert.equal(store.writes(), 0, String(raw));
    assert.equal(store.raw(), raw);
  }
  // Present, but not a key: not "nothing stored", and not replaced.
  for (const value of ['', 'zz', '0', null, 0, false, { key: k.pub }]) {
    const raw = JSON.stringify({ [NAME]: value });
    const store = jsonPins(raw);
    await assert.rejects(look(store.pins), (e) => e.message === NAME_WORDS.pinsUnreadable, JSON.stringify(value));
    assert.throws(() => commitNamePin(store.pins, pending), (e) => e.message === NAME_WORDS.pinsUnreadable);
    assert.equal(store.writes(), 0);
    assert.equal(store.raw(), raw);
  }
  // A store that answers with the same bad values, rather than throwing, is the same failure.
  for (const value of ['', 'not-a-key', 0, false, 123]) {
    let writes = 0;
    const pins = { get () { return value; }, set () { writes++; } };
    await assert.rejects(look(pins), (e) => e.message === NAME_WORDS.pinsUnreadable, String(value));
    assert.throws(() => commitNamePin(pins, pending), (e) => e.message === NAME_WORDS.pinsUnreadable);
    assert.equal(writes, 0);
  }
  assert.equal(readStoredPin(null), null);
  assert.equal(readStoredPin(undefined), null);
  assert.throws(() => readStoredPin(''), (e) => e.message === NAME_WORDS.pinsUnreadable);
  assert.equal(readNamePinStore(null) && namePinOf(readNamePinStore('{}'), 'toString'), null);
  assert.equal(namePinOf(readNamePinStore(JSON.stringify({ [NAME]: k.pub.toUpperCase() })), NAME), k.pub);
});

test('a lookup does not write a pin; confirming it does', async () => {
  const { k, look } = world();
  const store = jsonPins(null);
  const r = await look(store.pins);
  assert.equal(store.writes(), 0);
  assert.equal(store.raw(), null);
  assert.deepEqual(r.pin, { address: NAME, key: k.pub });
  assert.equal(namePinMark(r.pin.key), k.pub.slice(0, 8));
  assert.equal(NAME_WORDS.firstPay(NAME, namePinMark(k.pub)), `First payment to ${NAME}. Its mark is ${k.pub.slice(0, 8)}. Check it with the recipient.`);
  assert.deepEqual(forbiddenIn(NAME_WORDS.firstPay(NAME, namePinMark(k.pub))), []);
  assert.deepEqual(forbiddenIn(NAME_WORDS.yourMark(namePinMark(k.pub))), []);
  commitNamePin(store.pins, r.pin);
  assert.equal(store.writes(), 1);
  assert.equal(JSON.parse(store.raw())[NAME], k.pub);
  // Confirming the same key again writes nothing more.
  commitNamePin(store.pins, { address: NAME, key: k.pub.toUpperCase() });
  assert.equal(store.writes(), 1);
  assert.equal(JSON.parse(store.raw())[NAME], k.pub);
});

test('a later lookup keeps the committed key and refuses a different one', async () => {
  const { k, thief, look, at } = world();
  const stored = '  ' + k.pub.toUpperCase() + '\n';
  const store = jsonPins(JSON.stringify({ [NAME]: stored }));
  const again = await look(store.pins);
  assert.equal(again.pin, undefined);
  assert.equal(store.writes(), 0);
  assert.equal(JSON.parse(store.raw())[NAME], stored);
  await assert.rejects(look(store.pins, at(thief.pub, thief.priv)), (e) => e.message === NAME_WORDS.changed);
  assert.equal(store.writes(), 0);
  assert.equal(JSON.parse(store.raw())[NAME], stored);
  assert.throws(() => commitNamePin(store.pins, { address: NAME, key: thief.pub }), (e) => e.message === NAME_WORDS.changed);
  assert.equal(store.writes(), 0);
  assert.equal(JSON.parse(store.raw())[NAME], stored);
  // The committed key still resolves, and is not written over.
  const kept = await look(store.pins);
  assert.equal(kept.pin, undefined);
  assert.equal(store.writes(), 0);
  assert.equal(JSON.parse(store.raw())[NAME], stored);
});

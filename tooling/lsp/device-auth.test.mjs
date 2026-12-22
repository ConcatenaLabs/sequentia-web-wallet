// Who may act on a hosted node (device-auth.mjs, ../../lsp-auth.js): the signature a request
// carries, the nonces taken once, and the gate that holds every node a request names to the
// device that signed it.
//
//   node --test tooling/lsp/device-auth.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { makeDeviceAuth, makeNonceStore, makeAdminAuth, verifyDeviceSignature, nodeDevice, ADMIN_TOKEN_MIN } from './device-auth.mjs';
import {
  AUTH_DOMAIN, AUTH_HEADERS, SKEW_S, MAX_SIGNERS, authPayload, bodyHash, signRequest, devicePubkeyOf,
  requestNodeKeys, deviceOfNodeKey, isNodePath,
} from '../../lsp-auth.js';
import { lnDeriveNode, lnDeriveAsset } from '../../seqln-keys.js';
import { SeqlnSigner } from '../../lightning/seqln-signer-sdk.js';

const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const ASSET = 'ab'.repeat(32);
// Device A's Bitcoin node and asset node (two keys of one phrase), and device B's Bitcoin node.
const privA = lnDeriveNode(PHRASE_A, 'btc').transportPrivkey;
const privA2 = lnDeriveAsset(PHRASE_A, ASSET).transportPrivkey;
const privB = lnDeriveNode(PHRASE_B, 'btc').transportPrivkey;
const pubA = devicePubkeyOf(privA), pubA2 = devicePubkeyOf(privA2), pubB = devicePubkeyOf(privB);
const nodeA = `btc:${pubA}`, nodeA2 = `seq:${ASSET}:${pubA2}`, nodeB = `btc:${pubB}`;
const LEGACY = 'cd'.repeat(32);   // a node registered under its asset id alone, pinned to device B

const NOW = 1_800_000_000;
// The registry as the gate asks it: a node's record gives the device it is pinned to.
const REGISTRY = { [nodeA]: pubA, [nodeA2]: pubA2, [nodeB]: pubB, [LEGACY]: pubB };
function gate (opts = {}) {
  let t = NOW;
  const logs = [];
  const g = makeDeviceAuth({ deviceOfRecord: (k) => REGISTRY[k] || null, now: () => t, log: (m) => logs.push(m), warnEveryMs: 0, ...opts });
  return { g, logs, at: (v) => { t = v; } };
}
// One request as the service receives it, signed with `keys`.
function request ({ method = 'POST', target, body, keys = [], now = NOW, nonce } = {}) {
  const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  let parsed = {};
  if (text) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
  return { method, target, headers: signRequest({ method, target, body: text, keys, now, nonce }), rawBody: Buffer.from(text), body: parsed };
}
const payBody = (node) => ({ node_key: node, bolt11: 'lntb1example' });

test('the device key the wallet signs with is the one the node pins', async () => {
  const wasm = readFileSync(new URL('../../lightning/pkg/seqln_signer_wasm_bg.wasm', import.meta.url));
  assert.equal(pubA, await SeqlnSigner.devicePubkey(privA, { wasm }), 'the same public key the signer SDK gives the service to pin');
  assert.match(pubA, /^0[23][0-9a-f]{64}$/);
  assert.equal(deviceOfNodeKey(nodeA), pubA);
  assert.equal(deviceOfNodeKey(nodeA2), pubA2);
  assert.equal(deviceOfNodeKey(nodeA.toUpperCase()), pubA, 'read in lower case');
  assert.equal(deviceOfNodeKey(LEGACY), null, 'a key that is an asset id names no device');
  assert.equal(deviceOfNodeKey(`btc:${pubA}00`), null);
  assert.equal(deviceOfNodeKey(`seq:${ASSET.slice(2)}:${pubA}`), null);
});

test('the signed text is the request, line by line', () => {
  const body = JSON.stringify(payBody(nodeA));
  const h = signRequest({ method: 'post', target: '/node/pay', body, keys: [privA], now: NOW, nonce: '00112233445566778899aabbccddeeff' });
  assert.deepEqual(Object.keys(h).sort(), Object.values(AUTH_HEADERS).sort());
  assert.equal(h[AUTH_HEADERS.key], pubA);
  assert.equal(h[AUTH_HEADERS.timestamp], String(NOW));
  assert.equal(h[AUTH_HEADERS.nonce], '00112233445566778899aabbccddeeff');
  assert.match(h[AUTH_HEADERS.signature], /^[0-9a-f]{128}$/);
  const payload = authPayload({ method: 'POST', target: '/node/pay', bodySha256: bodyHash(body), timestamp: String(NOW), nonce: h[AUTH_HEADERS.nonce], key: pubA });
  assert.equal(payload, [AUTH_DOMAIN, 'POST', '/node/pay', crypto.createHash('sha256').update(body).digest('hex'), String(NOW), h[AUTH_HEADERS.nonce], pubA].join('\n'));
  assert.equal(AUTH_DOMAIN, 'seqln-lsp-auth/1');
  assert.ok(verifyDeviceSignature(pubA, payload, h[AUTH_HEADERS.signature]), 'node:crypto checks what the wallet\'s library signed');
  assert.ok(!verifyDeviceSignature(pubB, payload, h[AUTH_HEADERS.signature]), 'not another key\'s');
  assert.ok(!verifyDeviceSignature(pubA, payload + ' ', h[AUTH_HEADERS.signature]));
  // No body: the hash of no bytes.
  assert.equal(bodyHash(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(bodyHash(undefined), bodyHash(''));
  // No field carries a line of another.
  for (const bad of [{ target: '/node/pay\nPOST' }, { target: 'node/pay' }, { target: '/node/pay x' }, { method: 'PO ST' }, { nonce: 'xyz' }, { key: pubA.toUpperCase() }, { timestamp: '-5' }, { timestamp: '1e9' }, { bodySha256: 'abc' }]) {
    assert.throws(() => authPayload({ method: 'POST', target: '/node/pay', bodySha256: bodyHash(''), timestamp: String(NOW), nonce: '00'.repeat(16), key: pubA, ...bad }), /auth:/, JSON.stringify(bad));
  }
  assert.deepEqual(signRequest({ method: 'GET', target: '/status', keys: [] }), {}, 'no key: no signature headers');
  assert.equal(SKEW_S, 120);
});

test('a signature with the high s of the same pair is refused', () => {
  const body = JSON.stringify(payBody(nodeA));
  const h = signRequest({ method: 'POST', target: '/node/pay', body, keys: [privA], now: NOW });
  const payload = authPayload({ method: 'POST', target: '/node/pay', bodySha256: bodyHash(body), timestamp: String(NOW), nonce: h[AUTH_HEADERS.nonce], key: pubA });
  const sig = h[AUTH_HEADERS.signature];
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const high = sig.slice(0, 64) + (n - BigInt('0x' + sig.slice(64))).toString(16).padStart(64, '0');
  assert.ok(verifyDeviceSignature(pubA, payload, sig));
  assert.ok(!verifyDeviceSignature(pubA, payload, high), 'one signature per signed request, not two');
  assert.ok(!verifyDeviceSignature(pubA, payload, '00'.repeat(64)));
  assert.ok(!verifyDeviceSignature('02' + 'ff'.repeat(32), payload, sig), 'a key that is no point of the curve');
});

test('a request signed by its node\'s device goes through; the nodes it names are read by one rule', () => {
  const { g } = gate();
  const ok = g.check(request({ target: '/node/pay', body: payBody(nodeA), keys: [privA] }));
  assert.equal(ok.ok, true);
  assert.deepEqual([...ok.devices], [pubA]);
  assert.deepEqual(ok.nodeKeys, [nodeA]);
  // Every place a node key stands, in a query or a body.
  for (const [method, target, body] of [
    ['GET', `/node/getinfo?node=${encodeURIComponent(nodeA)}`],
    ['GET', `/node/history?node_key=${encodeURIComponent(nodeA)}`],
    ['GET', `/node/invoice-status?node=${encodeURIComponent(nodeA)}&payment_hash=${'11'.repeat(32)}`],
    ['POST', '/node/withdraw', { node: nodeA, destination: 'tb1qexample' }],
    ['POST', '/node/invoice', { node_key: nodeA.toUpperCase(), amount: 5 }],
    ['POST', '/channel/close', { chain: 'btc', node: nodeA, scid: '1x2x3' }],
    ['GET', `/channel/deposit?chain=btc&node=${encodeURIComponent(nodeA)}`],
    ['POST', '/channel/inbound', { node_key: nodeA, asset: 'BTC', amount: 100000 }],
    ['GET', `/channel/inbound/quote?asset=BTC&amount=100000&node_key=${encodeURIComponent(nodeA)}`],
  ]) {
    const r = g.check(request({ method, target, body, keys: [privA] }));
    assert.equal(r.ok, true, `${method} ${target}`);
    assert.deepEqual(r.nodeKeys, [nodeA], `${method} ${target} names the node`);
  }
  assert.ok(isNodePath('/node/pay') && isNodePath('/node') && !isNodePath('/nodes/list') && !isNodePath('/swap'));
});

test('without its device\'s signature a request that names a node is refused', () => {
  const { g } = gate();
  const bare = { method: 'POST', target: '/node/pay', headers: { authorization: 'Bearer the-wallets-token' }, rawBody: Buffer.from(JSON.stringify(payBody(nodeB))), body: payBody(nodeB) };
  const r = g.check(bare);
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.equal(r.body.auth.reason, 'unsigned');
  assert.equal(r.body.ok, false);
  // Some of the headers, or headers that are not what they should be.
  const good = request({ target: '/node/pay', body: payBody(nodeA), keys: [privA] });
  for (const drop of Object.values(AUTH_HEADERS)) {
    const headers = { ...good.headers }; delete headers[drop];
    assert.equal(g.check({ ...good, headers }).status, 401, `without ${drop}`);
  }
  const twist = (name, value) => g.check({ ...good, headers: { ...good.headers, [name]: value } });
  assert.equal(twist(AUTH_HEADERS.key, pubA.toUpperCase()).body.auth.reason, 'malformed');
  assert.equal(twist(AUTH_HEADERS.key, `${pubA},${pubA}`).body.auth.reason, 'malformed');
  assert.equal(twist(AUTH_HEADERS.key, `${pubA},${pubB}`).body.auth.reason, 'malformed', 'two keys, one signature');
  assert.equal(twist(AUTH_HEADERS.nonce, 'abc').body.auth.reason, 'malformed');
  assert.equal(twist(AUTH_HEADERS.timestamp, 'now').body.auth.reason, 'malformed');
  assert.equal(twist(AUTH_HEADERS.signature, 'ff'.repeat(63)).body.auth.reason, 'malformed');
  const many = Array.from({ length: MAX_SIGNERS + 1 }, (_, i) => devicePubkeyOf((i + 1).toString(16).padStart(64, '0')));
  assert.equal(twist(AUTH_HEADERS.key, many.join(',')).body.auth.reason, 'malformed');
  // None of those took the nonce: the request itself still goes through, once.
  assert.equal(g.check(good).ok, true);
});

test('device A cannot reach device B\'s node, by any name for it', () => {
  const { g } = gate();
  const refused = (req, what) => {
    const r = g.check(req);
    assert.equal(r.ok, false, what);
    assert.equal(r.status, 403, what);
    assert.equal(r.body.auth.reason, 'forbidden', what);
    assert.ok(!JSON.stringify(r.body).includes(pubB), 'the refusal names no key');
  };
  refused(request({ target: '/node/pay', body: payBody(nodeB), keys: [privA] }), 'pay from B\'s node');
  refused(request({ method: 'GET', target: `/node/onchain?node=${encodeURIComponent(nodeB)}`, keys: [privA] }), 'read B\'s node');
  refused(request({ target: '/node/withdraw', body: { node: nodeB, destination: 'tb1qexample' }, keys: [privA] }), 'B\'s coins');
  refused(request({ target: '/channel/close', body: { chain: 'btc', node: nodeB }, keys: [privA] }), 'close B\'s channel');
  refused(request({ target: '/swap', body: { side: 'sell', asset: ASSET, amount: 1, node_key: nodeB, btc_claim_pub: pubA }, keys: [privA] }), 'a swap paid from B\'s node');
  refused(request({ method: 'GET', target: `/status?nodes=${encodeURIComponent(nodeB)}`, keys: [privA] }), 'B\'s balances');
  refused(request({ target: '/nodes/list', body: { keys: [nodeB] }, keys: [privA] }), 'whether B\'s node exists');
  // Its own node named beside B's does not carry B's through.
  refused(request({ method: 'GET', target: `/node/getinfo?node=${encodeURIComponent(nodeA)}&node=${encodeURIComponent(nodeB)}`, keys: [privA] }), 'two values of one name');
  refused(request({ target: '/node/pay', body: { node_key: nodeA, node: nodeB, bolt11: 'x' }, keys: [privA] }), 'two names in one body');
  refused(request({ target: `/node/pay?node=${encodeURIComponent(nodeB)}`, body: payBody(nodeA), keys: [privA] }), 'one in the query, one in the body');
  refused(request({ method: 'GET', target: `/status?nodes=${encodeURIComponent(nodeA)},${encodeURIComponent(nodeB)}`, keys: [privA] }), 'a list with B\'s in it');
  refused(request({ target: '/swap', body: { side: 'buy', asset: ASSET, amount: 1, node_key: nodeA, counter_node_key: nodeB }, keys: [privA] }), 'B\'s node as the other leg');
  refused(request({ target: '/swap', body: { side: 'sell', bridge: true, asset: ASSET, node_key: nodeA, btc_node_key: nodeB }, keys: [privA] }), 'B\'s Bitcoin node');
  // A node kept under its asset id alone is its record's device's, and an unknown one nobody's:
  // the answer is the same.
  refused(request({ target: '/node/pay', body: payBody(LEGACY), keys: [privA] }), 'a node pinned to B under an asset id');
  refused(request({ target: '/node/pay', body: payBody('ee'.repeat(32)), keys: [privA] }), 'a key that is no node');
  assert.equal(g.check(request({ target: '/node/pay', body: payBody(LEGACY), keys: [privB] })).ok, true, 'B reaches its own');
  // B signing does not help A either: the signature is B's own request, not A's.
  refused(request({ target: '/node/pay', body: payBody(nodeA), keys: [privB] }), 'and the other way round');
});

test('a key that names one device while the record pins another answers to neither', () => {
  const stolen = { [nodeA]: pubB };   // the record under A's key pins B
  const g = makeDeviceAuth({ deviceOfRecord: (k) => stolen[k] || null, now: () => NOW });
  assert.equal(nodeDevice(nodeA, (k) => stolen[k] || null), null);
  assert.equal(g.check(request({ target: '/node/pay', body: payBody(nodeA), keys: [privA] })).status, 403);
  assert.equal(g.check(request({ target: '/node/pay', body: payBody(nodeA), keys: [privB] })).status, 403);
  // No record yet: the key stands for the device it names (the request then finds no node).
  assert.equal(nodeDevice(nodeA, () => null), pubA);
  assert.equal(nodeDevice(LEGACY, () => null), null);
});

test('a name that holds something other than a key is refused before anything reads it', () => {
  const { g } = gate();
  for (const body of [{ node_key: [nodeB], bolt11: 'x' }, { node_key: { toString: nodeB } }, { node: 7 }, { node_key: true }, { keys: 'x', node: [nodeA] }, { keys: [nodeA, 5] }, { nodes: { a: 1 } }]) {
    const r = g.check(request({ target: '/node/pay', body, keys: [privA] }));
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.auth.reason, 'malformed');
  }
  assert.throws(() => requestNodeKeys('/node/provision', { device_transport_pubkey: 'zz' }));
  assert.throws(() => requestNodeKeys('/node/provision', { device_transport_pubkey: [pubA] }));
  // Empty values are no key, as the handlers read them.
  assert.deepEqual(requestNodeKeys('/status?nodes=&node=', { node_key: '', node: null, keys: [] }).nodeKeys, []);
  assert.deepEqual(requestNodeKeys(`/status?nodes=${nodeA},%20${nodeA2}%20,,`, null).nodeKeys, [nodeA, nodeA2]);
  assert.deepEqual(requestNodeKeys('/x', { keys: [nodeA, nodeA.toUpperCase()] }).nodeKeys, [nodeA], 'each once');
  // The path is read as the service's router reads it.
  assert.equal(requestNodeKeys('/a/../node/pay?x=1', null).path, '/node/pay');
  assert.equal(requestNodeKeys('/node\\pay', null).path, '/node/pay');
});

test('a node\'s own endpoints name their node', () => {
  const { g } = gate();
  const none = g.check(request({ method: 'GET', target: '/node/getinfo', keys: [privA] }));
  assert.equal(none.status, 400);
  assert.equal(none.body.auth.reason, 'no-node');
  assert.equal(g.check(request({ method: 'GET', target: '/node/anything-new', keys: [privA] })).status, 400, 'an endpoint added later is held to it too');
  assert.equal(g.check({ method: 'GET', target: '/node/getinfo', headers: {}, rawBody: Buffer.alloc(0), body: {} }).status, 401, 'unsigned: refused before that');
  assert.equal(g.check({ method: 'GET', target: '/node/list', headers: {}, rawBody: Buffer.alloc(0), body: {} }).status, 401, 'the list is no device\'s either');
});

test('a request that names no node needs no device', () => {
  const { g } = gate();
  for (const [method, target, body] of [['GET', '/status'], ['GET', `/book?asset=${ASSET}`], ['POST', '/swap', { side: 'buy', asset: 'GOLD', amount: 5 }],
    ['GET', '/swap/5b0c7c5e-3f0e-4b0e-9a57-0d7f6f1d2c11'], ['POST', '/bridge/front', { job_id: 'j', recv_node_id: pubB }], ['POST', '/channel/complete', { job_id: 'j', psbt: 'cHNidA==' }]]) {
    const r = g.check({ method, target, headers: {}, rawBody: Buffer.from(body ? JSON.stringify(body) : ''), body: body || {} });
    assert.equal(r.ok, true, `${method} ${target}`);
    assert.equal(r.devices.size, 0);
  }
});

test('one request across several of a wallet\'s nodes carries each node\'s signature', () => {
  const { g } = gate();
  const swap = { side: 'buy', asset: ASSET, amount: 1, node_key: nodeA2, counter_node_key: nodeA };
  const both = g.check(request({ target: '/swap', body: swap, keys: [privA, privA2] }));
  assert.equal(both.ok, true);
  assert.deepEqual([...both.devices].sort(), [pubA, pubA2].sort());
  assert.equal(g.check(request({ target: '/swap', body: swap, keys: [privA2] })).status, 403, 'one of two');
  const status = `/status?nodes=${encodeURIComponent(`${nodeA},${nodeA2}`)}`;
  assert.equal(g.check(request({ method: 'GET', target: status, keys: [privA2, privA] })).ok, true);
  assert.equal(g.check(request({ method: 'GET', target: status, keys: [privA] })).status, 403);
  assert.equal(g.check(request({ target: '/nodes/list', body: { keys: [nodeA, nodeA2] }, keys: [privA, privA2] })).ok, true);
  // Each signature is over its own key: two keys cannot share one.
  const one = request({ target: '/swap', body: swap, keys: [privA, privA2] });
  const [s1] = one.headers[AUTH_HEADERS.signature].split(',');
  const forged = { ...one, headers: { ...one.headers, [AUTH_HEADERS.nonce]: 'aa'.repeat(16), [AUTH_HEADERS.signature]: `${s1},${s1}` } };
  assert.equal(g.check(forged).status, 401);
});

test('a node is provisioned for the device that signs the request', () => {
  const { g } = gate();
  const mine = g.check(request({ target: '/node/provision', body: { chain: 'btc', device_transport_pubkey: pubA }, keys: [privA] }));
  assert.equal(mine.ok, true);
  assert.equal(g.check(request({ target: '/node/provision', body: { chain: 'btc', device_transport_pubkey: pubB }, keys: [privA] })).status, 403, 'not for another device');
  assert.equal(g.check(request({ target: '/node/provision', body: { asset: ASSET, device_transport_pubkey: pubA2.toUpperCase() }, keys: [privA2] })).ok, true);
  assert.equal(g.check(request({ target: '/node/provision', body: { asset: ASSET }, keys: [privA] })).status, 400, 'for no device');
  assert.equal(g.check(request({ target: '/node/provision', body: { chain: 'btc', device_transport_pubkey: 'nope' }, keys: [privA] })).status, 400);
});

test('what was signed is this request and no other', () => {
  const { g } = gate();
  const base = () => request({ target: `/node/pay?x=1`, body: payBody(nodeA), keys: [privA] });
  const signature = (r, what) => { const v = g.check(r); assert.equal(v.status, 401, what); assert.equal(v.body.auth.reason, 'signature', what); };
  // The body.
  { const r = base(); const other = payBody(nodeA); other.bolt11 = 'lntb1another'; signature({ ...r, rawBody: Buffer.from(JSON.stringify(other)), body: other }, 'another invoice'); }
  { const r = base(); signature({ ...r, rawBody: Buffer.concat([r.rawBody, Buffer.from(' ')]) }, 'one byte more'); }
  { const r = base(); signature({ ...r, rawBody: Buffer.alloc(0), body: {} }, 'no body'); }
  // The method, the path, the query.
  signature({ ...base(), method: 'PUT' }, 'another method');
  signature({ ...base(), target: '/node/payhash?x=1' }, 'another endpoint');
  signature({ ...base(), target: '/node/pay?x=2' }, 'another query');
  signature({ ...base(), target: '/node/pay' }, 'the query dropped');
  // The time, the nonce, the key.
  { const r = base(); signature({ ...r, headers: { ...r.headers, [AUTH_HEADERS.timestamp]: String(NOW + 1) } }, 'another second'); }
  { const r = base(); signature({ ...r, headers: { ...r.headers, [AUTH_HEADERS.nonce]: 'ab'.repeat(16) } }, 'another nonce'); }
  { const r = base(); signature({ ...r, headers: { ...r.headers, [AUTH_HEADERS.key]: pubB } }, 'another key'); }
  // A read signed for one endpoint is not a payment.
  { const read = request({ method: 'GET', target: `/node/getinfo?node=${encodeURIComponent(nodeA)}`, keys: [privA] });
    signature({ ...read, method: 'POST', target: '/node/pay', rawBody: Buffer.from(JSON.stringify(payBody(nodeA))), body: payBody(nodeA) }, 'a read turned into a payment'); }
  assert.equal(g.check(base()).ok, true);
});

test('a signed request is taken once', () => {
  const { g, at } = gate();
  const r = request({ target: '/node/pay', body: payBody(nodeA), keys: [privA] });
  assert.equal(g.check(r).ok, true);
  const again = g.check(r);
  assert.equal(again.status, 401);
  assert.equal(again.body.auth.reason, 'replay');
  at(NOW + 60);
  assert.equal(g.check(r).body.auth.reason, 'replay', 'a minute on, still');
  // The nonce is the key's: another request of that key under it is refused, another key's is not.
  const sameNonce = r.headers[AUTH_HEADERS.nonce];
  assert.equal(g.check(request({ method: 'GET', target: `/node/getinfo?node=${encodeURIComponent(nodeA)}`, keys: [privA], now: NOW + 60, nonce: sameNonce })).body.auth.reason, 'replay');
  assert.equal(g.check(request({ target: '/node/pay', body: payBody(nodeB), keys: [privB], now: NOW + 60, nonce: sameNonce })).ok, true);
  // A request refused for the node it names took its nonce too: it cannot be tried on another.
  const wrong = request({ target: '/node/pay', body: payBody(nodeB), keys: [privA], now: NOW + 60 });
  assert.equal(g.check(wrong).status, 403);
  assert.equal(g.check(wrong).body.auth.reason, 'replay');
  // Past its time the request is refused for its time, and its nonce is no longer kept.
  at(NOW + SKEW_S + 1);
  assert.equal(g.check(r).body.auth.reason, 'timestamp');
  g.nonces.sweep();
  assert.equal(g.nonces.size, 2, 'the first request\'s nonce is gone; the two made a minute later are kept until their own time');
  at(NOW + 60 + SKEW_S + 1);
  g.nonces.sweep();
  assert.equal(g.nonces.size, 0);
});

test('a request is taken only near the service\'s time', () => {
  const { g } = gate();
  const at = (now) => g.check(request({ target: '/node/pay', body: payBody(nodeA), keys: [privA], now }));
  assert.equal(at(NOW - SKEW_S).ok, true, 'two minutes behind');
  assert.equal(at(NOW + SKEW_S).ok, true, 'two minutes ahead');
  for (const off of [-SKEW_S - 1, SKEW_S + 1, -3600, 86400]) {
    const r = at(NOW + off);
    assert.equal(r.status, 401, String(off));
    assert.equal(r.body.auth.reason, 'timestamp');
    assert.equal(r.body.auth.server_time, NOW, 'the service says its own time, for a device whose clock is off');
  }
});

test('the nonces kept are bounded, and none is forgotten before its time', () => {
  let t = NOW;
  const store = makeNonceStore({ now: () => t, maxEntries: 5, maxPerKey: 3, sweepEveryS: 1000 });
  const g = makeDeviceAuth({ deviceOfRecord: (k) => REGISTRY[k] || null, now: () => t, nonces: store });
  const pay = (priv, node, now = t) => g.check(request({ target: '/node/pay', body: payBody(node), keys: [priv], now }));
  const first = request({ target: '/node/pay', body: payBody(nodeA), keys: [privA] });
  assert.equal(g.check(first).ok, true);
  assert.equal(pay(privA, nodeA).ok, true);
  assert.equal(pay(privA, nodeA).ok, true);
  const busy = pay(privA, nodeA);
  assert.equal(busy.status, 429, 'a key past its bound waits');
  assert.equal(busy.body.auth.reason, 'busy');
  assert.equal(g.check(first).body.auth.reason, 'replay', 'and its oldest nonce is still kept');
  assert.equal(pay(privB, nodeB).ok, true, 'another key is not held up by it');
  assert.equal(pay(privB, nodeB).ok, true);
  assert.equal(store.size, 5);
  assert.equal(pay(privB, nodeB).status, 503, 'the store past its bound refuses rather than forgets');
  assert.equal(g.check(first).body.auth.reason, 'replay');
  // Once their time has passed, the room is back.
  t = NOW + SKEW_S + 1;
  assert.equal(pay(privA, nodeA).ok, true);
  assert.equal(store.size, 1);
});

test('legacy bearer: what the gate would refuse goes through, and says so', () => {
  const { g, logs } = gate({ legacy: true });
  const bare = (target, body, method = 'POST') => ({ method, target, headers: { authorization: 'Bearer the-wallets-token' }, rawBody: Buffer.from(body ? JSON.stringify(body) : ''), body: body || {} });
  const r = g.check(bare('/node/pay', payBody(nodeB)));
  assert.equal(r.ok, true);
  assert.equal(r.legacy, true);
  assert.equal(r.devices.size, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /WARNING legacy bearer/);
  assert.match(logs[0], /\/node\/pay/);
  assert.match(logs[0], /unsigned/);
  assert.ok(!logs[0].includes(pubB), 'the log names no node');
  assert.equal(g.check(request({ target: '/node/pay', body: payBody(nodeB), keys: [privA] })).legacy, true, 'another device\'s signature too');
  assert.match(logs[1], /forbidden/);
  // A request signed as it should be is not a legacy one, and logs nothing.
  const good = g.check(request({ target: '/node/pay', body: payBody(nodeA), keys: [privA] }));
  assert.equal(good.ok, true);
  assert.equal(good.legacy, undefined);
  assert.equal(logs.length, 2);
  assert.equal(g.check(request({ target: '/node/pay', body: { node_key: [nodeB] }, keys: [privA] })).status, 400, 'a name that is no key is refused in either mode');
  // Off unless asked for.
  assert.equal(makeDeviceAuth().legacy, false);
  assert.equal(makeDeviceAuth({}).check(bare('/node/pay', payBody(nodeB))).status, 401);
});

test('the operator\'s token is a secret of its own', () => {
  const PUBLIC = 'b5b1-the-wallets-token';
  const ADMIN = 'operator-' + 'x'.repeat(40);
  const off = makeAdminAuth({ adminToken: '', publicToken: PUBLIC });
  assert.equal(off.enabled, false);
  assert.equal(off.problem, 'unset');
  assert.equal(off.allows({ authorization: 'Bearer ' }), false);
  assert.equal(off.allows({ authorization: `Bearer ${PUBLIC}` }), false);
  assert.equal(off.allows({}), false);
  const same = makeAdminAuth({ adminToken: PUBLIC, publicToken: PUBLIC });
  assert.equal(same.enabled, false, 'never the wallets\' token');
  assert.equal(same.allows({ authorization: `Bearer ${PUBLIC}` }), false);
  const short = makeAdminAuth({ adminToken: 'x'.repeat(ADMIN_TOKEN_MIN - 1), publicToken: PUBLIC });
  assert.equal(short.enabled, false);
  assert.equal(short.allows({ authorization: 'Bearer ' + 'x'.repeat(ADMIN_TOKEN_MIN - 1) }), false);
  const on = makeAdminAuth({ adminToken: ADMIN, publicToken: PUBLIC });
  assert.equal(on.enabled, true);
  assert.equal(on.allows({ authorization: `Bearer ${ADMIN}` }), true);
  for (const h of [`Bearer ${PUBLIC}`, `Bearer ${ADMIN}x`, `Bearer ${ADMIN.slice(0, -1)}`, ADMIN, `bearer ${ADMIN}`, '', undefined]) {
    assert.equal(on.allows({ authorization: h }), false, String(h));
  }
});

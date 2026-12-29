// lnaddr.mjs over HTTP: names, signatures, the LNURL-pay answers, and one payment end to end with
// a stub wallet (lnaddr.js's mountLnAddress, its invoices made here) answering over the link.
// Under node --test.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeLnaddr, OFFLINE, NEW_DAY_BUSY, MIN_ENV_IDLE_NAME_S, parseLnaddrEnv, bucket, regLimiter, clientIp, clientSource, clientNet } from './lnaddr.mjs';
import { openNameStore, readStoreNames, sqlitePathOf, sqliteAvailable } from './lnaddr-store.mjs';
import { nameKey, signedDigest, signWith, mountLnAddress, resolveLnAddress, commitNamePin, metadataHash, lnurlMetadata } from '../../lnaddr.js';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { schnorr } from '../../btc.js';
import { forbiddenIn } from '../../user-trade.js';
import { decodeBolt11 } from '../../bolt11.js';
import { buildPayCode, readPayCode } from '../../pay-code.js';

const DOMAIN = 'sequentiatestnet.com';
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

const CS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function toGroups (hex) { const out = []; let acc = 0, bits = 0; for (let i = 0; i < hex.length; i += 2) { acc = (acc << 8) | parseInt(hex.slice(i, i + 2), 16); bits += 8; while (bits >= 5) { bits -= 5; out.push((acc >> bits) & 31); } acc &= (1 << bits) - 1; } if (bits) out.push((acc << (5 - bits)) & 31); return out; }
function polymod (v) { const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]; let c = 1; for (const x of v) { const b = c >>> 25; c = (((c & 0x1ffffff) << 5) ^ x) >>> 0; for (let i = 0; i < 5; i++) if ((b >>> i) & 1) c = (c ^ G[i]) >>> 0; } return c; }
// A Bitcoin testnet invoice of `msat`, valid checksum, zero signature (as bolt11.test.mjs builds them).
// `dh`: a description hash (hex) carried in an `h` field, as a payment name's invoice commits to.
function fakeInvoice (msat, prefix = 'lntb', dh = null) {
  const hrp = `${prefix}${BigInt(msat) / 100n}n`;
  const g = [0, 0, 0, 0, 0, 0, 0]; const p = toGroups('33'.repeat(32));
  g.push(1, p.length >> 5, p.length & 31, ...p);
  if (dh) { const h = toGroups(dh); g.push(23, h.length >> 5, h.length & 31, ...h); }
  for (let i = 0; i < 104; i++) g.push(0);
  const pre = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const pm = polymod(pre.concat(g, [0, 0, 0, 0, 0, 0])) ^ 1;
  for (let i = 0; i < 6; i++) g.push((pm >>> (5 * (5 - i))) & 31);
  return hrp + '1' + g.map((x) => CS[x]).join('');
}

// The service builds its callback from `base`; the tests' service is told it after listening.
async function serveAt (opts = {}) {
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'lnaddr-'));
  const server = http.createServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const svc = makeLnaddr({ domain: DOMAIN, base, storePath: path.join(dir, 'lnaddr-names.json'), waitMs: 1500, holdMs: 800, onlineMs: 3000, ...(opts.cfg || {}) });
  server.on('request', async (req, res) => { if (await svc.handle(req, res, new URL(req.url, 'http://x'))) return; res.writeHead(401); res.end('{"ok":false}'); });
  return { svc, base, dir, close: () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); }).finally(() => svc.close()) };
}
const get = async (url) => { const r = await fetch(url); return { status: r.status, cors: r.headers.get('access-control-allow-origin'), body: await r.json() }; };
const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const ts = () => Math.floor(Date.now() / 1000);
const reg = (k, name, t = ts()) => ({ name, pubkey: k.pub, ts: t, sig: signWith(k.priv, signedDigest('register', DOMAIN, name, k.pub, t)) });
const rel = (k, name, t = ts()) => ({ name, ts: t, sig: signWith(k.priv, signedDigest('release', DOMAIN, name, t)) });

test('names: first come first served, held and released by their key', async () => {
  const s = await serveAt();
  const a = nameKey(PHRASE), b = nameKey(OTHER);
  try {
    let r = await post(`${s.base}/lnaddr/-/register`, reg(a, 'alice'));
    assert.deepEqual(r, { status: 200, body: { ok: true, name: 'alice', address: 'alice@sequentiatestnet.com' } });
    r = await post(`${s.base}/lnaddr/-/register`, reg(b, 'alice'));
    assert.equal(r.status, 409); assert.equal(r.body.error, 'That name is taken. Choose another.');
    r = await post(`${s.base}/lnaddr/-/register`, reg(a, 'alice'));
    assert.equal(r.status, 200, 'the same key registers it again');
    // A signature by another key over the first key's request.
    const forged = { ...reg(a, 'bob'), sig: reg(b, 'bob').sig };
    r = await post(`${s.base}/lnaddr/-/register`, forged);
    assert.equal(r.status, 403); assert.equal(r.body.code, 'signature');
    r = await post(`${s.base}/lnaddr/-/register`, reg(a, 'bob', ts() - 3600));
    assert.equal(r.status, 400); assert.equal(r.body.code, 'clock');
    r = await post(`${s.base}/lnaddr/-/register`, { ...reg(a, 'Bob') });
    assert.equal(r.status, 400); assert.match(r.body.error, /^A name has 3 to 32 characters/);
    // The name a key holds, for a wallet restored elsewhere.
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${a.pub}`)).body.name, 'alice');
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${b.pub}`)).body.name, null);
    // One name per key: a second one moves it.
    r = await post(`${s.base}/lnaddr/-/register`, reg(a, 'alice2'));
    assert.equal(r.status, 200);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${a.pub}`)).body.name, 'alice2');
    assert.equal((await get(`${s.base}/.well-known/lnurlp/alice`)).status, 404, 'the first answers no lookup');
    assert.equal((await get(`${s.base}/lnaddr/alice`)).status, 404);
    // ... and is never another key's: a payer who kept it is never sent to another wallet.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(b, 'alice'))).status, 409);
    // Release only by the holder.
    r = await post(`${s.base}/lnaddr/-/release`, rel(b, 'alice2'));
    assert.equal(r.status, 403);
    r = await post(`${s.base}/lnaddr/-/release`, rel(a, 'alice2'));
    assert.deepEqual(r, { status: 200, body: { ok: true } });
    r = await post(`${s.base}/lnaddr/-/register`, reg(b, 'alice2'));
    assert.equal(r.status, 409, 'a released name is never another key\'s');
    assert.equal((await get(`${s.base}/lnaddr/alice2`)).status, 404, 'a released name answers no lookup');
    r = await post(`${s.base}/lnaddr/-/register`, reg(a, 'alice2'));
    assert.equal(r.status, 200, 'its own key takes it back');
    r = await post(`${s.base}/lnaddr/-/register`, reg(b, 'bobby'));
    assert.equal(r.status, 200);
    // The store outlives a restart.
    await s.close();
    const s2 = await serveAt({ dir: s.dir });
    try {
      assert.equal((await get(`${s2.base}/lnaddr/-/mine?pubkey=${b.pub}`)).body.name, 'bobby');
      assert.equal((await get(`${s2.base}/lnaddr/-/mine?pubkey=${a.pub}`)).body.name, 'alice2');
      const file = path.join(s.dir, 'lnaddr-names.json');
      assert.equal(readStoreNames(file).alice2.pubkey, a.pub);
      assert.equal(readStoreNames(file).alice.released > 0, true, 'kept as released');
      // Kept in SQLite where this Node has it, else in the JSON file (lnaddr-store.mjs); private either way.
      assert.equal((fs.statSync(sqliteAvailable() ? sqlitePathOf(file) : file).mode & 0o777), 0o600);
    } finally { await s2.close(); }
  } finally { await s.close().catch(() => {}); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('LNURL-pay answers for a name nobody holds, and for a wallet that is not open', async () => {
  const s = await serveAt();
  try {
    let r = await get(`${s.base}/.well-known/lnurlp/nobody`);
    assert.deepEqual(r, { status: 404, cors: '*', body: { status: 'ERROR', reason: 'No wallet goes by that name here.' } });
    await post(`${s.base}/lnaddr/-/register`, reg(nameKey(PHRASE), 'alice'));
    r = await get(`${s.base}/.well-known/lnurlp/alice`);
    assert.deepEqual(r.body, { status: 'ERROR', reason: OFFLINE });
    assert.equal(OFFLINE, "The recipient's wallet is offline. Try again when it is open.");
    r = await get(`${s.base}/lnaddr/-/pay/alice?amount=21000`);
    assert.deepEqual(r.body, { status: 'ERROR', reason: OFFLINE });
    r = await get(`${s.base}/lnaddr/alice`);
    assert.deepEqual(r.body, { status: 'ERROR', reason: OFFLINE }, 'no code was ever given');
    assert.equal((await get(`${s.base}/lnaddr/-/pay/alice?amount=abc`)).status, 400);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('end to end: a payer pays alice@ in an amount it chooses; the open wallet makes the invoice', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE);
  const asked = [], metas = [];
  let codes = 0, mode = 'good';
  const store = new Map();
  const wallet = mountLnAddress({
    base: s.base, domain: DOMAIN, key: () => k,
    // The invoice commits to the metadata it is handed, as the page's Bitcoin ark makes it.
    invoice: async (msat, metadata) => {
      asked.push(msat); metas.push(metadata);
      if (mode === 'refuse') throw new Error('the ark is closed');
      if (mode === 'slow') await new Promise((ok) => setTimeout(ok, 400));
      const dh = mode === 'plain' ? null : mode === 'otherhash' ? metadataHash(metadata + ' ') : metadataHash(metadata);
      return fakeInvoice(mode === 'short' ? msat - 1000n : msat, 'lntb', dh);
    },
    code: async () => buildPayCode({ address: ADDRESS, ark: 'tark1qexample', sequentia: `sqr1qcode${++codes}` }),
    limits: () => ({ min_sat: 1000, max_sat: 2_000_000 }),
    store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) },
    retryMs: 200,
  });
  try {
    assert.equal(await wallet.register('alice'), 'alice');
    assert.equal(wallet.address(), 'alice@sequentiatestnet.com');
    await new Promise((ok) => setTimeout(ok, 150));            // its first wait reaches the service

    // The payer's wallet: the payRequest, then the callback with the amount chosen.
    const p = await get(`${s.base}/.well-known/lnurlp/alice`);
    assert.equal(p.status, 200); assert.equal(p.cors, '*');
    assert.deepEqual(p.body, { tag: 'payRequest', callback: `${s.base}/lnaddr/-/pay/alice`, minSendable: 1_000_000, maxSendable: 2_000_000_000,
      metadata: '[["text/plain","Payment to alice@sequentiatestnet.com"],["text/identifier","alice@sequentiatestnet.com"]]' });
    const t0 = Date.now();
    const c = await get(`${p.body.callback}?amount=21000000`);
    const ms = Date.now() - t0;
    assert.equal(c.status, 200);
    assert.deepEqual(Object.keys(c.body).sort(), ['pr', 'routes']);
    assert.deepEqual(c.body.routes, []);
    const d = decodeBolt11(c.body.pr);
    assert.equal(d.chain, 'btc'); assert.equal(d.amountMsat, 21_000_000n);
    assert.deepEqual(asked, [21_000_000n]);
    // The invoice commits to sha256 of exactly the metadata string the payRequest served.
    assert.deepEqual(metas, [p.body.metadata], 'the wallet was handed the metadata served, byte for byte');
    assert.equal(d.descriptionHash, createHash('sha256').update(p.body.metadata, 'utf8').digest('hex'));
    console.log(`  the invoice's h is sha256(metadata served): ${d.descriptionHash}`);
    console.log(`  invoice for 21,000 sats from the open wallet in ${ms} ms: ${c.body.pr.slice(0, 24)}…`);

    // Outside the wallet's limits, or not whole satoshis: refused before the wallet is asked.
    assert.match((await get(`${p.body.callback}?amount=999000`)).body.reason, /^This wallet takes between 1000 and 2000000 sats\.$/);
    assert.match((await get(`${p.body.callback}?amount=21000500`)).body.reason, /whole satoshis/);
    assert.equal(asked.length, 1);

    // A wallet whose invoice is for another amount is never handed on: the payer is told at once.
    mode = 'short';
    assert.deepEqual((await get(`${p.body.callback}?amount=5000000`)).body, { status: 'ERROR', reason: "The recipient's wallet can't take this payment right now." });
    // A wallet whose ark refuses to make the invoice (a server that cannot commit it): refused, and
    // asked once: the wallet does not try again, so one payer leaves at most one invoice behind.
    mode = 'refuse';
    const n0 = asked.length;
    assert.deepEqual((await get(`${p.body.callback}?amount=5000000`)).body, { status: 'ERROR', reason: "The recipient's wallet can't take this payment right now." });
    await new Promise((ok) => setTimeout(ok, 700));
    assert.equal(asked.length, n0 + 1, 'one request, one invoice asked of the ark');
    // An invoice committing to another description than the metadata served: never handed on.
    mode = 'otherhash';
    assert.deepEqual((await get(`${p.body.callback}?amount=5000000`)).body, { status: 'ERROR', reason: "The recipient's wallet can't take this payment right now." });
    // An invoice with a memo and no hash (a wallet made before names committed to their metadata):
    // refused because it lacks the metadata commitment (#857).
    mode = 'plain';
    const plain = await get(`${p.body.callback}?amount=5000000`);
    assert.deepEqual(plain.body, { status: 'ERROR', reason: "The recipient's wallet can't take this payment right now." }, 'the service requires h even though external payer invoices may omit it');
    mode = 'good';

    // A request naming metadata other than the name's own: the wallet commits to nothing and refuses.
    const before = asked.length;
    let ended = null;
    const forged = { id: 'e'.repeat(32), kind: 'invoice', msat: 5_000_000n, metadata: lnurlMetadata('mallory', DOMAIN), at: Date.now(), resolve: (x) => { ended = x; } };
    forged.timer = setTimeout(() => {}, 2500);
    try {
      s.svc.__test__.pending.get('alice').set(forged.id, forged);
      for (let i = 0; i < 300 && !ended; i++) await new Promise((ok) => setTimeout(ok, 10));
    } finally { clearTimeout(forged.timer); }
    assert.deepEqual(ended, { refused: true });
    assert.equal(asked.length, before, 'no invoice was made for it');

    // Somebody else answering alice's request, with its live id: refused; and alice's own key over
    // an invoice for another amount: refused. The payer gets the wallet's own invoice.
    const thief = nameKey(OTHER);
    mode = 'slow';
    const pay = get(`${p.body.callback}?amount=7000000`);
    let id = null;
    for (let i = 0; i < 50 && !id; i++) { await new Promise((ok) => setTimeout(ok, 10)); id = [...(s.svc.__test__.pending.get('alice')?.keys() || [])][0] || null; }
    assert.ok(id, 'the request is pending');
    const theirs = fakeInvoice(7_000_000n, 'lntb');
    let w = await post(`${s.base}/lnaddr/-/answer`, { name: 'alice', id, pr: theirs, sig: signWith(thief.priv, signedDigest('invoice', DOMAIN, 'alice', id, theirs)) });
    assert.deepEqual(w, { status: 403, body: { ok: false, error: 'The signature does not verify.' } });
    w = await post(`${s.base}/lnaddr/-/answer`, { name: 'alice', id: 'f'.repeat(32), pr: theirs, sig: signWith(k.priv, signedDigest('invoice', DOMAIN, 'alice', 'f'.repeat(32), theirs)) });
    assert.equal(w.status, 410, 'a request that does not exist');
    const paid = await pay;
    assert.equal(decodeBolt11(paid.body.pr).amountMsat, 7_000_000n, 'the wallet\'s own invoice');
    mode = 'good';

    // alice's own key over an invoice for another amount: refused, and the payer told at once.
    mode = 'slow';
    const pay2 = get(`${p.body.callback}?amount=8000000`);
    let id2 = null;
    for (let i = 0; i < 50 && !id2; i++) { await new Promise((ok) => setTimeout(ok, 10)); id2 = [...(s.svc.__test__.pending.get('alice')?.keys() || [])][0] || null; }
    const short = fakeInvoice(6_000_000n);
    w = await post(`${s.base}/lnaddr/-/answer`, { name: 'alice', id: id2, pr: short, sig: signWith(k.priv, signedDigest('invoice', DOMAIN, 'alice', id2, short)) });
    assert.deepEqual(w, { status: 400, body: { ok: false, error: 'the invoice is not for the amount asked' } });
    assert.deepEqual((await pay2).body, { status: 'ERROR', reason: "The recipient's wallet can't take this payment right now." });
    await new Promise((ok) => setTimeout(ok, 450));             // the wallet's own late answer finds the request ended
    mode = 'good';

    // A Sequentia wallet paying alice@ (a wallet keeping no stock) gets a new receive code each
    // time, made for its request and signed by the name's key, and resolves it.
    const r1 = await resolveLnAddress({ text: 'alice@sequentiatestnet.com', asset: 'ab'.repeat(32), domain: DOMAIN, base: s.base, decode: decodeBolt11 });
    const r2 = await resolveLnAddress({ text: 'Alice@SequentiaTestnet.com', asset: 'BTC', domain: DOMAIN, base: s.base, decode: decodeBolt11 });
    assert.equal(r1.fresh, true);
    assert.equal(readPayCode(r1.code).sequentia, 'sqr1qcode1');
    assert.equal(readPayCode(r2.code).sequentia, 'sqr1qcode2');

    // The wallet closes: the payer hears it is offline, and a Sequentia wallet gets the most recent
    // code again, which it pays without its single-use part.
    wallet.stop();
    await new Promise((ok) => setTimeout(ok, 3200));
    assert.deepEqual((await get(`${s.base}/.well-known/lnurlp/alice`)).body, { status: 'ERROR', reason: OFFLINE });
    const last = await get(`${s.base}/lnaddr/alice`);
    assert.equal(last.body.fresh, false); assert.equal(last.body.reused, true);
    assert.equal(readPayCode(last.body.code).sequentia, 'sqr1qcode2', 'the service hands out the signed code as it is');
    const r3 = await resolveLnAddress({ text: 'alice@sequentiatestnet.com', asset: 'BTC', domain: DOMAIN, base: s.base, decode: decodeBolt11 });
    assert.equal(r3.reused, true);
    assert.deepEqual(readPayCode(r3.code), readPayCode(buildPayCode({ address: ADDRESS, ark: 'tark1qexample' })));

    // Back open, it answers again; then it releases the name.
    wallet.start();
    await new Promise((ok) => setTimeout(ok, 150));
    assert.equal((await get(`${s.base}/.well-known/lnurlp/alice`)).body.tag, 'payRequest');
    await wallet.release();
    assert.equal(wallet.name(), null);
    assert.equal((await get(`${s.base}/.well-known/lnurlp/alice`)).status, 404);
  } finally { wallet.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a wallet whose answer does not come in time: the payer hears it is offline after the wait', async () => {
  const s = await serveAt({ cfg: { waitMs: 600 } });
  const k = nameKey(PHRASE);
  const wallet = mountLnAddress({ base: s.base, domain: DOMAIN, key: () => k,
    invoice: () => new Promise(() => {}), code: async () => '', limits: () => ({ min_sat: 1, max_sat: 100000 }),
    store: { get: () => null, set: () => {} }, retryMs: 200 });
  try {
    await wallet.register('slowpoke');
    await new Promise((ok) => setTimeout(ok, 150));
    const t0 = Date.now();
    const r = await get(`${s.base}/lnaddr/-/pay/slowpoke?amount=1000`);
    const ms = Date.now() - t0;
    assert.deepEqual(r.body, { status: 'ERROR', reason: OFFLINE });
    assert.ok(ms >= 550 && ms < 1500, `answered after the wait (${ms} ms)`);
  } finally { wallet.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

// A short receive request (pay-code.js's form) with a given `until` and a marker byte.
import { bech32mEncode } from '../../pay-code.js';
import { signCode, codeId, NAME_WORDS } from '../../lnaddr.js';
import { STOCK_SIZE, planTopUp } from '../../name-stock.js';
import { RECEIVE_GAP } from '../../receive-index.js';
function sqr (until, mark = 0) {
  const b = [1, 0, 1, 2, 3, 4, 5, 6, 7, 8, mark & 255, ...new Array(95).fill(7), 0, 144, (until >>> 24) & 255, (until >>> 16) & 255, (until >>> 8) & 255, until & 255];
  return bech32mEncode('sqr', b);
}
const later = () => ts() + 3 * 86400;
const stockMsg = (k, name, add, drop = [], t = ts()) => ({ name, ts: t, add, drop, sig: signWith(k.priv, signedDigest('stock', DOMAIN, name, t, add.map((c) => c.id).join(','), drop.join(','))) });

test('the stock: signed codes, each handed out once, then the latest again; nothing forged gets in', async () => {
  const s = await serveAt();
  const a = nameKey(PHRASE), b = nameKey(OTHER);
  const code = (i, until = later()) => buildPayCode({ address: ADDRESS, ark: `tark1q${i}`, sequentia: sqr(until, i) });
  try {
    await post(`${s.base}/lnaddr/-/register`, reg(a, 'alice'));
    const three = [1, 2, 3].map((i) => signCode(a.priv, DOMAIN, 'alice', code(i)));
    let r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', three));
    assert.deepEqual(r, { status: 200, body: { ok: true, held: three.map((c) => c.id) } });

    // Refused: the message signed by another key; a code signed by another key; a code whose id is
    // not its hash; a code of another name; a stale message.
    r = await post(`${s.base}/lnaddr/-/stock`, { ...stockMsg(a, 'alice', []), sig: stockMsg(b, 'alice', []).sig });
    assert.equal(r.status, 403);
    const theirs = signCode(b.priv, DOMAIN, 'alice', code(9));
    r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', [theirs]));
    assert.deepEqual(r, { status: 403, body: { ok: false, error: 'The signature does not verify.', code: 'signature' } });
    r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', [{ ...signCode(a.priv, DOMAIN, 'alice', code(8), 'f'.repeat(32)) }]));
    assert.equal(r.status, 400); assert.match(r.body.error, /id is not its hash/);
    r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', [signCode(a.priv, DOMAIN, 'bob', code(7))]));
    assert.equal(r.status, 403);
    r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', [], [], ts() - 3600));
    assert.equal(r.body.code, 'clock');

    // Newest first so an active profile takes precedence over a closed profile, each once.
    const got = [];
    for (let i = 0; i < 3; i++) got.push((await get(`${s.base}/lnaddr/alice`)).body);
    assert.deepEqual(got.map((g) => g.id), three.map((c) => c.id).reverse());
    assert.ok(got.every((g) => g.pubkey === a.pub && g.fresh === true && g.reused === false));
    // Empty, the wallet closed: the latest again, marked so.
    const again = (await get(`${s.base}/lnaddr/alice`)).body;
    assert.equal(again.id, three[0].id); assert.equal(again.reused, true);
    // A replayed message never puts a code handed out back.
    r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', three));
    assert.deepEqual(r.body.held, []);
    // A code whose request lapses within two hours is never handed out, and is dropped.
    const soon = signCode(a.priv, DOMAIN, 'alice', code(4, ts() + 3600));
    const fine = signCode(a.priv, DOMAIN, 'alice', code(5));
    r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', [soon, fine]));
    assert.deepEqual(r.body.held, [fine.id]);
    // The wallet takes one back.
    r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', [], [fine.id]));
    assert.deepEqual(r.body.held, []);
    // The stock outlives a restart.
    const six = signCode(a.priv, DOMAIN, 'alice', code(6));
    await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', [six]));
    await s.close();
    const s2 = await serveAt({ dir: s.dir });
    try { assert.equal((await get(`${s2.base}/lnaddr/alice`)).body.id, six.id); } finally { await s2.close(); }
  } finally { await s.close().catch(() => {}); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('lookups are limited per name and per network: nobody drains a stock', async () => {
  const s = await serveAt({ cfg: { nameBurst: 3, nameEveryMs: 60_000, netBurst: 5, netEveryMs: 60_000 } });
  const a = nameKey(PHRASE);
  try {
    await post(`${s.base}/lnaddr/-/register`, reg(a, 'alice'));
    const codes = [1, 2, 3, 4, 5].map((i) => signCode(a.priv, DOMAIN, 'alice', buildPayCode({ address: ADDRESS, sequentia: sqr(later(), i) })));
    await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', codes));
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await get(`${s.base}/lnaddr/alice`)).body);
    assert.deepEqual(ids.slice(0, 3).map((x) => x.reused), [false, false, false]);
    assert.deepEqual(ids.slice(3).map((x) => [x.id, x.reused]), [[codes[2].id, true], [codes[2].id, true]], 'past the name\'s limit: the latest again');
    // The stock still holds the other two.
    const left = await post(`${s.base}/lnaddr/-/stock`, stockMsg(a, 'alice', []));
    assert.deepEqual(left.body.held, [codes[0].id, codes[1].id]);
    // The network's limit (5 lookups) is reached: refused for a while, whatever the name.
    let r = await get(`${s.base}/lnaddr/alice`);
    assert.equal(r.status, 429); assert.equal(r.body.reason, NAME_WORDS.busy);
    r = await get(`${s.base}/lnaddr/nobody`);
    assert.equal(r.status, 429);
    // Behind the proxy, the address it adds last counts, not one the client wrote.
    const h = (xff) => fetch(`${s.base}/lnaddr/alice`, { headers: { 'x-forwarded-for': xff } }).then((x) => x.status);
    assert.equal(await h('10.0.0.1, 203.0.113.9'), 200);
    assert.equal(await h('203.0.113.200'), 200, 'the same /24');
    for (let i = 0; i < 4; i++) await h('203.0.113.7');
    assert.equal(await h('1.2.3.4, 203.0.113.50'), 429, 'a forged first entry does not help');
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('end to end with a stock: closed, a payer still gets new codes; open, the wallet fills it again', async () => {
  const s = await serveAt({ cfg: { nameBurst: 100, netBurst: 100 } });
  const k = nameKey(PHRASE);
  const store = new Map();
  let nextUnused = 0, made = 0;
  const addr = (i) => `tb1q${'q'.repeat(30)}${i}`;
  const wallet = mountLnAddress({
    base: s.base, domain: DOMAIN, key: () => k,
    invoice: async () => { throw new Error('no'); }, code: async () => { throw new Error('the stock makes codes'); },
    stockCode: async (index) => { made++; return buildPayCode({ address: ADDRESS, ark: `tark1qi${index}`, sequentia: sqr(later(), index) }); },
    nextUnused: () => nextUnused, shownIndex: () => nextUnused,
    limits: () => ({ min_sat: 1000, max_sat: 2_000_000 }),
    store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) },
    retryMs: 100, topUpEveryMs: 0,
  });
  const pins = new Map(), pinStore = { get: (x) => pins.get(x) ?? null, set: (x, v) => pins.set(x, v) };
  const look = () => resolveLnAddress({ text: 'alice@sequentiatestnet.com', asset: 'BTC', domain: DOMAIN, base: s.base, decode: decodeBolt11, pins: pinStore });
  try {
    await wallet.register('alice');
    for (let i = 0; i < 40 && Object.keys(wallet.stock().mine).length < STOCK_SIZE; i++) await new Promise((ok) => setTimeout(ok, 25));
    const indices = Object.values(wallet.stock().mine).map((c) => c.index).sort((x, y) => x - y);
    assert.equal(indices.length, STOCK_SIZE, 'the stock is filled at once');
    assert.ok(indices.every((i) => i > 0 && i < RECEIVE_GAP), `inside the window, never the address on screen: ${indices}`);
    wallet.stop();
    await new Promise((ok) => setTimeout(ok, 3200));            // offline now

    // Closed: ten payers, ten different signed codes; the eleventh gets the last again, without
    // its single-use part.
    const seen = new Set();
    let pinned = false;
    for (let i = 0; i < STOCK_SIZE; i++) {
      const r = await look();
      if (!pinned) {
        assert.equal(pins.has('alice@sequentiatestnet.com'), false, 'a lookup does not keep the key');
        assert.equal(r.pin && r.pin.key, k.pub);
        commitNamePin(pinStore, r.pin);
        pinned = true;
      }
      assert.equal(r.reused, false); seen.add(readPayCode(r.code).ark);
    }
    assert.equal(seen.size, STOCK_SIZE);
    const eleventh = await look();
    assert.equal(eleventh.reused, true); assert.equal(readPayCode(eleventh.code).sequentia, null);
    assert.ok(seen.has(readPayCode(eleventh.code).ark));
    assert.equal(made, STOCK_SIZE);

    // Two of them were paid; the wallet opens, sees it and fills the stock again, past them.
    nextUnused = 6;
    wallet.start();
    for (let i = 0; i < 80 && (wallet.stock().handed.length < STOCK_SIZE || Object.keys(wallet.stock().mine).length < STOCK_SIZE); i++) await new Promise((ok) => setTimeout(ok, 25));
    const again = Object.values(wallet.stock().mine).map((c) => c.index);
    assert.equal(again.length, STOCK_SIZE);
    assert.ok(again.every((i) => i >= 6 && i < 6 + RECEIVE_GAP && i !== 6), `${again}`);
    assert.equal(wallet.stock().handed.length, STOCK_SIZE, 'the handed-out ones are remembered');
    const r = await look();
    assert.equal(r.fresh, true);
    // The key was kept when the first payment was confirmed.
    assert.equal(pins.get('alice@sequentiatestnet.com'), k.pub);
  } finally { wallet.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

// Every wallet holds a name by default (lnaddr.js `ensure`), against the service itself. Each wallet
// made here is stopped in `finally`, so a failing assertion fails the test instead of leaving a
// wallet's link running and the test hanging.
function walletsAt (s, k) {
  const made = [];
  const mk = (store = new Map(), { base = s.base, fetch: fetchFn } = {}) => {
    const w = mountLnAddress({
      base, domain: DOMAIN, key: () => k, invoice: async () => { throw new Error('none') }, code: async () => null,
      store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) },
      retryMs: 50, log: (...a) => process.env.RX2DBG && console.log(...a), ...(fetchFn ? { fetch: fetchFn } : {}),
    });
    made.push(w); return w;
  };
  return { mk, stopAll: () => { for (const w of made) w.stop(); } };
}

test('the default name: the word name with nothing asked, the same one back after a restore, none after Remove', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE);
  const { mk, stopAll } = walletsAt(s, k);
  try {
    const w = mk();
    const name = await w.ensure();
    assert.match(name, /^[a-z]+$/, 'a word name');
    assert.equal(w.isWordName(), true);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${k.pub}`)).body.name, name);
    // Restored elsewhere (a fresh store): the name its key holds, not another.
    const again = mk();
    assert.equal(await again.ensure(), name);
    // Not in developer mode (`want` says no): nothing is registered by itself.
    await w.release();
    await post(`${s.base}/lnaddr/-/register`, reg(k, 'devname'));
    await post(`${s.base}/lnaddr/-/release`, rel(k, 'devname'));
    await post(`${s.base}/lnaddr/-/register`, reg(k, 'devname2'));
    await post(`${s.base}/lnaddr/-/release`, rel(k, 'devname2'));
    // Removed by the person: never given again by itself, until the person takes one.
    const store = new Map(); const w2 = mk(store);
    assert.equal(await w2.ensure(), null);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${k.pub}`)).body.name, null);
    await w2.claimWordName();
    assert.equal(w2.removed(), false);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${k.pub}`)).body.declined, false, 'taking a name clears the mark');
    await w2.release();
    assert.equal(w2.removed(), true);
    assert.equal(await w2.ensure(), null);
  } finally { stopAll(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a removal holds on every device and after a restore: the service keeps it per key', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE), other = nameKey(OTHER);
  const { mk, stopAll } = walletsAt(s, k);
  try {
    // Device A takes its default name and removes it.
    const a = mk();
    const name = await a.ensure();
    assert.ok(name);
    await a.release();
    let mine = (await get(`${s.base}/lnaddr/-/mine?pubkey=${k.pub}`)).body;
    assert.deepEqual([mine.name, mine.declined], [null, true]);
    // Device B, a fresh browser with the same phrase (or a restore): no name made by itself, and
    // it keeps the removal as its own from then on.
    const bStore = new Map(); const b = mk(bStore);
    assert.equal(await b.ensure(), null);
    assert.equal(b.removed(), true);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${k.pub}`)).body.name, null);
    // The name stays the key's: no other key takes it, and nobody is sent anywhere at it.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(other, name))).status, 409);
    assert.equal((await get(`${s.base}/lnaddr/${name}`)).status, 404);
    // Releasing a name marks that key too.
    await post(`${s.base}/lnaddr/-/register`, reg(other, 'othername'));
    await post(`${s.base}/lnaddr/-/release`, rel(other, 'othername'));
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${other.pub}`)).body.declined, true);
    // A wallet that never had a name still gets one.
    const fresh = nameKey('legal winner thank year wave sausage worth useful legal winner thank yellow');
    const { mk: mkOther, stopAll: stopOther } = walletsAt(s, fresh);
    try { assert.ok(await mkOther().ensure(), 'another key: its word name'); } finally { stopOther(); }
    // The person takes a name again on B: every device then keeps it, A included.
    const chosen = await b.claimWordName();
    assert.equal(await mk().ensure(), chosen);
  } finally { stopAll(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a removal only this device knows of (the service never saw it) is told to the service', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE);
  const { mk, stopAll } = walletsAt(s, k);
  try {
    // The flag this device kept when its person removed the name, the service holding nothing.
    const store = new Map([['lnaddr.removed', '1']]);
    assert.equal(await mk(store).ensure(), null);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${k.pub}`)).body.declined, true);
    // Another device then makes none either.
    assert.equal(await mk().ensure(), null);
    // The mark is signed by the key: nobody else can set it.
    const t = ts(), forged = { pubkey: k.pub, ts: t, sig: signWith(nameKey(OTHER).priv, signedDigest('decline', DOMAIN, '-', k.pub, t)) };
    const r = await post(`${s.base}/lnaddr/-/decline`, forged);
    assert.equal(r.status, 403);
  } finally { stopAll(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('the default name while the service does not answer: unreachable, asked again, the name once it answers', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE);
  let down = true, changes = 0;
  const store = new Map();
  const flaky = (...a) => (down ? Promise.reject(new TypeError('fetch failed')) : fetch(...a));
  const w = mountLnAddress({
    base: s.base, domain: DOMAIN, key: () => k, invoice: async () => { throw new Error('none') }, code: async () => null,
    store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) },
    retryMs: 40, fetch: flaky, onChange: () => { changes++ },
  });
  try {
    const ensured = w.ensure();
    await new Promise((ok) => setTimeout(ok, 150));
    assert.equal(w.unreachable(), true); assert.equal(w.name(), null);
    down = false;
    const name = await ensured;
    assert.ok(name); assert.equal(w.unreachable(), false); assert.equal(w.name(), name);
    assert.ok(changes >= 2, 'the page is told both times, so it redraws without a reload');
  } finally { w.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('new names are limited per network; a key re-registering its own name is not', async () => {
  const s = await serveAt({ cfg: { newBurst: 2, newEveryMs: 60_000 } });
  try {
    const keys = ['a', 'b', 'c'].map((x) => nameKey(`${PHRASE.split(' ').slice(0, 11).join(' ')} ${x === 'a' ? 'about' : x === 'b' ? 'abstract' : 'absurd'}`));
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(keys[0], 'one'))).status, 200);
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(keys[1], 'two'))).status, 200);
    const r = await post(`${s.base}/lnaddr/-/register`, reg(keys[2], 'three'));
    assert.equal(r.status, 429); assert.equal(r.body.code, 'busy');
    assert.equal(r.body.error, 'Too many names were made from your network just now. Try again in a few minutes.');
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(keys[0], 'one'))).status, 200, 'its own name again');
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('the default name while new names from the network are limited: refused() says so, and it is asked again', async () => {
  const s = await serveAt({ cfg: { newBurst: 1, newEveryMs: 400 } });
  let key = nameKey(PHRASE), changes = 0;
  const store = new Map();
  const w = mountLnAddress({
    base: s.base, domain: DOMAIN, key: () => key, invoice: async () => { throw new Error('none') }, code: async () => null,
    store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) },
    retryMs: 100, onChange: () => { changes++ },
  });
  try {
    // Another wallet on the same network takes the one new name allowed now.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(nameKey(OTHER), 'first'))).status, 200);
    const ensured = w.ensure();
    await new Promise((ok) => setTimeout(ok, 60));
    assert.equal(w.refused(), 'busy'); assert.equal(w.name(), null); assert.equal(w.unreachable(), false);
    const name = await ensured;
    assert.ok(name, 'the name once the network may make one again');
    assert.equal(w.refused(), null);
    assert.ok(changes >= 2);
  } finally { key = null; w.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

// A name released or moved on one device, while another shows it (web #809): the open wallet hears
// it at once, a kept name is shown only once the service confirms it, and nobody else ever gets it.
test('a released or moved name: the open wallet hears it at once, and no other key ever gets it', async () => {
  const s = await serveAt({ cfg: { holdMs: 20_000 } });
  const k = nameKey(PHRASE), thief = nameKey(OTHER);
  const made = [];
  const mk = (store = new Map(), extra = {}) => {
    const w = mountLnAddress({
      base: s.base, domain: DOMAIN, key: () => k, invoice: async () => { throw new Error('none') }, code: async () => null,
      limits: () => ({ min_sat: 1, max_sat: 1000 }), store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) },
      retryMs: 50, ...extra,
    });
    made.push(w); return w;
  };
  const until = async (f, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await new Promise((ok) => setTimeout(ok, 20)); } return f(); };
  try {
    // Device A shows the name, its link to the service open (a wait held for 20 s).
    const aStore = new Map(); const a = mk(aStore);
    const name = await a.ensure(); a.start();
    assert.equal(a.verified(), true);
    await new Promise((ok) => setTimeout(ok, 150));
    // Device B removes it: A's wait ends at once and A stops showing it, long before 20 s.
    const t0 = Date.now();
    await post(`${s.base}/lnaddr/-/release`, rel(k, name));
    assert.equal(await until(() => a.name() === null), true);
    assert.ok(Date.now() - t0 < 2000, `heard in ${Date.now() - t0} ms`);
    assert.equal(a.verified(), false);
    // Another key cannot take it, and a payer holding it is sent nowhere.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(thief, name))).status, 409);
    assert.equal((await get(`${s.base}/lnaddr/${name}`)).status, 404);
    assert.equal((await get(`${s.base}/.well-known/lnurlp/${name}`)).status, 404);
    // A page reloaded with the name still kept from before: not confirmed, so not shown.
    const stale = mk(new Map([['lnaddr.name', name]]));
    assert.equal(stale.name(), name); assert.equal(stale.verified(), false);
    await stale.recover();
    assert.equal(stale.name(), null); assert.equal(stale.verified(), false);
    // The name changed on another device while A is open: A drops the old one and finds the new.
    await post(`${s.base}/lnaddr/-/register`, reg(k, 'firstname'));
    const c = mk(new Map()); await c.recover(); c.start();
    assert.equal(c.name(), 'firstname'); assert.equal(c.verified(), true);
    await new Promise((ok) => setTimeout(ok, 150));
    await post(`${s.base}/lnaddr/-/register`, reg(k, 'secondname'));
    assert.equal(await until(() => c.name() === 'secondname' && c.verified()), true, `now ${c.name()}`);
    assert.equal((await get(`${s.base}/lnaddr/firstname`)).status, 404);
  } finally { for (const w of made) w.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a kept name is shown only once the service confirms it, and a lookup that hangs is cut short', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE);
  let hang = true;
  const slow = (url, opts) => (hang && String(url).includes('/mine')
    ? new Promise((_, no) => opts && opts.signal && opts.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    : fetch(url, opts));
  let w = null;
  try {
    await post(`${s.base}/lnaddr/-/register`, reg(k, 'keptname'));
    const store = new Map([['lnaddr.name', 'keptname']]);
    w = mountLnAddress({ base: s.base, domain: DOMAIN, key: () => k, invoice: async () => { throw new Error('none') }, code: async () => null,
      store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) }, fetch: slow, lookUpTimeoutMs: 200 });
    assert.equal(w.verified(), false, 'not shown before the service answers');
    const t0 = Date.now();
    await w.recover();
    assert.ok(Date.now() - t0 < 1500, 'the lookup is bounded');
    assert.equal(w.unreachable(), true); assert.equal(w.verified(), false);
    hang = false;
    await w.recover();
    assert.equal(w.verified(), true); assert.equal(w.unreachable(), false);
  } finally { if (w) w.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('the name a key holds (/mine) is looked up by an index and limited per network', async () => {
  const s = await serveAt({ cfg: { netBurst: 2, netEveryMs: 60_000 } });
  try {
    const pk = nameKey(PHRASE).pub;
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${pk}`)).status, 200);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${pk}`)).status, 200);
    const r = await get(`${s.base}/lnaddr/-/mine?pubkey=${pk}`);
    assert.equal(r.status, 429); assert.equal(r.body.code, 'busy');
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

// RV80 F4: open wallets asking for their own name never hide it, nor use up their payers' lookups.
const signedMine = (k, t = ts()) => `pubkey=${k.pub}&ts=${t}&sig=${signWith(k.priv, signedDigest('mine', DOMAIN, '-', k.pub, t))}`;
test('a wallet\'s own /mine, signed: a budget per key, apart from the payers\' lookups', async () => {
  const s = await serveAt({ cfg: { netBurst: 3, netEveryMs: 60_000 } });
  const keys = Array.from({ length: 8 }, (_, i) => nameKey(`${PHRASE.split(' ').slice(0, 11).join(' ')} ${['about', 'abstract', 'absurd', 'access', 'accident', 'account', 'accuse', 'achieve'][i]}`));
  try {
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(keys[0], 'heldname'))).status, 200);
    // Eight wallets on one network, each asking six times at once: all answered.
    for (const k of keys) for (let i = 0; i < 6; i++) assert.equal((await get(`${s.base}/lnaddr/-/mine?${signedMine(k)}`)).status, 200);
    // A seventh at once for one key: that key waits; the others and the payers do not.
    assert.equal((await get(`${s.base}/lnaddr/-/mine?${signedMine(keys[0])}`)).status, 429);
    // The payers' budget is whole: three lookups, then the network's limit.
    for (let i = 0; i < 3; i++) assert.equal((await get(`${s.base}/.well-known/lnurlp/heldname`)).status, 200);
    assert.equal((await get(`${s.base}/.well-known/lnurlp/heldname`)).status, 429);
    // Unsigned, or signed by another key, it is the payers' budget (spent now) or refused.
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${keys[1].pub}`)).status, 429);
    const t = ts(), forged = `pubkey=${keys[0].pub}&ts=${t}&sig=${signWith(keys[2].priv, signedDigest('mine', DOMAIN, '-', keys[0].pub, t))}`;
    assert.equal((await get(`${s.base}/lnaddr/-/mine?${forged}`)).status, 403);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?${signedMine(keys[1], t - 3600)}`)).status, 400);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('eight wallets open on one network for ten minutes, each checking its name every 30 s: no name hidden, no payer refused', async () => {
  let clock = Date.now();
  const s = await serveAt({ cfg: { now: () => clock } });
  const keys = Array.from({ length: 8 }, (_, i) => nameKey(`${PHRASE.split(' ').slice(0, 11).join(' ')} ${['about', 'abstract', 'absurd', 'access', 'accident', 'account', 'accuse', 'achieve'][i]}`));
  try {
    for (let i = 0; i < 8; i++) assert.equal((await post(`${s.base}/lnaddr/-/register`, { ...reg(keys[i], 'wallet' + i, Math.floor(clock / 1000)) })).status, 200);
    let refusedOwn = 0, refusedPayer = 0, asks = 0, pays = 0;
    // Each wallet's check as the page makes it: once at start, then every 30 s; a payer every 30 s.
    for (let sec = 0; sec <= 600; sec += 5) {
      clock += 5_000;
      for (let i = 0; i < 8; i++) if ((sec + i * 5) % 30 === 0) { asks++; if ((await get(`${s.base}/lnaddr/-/mine?${signedMine(keys[i], Math.floor(clock / 1000))}`)).status !== 200) refusedOwn++; }
      if (sec % 30 === 15) { pays++; if ((await get(`${s.base}/.well-known/lnurlp/wallet${(sec / 30) % 8 | 0}`)).status === 429) refusedPayer++; }
    }
    assert.deepEqual({ refusedOwn, refusedPayer }, { refusedOwn: 0, refusedPayer: 0 }, `${asks} checks, ${pays} payer lookups`);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

// Signature checks paid for first (web #815): a request from network `net` (the proxy's
// X-Forwarded-For, as on the box).
const fromNet = (net) => ({ 'x-forwarded-for': net });
const getFrom = async (url, net) => { const r = await fetch(url, { headers: fromNet(net) }); return r.status; };
const postFrom = async (url, body, net) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...fromNet(net) }, body: JSON.stringify(body) }); return r.status; };
test('every signature check is paid for first, per network: wrong signatures are limited, payers and other networks never', async () => {
  const s = await serveAt({ cfg: { sigBurst: 10, sigEveryMs: 60_000, netBurst: 1_000, newBurst: 1_000 } });
  const a = nameKey(PHRASE), b = nameKey(OTHER), t = ts(), bad = '1'.repeat(128);
  const A = '203.0.113.7', B = '198.51.100.20';
  try {
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice'), B), 200);
    // Ten checks from A's network, each refused for its signature; then 429 before any check, on
    // /mine and on every signed POST route.
    for (let i = 0; i < 9; i++) assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?pubkey=${a.pub}&ts=${t}&sig=${bad}`, A), 403);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, { name: 'mallory', pubkey: b.pub, ts: t, sig: bad }, A), 403);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?pubkey=${a.pub}&ts=${t}&sig=${bad}`, A), 429);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a)}`, A), 429, 'a valid one too: the network\'s budget is spent');
    for (const [route, body] of [['register', { name: 'mallory', pubkey: b.pub, ts: t, sig: bad }], ['release', { name: 'alice', ts: t, sig: bad }],
      ['decline', { pubkey: b.pub, ts: t, sig: bad }], ['stock', { name: 'alice', ts: t, add: [], drop: [], sig: bad }],
      ['wait', { name: 'alice', ts: t, min_sat: 1, max_sat: 2, sig: bad }]]) {
      assert.equal(await postFrom(`${s.base}/lnaddr/-/${route}`, body, A), 429, route);
    }
    // Payers on that network are not touched: their lookups check no signature.
    assert.equal(await getFrom(`${s.base}/lnaddr/alice`, A), 200);
    assert.equal(await getFrom(`${s.base}/.well-known/lnurlp/alice`, A), 200);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?pubkey=${a.pub}`, A), 200, 'an unsigned /mine is a payer\'s lookup');
    // Another network's wallets are not touched either.
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a)}`, B), 200);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(b, 'bobname'), B), 200);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a wallet\'s signed /mine replayed from another network spends that network\'s budget, never the wallet\'s', async () => {
  const s = await serveAt({ cfg: { mineBurst: 3, mineEveryMs: 60_000 } });
  const a = nameKey(PHRASE), url = `${s.base}/lnaddr/-/mine?${signedMine(a)}`;
  try {
    // The same URL, ten times from another network: its key's budget there runs out.
    const there = []; for (let i = 0; i < 10; i++) there.push(await getFrom(url, `198.51.100.${i}`));
    assert.deepEqual(there.filter((x) => x === 200).length, 3); assert.deepEqual(there.filter((x) => x === 429).length, 7);
    // The wallet's own network: its whole budget is there.
    for (let i = 0; i < 3; i++) assert.equal(await getFrom(url, '203.0.113.10'), 200, `the wallet's own check ${i + 1}`);
    assert.equal(await getFrom(url, '203.0.113.10'), 429);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a check refused for too many requests (429) leaves the name shown, and is not the service unreachable', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE);
  let busy = false;
  const store = new Map();
  const f = (url, opts) => (busy && String(url).includes('/mine') ? Promise.resolve(new Response('{"ok":false,"error":"busy","code":"busy"}', { status: 429 })) : fetch(url, opts));
  const w = mountLnAddress({ base: s.base, domain: DOMAIN, key: () => k, invoice: async () => { throw new Error('none') }, code: async () => null,
    store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) }, fetch: f });
  try {
    await post(`${s.base}/lnaddr/-/register`, reg(k, 'shownname'));
    await w.recover();
    assert.deepEqual([w.name(), w.verified(), w.unreachable()], ['shownname', true, false]);
    busy = true;
    await w.recover();
    assert.deepEqual([w.name(), w.verified(), w.unreachable()], ['shownname', true, false]);
  } finally { w.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('Settings says the name can be looked up by anyone, and what a payer sees (#805)', () => {
  assert.match(NAME_WORDS.tip, /^Anyone can look this name up and pay you at it, in any amount they choose, and see the address each payment goes to\./);
});

for (const oldCount of [STOCK_SIZE, 19, 20]) test(`closed profile with ${oldCount} codes yields to the active profile`, async () => {
  let clock = ts();
  const s = await serveAt({ cfg: { now: () => clock * 1000, stockMax: 20, nameBurst: 100, netBurst: 100 } });
  const a = nameKey(PHRASE), b = nameKey(PHRASE);
  const code = (k, i, until = clock + 3 * 86400) => signCode(k.priv, DOMAIN, 'alice', buildPayCode({ address: ADDRESS, sequentia: sqr(until, i) }));
  const stock = async (add = [], drop = []) => {
    const r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(b, 'alice', add, drop, clock));
    assert.equal(r.status, 200);
    return r.body.held;
  };
  try {
    await post(`${s.base}/lnaddr/-/register`, reg(a, 'alice', clock));
    const old = Array.from({ length: oldCount }, (_, i) => code(a, i));
    let held = await stock(old);
    const plan = planTopUp({ held, nowS: clock });
    assert.equal(plan.make, STOCK_SIZE);
    const fresh = Array.from({ length: plan.make }, (_, i) => code(b, 30 + i));
    held = await stock(fresh);
    const expected = [...old, ...fresh].slice(-20).map(c => c.id);
    assert.deepEqual(held, expected, 'oldest entries evicted at the cap');
    const mine = Object.fromEntries(fresh.map((c, index) => [c.id, { index, until: clock + 3 * 86400 }]));
    for (let i = 0; i < 3; i++) {
      assert.equal(planTopUp({ mine, held, nowS: clock }).make, 0);
      assert.deepEqual(await stock(fresh), expected, 'duplicate top-ups neither grow nor reorder stock');
    }
    // Expired additions cannot displace valid stock, even at the cap.
    assert.deepEqual(await stock([code(b, 80, clock - 1)]), expected);
    const r = await post(`${s.base}/lnaddr/-/stock`, stockMsg(b, 'alice', Array.from({ length: 21 }, (_, i) => code(b, 90 + i)), [], clock));
    assert.equal(r.status, 400, 'batch limit is still enforced');
    assert.deepEqual(await stock(), expected);
    // Expiry between stocking and lookup is pruned before choosing the newest valid code.
    const expiring = code(b, 120, clock + 7201);
    await stock([expiring]);
    clock += 2;
    const got = await Promise.all([get(`${s.base}/lnaddr/alice`), get(`${s.base}/lnaddr/alice`)]);
    assert.deepEqual(got.map(r => r.body.id).sort(), fresh.slice(-2).map(c => c.id).sort());
    held = await stock();
    assert.ok(!held.includes(expiring.id));
    assert.equal(planTopUp({ mine, held, nowS: clock }).make, 2);
    const replacements = [code(b, 121), code(b, 122)];
    held = await stock(replacements);
    for (const c of replacements) mine[c.id] = { until: clock + 3 * 86400 };
    assert.equal(planTopUp({ mine, held, nowS: clock }).make, 0);
    assert.ok(held.length <= 20);
    await s.close();
    const restarted = await serveAt({ dir: s.dir, cfg: { now: () => clock * 1000 } });
    try { assert.equal((await get(`${restarted.base}/lnaddr/alice`)).body.id, replacements[1].id); }
    finally { await restarted.close(); }
  } finally { await s.close().catch(() => {}); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('unverified pairs share a global budget; verified pairs and public mine retain service', async () => {
  const s = await serveAt({ cfg: { sigGlobalBurst: 2, sigGlobalEveryMs: 60_000, sigKeyBurst: 2, sigKeyEveryMs: 60_000 } });
  const a = nameKey(PHRASE), b = nameKey(OTHER);
  try {
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice'), '2001:db8:1::1'), 200);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, { ...reg(b, 'bob'), sig: '1'.repeat(128) }, '2002:db8::1'), 403);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(b)}`, '2003:db8::1'), 200);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a)}`, '2003:db8::1'), 429);
    for (let i = 0; i < 2; i++) assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a)}`, '2001:db8:1::2'), 200);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a)}`, '2001:db8:1::3'), 429);
    assert.equal(await getFrom(`${s.base}/lnaddr/alice`, '2003:db8::1'), 200);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('#818: IPv6 signature checks share a canonical /32', async () => {
  const { clientNet } = await import('./lnaddr.mjs');
  const req = (ip) => ({ socket: { remoteAddress: ip } });
  assert.equal(clientNet(req('2001:0db8:1::1'), 32), clientNet(req('2001:db8:ffff::2'), 32));
  assert.notEqual(clientNet(req('2001:db8:1::1')), clientNet(req('2001:db8:2::1')));
});

test('unverified requests cannot spend another network’s verified pair budget', async () => {
  const clock = Date.now(), t = Math.floor(clock / 1000);
  const s = await serveAt({ cfg: { now: () => clock, holdMs: 1, sigUnknownNetBurst: 240, sigGlobalBurst: 600 } });
  const a = nameKey(PHRASE), home = '203.0.113.1';
  const wait = { name: 'alice', ts: t, min_sat: 1, max_sat: 2 };
  try {
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice', t), home), 200);
    for (let i = 0; i < 260; i++) {
      assert.equal(await postFrom(`${s.base}/lnaddr/-/wait`, { ...wait, sig: '1'.repeat(128) }, '198.51.100.1'), i < 240 ? 403 : 429);
    }
    assert.equal(await postFrom(`${s.base}/lnaddr/-/wait`, { ...wait, sig: signWith(a.priv, signedDigest('wait', DOMAIN, 'alice', t, 1, 2)) }, home), 200);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a, t)}`, home), 200);
    // Naming a registered key from new networks still spends the global unknown-pair budget.
    for (let i = 0; i < 360; i++) {
      assert.equal(await postFrom(`${s.base}/lnaddr/-/wait`, { ...wait, sig: '1'.repeat(128) }, `10.${Math.floor(i / 256)}.${i % 256}.1`), i < 359 ? 403 : 429);
    }
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a, t)}`, home), 200);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('twelve unverified enrollment networks leave capacity for new wallets', async () => {
  const clock = Date.now(), t = Math.floor(clock / 1000);
  const s = await serveAt({ cfg: { now: () => clock, sigUnknownNetBurst: 10 } });
  const a = nameKey(PHRASE);
  try {
    for (let net = 0; net < 12; net++) for (let i = 0; i < 11; i++) {
      assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, { ...reg(a, 'alice', t), sig: '1'.repeat(128) }, `10.1.${net}.1`), i < 10 ? 403 : 429);
    }
    const home = '203.0.113.1';
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?pubkey=${a.pub}&ts=${t}&sig=invalid`, home), 200);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice', t), home), 200);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('verified pair trust expires and is capped; known pairs share a global ceiling', async () => {
  let clock = Date.now();
  const s = await serveAt({ cfg: { now: () => clock, verifiedPairMax: 1, verifiedPairMs: 1000,
    sigGlobalBurst: 2, sigGlobalEveryMs: 60_000, sigKnownBurst: 1, sigKnownEveryMs: 60_000 } });
  const a = nameKey(PHRASE), t = Math.floor(clock / 1000);
  const url = `${s.base}/lnaddr/-/mine?${signedMine(a, t)}`;
  try {
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice', t), '10.1.1.1'), 200);
    assert.equal(await getFrom(url, '10.1.2.1'), 200);
    assert.equal(await getFrom(url, '10.1.1.1'), 429, 'evicted pair needs unknown capacity');
    assert.equal(await getFrom(url, '10.1.2.1'), 200);
    assert.equal(await getFrom(url, '10.1.2.1'), 429, 'known global ceiling');
    clock += 1001;
    assert.equal(await getFrom(url, '10.1.2.1'), 429, 'expired trust needs unknown capacity');
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('distinct verified pairs share the known signature ceiling', async () => {
  const clock = Date.now(), t = Math.floor(clock / 1000);
  const s = await serveAt({ cfg: { now: () => clock, sigKnownBurst: 1 } });
  const a = nameKey(PHRASE), b = nameKey(OTHER);
  try {
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice', t), '10.1.1.1'), 200);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(b, 'bob', t), '10.1.2.1'), 200);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(a, t)}`, '10.1.1.1'), 200);
    assert.equal(await getFrom(`${s.base}/lnaddr/-/mine?${signedMine(b, t)}`, '10.1.2.1'), 429);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('default unknown budgets reserve capacity across networks', async () => {
  const clock = Date.now(), s = await serveAt({ cfg: { now: () => clock } });
  const req = ip => ({ socket: { remoteAddress: ip } });
  try {
    const { sigTake } = s.svc.__test__;
    for (const ip of ['192.0.2.1', '198.51.100.1', '203.0.113.1']) {
      assert.equal(sigTake(req(ip), 'unregistered', 20), true);
      assert.equal(sigTake(req(ip), 'unregistered'), false);
    }
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(nameKey(PHRASE), 'alice'), '10.1.1.1'), 200);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('pair admission requires successful registration; IPv6 pairs use /64', async () => {
  const clock = Date.now(), t = Math.floor(clock / 1000);
  const s = await serveAt({ cfg: { now: () => clock, holdMs: 1 } });
  const a = nameKey(PHRASE), b = nameKey(OTHER), home = '2001:db8:1::1';
  const req = ip => ({ socket: { remoteAddress: ip } });
  try {
    const { knownPair, sigTake } = s.svc.__test__;
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice', t), home), 200);
    assert.ok(knownPair(req(home), a.pub));
    assert.equal(knownPair(req('2001:db8:beef::1'), a.pub), null);
    assert.equal(knownPair(req('2001:db8:1:1::1'), a.pub), null);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(b, 'alice', t), '192.0.2.1'), 409);
    assert.equal(knownPair(req('192.0.2.1'), b.pub), null);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/decline`, { pubkey: b.pub, ts: t,
      sig: signWith(b.priv, signedDigest('decline', DOMAIN, '-', b.pub, t)) }, '192.0.2.1'), 200);
    assert.equal(knownPair(req('192.0.2.1'), b.pub), null);
    assert.equal(sigTake(req('2001:db8:beef::1'), a.pub, 19), true);
    assert.equal(sigTake(req('2001:db8:beef::1'), a.pub), false);
    const wait = { name: 'alice', ts: t, min_sat: 1, max_sat: 2,
      sig: signWith(a.priv, signedDigest('wait', DOMAIN, 'alice', t, 1, 2)) };
    assert.equal(await postFrom(`${s.base}/lnaddr/-/wait`, wait, home), 200);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('signature budget rejection does not partially deduct other buckets', async () => {
  let clock = Date.now();
  const s = await serveAt({ cfg: { now: () => clock, sigGlobalBurst: 1, sigGlobalEveryMs: 1000,
    sigUnknownNetBurst: 1, sigUnknownNetEveryMs: 60_000, sigBurst: 2, sigEveryMs: 60_000,
    sigKnownBurst: 1, sigKnownEveryMs: 1000 } });
  const a = nameKey(PHRASE), req = ip => ({ socket: { remoteAddress: ip } });
  try {
    const { sigTake, knownPair } = s.svc.__test__;
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice'), '192.0.2.1'), 200);
    assert.equal(sigTake(req('198.51.100.1'), 'new'), false, 'global rejection');
    clock += 1000;
    assert.equal(sigTake(req('198.51.100.1'), 'new'), true, 'unknown network token was preserved');
    assert.equal(sigTake(req('192.0.2.1'), a.pub), true);
    const before = knownPair(req('192.0.2.1'), a.pub).n;
    assert.equal(sigTake(req('192.0.2.1'), a.pub), false, 'known network cap');
    assert.equal(knownPair(req('192.0.2.1'), a.pub).n, before, 'pair token was preserved');
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('known global rejection preserves network and pair tokens', async () => {
  let clock = Date.now();
  const s = await serveAt({ cfg: { now: () => clock, sigKnownBurst: 1, sigKnownEveryMs: 1000,
    sigBurst: 2, sigEveryMs: 60_000 } });
  const a = nameKey(PHRASE), b = nameKey(OTHER), req = ip => ({ socket: { remoteAddress: ip } });
  try {
    const { sigTake, knownPair } = s.svc.__test__;
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(a, 'alice'), '192.0.2.1'), 200);
    assert.equal(await postFrom(`${s.base}/lnaddr/-/register`, reg(b, 'bobby'), '198.51.100.1'), 200);
    assert.equal(sigTake(req('192.0.2.1'), a.pub), true);
    const before = knownPair(req('198.51.100.1'), b.pub).n;
    assert.equal(sigTake(req('198.51.100.1'), b.pub), false);
    assert.equal(knownPair(req('198.51.100.1'), b.pub).n, before);
    clock += 1000;
    assert.equal(sigTake(req('198.51.100.1'), b.pub), true);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('stop() halts an in-flight ensure retry loop immediately so a failed test exits cleanly', async () => {
  const s = await serveAt();
  const k = nameKey(PHRASE);
  const store = new Map();
  let calls = 0;
  const w = mountLnAddress({
    base: s.base, domain: DOMAIN, key: () => k, invoice: async () => { throw new Error('none') }, code: async () => null,
    store: { get: (x) => store.get(x) ?? null, set: (x, v) => (v == null ? store.delete(x) : store.set(x, v)) },
    retryMs: 40, fetch: () => { calls++; return Promise.reject(new TypeError('fetch failed')); },
  });
  try {
    const ensured = w.ensure();
    await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(w.unreachable(), true);
    assert.ok(calls >= 1);
    w.stop();
    const settled = await Promise.race([ensured.then(() => true), new Promise((ok) => setTimeout(() => ok(false), 500))]);
    assert.equal(settled, true, 'stop() ends ensure() promptly instead of retrying forever');
    const after = calls;
    await new Promise((ok) => setTimeout(ok, 120));
    assert.equal(calls, after, 'no further retries after stop()');
  } finally { w.stop(); await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

function fastKey (seed) {
  const priv = createHash('sha256').update(`lnaddr-test-key:${seed}`).digest();
  return { priv, pub: Buffer.from(schnorr.getPublicKey(priv)).toString('hex') };
}
const postFullFrom = async (url, body, headers = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, retryAfter: r.headers.get('retry-after'), body: await r.json() };
};

test('#505: per-source daily registration limit returns 429 + Retry-After, isolates distinct source IPs, resets after window rollover, and never blocks same-key re-registration', async () => {
  assert.deepEqual(forbiddenIn(NEW_DAY_BUSY), []);
  let clock = 1_900_000_000_000;
  const nowS = () => Math.floor(clock / 1000);
  const s = await serveAt({ cfg: { now: () => clock, regPerDay: 2, regDayMs: 86_400_000, newBurst: 10, newEveryMs: 60_000 } });
  const k0 = fastKey(0), k1 = fastKey(1), k2 = fastKey(2), k3 = fastKey(3), k4 = fastKey(4), k5 = fastKey(5), k6 = fastKey(6);
  const srcA = { 'x-forwarded-for': '203.0.113.7' };
  const srcASameNet = { 'x-forwarded-for': '203.0.113.8' };
  const srcAMappedV6 = { 'x-forwarded-for': '::ffff:203.0.113.7' };
  const srcB = { 'x-forwarded-for': '198.51.100.42' };
  const v6A1 = { 'x-forwarded-for': '2001:db8:1:2::1' };
  const v6A2 = { 'x-forwarded-for': '2001:db8:1:2::99' };
  const v6B = { 'x-forwarded-for': '2001:db8:1:3::1' };
  try {
    // Invalid, unsigned, and conflicting requests must not consume daily quota or allocate map entries.
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, { name: 'ab', pubkey: k0.pub, ts: nowS(), sig: '0'.repeat(128) }, srcA)).status, 400);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, { name: 'badclock', pubkey: k0.pub, ts: nowS() - 3600, sig: '0'.repeat(128) }, srcA)).status, 400);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, { ...reg(k0, 'forged', nowS()), sig: '1'.repeat(128) }, srcA)).status, 403);
    assert.equal(s.svc.__test__.regTake.size(), 0, 'failed requests allocate no registration rate-limit entry');

    // First two registrations from 203.0.113.7 succeed (staggered 10 min apart).
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k0, 'alpha0', nowS()), srcA)).status, 200);
    clock += 10 * 60_000;
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k1, 'alpha1', nowS()), srcA)).status, 200);

    // Third new registration from 203.0.113.7 hits daily limit with 429 + Retry-After, even after network burst refills.
    clock += 20 * 60_000;
    const blocked = await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k2, 'alpha2', nowS()), srcA);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.ok, false);
    assert.equal(blocked.body.code, 'busy');
    assert.equal(blocked.body.error, NEW_DAY_BUSY);
    const expectedRetryS = Math.ceil((86_400_000 - 30 * 60_000) / 1000);
    assert.equal(blocked.retryAfter, String(expectedRetryS));
    assert.equal(blocked.body.retry_after, expectedRetryS);

    // IPv4-mapped IPv6 for the same IPv4 address shares the exact same daily quota.
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k2, 'alpha2', nowS()), srcAMappedV6)).status, 429);

    // Rotating to a new name with an already-registered key is still a new name and is blocked at the daily cap.
    const rotate = await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k0, 'alpha0-new', nowS()), srcA);
    assert.equal(rotate.status, 429);

    // Same-key idempotent re-registration / renewal of the SAME name is NOT blocked by the daily cap.
    const renew = await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k0, 'alpha0', nowS()), srcA);
    assert.equal(renew.status, 200);
    assert.equal(renew.body.name, 'alpha0');

    // Different source IPs are not blocked (both on the same /24 and on another network).
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k2, 'neighbor', nowS()), srcASameNet)).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k3, 'other0', nowS()), srcB)).status, 200);

    // IPv6 addresses in the same /64 share a source quota; a distinct /64 is independent.
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k4, 'v6name0', nowS()), v6A1)).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k5, 'v6name1', nowS()), v6A2)).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k6, 'v6name2', nowS()), v6A1)).status, 429);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(k6, 'v6name2', nowS()), v6B)).status, 200);

    // Advance just past the first registration's 24h expiry (currently at +30m, need +23h30m + 1s):
    // exactly one slot frees up, then the second slot remains until +10m later.
    clock += (86_400_000 - 30 * 60_000) + 1_000;
    const afterRollover = await postFullFrom(`${s.base}/lnaddr/-/register`, reg(fastKey(20), 'alpha3', nowS()), srcA);
    assert.equal(afterRollover.status, 200);
    const blockedAgain = await postFullFrom(`${s.base}/lnaddr/-/register`, reg(fastKey(21), 'alpha4', nowS()), srcA);
    assert.equal(blockedAgain.status, 429);
    assert.equal(Number(blockedAgain.retryAfter), 10 * 60 - 1);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('#505: spoofed X-Forwarded-For is ignored unless socket peer is a configured trusted proxy', async () => {
  // Direct unit verification across socket peers and trustProxy modes.
  const mkReq = (remoteAddress, xff) => ({
    socket: { remoteAddress },
    headers: xff !== undefined ? { 'x-forwarded-for': xff } : {},
  });
  // Default ('loopback'): non-loopback socket ignores spoofed X-Forwarded-For completely.
  assert.equal(clientIp(mkReq('203.0.113.42', '198.51.100.1')), '203.0.113.42');
  assert.equal(clientSource(mkReq('203.0.113.42', '198.51.100.1')), '203.0.113.42');
  assert.equal(clientNet(mkReq('203.0.113.42', '198.51.100.1')), '203.0.113.0/24');
  assert.equal(clientSource(mkReq('2001:db8:9:8::7', '198.51.100.1')), '2001:db8:9:8::/64');

  // Loopback trusts only the rightmost untrusted hop; forged leading entries and malformed tails are ignored.
  assert.equal(clientIp(mkReq('::FFFF:127.0.0.1', '198.51.100.1, 203.0.113.9')), '203.0.113.9');
  assert.equal(clientIp(mkReq('127.0.0.1', 'not-an-ip')), '127.0.0.1');

  // Explicit trusted proxy list: only listed proxy peers may forward, and chained trusted proxies peel right-to-left.
  const proxies = ['127.0.0.1', '10.0.0.1'];
  assert.equal(clientIp(mkReq('127.0.0.1', '1.2.3.4, 203.0.113.55, 10.0.0.1'), proxies), '203.0.113.55');
  assert.equal(clientIp(mkReq('198.51.100.99', '203.0.113.55, 10.0.0.1'), proxies), '198.51.100.99');
  assert.equal(clientIp(mkReq('127.0.0.1', '203.0.113.55'), false), '127.0.0.1');

  // End-to-end HTTP verification: when the socket peer (127.0.0.1) is NOT in trustProxy, rotating
  // spoofed X-Forwarded-For values on every request cannot bypass the per-source daily limit.
  const s = await serveAt({ cfg: { trustProxy: ['10.0.0.1'], regPerDay: 2, newBurst: 10 } });
  try {
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(fastKey(101), 'spoof1'), { 'x-forwarded-for': '198.51.100.1' })).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(fastKey(102), 'spoof2'), { 'x-forwarded-for': '198.51.100.2' })).status, 200);
    const r = await postFullFrom(`${s.base}/lnaddr/-/register`, reg(fastKey(103), 'spoof3'), { 'x-forwarded-for': '203.0.113.99' });
    assert.equal(r.status, 429, 'spoofed X-Forwarded-For from untrusted peer does not evade per-source limit');
    assert.ok(Number(r.retryAfter) >= 1);
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('#505: rate-limit tables prune expired entries and bound memory under many distinct source IPs', () => {
  let clock = 1_900_000_000_000;
  const lim = regLimiter({ limit: 3, windowMs: 60_000, now: () => clock, max: 50 });
  const bkt = bucket({ burst: 3, everyMs: 20_000, now: () => clock, max: 50 });

  // Preflight checks across 5,000 distinct IPs must not allocate entries.
  for (let i = 0; i < 5_000; i++) {
    const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
    assert.equal(lim.check(ip).ok, true);
    assert.equal(bkt.check(ip), true);
  }
  assert.equal(lim.size(), 0);
  assert.equal(bkt.size(), 0);

  // Active flood from 2,000 distinct source IPs never exceeds max (50).
  for (let i = 0; i < 2_000; i++) {
    const ip = `172.16.${(i >> 8) & 255}.${i & 255}`;
    assert.equal(lim.take(ip).ok, true);
    assert.equal(bkt(ip), true);
    assert.ok(lim.size() <= 50, `regLimiter bounded at 50 (got ${lim.size()})`);
    assert.ok(bkt.size() <= 50, `bucket bounded at 50 (got ${bkt.size()})`);
  }
  assert.equal(lim.size(), 50);
  assert.equal(bkt.size(), 50);

  // Once the window rolls over, expired entries are pruned automatically on next access.
  clock += 61_000;
  assert.equal(lim.check('192.0.2.1').ok, true);
  assert.equal(lim.size(), 0, 'all expired registration rate-limit entries pruned');
  assert.equal(bkt.check('192.0.2.1'), true);
  assert.equal(bkt.size(), 0, 'all refilled token-bucket entries pruned');
});

test('#505: stale inactive names expire and free both the name and maxNames slot while active waiting wallets keep theirs', async () => {
  let clock = 1_900_000_000_000;
  const nowS = () => Math.floor(clock / 1000);
  const ttlS = 120;
  const cfg = { now: () => clock, idleNameS: ttlS, maxNames: 2, pruneEveryMs: 0, holdMs: 20, regPerDay: 50, newBurst: 50 };
  let s = await serveAt({ cfg });
  const dir = s.dir;
  const activeKey = fastKey(201), staleKey = fastKey(202), tombKey = fastKey(203), claimerKey = fastKey(204), extraKey = fastKey(205);
  try {
    // Register and explicitly release a tombstoned name first (takes no maxNames slot, stays protected).
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(tombKey, 'retired', nowS()))).status, 200);
    assert.equal((await post(`${s.base}/lnaddr/-/release`, rel(tombKey, 'retired', nowS()))).status, 200);

    // Fill maxNames = 2 with `active` and `abandoned`.
    const t0 = nowS();
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(activeKey, 'active', t0))).status, 200);
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(staleKey, 'abandoned', t0))).status, 200);
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(extraKey, 'overflow', t0))).status, 503);

    // At +80s (< 120s TTL), `active`'s wallet polls /wait (refreshing its seen timestamp) while `abandoned` stays silent.
    clock += 80_000;
    const w = await post(`${s.base}/lnaddr/-/wait`, {
      name: 'active', ts: nowS(), min_sat: 1, max_sat: 1000,
      sig: signWith(activeKey.priv, signedDigest('wait', DOMAIN, 'active', nowS(), 1, 1000)),
    });
    assert.equal(w.status, 200);

    // Restart the service to prove persisted `seen` survives across restarts.
    await s.close();
    s = await serveAt({ dir, cfg });

    // Advance another 60s (total +140s from registration: `abandoned` is 140s idle >= 120s TTL;
    // `active` waited 60s ago < 120s TTL).
    clock += 60_000;

    // `active` remains protected: another key gets 409, and /mine still returns `active`.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(claimerKey, 'active', nowS()))).status, 409);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${activeKey.pub}`)).body.name, 'active');

    // Explicitly released tombstone `retired` also remains protected against takeover.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(claimerKey, 'retired', nowS()))).status, 409);

    // Even before any lookup of `abandoned`, registering a brand-new name `freshslot` at maxNames = 2
    // reaps expired `abandoned` and succeeds instead of returning 503 full.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(extraKey, 'freshslot', nowS()))).status, 200);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${staleKey.pub}`)).body.name, null);
    assert.equal((await get(`${s.base}/lnaddr/abandoned`)).status, 404);

    // Now let `freshslot` also go stale past TTL, and verify another key can claim the expired name directly
    // with a fresh `registered_at` timestamp.
    clock += (ttlS + 10) * 1000;
    // Keep `active` alive via idempotent same-key re-registration.
    assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(activeKey, 'active', nowS()))).status, 200);

    const claimTs = nowS();
    const claimed = await post(`${s.base}/lnaddr/-/register`, reg(claimerKey, 'freshslot', claimTs));
    assert.equal(claimed.status, 200);
    assert.equal(claimed.body.address, `freshslot@${DOMAIN}`);
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${claimerKey.pub}`)).body.name, 'freshslot');
    assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${extraKey.pub}`)).body.name, null);

    const signed = signCode(claimerKey.priv, DOMAIN, 'freshslot', buildPayCode({ address: ADDRESS }));
    assert.equal((await post(`${s.base}/lnaddr/-/stock`, stockMsg(claimerKey, 'freshslot', [signed], [], claimTs))).status, 200);
    const lookup = await get(`${s.base}/lnaddr/freshslot`);
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.pubkey, claimerKey.pub);
    assert.equal(lookup.body.registered_at, claimTs);
  } finally { await s.close().catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('#505: legacy persisted records without seen/lastSeenAt get a fallback timestamp on startup instead of being wiped on upgrade', async () => {
  let clock = 1_900_000_000_000;
  const nowS = () => Math.floor(clock / 1000);
  const ttlS = 300;
  const legacyKey = fastKey(301), sqlLegacyKey = fastKey(302), takerKey = fastKey(303);

  // 1. Legacy JSON store (both SQLite-import path and JSON-only fallback path) with ancient `at` and no `seen`.
  for (const useSqlite of [true, false]) {
    if (useSqlite && !sqliteAvailable()) continue;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnaddr-legacy-'));
    const file = path.join(dir, 'lnaddr-names.json');
    fs.writeFileSync(file, JSON.stringify({
      names: { legacyjson: { pubkey: legacyKey.pub, at: 1_700_000_000 } },
    }), { mode: 0o600 });
    if (!useSqlite) {
      const st = openNameStore({ storePath: file, sqlite: null, now: () => clock, flushMs: 10 });
      assert.equal(st.get('legacyjson').seen, nowS(), 'JSON fallback seeds missing seen with current startup time');
      st.close();
    }
    const s = await serveAt({ dir, cfg: { now: () => clock, idleNameS: ttlS, pruneEveryMs: 0 } });
    try {
      s.svc.__test__.pruneAll();
      assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${legacyKey.pub}`)).body.name, 'legacyjson', 'legacy JSON record survives upgrade');
      assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(takerKey, 'legacyjson', nowS()))).status, 409);

      // Halfway through TTL from upgrade: still alive.
      clock += 150_000;
      assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${legacyKey.pub}`)).body.name, 'legacyjson');

      // Past full TTL from upgrade without renewal: expires cleanly and can be claimed.
      clock += 160_000;
      assert.equal((await post(`${s.base}/lnaddr/-/register`, reg(takerKey, 'legacyjson', nowS()))).status, 200);
    } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // 2. Existing SQLite store rows with missing or corrupt/non-positive `seen` (`null`, `0`, `-5`, `"corrupt"`).
  if (sqliteAvailable()) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnaddr-sql-legacy-'));
    const file = path.join(dir, 'lnaddr-names.json');
    openNameStore({ storePath: file, now: () => clock }).close();
    const lib = createRequire(import.meta.url)('node:sqlite');
    const db = new lib.DatabaseSync(sqlitePathOf(file));
    const ins = db.prepare('INSERT INTO names (name, pubkey, rec, seen, stocked, live) VALUES (?, ?, ?, ?, 0, 1)');
    ins.run('legacysql', sqlLegacyKey.pub, JSON.stringify({ pubkey: sqlLegacyKey.pub, at: 1_700_000_000 }), 1_700_000_000);
    const kZero = fastKey(304), kNeg = fastKey(305), kNan = fastKey(306);
    ins.run('seenzero', kZero.pub, JSON.stringify({ pubkey: kZero.pub, at: 1_700_000_000, seen: 0 }), 0);
    ins.run('seenneg', kNeg.pub, JSON.stringify({ pubkey: kNeg.pub, at: 1_700_000_000, seen: -5 }), -5);
    ins.run('seennan', kNan.pub, JSON.stringify({ pubkey: kNan.pub, at: 1_700_000_000, seen: 'corrupt' }), 0);
    db.close();

    const s = await serveAt({ dir, cfg: { now: () => clock, idleNameS: ttlS, pruneEveryMs: 0 } });
    try {
      s.svc.__test__.pruneAll();
      for (const [nm, k] of [['legacysql', sqlLegacyKey], ['seenzero', kZero], ['seenneg', kNeg], ['seennan', kNan]]) {
        assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${k.pub}`)).body.name, nm, `${nm} survives restart`);
        assert.equal(s.svc.store.get(nm).seen, nowS(), `${nm} repaired to current startup time`);
      }
    } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('#505: returning owner authenticated wait, signed /mine, register, or stock renews an expired-but-unclaimed name without spending daily quota, and locked lookup returns 404 safely', async () => {
  let clock = 1_900_000_000_000;
  const nowS = () => Math.floor(clock / 1000);
  const ttlS = 120;
  const s = await serveAt({ cfg: { now: () => clock, idleNameS: ttlS, regPerDay: 2, newBurst: 10, pruneEveryMs: 0, holdMs: 15 } });
  const ownerA = fastKey(401), ownerB = fastKey(402), filler1 = fastKey(403), filler2 = fastKey(404), stranger = fastKey(405), lockedOwner = fastKey(406);
  const home = { 'x-forwarded-for': '203.0.113.77' };
  const otherIp = { 'x-forwarded-for': '198.51.100.88' };
  try {
    // Register `owner-wait` and `owner-mine` from another IP, plus `lockedname`.
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(ownerA, 'owner-wait', nowS()), otherIp)).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(ownerB, 'owner-mine', nowS()), otherIp)).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(lockedOwner, 'lockedname', nowS()), { 'x-forwarded-for': '192.0.2.99' })).status, 200);

    // Advance past idleNameS (150s > 120s) without periodic prune running yet.
    clock += 150_000;

    // Exhaust `home`'s daily new-name registration cap (regPerDay = 2) completely.
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(filler1, 'filler1', nowS()), home)).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(filler2, 'filler2', nowS()), home)).status, 200);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(stranger, 'filler3', nowS()), home)).status, 429);

    // Forged signatures on `wait`, `/mine`, and `register` for expired names return 403 and neither reap nor renew.
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/wait`, {
      name: 'owner-wait', ts: nowS(), min_sat: 1, max_sat: 100, sig: '1'.repeat(128),
    }, home)).status, 403);
    assert.equal((await fetch(`${s.base}/lnaddr/-/mine?pubkey=${ownerB.pub}&ts=${nowS()}&sig=${'1'.repeat(128)}`, { headers: home })).status, 403);
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, {
      name: 'owner-wait', pubkey: ownerA.pub, ts: nowS(), sig: '1'.repeat(128),
    }, home)).status, 403);

    // 1. Returning ownerA sends signed `/wait` from the rate-limited IP: verifies signature first, renews `seen`, and keeps `owner-wait`!
    const wRes = await postFullFrom(`${s.base}/lnaddr/-/wait`, {
      name: 'owner-wait', ts: nowS(), min_sat: 1, max_sat: 1000,
      sig: signWith(ownerA.priv, signedDigest('wait', DOMAIN, 'owner-wait', nowS(), 1, 1000)),
    }, home);
    assert.equal(wRes.status, 200);
    assert.equal(s.svc.store.get('owner-wait').seen, nowS());
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(stranger, 'owner-wait', nowS()), otherIp)).status, 409);

    // 2. Returning ownerB sends signed `/mine` from the rate-limited IP: verifies signature first, renews `seen`, and keeps `owner-mine`!
    const mRes = await fetch(`${s.base}/lnaddr/-/mine?${signedMine(ownerB, nowS())}`, { headers: home });
    assert.equal(mRes.status, 200);
    assert.equal((await mRes.json()).name, 'owner-mine');
    assert.equal(s.svc.store.get('owner-mine').seen, nowS());
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(stranger, 'owner-mine', nowS()), otherIp)).status, 409);

    // 3. Let both expire again (+150s, still inside the same 24h daily window so `home` is still at 429 daily cap);
    // verify returning ownerA renews via same-key `/register` (bypassing daily cap) and ownerB renews via `/stock`.
    clock += 150_000;
    assert.equal((await postFullFrom(`${s.base}/lnaddr/-/register`, reg(stranger, 'blockednew', nowS()), home)).status, 429);

    const regRenew = await postFullFrom(`${s.base}/lnaddr/-/register`, reg(ownerA, 'owner-wait', nowS()), home);
    assert.equal(regRenew.status, 200);
    assert.equal(s.svc.store.get('owner-wait').seen, nowS());

    const stockRenew = await postFullFrom(`${s.base}/lnaddr/-/stock`, stockMsg(ownerB, 'owner-mine', [], [], nowS()), home);
    assert.equal(stockRenew.status, 200);
    assert.equal(s.svc.store.get('owner-mine').seen, nowS());

    // Signed `/mine` before expiry also refreshes `seen` (not only once already expired).
    clock += 45_000;
    const preExpiryMine = await fetch(`${s.base}/lnaddr/-/mine?${signedMine(ownerB, nowS())}`, { headers: home });
    assert.equal(preExpiryMine.status, 200);
    assert.equal(s.svc.store.get('owner-mine').seen, nowS());

    // 4. Unauthenticated lookup on expired `lockedname` while SQLite holds a transient write lock answers 404 (never 500).
    if (sqliteAvailable()) {
      const file = path.join(s.dir, 'lnaddr-names.json');
      const lib = createRequire(import.meta.url)('node:sqlite');
      const db = new lib.DatabaseSync(sqlitePathOf(file));
      db.exec('BEGIN IMMEDIATE');
      try {
        assert.equal((await get(`${s.base}/lnaddr/lockedname`)).status, 404);
        assert.equal((await get(`${s.base}/.well-known/lnurlp/lockedname`)).status, 404);
        assert.equal((await get(`${s.base}/lnaddr/-/mine?pubkey=${lockedOwner.pub}`)).body.name, null);
      } finally {
        try { db.exec('ROLLBACK'); } catch {}
        db.close();
      }
    }
  } finally { await s.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('#505: parseLnaddrEnv enforces LNADDR_IDLE_NAME_S floor, trims whitespace, normalizes case, and warns on invalid proxy/numeric values', () => {
  const logs = [];
  const log = (...a) => logs.push(a.join(' '));

  // Whitespace-only values fall back cleanly to defaults (never parsed as 0).
  assert.deepEqual(parseLnaddrEnv({
    LNADDR_MIN_SAT: '   ',
    LNADDR_MAX_SAT: ' \t ',
    LNADDR_MAX_NAMES: '  ',
    LNADDR_REG_PER_DAY: ' ',
    LNADDR_REG_DAY_MS: '   ',
    LNADDR_IDLE_NAME_S: '  ',
    LNADDR_TRUST_PROXY: '   ',
  }, { log }), {});
  assert.equal(logs.length, 0);

  // Days-vs-seconds typo like LNADDR_IDLE_NAME_S=180 is ignored with a warning so the 180-day default stays intact.
  const subFloor = parseLnaddrEnv({ LNADDR_IDLE_NAME_S: ' 180 ' }, { log });
  assert.equal(subFloor.idleNameS, undefined);
  assert.equal(MIN_ENV_IDLE_NAME_S, 86400);
  assert.match(logs.pop(), /ignoring LNADDR_IDLE_NAME_S=180 below safe floor 86400s; using default/);

  // Explicit 0 disables expiry; values >= 86400 pass through; negative/NaN warn and fall back.
  assert.equal(parseLnaddrEnv({ LNADDR_IDLE_NAME_S: ' 0 ' }, { log }).idleNameS, 0);
  assert.equal(parseLnaddrEnv({ LNADDR_IDLE_NAME_S: ' 2592000 ' }, { log }).idleNameS, 2_592_000);
  assert.equal(parseLnaddrEnv({ LNADDR_IDLE_NAME_S: '-10' }, { log }).idleNameS, undefined);
  assert.match(logs.pop(), /ignoring invalid LNADDR_IDLE_NAME_S/);

  // LNADDR_REG_DAY_MS rejects < 1 (including fractional 0.5); LNADDR_REG_PER_DAY and LNADDR_MAX_NAMES accept 0 and reject negative/float.
  assert.equal(parseLnaddrEnv({ LNADDR_REG_DAY_MS: '0' }, { log }).regDayMs, undefined);
  assert.match(logs.pop(), /ignoring invalid LNADDR_REG_DAY_MS/);
  assert.equal(parseLnaddrEnv({ LNADDR_REG_DAY_MS: '0.5' }, { log }).regDayMs, undefined);
  assert.match(logs.pop(), /ignoring invalid LNADDR_REG_DAY_MS/);
  assert.equal(parseLnaddrEnv({ LNADDR_REG_DAY_MS: '-500' }, { log }).regDayMs, undefined);
  assert.match(logs.pop(), /ignoring invalid LNADDR_REG_DAY_MS/);
  assert.deepEqual(parseLnaddrEnv({ LNADDR_REG_PER_DAY: ' 0 ', LNADDR_MAX_NAMES: ' 0 ' }, { log }), { regPerDay: 0, maxNames: 0 });
  assert.equal(parseLnaddrEnv({ LNADDR_REG_PER_DAY: '2.5' }, { log }).regPerDay, undefined);
  assert.match(logs.pop(), /ignoring invalid LNADDR_REG_PER_DAY/);

  // LNADDR_TRUST_PROXY handles case/whitespace and warns on unparseable custom entries (failing closed if none parse).
  assert.equal(parseLnaddrEnv({ LNADDR_TRUST_PROXY: ' TRUE ' }, { log }).trustProxy, 'loopback');
  assert.equal(parseLnaddrEnv({ LNADDR_TRUST_PROXY: ' LoopBack ' }, { log }).trustProxy, 'loopback');
  assert.equal(parseLnaddrEnv({ LNADDR_TRUST_PROXY: ' FALSE ' }, { log }).trustProxy, false);
  assert.equal(parseLnaddrEnv({ LNADDR_TRUST_PROXY: ' 0 ' }, { log }).trustProxy, false);

  const mixed = parseLnaddrEnv({ LNADDR_TRUST_PROXY: ' 10.0.0.1 , not-an-ip , ::ffff:192.0.2.5 ' }, { log });
  assert.deepEqual(mixed.trustProxy, ['10.0.0.1', '192.0.2.5']);
  assert.match(logs.pop(), /ignoring invalid LNADDR_TRUST_PROXY entry "not-an-ip"/);

  const allBad = parseLnaddrEnv({ LNADDR_TRUST_PROXY: 'bad-host, 999.999.999.999' }, { log });
  assert.equal(allBad.trustProxy, false, 'fails closed when every custom proxy entry is invalid');
  assert.match(logs.join('\n'), /has no valid entries; disabling forwarded header trust/);
});

test('#505: startup idle-name prune waits 2 * onlineMs so reconnecting wallets mark themselves online before any sweep', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lnaddr-startup-grace-'));
  const file = path.join(dir, 'lnaddr-names.json');
  const reconnectKey = fastKey(501), goneKey = fastKey(502);
  const staleSeen = ts() - 300;
  const st = openNameStore({ storePath: file });
  const stockCode = signCode(reconnectKey.priv, DOMAIN, 'stock0', buildPayCode({ address: ADDRESS }));
  const oldStockSeen = ts() - 100 * 86400;
  // Seed multiple batches of idle stock so boot stock pruning is still active when startupPruner fires.
  for (let i = 0; i < 8; i++) {
    st.put(`stocked${i}`, { pubkey: fastKey(600 + i).pub, at: ts(), seen: ts(), stock: [{ ...stockCode, until: null }] });
  }
  for (let i = 0; i < 8; i++) {
    st.put(`oldstock${i}`, { pubkey: fastKey(700 + i).pub, at: oldStockSeen, seen: ts() - 30, stock: [{ ...stockCode, until: null }] });
  }
  st.put('reconnecting', { pubkey: reconnectKey.pub, at: staleSeen, seen: staleSeen });
  st.put('gonewallet', { pubkey: goneKey.pub, at: staleSeen, seen: staleSeen });
  st.close();

  // onlineMs = 50 -> default startupPruneDelayMs = 2 * 50 = 100 ms; pruneBatch = 2 & pruneGapMs = 35
  // keeps initial stock check multi-tick so startupPruner queues cleanly if pruning is mid-flight.
  const s = await serveAt({ dir, cfg: { onlineMs: 50, holdMs: 20, idleNameS: 60, idleStockS: 10, pruneBatch: 2, pruneGapMs: 35, pruneEveryMs: 0 } });
  try {
    // After initial setTimeout(0) tick (20 ms < 100 ms grace window), neither name has been pruned yet.
    await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(s.svc.store.get('reconnecting'), 'reconnecting name preserved during startup grace window');
    assert.ok(s.svc.store.get('gonewallet'), 'idle-name sweep has not run before 2 * onlineMs');

    // Reconnecting wallet re-enters `/wait` during the grace window and refreshes its state.
    const tNow = ts();
    const w = await post(`${s.base}/lnaddr/-/wait`, {
      name: 'reconnecting', ts: tNow, min_sat: 1, max_sat: 1000,
      sig: signWith(reconnectKey.priv, signedDigest('wait', DOMAIN, 'reconnecting', tNow, 1, 1000)),
    });
    assert.equal(w.status, 200);

    // Once the 2 * onlineMs startup delay elapses (even while boot stock pruning was mid-flight),
    // the queued sweep runs promptly without waiting 6h: `gonewallet` is reaped while `reconnecting` stays live.
    const t0 = Date.now();
    while (s.svc.store.get('gonewallet') && Date.now() - t0 < 2_000) await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(s.svc.store.get('gonewallet'), null, 'offline stale name reaped after startup grace window');
    assert.equal(s.svc.store.get('reconnecting')?.pubkey, reconnectKey.pub, 'reconnected wallet kept its name');
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

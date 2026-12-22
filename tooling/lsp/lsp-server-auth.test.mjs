// The hosted-Lightning service answers for a node only to that node's own device.
//
// This starts the real service (lsp-server.mjs) over a registry of three nodes of two devices,
// with a stand-in lightning-cli that records which node each command reached, and asks it the
// way the wallet does (../../seqln.js) and the way anyone holding the wallets' token can:
//
//   - a device's signed requests reach its own nodes, on every node endpoint the wallet uses;
//   - the wallets' token alone reaches no node, on every `/node/…` endpoint the service has;
//   - device A's signature reaches none of device B's nodes;
//   - a signed request is this request, now, once: a replay, an old one, a changed body, another
//     method or path are refused;
//   - the list of every node opens to the operator's token and to nothing else;
//   - a request that names no node reaches no device's node;
//   - with LSP_ALLOW_LEGACY_BEARER=1 the token alone goes through again, and the log says so.
//
//   node --test tooling/lsp/lsp-server-auth.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signRequest, devicePubkeyOf, AUTH_HEADERS, SKEW_S } from '../../lsp-auth.js';
import { lnDeriveNode, lnDeriveAsset } from '../../seqln-keys.js';
import {
  initSeqln, registerDeviceKey, forgetDeviceKeys, setDeviceKeyResolver, registerOwnStatusKeys,
  seqlnNodePay, seqlnNodePayStatus, seqlnNodePayQuote, seqlnNodeOnchain, seqlnNodeReceive, seqlnNodeInvoice, seqlnInvoiceStatus,
  seqlnNodeWithdraw, seqlnNodeHistory, seqlnGetStatus, seqlnListNodes, seqlnInboundQuote, nodeGetinfo, provisionNode, closeChannelLsp,
} from '../../seqln.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-auth-'));
const PUBLIC = 'the-token-every-wallet-holds';
const ADMIN = 'the-operators-own-token-' + 'k'.repeat(24);
const GOLD = '0f'.repeat(32);
const ASSET = 'ab'.repeat(32);
const LEGACY = 'cd'.repeat(32);

const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const privA = lnDeriveNode(PHRASE_A, 'btc').transportPrivkey;
const privA2 = lnDeriveAsset(PHRASE_A, ASSET).transportPrivkey;
const privB = lnDeriveNode(PHRASE_B, 'btc').transportPrivkey;
const pubA = devicePubkeyOf(privA), pubA2 = devicePubkeyOf(privA2), pubB = devicePubkeyOf(privB);
const nodeA = `btc:${pubA}`, nodeA2 = `seq:${ASSET}:${pubA2}`, nodeB = `btc:${pubB}`;

// ---- the stand-in lightning-cli: one line per command in the calls file of the service that ran
// it (STUB_CALLS in that service's environment), a fixed answer for each ----
const stub = path.join(work, 'lightning-cli.mjs');
fs.writeFileSync(stub, `
import fs from 'node:fs';
const a = process.argv.slice(2);
const rpc = (a.find((x) => x.startsWith('--rpc-file=')) || '').slice('--rpc-file='.length);
const rest = a.filter((x) => !x.startsWith('--rpc-file=') && x !== '-N' && x !== 'none' && x !== '-k');
const method = rest[0];
fs.appendFileSync(process.env.STUB_CALLS, JSON.stringify({ rpc, method, args: rest.slice(1) }) + '\\n');
const H = '11'.repeat(32), DEST = '03' + 'cd'.repeat(32);
const answers = {
  getinfo: { id: '02' + Buffer.from(rpc).toString('hex').padEnd(64, '0').slice(0, 64), blockheight: 500, network: 'testnet4', address: [], binding: [] },
  decode: { type: 'bolt11 invoice', valid: true, payment_hash: H, amount_msat: 50000000, payee: DEST, min_final_cltv_expiry: 18 },
  pay: { status: 'complete', payment_preimage: '22'.repeat(32), amount_msat: 50000000, destination: DEST },
  listpeerchannels: { channels: [{ peer_id: DEST, state: 'CHANNELD_NORMAL', short_channel_id: '1x1x1', spendable_msat: 7000000, to_us_msat: 7000000, total_msat: 10000000, receivable_msat: 2000000, funding_txid: 'aa'.repeat(32), funding_outnum: 0, owner: 'channeld' }] },
  listfunds: { outputs: [], channels: [] },
  listsendpays: { payments: [] },
  listpays: { pays: [] },
  listinvoices: { invoices: [] },
  listhtlcs: { htlcs: [] },
  listdatastore: { datastore: [] },
  invoice: { bolt11: 'lntb500n1standin', payment_hash: '33'.repeat(32) },
  holdinvoice: { payment_hash: H },
  holdinvoicelookup: { state: 'accepted', amount_msat: 1000, received_msat: 1000 },
  getroute: { route: [{ id: DEST, channel: '1x1x1', direction: 0, amount_msat: 50000300, delay: 24, style: 'tlv' }] },
  withdraw: { txid: '44'.repeat(32) },
  close: { txid: '55'.repeat(32), type: 'mutual' },
  newaddr: { bech32: 'tb1qstandinaddress' },
};
process.stdout.write(JSON.stringify(answers[method] || {}));
`);
const lncli = path.join(work, 'lightning-cli');
fs.writeFileSync(lncli, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stub)} "$@"\n`, { mode: 0o755 });
const nothing = path.join(work, 'nothing.sh');
fs.writeFileSync(nothing, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

// ---- the registry: device A's Bitcoin and asset nodes, device B's Bitcoin node, and a node kept
// under its asset id alone (as the first ones were) that is device B's too ----
function record (key, chain, assetId, devicePub, n) {
  const dir = path.join(work, 'prov', `node-${n}`), network = chain === 'btc' ? 'testnet4' : 'sequentia-testnet';
  return { key, chain, asset_id: chain === 'btc' ? 'btc' : assetId, label: `N${n}`, dir, addrPort: 39000 + n, signerPort: 39100 + n, wsPort: 39200 + n,
    ws_port: 39200 + n, public_ws_path: `/lsp-ws-node/N${n}-${n}`, host_pubkey: '02' + String(n).repeat(64), deviceTransportPubkey: devicePub,
    rpc: path.join(dir, network, 'lightning-rpc'), network, node_id: null, status: 'running', created_ms: 1 };
}
const RECORDS = { [nodeA]: record(nodeA, 'btc', null, pubA, 1), [nodeA2]: record(nodeA2, 'seq', ASSET, pubA2, 2),
  [nodeB]: record(nodeB, 'btc', null, pubB, 3), [LEGACY]: record(LEGACY, 'seq', LEGACY, pubB, 4) };
const rpcOf = (key) => RECORDS[key].rpc;
function seedRegistry (dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'registry.json'), JSON.stringify({ nodes: RECORDS, seq: 10 }, null, 2));
}
// The commands service `s` gave its nodes, in order; and those that reached node `key` since
// `from` (a count taken before).
const readCalls = (s = svc) => (fs.existsSync(s.calls) ? fs.readFileSync(s.calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const reached = (key, from = 0, s = svc) => readCalls(s).slice(from).filter((c) => c.rpc === rpcOf(key));
async function until (what, fn, ms = 10000) {
  for (let t = 0; t < ms; t += 20) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('timed out waiting for ' + what);
}

function freePort () {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
const servers = [];
async function startService (name, extra = {}) {
  const port = await freePort();
  const provDir = path.join(work, name);
  seedRegistry(provDir);
  const callsFile = path.join(work, `${name}.calls.jsonl`);
  const env = { PATH: process.env.PATH, HOME: work, STUB_CALLS: callsFile, LSP_PORT: String(port), LSP_TOKEN: PUBLIC, LNCLI: lncli, SEQOB_CLI: nothing, GOLD,
    HOSTED_RPC: path.join(work, 'demo', 'lightning-rpc'), PROV_DIR: provDir, LIGHTNINGD: nothing, HSMD_PROXY: nothing, WS_RELAY: nothing,
    ELEMENTS_CLI: nothing, SEQ_RPC_PORT: '1', BTC_RPC_PORT: '1', BTC_CLI: nothing, LNADDR: '0', LSP_NODE_SCOPE: '0', ...extra };
  const child = spawn(process.execPath, [path.join(here, 'lsp-server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(url + '/health')).ok) break; } catch { /* not up yet */ }
    if (child.exitCode != null || i > 200) throw new Error(`the service did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = { url, calls: callsFile, log: () => log, stop: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); }) };
  // Its start asks every registered node whether it runs: wait that out, so what a test counts
  // afterwards is what the test's own requests did.
  await until('the service to find its nodes', () => /boot re-attach: \d+\/\d+ hosted node/.test(log));
  servers.push(s);
  return s;
}

// A request as anyone can make one: the wallets' token, and whatever else is given.
async function ask (svc, method, target, { body, keys = [], headers = {}, token = PUBLIC, now, nonce, signed } = {}) {
  const text = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
  const sig = signed || signRequest({ method, target, body: text, keys, now, nonce });
  const r = await fetch(svc.url + target, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...sig, ...headers }, body: text });
  let json = null; const raw = await r.text();
  try { json = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: r.status, json, raw, sig };
}
// The wallet's own client, as device A (its two nodes' keys) or device B.
function walletOf (svc, privs) {
  forgetDeviceKeys(); setDeviceKeyResolver(null);
  initSeqln({ lspUrl: svc.url, token: PUBLIC });
  for (const p of privs) registerDeviceKey(p);
}
const refusedAs = async (fn, status) => { await assert.rejects(fn, (e) => { assert.equal(e.status, status, e.message); return true; }); };

// Every `/node/…` endpoint the service's source answers, with its method.
const SOURCE = fs.readFileSync(path.join(here, 'lsp-server.mjs'), 'utf8');
const NODE_ROUTES = [...SOURCE.matchAll(/req\.method === '(GET|POST)' && url\.pathname === '(\/node\/[a-z-]+)'/g)].map((m) => ({ method: m[1], path: m[2] }));

let svc;
test.before(async () => { svc = await startService('strict', { LSP_ADMIN_TOKEN: ADMIN }); });
test.after(async () => { for (const s of servers) await s.stop(); fs.rmSync(work, { recursive: true, force: true }); });

test('the service starts refusing unsigned requests for nodes, and says so', () => {
  assert.match(svc.log(), /must be signed by that node's own device \(LSP_ALLOW_LEGACY_BEARER is off\)/);
  assert.doesNotMatch(svc.log(), /WARNING: LSP_ALLOW_LEGACY_BEARER/);
  assert.match(svc.log(), /GET \/node\/list answers the operator token/);
});

test('a device\'s signed requests reach its own nodes', async () => {
  walletOf(svc, [privA, privA2]);
  let from = readCalls().length;
  const paid = await seqlnNodePay({ node_key: nodeA, bolt11: 'lntb500n1example', amountMsat: 50000000, wantHash: '11'.repeat(32) });
  assert.equal(paid.paid, true);
  assert.equal(paid.preimage, '22'.repeat(32));
  const sent = reached(nodeA, from).filter((c) => c.method === 'pay');
  assert.equal(sent.length, 1, 'device A\'s node paid, once');
  assert.ok(sent[0].args.includes('bolt11=lntb500n1example'));
  assert.equal(readCalls().slice(from).filter((c) => c.method === 'pay' && c.rpc !== rpcOf(nodeA)).length, 0, 'and no other node did');

  assert.equal((await nodeGetinfo(nodeA)).ready, true);
  const on = await seqlnNodeOnchain(nodeA);
  assert.equal(on.node_key, nodeA);
  assert.equal(on.node_up, true);
  assert.equal((await seqlnNodeReceive({ node_key: nodeA, amount: 500, description: 'x' })).bolt11, 'lntb500n1standin');
  assert.equal((await seqlnNodeInvoice({ node_key: nodeA, amount: 500, payment_hash: '11'.repeat(32) })).hodl, true);
  assert.equal((await seqlnInvoiceStatus({ node_key: nodeA, payment_hash: '11'.repeat(32) })).held, true);
  assert.equal((await seqlnNodePayStatus({ node_key: nodeA, payment_hash: '11'.repeat(32) })).state, 'none');
  assert.equal((await seqlnNodePayQuote({ node_key: nodeA, bolt11: 'lntb500n1example' })).route_found, true);
  assert.deepEqual((await seqlnNodeHistory(nodeA)).items, []);
  assert.equal((await seqlnNodeWithdraw(nodeA, 'tb1qstandinaddress')).txid, '44'.repeat(32));
  assert.equal((await closeChannelLsp({ chain: 'btc', node: nodeA, scid: '1x1x1' })).closing_txid, '55'.repeat(32));
  // Its asset node answers to that node's own key, another of the same phrase.
  assert.equal((await nodeGetinfo(nodeA2)).ready, true);
  assert.equal((await seqlnNodeOnchain(nodeA2)).asset_id, ASSET);
  // The node it already has is the one a provision gives back.
  const prov = await provisionNode({ chain: 'btc', deviceTransportPubkey: pubA });
  assert.equal(prov.key, nodeA);
  // One read of both nodes: a signature of each node's key.
  registerOwnStatusKeys([nodeA, nodeA2]);
  const st = await seqlnGetStatus();
  assert.deepEqual(st.provisioned_nodes.map((n) => n.key).sort(), [nodeA, nodeA2].sort());
  assert.ok(st.channels.some((c) => c.node_key === nodeA) && st.channels.some((c) => c.node_key === nodeA2));
  assert.deepEqual((await seqlnListNodes([nodeA, nodeA2])).provisioned.map((p) => p.key).sort(), [nodeA, nodeA2].sort());
  const quote = await seqlnInboundQuote({ asset: ASSET, amount: 100000, node_key: nodeA2 });
  assert.ok(quote && quote.auth === undefined, 'the quote for its node is not refused for its signature: ' + JSON.stringify(quote).slice(0, 200));
  assert.equal(reached(nodeB, from).length, 0, 'device B\'s node was asked nothing');
});

test('the wallets\' token alone reaches no node, on every node endpoint the service has', async () => {
  assert.ok(NODE_ROUTES.length >= 13, `the node endpoints were read from the source (${NODE_ROUTES.map((r) => r.path).join(', ')})`);
  for (const must of ['/node/pay', '/node/payhash', '/node/withdraw', '/node/settle', '/node/invoice', '/node/receive', '/node/provision', '/node/getinfo', '/node/onchain', '/node/history', '/node/swap-note', '/node/invoice-status', '/node/pay-status', '/node/pay-quote']) {
    assert.ok(NODE_ROUTES.some((r) => r.path === must), must);
  }
  const from = readCalls().length;
  const full = { node: nodeB, node_key: nodeB, bolt11: 'lntb500n1example', destination: 'tb1qstandinaddress', amount: 5, payment_hash: '11'.repeat(32), preimage: '22'.repeat(32),
    node_id: '03' + 'cd'.repeat(32), hash: '11'.repeat(32), amount_msat: 1000, device_transport_pubkey: pubB, chain: 'btc', note: { pay: { asset: 'btc', atoms: 1 }, recv: { asset: 'btc', atoms: 1 } } };
  const query = `?node=${encodeURIComponent(nodeB)}&node_key=${encodeURIComponent(nodeB)}&payment_hash=${'11'.repeat(32)}&bolt11=lntb500n1example`;
  for (const r of NODE_ROUTES) {
    const got = r.method === 'GET' ? await ask(svc, 'GET', r.path + query) : await ask(svc, 'POST', r.path, { body: full });
    assert.equal(got.status, 401, `${r.method} ${r.path} with the token alone: ${got.raw.slice(0, 120)}`);
    assert.equal(got.json.ok, false);
    assert.equal(got.json.auth.reason, 'unsigned');
    // And with no node named at all.
    const bare = r.method === 'GET' ? await ask(svc, 'GET', r.path) : await ask(svc, 'POST', r.path, { body: {} });
    assert.equal(bare.status, 401, `${r.method} ${r.path} naming no node`);
  }
  // The same for the endpoints beside them that take a node's key.
  for (const [method, target, body] of [['GET', `/status?nodes=${encodeURIComponent(nodeB)}`], ['POST', '/nodes/list', { keys: [nodeB] }],
    ['POST', '/channel/close', { chain: 'btc', node: nodeB, scid: '1x1x1' }], ['GET', `/channel/deposit?chain=btc&node=${encodeURIComponent(nodeB)}`],
    ['POST', '/channel/open', { chain: 'btc', amount: 10000, node: nodeB }], ['POST', '/channel/start', { chain: 'btc', amount: 10000, node: nodeB }],
    ['POST', '/channel/inbound', { node_key: nodeB, asset: 'BTC', amount: 100000 }], ['POST', '/channel/inbound/settle', { node_key: nodeB, asset: 'BTC' }],
    ['GET', `/channel/inbound/quote?asset=BTC&amount=100000&node_key=${encodeURIComponent(nodeB)}`],
    ['POST', '/swap', { side: 'sell', asset: ASSET, amount: 5, node_key: nodeB, btc_claim_pub: pubA }],
    ['POST', '/swap', { side: 'buy', hodl: true, asset: ASSET, node_key: nodeB, payment_hash: '11'.repeat(32), asset_amount: 5 }],
    ['POST', '/swap', { side: 'buy', asset: ASSET, amount: 5, counter_node_key: nodeB }], ['POST', '/swap', { side: 'sell', bridge: true, asset: ASSET, btc_node_key: nodeB }]]) {
    const got = await ask(svc, method, target, { body });
    assert.equal(got.status, 401, `${method} ${target}: ${got.raw.slice(0, 120)}`);
  }
  assert.equal(readCalls().length, from, 'no node was asked anything');
  // No token at all is refused before any of that.
  assert.equal((await ask(svc, 'POST', '/node/pay', { body: { node_key: nodeA, bolt11: 'x' }, keys: [privA], token: null })).status, 401);
});

test('device A\'s signature reaches none of device B\'s nodes', async () => {
  walletOf(svc, [privA, privA2]);
  const from = readCalls().length;
  // The wallet's client holds no key for B's node, so it has nothing to sign with: refused unsigned.
  await refusedAs(() => seqlnNodePay({ node_key: nodeB, bolt11: 'lntb500n1example' }), 401);
  // Signed with A's own key, as someone who rewrote the client would: refused as not B's device.
  const forbidden = async (method, target, body, keys = [privA]) => {
    const got = await ask(svc, method, target, { body, keys });
    assert.equal(got.status, 403, `${method} ${target}: ${got.raw.slice(0, 160)}`);
    assert.equal(got.json.auth.reason, 'forbidden');
    assert.ok(!got.raw.includes(pubB), 'the answer names no key of B');
    return got;
  };
  await forbidden('POST', '/node/pay', { node_key: nodeB, bolt11: 'lntb500n1example' });
  await forbidden('POST', '/node/payhash', { node_key: nodeB, node_id: '03' + 'cd'.repeat(32), hash: '11'.repeat(32), amount_msat: 1000 });
  await forbidden('POST', '/node/withdraw', { node: nodeB, destination: 'tb1qstandinaddress' });
  await forbidden('POST', '/node/settle', { node_key: nodeB, payment_hash: '11'.repeat(32), preimage: '22'.repeat(32) });
  await forbidden('POST', '/node/provision', { chain: 'btc', device_transport_pubkey: pubB });
  await forbidden('GET', `/node/getinfo?node=${encodeURIComponent(nodeB)}`);
  await forbidden('GET', `/node/onchain?node=${encodeURIComponent(nodeB)}`);
  await forbidden('GET', `/node/history?node_key=${encodeURIComponent(nodeB)}`);
  await forbidden('GET', `/status?nodes=${encodeURIComponent(nodeA)},${encodeURIComponent(nodeB)}`, undefined, [privA]);
  await forbidden('POST', '/nodes/list', { keys: [nodeA, nodeB] });
  await forbidden('POST', '/channel/close', { chain: 'btc', node: nodeB, scid: '1x1x1' });
  await forbidden('POST', '/swap', { side: 'sell', asset: ASSET, amount: 5, node_key: nodeB, btc_claim_pub: pubA });
  await forbidden('POST', '/swap', { side: 'buy', asset: ASSET, amount: 5, node_key: nodeA2, counter_node_key: nodeB }, [privA, privA2]);
  // B's node named beside A's own, every way two keys fit in one request.
  await forbidden('GET', `/node/getinfo?node=${encodeURIComponent(nodeA)}&node=${encodeURIComponent(nodeB)}`);
  await forbidden('POST', '/node/pay', { node_key: nodeA, node: nodeB, bolt11: 'lntb500n1example' });
  await forbidden('POST', `/node/pay?node_key=${encodeURIComponent(nodeB)}`, { node_key: nodeA, bolt11: 'lntb500n1example' });
  // A node kept under its asset id alone, pinned to B; and a key that is no node: one answer.
  const legacy = await forbidden('GET', `/node/getinfo?node=${LEGACY}`);
  const unknown = await forbidden('GET', `/node/getinfo?node=${'ee'.repeat(32)}`);
  assert.equal(legacy.raw, unknown.raw, 'whether such a node exists is not said');
  // A list in place of a key is refused as it stands.
  assert.equal((await ask(svc, 'POST', '/node/pay', { body: { node_key: [nodeB], bolt11: 'x' }, keys: [privA] })).status, 400);
  assert.equal(readCalls().slice(from).filter((c) => c.rpc === rpcOf(nodeB) || c.rpc === rpcOf(LEGACY)).length, 0, 'none of B\'s nodes was asked anything');
  // B's own device reaches them.
  walletOf(svc, [privB]);
  assert.equal((await nodeGetinfo(nodeB)).ready, true);
  assert.equal((await ask(svc, 'GET', `/node/getinfo?node=${LEGACY}`, { keys: [privB] })).status, 200, 'the node kept under an asset id answers to the device its record pins');
});

test('a signed request is this request, now, once', async () => {
  const body = { node_key: nodeA, bolt11: 'lntb500n1example' };
  const from = readCalls().length;
  const pays = () => reached(nodeA, from).filter((c) => c.method === 'pay').length;
  // Once.
  const first = await ask(svc, 'POST', '/node/pay', { body, keys: [privA] });
  assert.equal(first.status, 200);
  assert.equal(pays(), 1);
  const replay = await ask(svc, 'POST', '/node/pay', { body, signed: first.sig });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.auth.reason, 'replay');
  assert.equal(pays(), 1, 'the replay paid nothing');
  // Now.
  const t = Math.floor(Date.now() / 1000);
  for (const off of [-SKEW_S - 30, SKEW_S + 30, -86400]) {
    const old = await ask(svc, 'POST', '/node/pay', { body, keys: [privA], now: t + off });
    assert.equal(old.status, 401, String(off));
    assert.equal(old.json.auth.reason, 'timestamp');
    assert.ok(Math.abs(old.json.auth.server_time - t) <= 5, 'with the service\'s own time');
  }
  // This request: the body, the method, the path, the query.
  const sig = signRequest({ method: 'POST', target: '/node/pay', body: JSON.stringify(body), keys: [privA] });
  const other = await ask(svc, 'POST', '/node/pay', { body: { node_key: nodeA, bolt11: 'lntb1anotherinvoice' }, signed: sig });
  assert.equal(other.status, 401);
  assert.equal(other.json.auth.reason, 'signature');
  const spaced = await ask(svc, 'POST', '/node/pay', { body: JSON.stringify(body) + ' ', signed: signRequest({ method: 'POST', target: '/node/pay', body: JSON.stringify(body), keys: [privA] }) });
  assert.equal(spaced.json.auth.reason, 'signature', 'one byte more');
  const asPayhash = await ask(svc, 'POST', '/node/payhash', { body, signed: signRequest({ method: 'POST', target: '/node/pay', body: JSON.stringify(body), keys: [privA] }) });
  assert.equal(asPayhash.json.auth.reason, 'signature', 'another endpoint');
  const read = `/node/getinfo?node=${encodeURIComponent(nodeA)}`;
  const asPost = await ask(svc, 'POST', read, { signed: signRequest({ method: 'GET', target: read, keys: [privA] }) });
  assert.equal(asPost.json.auth.reason, 'signature', 'another method');
  const otherQuery = await ask(svc, 'GET', `/node/onchain?node=${encodeURIComponent(nodeA)}`, { signed: signRequest({ method: 'GET', target: read, keys: [privA] }) });
  assert.equal(otherQuery.json.auth.reason, 'signature', 'another path');
  const moreQuery = await ask(svc, 'GET', read + '&x=1', { signed: signRequest({ method: 'GET', target: read, keys: [privA] }) });
  assert.equal(moreQuery.json.auth.reason, 'signature', 'a longer query');
  // Another device's signature over the same request, under A's key.
  const forged = signRequest({ method: 'POST', target: '/node/pay', body: JSON.stringify(body), keys: [privB] });
  const swapped = await ask(svc, 'POST', '/node/pay', { body, signed: { ...forged, [AUTH_HEADERS.key]: pubA } });
  assert.equal(swapped.json.auth.reason, 'signature');
  for (const r of [other, spaced, asPayhash, asPost, otherQuery, moreQuery, swapped]) assert.equal(r.status, 401);
  assert.equal(pays(), 1, 'none of them paid');
});

test('a device whose clock is off is told the time and signs again', async () => {
  walletOf(svc, [privA]);
  const realNow = Date.now;
  Date.now = () => realNow() - 3600_000;   // an hour behind
  try {
    const from = readCalls().length;
    assert.equal((await nodeGetinfo(nodeA)).ready, true, 'the read went through on the second signature');
    assert.equal(reached(nodeA, from).filter((c) => c.method === 'getinfo').length, 1);
    const paid = await seqlnNodePay({ node_key: nodeA, bolt11: 'lntb500n1example' });
    assert.equal(paid.paid, true, 'and from then on the first signature carries the service\'s time');
    assert.equal(reached(nodeA, from).filter((c) => c.method === 'pay').length, 1, 'paid once');
  } finally { Date.now = realNow; forgetDeviceKeys(); }
});

test('the list of every node opens to the operator\'s token and to nothing else', async () => {
  const leaks = (raw) => [pubA, pubA2, pubB, nodeA, nodeB, LEGACY].some((k) => raw.includes(k));
  const withToken = await ask(svc, 'GET', '/node/list');
  assert.equal(withToken.status, 403, 'the wallets\' token');
  assert.ok(!leaks(withToken.raw));
  const signed = await ask(svc, 'GET', '/node/list', { keys: [privA] });
  assert.equal(signed.status, 403, 'a device\'s signature');
  assert.ok(!leaks(signed.raw));
  const named = await ask(svc, 'GET', `/node/list?node=${encodeURIComponent(nodeA)}`, { keys: [privA] });
  assert.equal(named.status, 403, 'a device naming its own node');
  assert.ok(!leaks(named.raw));
  for (const token of [null, '', 'Bearer', ADMIN.slice(0, -1), ADMIN + 'x']) {
    const r = await ask(svc, 'GET', '/node/list', { token });
    assert.equal(r.status, 403, String(token));
    assert.ok(!leaks(r.raw));
  }
  assert.equal((await ask(svc, 'POST', '/node/list', { body: {}, keys: [privA] })).status, 403);
  const operator = await ask(svc, 'GET', '/node/list', { token: ADMIN });
  assert.equal(operator.status, 200);
  assert.deepEqual(operator.json.nodes.map((n) => n.key).sort(), [nodeA, nodeA2, nodeB, LEGACY].sort());
  // The operator's token is for that list: it stands in for no device.
  assert.equal((await ask(svc, 'POST', '/node/pay', { body: { node_key: nodeB, bolt11: 'x' }, token: ADMIN })).status, 401);
  // Without an operator token the endpoint is not there at all.
  const plain = await startService('no-operator');
  assert.match(plain.log(), /GET \/node\/list is off/);
  for (const opts of [{}, { keys: [privA] }, { token: ADMIN }, { token: null }]) {
    const r = await ask(plain, 'GET', '/node/list', opts);
    assert.equal(r.status, 404, JSON.stringify(opts));
    assert.ok(!leaks(r.raw));
  }
  // A token that is the wallets' own, or too short to keep, is no operator token.
  const weak = await startService('weak-operator', { LSP_ADMIN_TOKEN: PUBLIC });
  assert.match(weak.log(), /LSP_ADMIN_TOKEN is not usable/);
  assert.equal((await ask(weak, 'GET', '/node/list')).status, 404);
  // The wallet's client no longer has the call.
  assert.equal((await import('../../seqln.js')).seqlnNodes, undefined);
});

test('a request that names no node reaches no device\'s node', async () => {
  const from = readCalls().length;
  // By asset alone: there is a node of that asset in the registry (device A's, and the one kept
  // under its asset id), and the request gets neither.
  const close = await ask(svc, 'POST', '/channel/close', { body: { chain: 'seq', asset: ASSET } });
  assert.equal(close.status, 400);
  assert.match(close.json.error, /no hosted Lightning node/);
  const closeLegacy = await ask(svc, 'POST', '/channel/close', { body: { chain: 'seq', asset: LEGACY } });
  assert.match(closeLegacy.json.error, /no hosted Lightning node/);
  const deposit = await ask(svc, 'GET', `/channel/deposit?chain=seq&asset=${ASSET}`);
  assert.equal(deposit.status, 501);
  const open = await ask(svc, 'POST', '/channel/open', { body: { chain: 'seq', asset: ASSET, amount: 10000 } });
  assert.equal(open.status, 400);
  assert.match(open.json.error, /no hosted Lightning node/);
  const touched = readCalls().slice(from).filter((c) => Object.values(RECORDS).some((r) => r.rpc === c.rpc));
  assert.deepEqual(touched, [], 'no registered node was asked anything');
  // What needs no node still answers on the token: the service's own state, the books.
  const status = await ask(svc, 'GET', '/status');
  assert.equal(status.status, 200);
  assert.deepEqual(status.json.provisioned_nodes, []);
  assert.ok(!status.raw.includes(pubA) && !status.raw.includes(pubB), 'and names no device');
});

test('LSP_ALLOW_LEGACY_BEARER=1: the token alone goes through again, loudly', async () => {
  const legacy = await startService('legacy', { LSP_ALLOW_LEGACY_BEARER: '1', LSP_ADMIN_TOKEN: ADMIN });
  assert.match(legacy.log(), /WARNING: LSP_ALLOW_LEGACY_BEARER=1/);
  assert.match(legacy.log(), /without the signature of the node's own device/);
  const from = readCalls(legacy).length;
  const bare = await ask(legacy, 'GET', `/node/getinfo?node=${encodeURIComponent(nodeB)}`);
  assert.equal(bare.status, 200, 'a wallet that does not sign yet still works');
  assert.equal(bare.json.ready, true);
  const paid = await ask(legacy, 'POST', '/node/pay', { body: { node_key: nodeB, bolt11: 'lntb500n1example' } });
  assert.equal(paid.status, 200);
  assert.equal(reached(nodeB, from, legacy).filter((c) => c.method === 'pay').length, 1);
  // A wallet that signs is checked as it is everywhere, and logs nothing. (The log is in order:
  // once the line for the last unsigned request is in, everything before it is.)
  assert.equal((await ask(legacy, 'GET', `/node/onchain?node=${encodeURIComponent(nodeA)}`, { keys: [privA] })).status, 200);
  assert.equal((await ask(legacy, 'GET', `/node/history?node_key=${encodeURIComponent(nodeB)}`)).status, 200);
  await until('the log of the last unsigned request', () => /WARNING legacy bearer: let \d+ request\(s\) to \/node\/history through/.test(legacy.log()));
  assert.match(legacy.log(), /WARNING legacy bearer: let \d+ request\(s\) to \/node\/getinfo through without its device's signature \(unsigned\)/);
  assert.match(legacy.log(), /WARNING legacy bearer: let \d+ request\(s\) to \/node\/pay through/);
  assert.doesNotMatch(legacy.log(), /legacy bearer: let \d+ request\(s\) to \/node\/onchain/);
  // By its asset alone a node is still found in this mode, as it was before.
  assert.equal((await ask(legacy, 'POST', '/channel/close', { body: { chain: 'seq', asset: ASSET } })).status, 200);
  // The list of every node stays the operator's, in this mode too.
  assert.equal((await ask(legacy, 'GET', '/node/list')).status, 403);
  assert.equal((await ask(legacy, 'GET', '/node/list', { token: ADMIN })).status, 200);
  // Only the value 1 turns it on.
  for (const v of ['0', 'true', 'yes', '']) {
    const s = await startService(`legacy-${v || 'empty'}`, { LSP_ALLOW_LEGACY_BEARER: v });
    assert.doesNotMatch(s.log(), /WARNING: LSP_ALLOW_LEGACY_BEARER/, v);
    assert.equal((await ask(s, 'GET', `/node/getinfo?node=${encodeURIComponent(nodeB)}`)).status, 401, `LSP_ALLOW_LEGACY_BEARER=${v}`);
    await s.stop(); servers.splice(servers.indexOf(s), 1);
  }
});

// Unit test for the wallet Lightning module (seqln.js) + the two-node key
// derivation (seqln-keys.js). Runs in Node with no browser.
//
//   Part 1 — the LSP HTTP client: stubs a tiny LSP over http and drives the
//     client the same way the Swap tab's `ln` bridge does.
//   Part 10 — every request that names one of the wallet's nodes is signed with
//     that node's device key (lsp-auth.js), and the device's default payment limit.
//   Part 2 — the two-node cross-chain rail (item 1 + 3): proves (a) two DISTINCT
//     device signing + transport keys derive deterministically from ONE mnemonic,
//     and (b) the two-connection logic connects TWO signer instances and only
//     reports the rail available once BOTH legs serve. The real on-device signer
//     (wasm + WebSocket + Noise) is browser-gated and proven separately by
//     tooling/lsp/device-harness.mjs; here we inject a mock SDK via CFG.sdkPath.
import http from 'node:http';
import assert from 'node:assert';
import {
  initSeqln, seqlnConfigured, seqlnState, seqlnAvailable,
  connectDevice, disconnectDevice, seqlnGetStatus, seqlnSwap, lnFinalityCopy,
  seqlnChannels, seqlnFunding, provisionNode, fundChannel,
} from './seqln.js';
import * as seqln from './seqln.js';
import {
  setPaymentRates, seqlnPaymentLimits, DEFAULT_PAYMENT_LIMIT, registerDeviceKey, setDeviceKeyResolver, forgetDeviceKeys,
  registerOwnStatusKeys, seqlnListNodes, seqlnNodePay, seqlnNodeOnchain, seqlnNodeWithdraw, seqlnInboundQuote, seqlnBook, seqlnJobStatus,
  disconnectProvisioned,
} from './seqln.js';
import { AUTH_HEADERS, authPayload, bodyHash, devicePubkeyOf } from './lsp-auth.js';
import { verifyDeviceSignature } from './tooling/lsp/device-auth.mjs';
import { lnDeriveNode, lnDeriveAll, lnDeriveAsset, LN_PATHS, LN_ASSET_BRANCH } from './seqln-keys.js';
import {
  connectProvisioned, provisionAndConnect, provisionedState, nodeGetinfo, waitNodeReady, closeChannelLsp,
  predatingChannels, dismissPredating, resumeFundChannel,
} from './seqln.js';

let seen = [];
let readyPolls = 0;
// A fake channel-open job that transitions pending_deposit -> active over a few polls,
// so the fundChannel poll loop is exercised end-to-end (Part 3).
const chanJobs = new Map();
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    seen.push({ method: req.method, path: req.url, auth: req.headers['authorization'], body: b, headers: req.headers });
    if (u.pathname === '/status') {
      const base = [
        { peer_id: 'ln3', asset_label: 'GOLD', spendable_units: 0, receivable_units: 2000000, state: 'CHANNELD_NORMAL' },
        { peer_id: 'ln2', asset_label: 'BTC', spendable_units: 1000000, receivable_units: 1000000, state: 'CHANNELD_NORMAL' },
      ];
      // The device's OWN provisioned-node channels, reported only for the keys it named via ?nodes=.
      const keys = (u.searchParams.get('nodes') || '').split(',').filter(Boolean);
      const prov = keys.map((k) => ({ peer_id: 'lnP', asset: k.startsWith('seq:') ? k.split(':')[1] : k,
        node_key: k, leg: 'prov', spendable_units: 4242, receivable_units: 0, state: 'CHANNELD_NORMAL' }));
      return res.end(JSON.stringify({ ok: true, node_id: 'ab'.repeat(33), channels: [...base, ...prov],
        provisioned_nodes: keys.map((k) => ({ key: k })),
        funding: { btc: true, assets: [{ id: 'aa'.repeat(32), label: 'GOLD' }] } }));
    }
    if (u.pathname === '/swap') return res.end(JSON.stringify({ ok: true, side: 'buy', direction: 'bought',
      asset_label: 'GOLD', base_amount: 100000, quote_amount: 200000,
      preimage: 'cd'.repeat(32), finality: 'final', settled_ms: 2100 }));
    if (u.pathname === '/channel/close' && req.method === 'POST') {
      const body = JSON.parse(b || '{}');
      // Echo back what the wallet asked to close, plus a closing txid — mirrors the LSP.
      return res.end(JSON.stringify({ ok: true, closing_txid: 'fc'.repeat(32), type: 'mutual',
        scid: body.scid, destination: body.destination, asset_label: 'GOLD' }));
    }
    if (u.pathname === '/node/provision' && req.method === 'POST') {
      const body = JSON.parse(b || '{}');
      // Mirror the real LSP registry keying (provision.mjs keyOf): a btc node is device-keyed
      // (`btc:<pub>`), a seq node asset- and device-keyed (`seq:<asset>:<pub>`). The wallet
      // threads this `key` into fundChannel.
      const isBtc = body.chain === 'btc';
      const pub = String(body.device_transport_pubkey).toLowerCase();
      const key = isBtc ? `btc:${pub}` : `seq:${String(body.asset).toLowerCase()}:${pub}`;
      return res.end(JSON.stringify({ ok: true, chain: isBtc ? 'btc' : 'seq', key,
        asset_id: isBtc ? 'btc' : body.asset, label: body.label || 'X',
        status: 'booting', node_id: null, host_pubkey: 'ee'.repeat(33),
        public_ws_path: isBtc ? '/lsp-ws-node/BTC-9' : '/lsp-ws-node/X-0',
        ws_port: 18800, network: isBtc ? 'testnet4' : 'sequentia-testnet' }));
    }
    if (u.pathname === '/node/getinfo') {
      // Not ready for the first 2 polls (fresh node still booting), then ready — exercises
      // waitNodeReady's poll-until-ready loop.
      const key = u.searchParams.get('node') || '';
      readyPolls++;
      const ready = readyPolls >= 3;
      return res.end(JSON.stringify({ ok: true, ready, node_id: ready ? 'ff'.repeat(33) : null,
        blockheight: ready ? 100 : null, synced: ready }));
    }
    // The list of every node is the operator's: the service gives it to no wallet.
    if (u.pathname === '/node/list') { res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: 'forbidden' })); }
    if (u.pathname === '/nodes/list' && req.method === 'POST') {
      return res.end(JSON.stringify({ provisioned: (JSON.parse(b || '{}').keys || []).map((key) => ({ key, chain: key.startsWith('btc:') ? 'btc' : 'seq' })) }));
    }
    if (u.pathname.startsWith('/node/') || u.pathname === '/book' || u.pathname === '/channel/inbound/quote' || u.pathname.startsWith('/swap/')) {
      // A device whose clock is off is refused once with the service's time (Part 10).
      if (globalThis.__seqlnStubTime && Math.abs(globalThis.__seqlnStubTime - Number(req.headers['x-seqln-timestamp'] || 0)) > 120) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ ok: false, error: 'the request\'s time is off', auth: { reason: 'timestamp', server_time: globalThis.__seqlnStubTime } }));
      }
      return res.end(JSON.stringify({ ok: true, path: u.pathname }));
    }
    if (u.pathname === '/channel/deposit') {
      const chain = u.searchParams.get('chain');
      return res.end(JSON.stringify({ ok: true, chain, node_id: 'cc'.repeat(33), address: chain === 'btc' ? 'tb1qdeposit' : 'tb1qseqdeposit' }));
    }
    if (u.pathname === '/channel/open' && req.method === 'POST') {
      const body = JSON.parse(b || '{}');
      const id = 'job-' + (chanJobs.size + 1);
      const job = { ok: true, job_id: id, chain: body.chain, asset_id: body.asset || null,
        requested_amount: body.amount, status: 'pending_deposit', polls: 0, poll: `/channel/open/${id}` };
      chanJobs.set(id, job);
      res.statusCode = 202; return res.end(JSON.stringify(job));
    }
    if (u.pathname.startsWith('/channel/open/')) {
      const id = u.pathname.slice('/channel/open/'.length);
      const job = chanJobs.get(id);
      if (!job) { res.statusCode = 404; return res.end(JSON.stringify({ ok: false, error: 'unknown job' })); }
      job.polls++;
      // pending_deposit -> opening -> awaiting_lockin -> active
      job.status = ['pending_deposit', 'opening', 'awaiting_lockin', 'active'][Math.min(job.polls, 3)];
      if (job.status === 'active') { job.short_channel_id = '999x1x0'; job.spendable_msat = 30000000; job.state = 'CHANNELD_NORMAL'; }
      return res.end(JSON.stringify({ ...job, ok: true }));
    }
    res.statusCode = 404; res.end(JSON.stringify({ ok: false, error: 'nope' }));
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

// ===========================================================================
// Part 1 — the LSP HTTP client
// ===========================================================================
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN' });
assert.ok(seqlnConfigured(), 'configured after initSeqln');
assert.equal(seqlnState().connected, false, 'no signer connected in Node (browser-only)');
assert.equal(seqlnAvailable(), false, 'no LN rail without device signers');
console.log('ok: initSeqln configures the LSP client; the rail is unavailable with no signers');

const st = await seqlnGetStatus();
assert.ok(st.ok && st.channels.length === 2, 'GET /status returns channels');
assert.equal(seen.at(-1).auth, 'Bearer T0KEN', 'bearer token sent');
console.log('ok: seqlnGetStatus() sends the bearer token and parses channels');

const sw = await seqlnSwap({ side: 'buy', asset: 'GOLD', amount: 100000 });
assert.ok(sw.ok && /^[0-9a-f]{64}$/.test(sw.preimage), 'swap returns a preimage');
assert.equal(sw.base_amount, 100000);
const swReq = seen.at(-1);
assert.equal(swReq.method, 'POST'); assert.equal(swReq.path, '/swap');
assert.deepEqual(JSON.parse(swReq.body), { side: 'buy', asset: 'GOLD', amount: 100000 });
console.log('ok: seqlnSwap() POSTs {side,asset,amount} and parses the settle (preimage + amounts)');

// PURE-LN PARTIAL FILL: take_atoms (the asset-side slice, atoms) must reach the LSP —
// it becomes xpln's -take-asset-msat. Only serialized when > 0, so the whole-offer
// body above stays byte-identical (already asserted by the deepEqual there).
{
  await seqlnSwap({ side: 'buy', asset: 'GOLD', amount: 400, take_atoms: 400 });
  const b1 = JSON.parse(seen.at(-1).body);
  assert.equal(b1.take_atoms, 400, 'a priced slice rides the wire as take_atoms');
  await seqlnSwap({ side: 'buy', asset: 'GOLD', amount: 1000, take_atoms: 0 });
  const b2 = JSON.parse(seen.at(-1).body);
  assert.ok(!('take_atoms' in b2), 'take_atoms: 0 (whole offer) is NOT serialized — the classic body is unchanged');
  console.log('ok: seqlnSwap() forwards take_atoms only when a partial was priced');
}

// W3(a): a RAIL-BLIND BRIDGED take must forward its FULL contract. These fields were previously DROPPED
// by seqlnSwap's fixed destructure, so a bridged take lost bridge:true + all its terms and was misrouted
// into the LSP's CUSTODIAL submarine path (a false-success fund hole). Verify every field survives.
{
  const before = seen.length;
  await seqlnSwap({ side: 'sell', asset: 'GOLD', amount: 500, bridge: true,
    payRail: 'chain', recvRail: 'ln', maker_btc_rail: 'chain', maker_asset_rail: 'chain',
    btc_sats: 12345, asset_atoms: 500, offer_id: 'off1', maker_pubkey: 'aa'.repeat(33),
    node_key: 'seq:GOLD', btc_node_key: 'btc:xyz', taker_asset_inbound: false, taker_btc_inbound: true,
    taker_seq_refund_pub: 'bb'.repeat(33), swap_nonce: 'n1' });
  const bridgeReq = seen.slice(before).find((s) => s.path === '/swap');
  assert.ok(bridgeReq, 'bridged seqlnSwap POSTs /swap');
  const bb = JSON.parse(bridgeReq.body);
  for (const k of ['bridge', 'payRail', 'recvRail', 'maker_btc_rail', 'maker_asset_rail', 'btc_sats', 'asset_atoms',
                   'offer_id', 'maker_pubkey', 'node_key', 'btc_node_key', 'taker_btc_inbound', 'taker_seq_refund_pub', 'swap_nonce']) {
    assert.ok(k in bb, 'bridged field survives the client wrapper: ' + k);
  }
  assert.equal(bb.bridge, true, 'bridge:true reaches the LSP so it enters the bridged branch');
  assert.equal(bb.btc_sats, 12345);
  assert.equal(bb.asset_atoms, 500);
  assert.equal(bb.taker_asset_inbound, false, 'even a false inbound flag is forwarded (not dropped)');
  console.log('ok: seqlnSwap() forwards the FULL bridged-take contract, including bridge:true (W3a)');
}

// error propagation: a non-ok LSP body rejects with the server's error message.
initSeqln({ lspUrl: `http://127.0.0.1:${port}/nope-prefix`, token: 'T0KEN' });
await assert.rejects(() => seqlnGetStatus(), /nope/, 'non-ok LSP response rejects with the error');
console.log('ok: a non-ok LSP response rejects with the server error message');

assert.ok(/final/i.test(lnFinalityCopy()), 'finality copy states pure-LN is final');
console.log('ok: lnFinalityCopy() states pure-LN is instant + final');

// ===========================================================================
// Part 2a — two DISTINCT device identities from ONE mnemonic (item 1)
// ===========================================================================
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

// The documented paths (the re-provisioning step must derive the SAME children).
assert.equal(LN_PATHS.asset.transport, "m/1017'/0'/0'", 'asset transport path (== legacy single-node path)');
assert.equal(LN_PATHS.btc.transport,   "m/1017'/0'/1'", 'btc transport path');
assert.equal(LN_PATHS.asset.signing,   "m/1017'/1'/0'", 'asset signing path');
assert.equal(LN_PATHS.btc.signing,     "m/1017'/1'/1'", 'btc signing path');

const all = lnDeriveAll(PHRASE);
const asset = lnDeriveNode(PHRASE, 'asset');
const btc = lnDeriveNode(PHRASE, 'btc');
const four = [asset.transportPrivkey, asset.signingSeed, btc.transportPrivkey, btc.signingSeed];
assert.ok(four.every((k) => /^[0-9a-f]{64}$/.test(k)), 'all four keys are 64-hex');
assert.equal(new Set(four).size, 4, 'transport + signing keys are all distinct across both nodes');
// deterministic: a re-derive from the same phrase reproduces every key exactly.
assert.deepEqual(lnDeriveNode(PHRASE, 'asset'), asset, 'asset keys are deterministic');
assert.deepEqual(lnDeriveNode(PHRASE, 'btc'), btc, 'btc keys are deterministic');
assert.equal(all.asset.transportPrivkey, asset.transportPrivkey, 'lnDeriveAll matches lnDeriveNode');
console.log('ok: one mnemonic -> two DISTINCT deterministic (transport + signing) device identities');

// ===========================================================================
// Part 2b — the two-connection logic (item 3), with a mock SDK (no wasm/WS)
// ===========================================================================
// A tiny mock of the vendored SeqlnSigner SDK, injected via CFG.sdkPath. It
// records each connect and derives a node id from the transport privkey, so the
// test can assert TWO independent connections with the two distinct identities.
globalThis.__seqlnMockConnects = [];
const MOCK_SRC = `
globalThis.__seqlnMockConnects = globalThis.__seqlnMockConnects || [];
export class SeqlnSigner {
  static async fromMnemonic(seed, opts){ const s = new SeqlnSigner(); s._seed = seed; s._opts = opts || {};
    // As the real SDK does after restoring a store from a device that validated nothing.
    if (globalThis.__seqlnMockPredating && s._opts.onPredating) s._opts.onPredating(globalThis.__seqlnMockPredating);
    return s; }
  static async devicePubkey(priv){ return '02' + String(priv).slice(0, 64).padEnd(64, '0'); }
  setPolicy(m){ this._policy = m; return this; }
  setPaymentLimits(l){ (globalThis.__seqlnMockLimits = globalThis.__seqlnMockLimits || []).push(l); return this; }
  async connect({ wsUrl, hostStaticPubkey, deviceStaticPrivkey }){
    this._nodeId = 'node-' + String(deviceStaticPrivkey).slice(0, 16);
    globalThis.__seqlnMockConnects.push({ seed: this._seed, policy: this._policy,
      priv: deviceStaticPrivkey, wsUrl, hostPub: hostStaticPubkey, nodeId: this._nodeId,
      paymentLimits: this._opts.paymentLimits });
    if (this.onStatus) this.onStatus({ state: 'node_id', nodeId: this._nodeId });
  }
  async whenNodeId(){ return this._nodeId; }
  disconnect(){ this._connected = false; }
}
export default SeqlnSigner;
`;
const MOCK = 'data:text/javascript,' + encodeURIComponent(MOCK_SRC);

initSeqln({
  lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK,
  nodes: {
    asset: { wsUrl: 'ws://asset.local/lsp-signer', hostPubkey: 'aa'.repeat(33) },
    btc:   { wsUrl: 'ws://btc.local/lsp-signer',   hostPubkey: 'bb'.repeat(33) },
  },
});
assert.equal(seqlnState().deployed, true, 'both nodes enabled by config');
assert.equal(seqlnAvailable(), false, 'rail unavailable before any signer connects');

// Connect the ASSET leg only (ws/host come from CFG.nodes[node]).
const idA = await connectDevice({ node: 'asset', deviceSigningSeed: asset.signingSeed, deviceTransportPrivkey: asset.transportPrivkey });
assert.ok(idA, 'asset signer connected');
assert.equal(seqlnState().nodes.asset.connected, true, 'asset leg serving');
assert.equal(seqlnState().nodes.btc.connected, false, 'btc leg still down');
assert.equal(seqlnAvailable(), false, 'ONE leg is not enough — a cross-chain swap needs BOTH');
console.log('ok: one connected leg does NOT make the cross-chain rail available');

// Connect the BTC leg -> both serving -> rail available.
const idB = await connectDevice({ node: 'btc', deviceSigningSeed: btc.signingSeed, deviceTransportPrivkey: btc.transportPrivkey });
assert.ok(idB, 'btc signer connected');
assert.equal(seqlnAvailable(), true, 'rail available once BOTH legs serve');
const s2 = seqlnState();
assert.equal(s2.connected, true);
assert.equal(s2.connectedCount, 2); assert.equal(s2.enabledCount, 2);
assert.notEqual(s2.nodes.asset.nodeId, s2.nodes.btc.nodeId, 'two distinct hosted-node identities');
console.log('ok: connecting BOTH legs brings the rail up (available) with two distinct node ids');

// The mock saw two independent connects with the two distinct transport keys,
// signing seeds, and per-node endpoints (from CFG.nodes).
const c = globalThis.__seqlnMockConnects;
assert.equal(c.length, 2, 'exactly two device connections');
assert.notEqual(c[0].priv, c[1].priv, 'distinct transport privkeys');
assert.notEqual(c[0].seed, c[1].seed, 'distinct signing seeds');
assert.deepEqual(new Set(c.map((x) => x.wsUrl)),
  new Set(['ws://asset.local/lsp-signer', 'ws://btc.local/lsp-signer']), 'each leg used its own wss endpoint');
assert.deepEqual(new Set(c.map((x) => x.hostPub)),
  new Set(['aa'.repeat(33), 'bb'.repeat(33)]), 'each leg pinned its own host pubkey');
console.log('ok: two device signers connected — distinct keys, seeds, endpoints, and host pubkeys per leg');

// Disconnect drops the whole rail.
disconnectDevice();
assert.equal(seqlnAvailable(), false, 'disconnect() drops both legs');
console.log('ok: disconnectDevice() tears down both legs and the rail goes unavailable');

// The device's payment limits come from configuration (window.SEQ_LN_PAYMENT_LIMITS, or
// initSeqln's paymentLimits) and reach the SDK when the signer is built; unset, the signer is
// built with the default: 1,000 reference units a day.
const LIMITS = { default: 10000000, period: 86400, assets: { ['ab'.repeat(32)]: 5000000, btc: 2000000 } };
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK, paymentLimits: LIMITS,
  nodes: { asset: { wsUrl: 'ws://asset.local/lsp-signer', hostPubkey: 'aa'.repeat(33) } } });
globalThis.__seqlnMockConnects.length = 0;
await connectDevice({ node: 'asset', deviceSigningSeed: asset.signingSeed, deviceTransportPrivkey: asset.transportPrivkey });
assert.deepEqual(globalThis.__seqlnMockConnects[0].paymentLimits, LIMITS, 'the configured limits reach the device signer');
disconnectDevice();
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK,
  nodes: { asset: { wsUrl: 'ws://asset.local/lsp-signer', hostPubkey: 'aa'.repeat(33) } } });
globalThis.__seqlnMockConnects.length = 0;
await connectDevice({ node: 'asset', deviceSigningSeed: asset.signingSeed, deviceTransportPrivkey: asset.transportPrivkey });
assert.deepEqual(globalThis.__seqlnMockConnects[0].paymentLimits, { reference: 100_000_000_000, period: 86_400 },
  'no limits configured: the signer is held to 1,000 reference units a day');
assert.deepEqual(globalThis.__seqlnMockConnects[0].paymentLimits, DEFAULT_PAYMENT_LIMIT);
assert.notEqual(globalThis.__seqlnMockConnects[0].paymentLimits.reference, null, 'never built without a limit');
assert.deepEqual(seqlnPaymentLimits(), DEFAULT_PAYMENT_LIMIT, 'what the page reads as the limits in force');
// A running signer is given the wallet's rates (ln-limit.js), which its reference limit is held at.
globalThis.__seqlnMockLimits = [];
setPaymentRates({ ['ab'.repeat(32)]: 100000000, btc: 6000000000000 });
assert.deepEqual(globalThis.__seqlnMockLimits, [{ rates: { ['ab'.repeat(32)]: 100000000, btc: 6000000000000 } }], 'the rates reach the running signer');
disconnectDevice();
// And one built after them starts with the default limit and those rates.
globalThis.__seqlnMockConnects.length = 0;
await connectDevice({ node: 'asset', deviceSigningSeed: asset.signingSeed, deviceTransportPrivkey: asset.transportPrivkey });
assert.deepEqual(globalThis.__seqlnMockConnects[0].paymentLimits,
  { reference: 100_000_000_000, period: 86_400, rates: { ['ab'.repeat(32)]: 100000000, btc: 6000000000000 } }, 'the default limit, with the rates');
disconnectDevice();
setPaymentRates({});
// A page that names no limits, in any way of saying nothing, gets the default; only one that
// writes `reference: null` has none.
for (const nothing of [null, undefined, 0, '']) {
  initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK, paymentLimits: nothing,
    nodes: { asset: { wsUrl: 'ws://asset.local/lsp-signer', hostPubkey: 'aa'.repeat(33) } } });
  assert.deepEqual(seqlnPaymentLimits(), DEFAULT_PAYMENT_LIMIT, `paymentLimits: ${nothing}`);
}
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK, paymentLimits: { reference: null } });
assert.deepEqual(seqlnPaymentLimits(), { reference: null }, 'a page that says none has none');
console.log('ok: the device signer is built with the default payment limit, the wallet\'s rates, or the page\'s own limits');

// ===========================================================================
// Part 3 — "Move to Lightning" channel funding (fundChannel + seqlnChannels)
// ===========================================================================
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN' });

// seqlnChannels() surfaces just the channel list for the Balance UI.
const chans = await seqlnChannels();
assert.equal(chans.length, 2, 'seqlnChannels() returns the /status channel list');
console.log('ok: seqlnChannels() returns the leg-tagged channel list for the Balance tab');

// seqlnFunding() surfaces which chains/assets Move-to-Lightning can fund (dynamic).
const funding = await seqlnFunding();
assert.equal(funding.btc, true, 'funding.btc advertises the BTC leg');
assert.equal(funding.assets.length, 1, 'funding.assets lists the one provisioned asset node (GOLD)');
assert.equal(funding.assets[0].label, 'GOLD', 'the provisioned asset is GOLD');
console.log('ok: seqlnFunding() advertises the fundable chains/assets (single-asset-node reality)');

// provisionNode() POSTs {asset, device_transport_pubkey} to spin up a per-asset node.
const prov = await provisionNode({ asset: 'ab'.repeat(32), deviceTransportPubkey: 'cc'.repeat(33), label: 'NEWX' });
assert.ok(prov.ok && prov.host_pubkey && prov.public_ws_path, 'provisionNode returns node wiring');
const provReq = seen.filter((s) => s.method === 'POST' && s.path === '/node/provision').at(-1);
assert.deepEqual(JSON.parse(provReq.body), { asset: 'ab'.repeat(32), device_transport_pubkey: 'cc'.repeat(33), label: 'NEWX' },
  'provisionNode forwards asset + device pubkey + label');
assert.equal(seqln.seqlnNodes, undefined, 'the client has no call for the list of every node');
assert.equal(seqln.default.seqlnNodes, undefined);
assert.ok(!seen.some((x) => x.path.startsWith('/node/list')), 'and never asks for it');
console.log('ok: provisionNode() drives per-asset node provisioning; the list of every node is not the wallet\'s to read');

// fundChannel: gets the deposit address, calls the wallet's OWN send hook (the wallet
// signs the deposit — the LSP never holds the key), starts the open, polls to active.
const progress = [];
let sentArgs = null;
const result = await fundChannel({
  chain: 'btc', amount: 30000,
  // The wallet-supplied on-chain send hook — proves seqln.js delegates signing.
  sendOnchain: async (a) => { sentArgs = a; return { txid: 'ee'.repeat(32) }; },
  onProgress: (e) => progress.push(e.phase),
  pollMs: 5,
});
assert.equal(sentArgs.chain, 'btc', 'send hook got the chain');
assert.equal(sentArgs.amount, 30000, 'send hook got the amount');
assert.equal(sentArgs.address, 'tb1qdeposit', 'send hook got the hosted node deposit address');
assert.equal(result.status, 'active', 'fundChannel resolves once the channel is active');
assert.equal(result.short_channel_id, '999x1x0', 'active job carries the short_channel_id');
assert.equal(result.spendable_msat, 30000000, 'active job reports spendable_msat');
assert.ok(progress.includes('deposit-address') && progress.includes('sending') && progress.includes('sent'),
  'progress surfaced deposit-address -> sending -> sent');
assert.ok(progress.includes('awaiting_lockin') && progress.at(-1) === 'active',
  'progress surfaced the lock-in -> active transition');
// The deposit address was fetched, the open POSTed with {chain,amount}, and polled.
const depReq = seen.find((s) => s.path.startsWith('/channel/deposit'));
assert.ok(depReq && depReq.auth === 'Bearer T0KEN', 'deposit fetch sent the bearer token');
const openReq = seen.find((s) => s.method === 'POST' && s.path === '/channel/open');
assert.deepEqual(JSON.parse(openReq.body), { chain: 'btc', amount: 30000 }, 'POST /channel/open body');
console.log('ok: fundChannel() delegates the deposit to the wallet hook, then opens + polls to active');

// A missing send hook is rejected (the wallet MUST sign the deposit; the LSP cannot).
await assert.rejects(() => fundChannel({ chain: 'btc', amount: 1000 }), /sendOnchain hook is required/,
  'fundChannel refuses to proceed without the wallet send hook (non-custodial)');
// An asset channel passes the asset through to /channel/open.
await fundChannel({ chain: 'seq', asset: 'GOLD', amount: 5000,
  sendOnchain: async () => ({ txid: 'ab'.repeat(32) }), pollMs: 5 });
const openSeq = seen.filter((s) => s.method === 'POST' && s.path === '/channel/open').at(-1);
assert.deepEqual(JSON.parse(openSeq.body), { chain: 'seq', amount: 5000, asset: 'GOLD' }, 'asset open forwards the asset');
console.log('ok: fundChannel() forwards the asset for a Sequentia asset channel; refuses without a send hook');

// ===========================================================================
// Part 4 — per-asset device identities + provisioned-node connect (dynamic N/M)
// ===========================================================================
// Re-init with the mock SDK (Part 3 reset sdkPath to the default) so the provisioned
// signer connect is exercised in Node without the real wasm.
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK });
// A provisioned node's identity is derived on the dedicated per-asset branch and is
// deterministic + distinct per asset (and distinct from the fixed asset/btc leaves).
const ASSET_A = 'aa'.repeat(32), ASSET_B = 'bc'.repeat(32);
const da = lnDeriveAsset(PHRASE, ASSET_A);
const db = lnDeriveAsset(PHRASE, ASSET_B);
assert.ok(da.paths.transport.startsWith(LN_ASSET_BRANCH.transport + '/'), 'asset transport on the per-asset branch');
assert.ok(da.paths.signing.startsWith(LN_ASSET_BRANCH.signing + '/'), 'asset signing on the per-asset branch');
assert.deepEqual(lnDeriveAsset(PHRASE, ASSET_A), da, 'per-asset identity is deterministic');
const keys4 = [da.transportPrivkey, da.signingSeed, db.transportPrivkey, db.signingSeed,
  asset.transportPrivkey, btc.transportPrivkey];
assert.equal(new Set(keys4).size, keys4.length, 'per-asset keys are distinct across assets AND from the fixed asset/btc keys');
console.log('ok: lnDeriveAsset derives deterministic, per-asset-distinct device identities on a dedicated branch');

// The mock SDK is still installed from Part 2b (CFG.sdkPath = MOCK). provisionAndConnect
// derives the identity, provisions the node (POST /node/provision), and connects the
// signer to the provisioned node's ws — all through the same testable seams.
globalThis.__seqlnMockConnects = [];
const res = await provisionAndConnect({
  assetId: ASSET_A,
  deriveIdentity: (id) => lnDeriveAsset(PHRASE, id),
  label: 'NEWX',
});
assert.ok(res.node && res.node.host_pubkey, 'provisionAndConnect returned the provisioned node wiring');
assert.ok(res.connected && /^node-/.test(res.nodeId), 'the provisioned signer connected and derived a node id');
assert.equal(provisionedState()[res.key].connected, true, 'provisioned-node state reflects the live signer');
// It POSTed the provision with the derived device pubkey and connected to that node's ws.
const provPost = seen.filter((s) => s.method === 'POST' && s.path === '/node/provision').at(-1);
assert.equal(JSON.parse(provPost.body).asset, ASSET_A, 'provisionAndConnect provisioned the right asset');
const conn = globalThis.__seqlnMockConnects.at(-1);
assert.ok(conn.wsUrl.endsWith('/lsp-ws-node/X-0'), 'signer connected to the provisioned node public_ws_path');
console.log('ok: provisionAndConnect provisions a per-asset node keyed to the device + brings its signer online');

// ===========================================================================
// Part 5 — provision-then-fund ordering + the per-user node selector (the fix)
// ===========================================================================
// The Move-to-Lightning bug fix: the wallet FIRST provisions the user's OWN node, THEN
// funds a channel routed to THAT node (never the shared demo node). These assert the two
// seams that make it non-custodial-per-user: (a) provisionAndConnect returns the LSP
// registry `key`, and (b) fundChannel threads that key into BOTH /channel/deposit and
// /channel/open so the deposit + device-co-signed funding target the user's node.
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK });

// (a) A SEQ provision returns its seq:<asset>:<pub> routing key; provision resolves BEFORE
//     we fund (the caller awaits it), and the signer is connected at that point.
globalThis.__seqlnMockConnects = [];
const seqProv = await provisionAndConnect({
  chain: 'seq', assetId: 'de'.repeat(32), deriveIdentity: (id) => lnDeriveAsset(PHRASE, id), label: 'USDX',
});
assert.ok(seqProv.key.startsWith('seq:' + 'de'.repeat(32) + ':'), 'seq provisionAndConnect returns the device-keyed seq:<asset>:<pub> routing key');
assert.ok(seqProv.connected, 'the user node is CONNECTED before any funding is attempted (ordering)');
console.log('ok: provisionAndConnect connects the user node and returns its routing key BEFORE funding');

// (b) fundChannel threads prov.key into the deposit query AND the open body -> the LSP
//     routes to the USER'S node (targetFor uses the node key), not the demo node.
const beforeIdx = seen.length;
await fundChannel({
  chain: 'seq', asset: 'de'.repeat(32), amount: 7000, node: seqProv.key,
  sendOnchain: async () => ({ txid: 'ba'.repeat(32) }), pollMs: 5,
});
const depSel = seen.slice(beforeIdx).find((s) => s.path.startsWith('/channel/deposit'));
assert.ok(depSel.path.includes(`node=${encodeURIComponent(seqProv.key)}`), 'deposit query carries the user node key');
assert.ok(depSel.path.includes('asset=' + 'de'.repeat(32)), 'deposit query carries the asset (right node address)');
const openSel = seen.slice(beforeIdx).filter((s) => s.method === 'POST' && s.path === '/channel/open').at(-1);
assert.deepEqual(JSON.parse(openSel.body), { chain: 'seq', amount: 7000, asset: 'de'.repeat(32), node: seqProv.key },
  'open body routes the fundchannel to the user node key (NOT the demo node)');
console.log('ok: fundChannel targets the user node via the node key in BOTH deposit + open (not the demo node)');

// (c) The BTC leg provisions the per-USER testnet4 node the same way: device-keyed
//     (chain:btc, no asset id), and funds routed to that `btc:<pub>` key.
globalThis.__seqlnMockConnects = [];
const btcProv = await provisionAndConnect({
  chain: 'btc', label: 'BTC',
  deriveIdentity: () => { const k = lnDeriveNode(PHRASE, 'btc'); return { transportPrivkey: k.transportPrivkey, signingSeed: k.signingSeed }; },
});
assert.ok(/^btc:[0-9a-f]{2,}/.test(btcProv.key), 'btc provisionAndConnect returns a device-keyed btc:<pub> routing key');
assert.ok(btcProv.connected, 'btc user node signer connected');
const btcProvPost = seen.filter((s) => s.method === 'POST' && s.path === '/node/provision').at(-1);
const btcBody = JSON.parse(btcProvPost.body);
assert.equal(btcBody.chain, 'btc', 'btc provision sends chain:btc');
assert.ok(!('asset' in btcBody), 'btc provision sends NO asset (device-keyed, not asset-keyed)');
const beforeBtc = seen.length;
await fundChannel({
  chain: 'btc', amount: 40000, node: btcProv.key,
  sendOnchain: async () => ({ txid: 'ca'.repeat(32) }), pollMs: 5,
});
const openBtc = seen.slice(beforeBtc).filter((s) => s.method === 'POST' && s.path === '/channel/open').at(-1);
assert.deepEqual(JSON.parse(openBtc.body), { chain: 'btc', amount: 40000, node: btcProv.key },
  'btc open body routes to the per-user btc node key');
console.log('ok: the BTC leg provisions the per-USER testnet4 node (device-keyed) + funds routed to it');

// (d) Without a node key, fundChannel omits it (back-compat: the demo-node path is only
//     ever hit when the wallet does NOT pass a key — which the fixed UI now always does).
const beforeNoNode = seen.length;
await fundChannel({ chain: 'seq', asset: 'GOLD', amount: 3000, sendOnchain: async () => ({ txid: 'ab'.repeat(32) }), pollMs: 5 });
const openNoNode = seen.slice(beforeNoNode).filter((s) => s.method === 'POST' && s.path === '/channel/open').at(-1);
assert.ok(!('node' in JSON.parse(openNoNode.body)), 'no node key -> open body omits node (no accidental demo-node key)');
console.log('ok: fundChannel only sends a node key when the wallet supplies one (no accidental targeting)');

// ===========================================================================
// Part 6 — node readiness wait (fresh node boots + rescans before its rpc answers)
// ===========================================================================
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN' });
readyPolls = 0;
const progress6 = [];
const ready = await waitNodeReady({ nodeKey: 'seq:' + 'aa'.repeat(32) + ':' + '02'.repeat(33),
  onProgress: (e) => progress6.push(e.phase), pollMs: 5 });
assert.ok(ready.ready === true && /^[0-9a-f]{66}$/.test(ready.node_id), 'waitNodeReady resolves once the node getinfo answers');
assert.ok(progress6.length >= 2 && progress6.every((p) => p === 'preparing'),
  'waitNodeReady emits "preparing" progress while the node is still booting (no dead end)');
assert.ok(readyPolls >= 3, 'it polled /node/getinfo until ready (did not give up early)');
// nodeGetinfo surfaces the raw readiness for the wallet.
readyPolls = 10;   // force ready
const gi = await nodeGetinfo('seq:' + 'aa'.repeat(32) + ':' + '02'.repeat(33));
assert.equal(gi.ready, true, 'nodeGetinfo returns the node readiness');
console.log('ok: waitNodeReady polls /node/getinfo until the fresh node is ready (honest progress)');

// ===========================================================================
// Part 7 — /status reports the DEVICE's OWN provisioned-node channels (2c)
// ===========================================================================
// After a Move-to-Lightning, seqlnGetStatus threads the device's provisioned-node keys via
// ?nodes= so /status also returns THAT device's channels — so the Balance card reflects a
// channel the user just created on their own node (not only the shared demo nodes).
initSeqln({ lspUrl: `http://127.0.0.1:${port}`, token: 'T0KEN', sdkPath: MOCK });
globalThis.__seqlnMockConnects = [];
const OWN = 'ce'.repeat(32);
const ownProv = await provisionAndConnect({ chain: 'seq', assetId: OWN, deriveIdentity: (id) => lnDeriveAsset(PHRASE, id), label: 'OWN' });
const before7 = seen.length;
const st7 = await seqlnGetStatus();
const statusReq = seen.slice(before7).find((s) => s.path.startsWith('/status'));
assert.ok(statusReq.path.includes('nodes=') && statusReq.path.includes(encodeURIComponent(ownProv.key)),
  'seqlnGetStatus threads the device provision key via ?nodes=');
const ownChan = (st7.channels || []).find((c) => c.node_key === ownProv.key);
assert.ok(ownChan && ownChan.state === 'CHANNELD_NORMAL', '/status merges the device\'s OWN provisioned-node channel');
assert.ok((st7.provisioned_nodes || []).some((n) => n.key === ownProv.key), '/status lists the device\'s provisioned node');
console.log('ok: seqlnGetStatus reports the device\'s own provisioned-node channels (Balance card readback)');

// ===========================================================================
// Part 8 — "Close channel": closeChannelLsp posts the close request (2c inverse)
// ===========================================================================
// The wallet closes a channel on its own hosted node. It names no destination: the close pays
// this side's balance to the node's own address, the only one its device signs a close to.
// Verify the POST body carries chain/asset/node/scid and no destination, and the closing txid
// comes back.
const before8 = seen.length;
const close8 = await closeChannelLsp({ chain: 'seq', asset: 'aa'.repeat(32), node: 'seq:' + 'aa'.repeat(32) + ':' + '02'.repeat(33), scid: '111x2x0' });
const closeReq = seen.slice(before8).find((s) => s.path === '/channel/close' && s.method === 'POST');
assert.ok(closeReq, 'closeChannelLsp POSTs to /channel/close');
const cbody = JSON.parse(closeReq.body || '{}');
assert.equal(cbody.scid, '111x2x0', 'close request carries the channel scid');
assert.equal(cbody.destination, undefined, 'close request names no destination: the node\'s own address');
assert.ok(cbody.node && cbody.node.startsWith('seq:'), 'close request names the device node key');
assert.equal(close8.closing_txid, 'fc'.repeat(32), 'closeChannelLsp returns the closing txid');
console.log('ok: closeChannelLsp drives a device-signed channel close to the node\'s own address (Close channel)');

// ===========================================================================
// Part 9 — channels from the device's old store, not carried over
// ===========================================================================
// The SDK reports the channels a store from a device that validated nothing held; the wallet
// keeps them per node until the user dismisses them, and a new channel is funded from the
// node's coins after they move to a new address of the node's own (consolidate).
if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k) };
}
const OLD_CHAN = { peerId: '02' + 'ab'.repeat(32), dbid: 4, fundingTxid: 'ef'.repeat(32), fundingOutnum: 0, fundingSats: 10000000 };
globalThis.__seqlnMockPredating = [OLD_CHAN];
const upg = await provisionAndConnect({ chain: 'seq', assetId: 'dd'.repeat(32), deriveIdentity: (id) => lnDeriveAsset(PHRASE, id), label: 'UPG' });
globalThis.__seqlnMockPredating = null;
const pred = predatingChannels();
assert.deepEqual(pred[upg.key], [OLD_CHAN], 'the old store\'s channel is recorded under the node\'s key');
const before9 = seen.length;
const job9 = await resumeFundChannel({ chain: 'seq', asset: 'dd'.repeat(32), amount: 2999000, node: upg.key, consolidate: true, pollMs: 1 });
const open9 = seen.slice(before9).find((x) => x.method === 'POST' && x.path === '/channel/open');
assert.deepEqual(JSON.parse(open9.body), { chain: 'seq', amount: 2999000, asset: 'dd'.repeat(32), node: upg.key, consolidate: true },
  'a channel funded from the node\'s own coins asks the LSP to consolidate them first');
assert.equal(job9.status, 'active');
assert.ok(upg.key.startsWith('seq:' + 'dd'.repeat(32) + ':'), 'the node is keyed seq:<asset>:<pub>, as the LSP keys it');
dismissPredating(upg.key);
assert.equal(predatingChannels()[upg.key], undefined, 'dismissed');
// The SDK reports the old store's channels again after every restore: a dismissed one stays dismissed.
globalThis.__seqlnMockPredating = [OLD_CHAN];
await provisionAndConnect({ chain: 'seq', assetId: 'dd'.repeat(32), deriveIdentity: (id) => lnDeriveAsset(PHRASE, id), label: 'UPG' });
globalThis.__seqlnMockPredating = null;
assert.equal(predatingChannels()[upg.key], undefined, 'a restore brings no dismissed channel back');
console.log('ok: channels from the old store are reported per node, stay dismissed, and the new channel consolidates first');

// ===========================================================================
// Part 10 — a request that names a node is signed with that node's device key
// ===========================================================================
// The service acts on a node only for the device it is pinned to (tooling/lsp/device-auth.mjs):
// every request that names one of the wallet's nodes carries a signature of that node's device
// transport key over the request as the service receives it. Checked here the way the service
// checks it, on what the stand-in service was actually sent.
{
  // An SDK whose device public key is the real one, so node keys are the ones the service makes.
  class RealKeySigner {
    static async fromMnemonic(seed, opts) { const x = new RealKeySigner(); x._opts = opts || {}; return x; }
    static async devicePubkey(priv) { return devicePubkeyOf(priv); }
    setPolicy() { return this; }
    async connect({ deviceStaticPrivkey }) { this._nodeId = 'node-' + String(deviceStaticPrivkey).slice(0, 16); }
    async whenNodeId() { return this._nodeId; }
    disconnect() {}
  }
  const SDK = { SeqlnSigner: RealKeySigner };
  const base = `http://127.0.0.1:${port}`;
  const btcId = lnDeriveNode(PHRASE, 'btc');
  const ASSET_S = 'f1'.repeat(32), ASSET_T = 'f2'.repeat(32);
  const sId = lnDeriveAsset(PHRASE, ASSET_S), tId = lnDeriveAsset(PHRASE, ASSET_T);
  const btcPub = devicePubkeyOf(btcId.transportPrivkey), sPub = devicePubkeyOf(sId.transportPrivkey), tPub = devicePubkeyOf(tId.transportPrivkey);
  const btcKey = `btc:${btcPub}`, sKey = `seq:${ASSET_S}:${sPub}`, tKey = `seq:${ASSET_T}:${tPub}`;
  const STRANGER = `btc:${devicePubkeyOf('77'.repeat(32))}`;   // another wallet's node

  // The signatures one request carried, each checked against the request as it arrived, with the
  // prefix a proxy in front of the service takes off (`strip`) taken off. -> the keys that signed.
  const signersOf = (req, strip = '') => {
    const h = req.headers;
    if (!h[AUTH_HEADERS.key]) {
      for (const n of Object.values(AUTH_HEADERS)) assert.equal(h[n], undefined, 'no part of a signature without the rest');
      return [];
    }
    const keys = h[AUTH_HEADERS.key].split(','), sigs = h[AUTH_HEADERS.signature].split(',');
    assert.equal(keys.length, sigs.length);
    assert.ok(Math.abs(Number(h[AUTH_HEADERS.timestamp]) - Date.now() / 1000 - (globalThis.__seqlnClockAhead || 0)) < 30, 'signed now');
    assert.match(h[AUTH_HEADERS.nonce], /^[0-9a-f]{32}$/);
    for (let i = 0; i < keys.length; i++) {
      const payload = authPayload({ method: req.method, target: req.path.slice(strip.length), bodySha256: bodyHash(req.body),
        timestamp: h[AUTH_HEADERS.timestamp], nonce: h[AUTH_HEADERS.nonce], key: keys[i] });
      assert.ok(verifyDeviceSignature(keys[i], payload, sigs[i]), `the signature of ${keys[i].slice(0, 10)}… is over ${req.method} ${req.path}`);
    }
    return keys.sort();
  };
  const last = () => seen.at(-1);

  forgetDeviceKeys(); setDeviceKeyResolver(null); disconnectProvisioned();
  initSeqln({ lspUrl: base, token: 'T0KEN', sdk: SDK });

  // (a) Provisioning signs with the key the node is provisioned for, and so does all that follows.
  const mine = await provisionAndConnect({ chain: 'btc', label: 'BTC',
    deriveIdentity: () => ({ transportPrivkey: btcId.transportPrivkey, signingSeed: btcId.signingSeed }) });
  assert.equal(mine.key, btcKey);
  const provReq10 = seen.filter((x) => x.path === '/node/provision').at(-1);
  assert.deepEqual(signersOf(provReq10), [btcPub], 'the provision is signed with the device key it names');
  assert.equal(provReq10.auth, 'Bearer T0KEN', 'beside the token, not in its place');
  await seqlnNodePay({ node_key: btcKey, bolt11: 'lntb500n1example', amountMsat: 50000000 });
  assert.equal(last().path, '/node/pay');
  assert.deepEqual(signersOf(last()), [btcPub], 'a payment is signed with the paying node\'s device key');
  assert.deepEqual(JSON.parse(last().body), { node_key: btcKey, bolt11: 'lntb500n1example', amount_msat: 50000000 }, 'the body is what it was');
  const firstNonce = last().headers[AUTH_HEADERS.nonce];
  await seqlnNodePay({ node_key: btcKey, bolt11: 'lntb500n1example', amountMsat: 50000000 });
  assert.notEqual(last().headers[AUTH_HEADERS.nonce], firstNonce, 'the same request again carries a new nonce');
  await nodeGetinfo(btcKey);
  assert.deepEqual(signersOf(last()), [btcPub], 'a read of the node too (the key in the query)');
  await seqlnNodeWithdraw(btcKey, 'tb1qexample');
  assert.deepEqual(signersOf(last()), [btcPub], 'and a request that names the node as `node`');
  await closeChannelLsp({ chain: 'btc', node: btcKey, scid: '1x2x3' });
  assert.deepEqual(signersOf(last()), [btcPub], 'a close names its node, so it is signed');
  await fundChannel({ chain: 'btc', amount: 1000, node: btcKey, sendOnchain: async () => ({ txid: 'ab'.repeat(32) }), pollMs: 1 });
  const dep10 = seen.filter((x) => x.path.startsWith('/channel/deposit')).at(-1), open10 = seen.filter((x) => x.path === '/channel/open').at(-1);
  assert.deepEqual(signersOf(dep10), [btcPub], 'the deposit address of its node');
  assert.deepEqual(signersOf(open10), [btcPub], 'and the channel opened from it');
  console.log('ok: every request that names the wallet\'s node carries that node\'s device signature over the request as sent');

  // (b) A node the wallet has not connected to this session: its key comes from the phrase.
  let asked = [];
  setDeviceKeyResolver((nodeKey) => { asked.push(nodeKey); const m = /^seq:([0-9a-f]{64}):/.exec(nodeKey); return m ? lnDeriveAsset(PHRASE, m[1]).transportPrivkey : null; });
  await seqlnNodeOnchain(sKey);
  assert.deepEqual(signersOf(last()), [sPub], 'signed with the key derived for that node');
  await seqlnNodeOnchain(sKey);
  assert.deepEqual(asked, [sKey], 'derived once, then kept');
  // One request across several nodes: one signature of each node's key, under one nonce.
  registerOwnStatusKeys([btcKey, sKey, tKey]);
  await seqlnGetStatus();
  assert.ok(last().path.startsWith('/status?nodes='));
  assert.deepEqual(signersOf(last()), [btcPub, sPub, tPub].sort(), 'a status read of three nodes: three signatures');
  await seqlnListNodes([sKey, tKey]);
  assert.deepEqual(signersOf(last()), [sPub, tPub].sort());
  await seqlnSwap({ side: 'buy', asset: ASSET_S, amount: 5, node_key: sKey, counter_node_key: btcKey });
  assert.deepEqual(signersOf(last()), [btcPub, sPub].sort(), 'a swap across two nodes: both');
  await seqlnSwap({ side: 'sell', asset: ASSET_S, amount: 5, bridge: true, node_key: sKey, btc_node_key: btcKey });
  assert.deepEqual(signersOf(last()), [btcPub, sPub].sort());
  await seqlnInboundQuote({ asset: ASSET_T, amount: 100000, node_key: tKey });
  assert.ok(last().path.startsWith('/channel/inbound/quote'));
  assert.deepEqual(signersOf(last()), [tPub], 'the quote for a node, which reads its answer itself');
  console.log('ok: a node\'s key is derived when first needed, and a request across several nodes carries each one\'s signature');

  // (c) Nothing signs what names no node, and no key of this wallet signs for another wallet's.
  await seqlnBook(ASSET_S);
  assert.deepEqual(signersOf(last()), [], 'the book names no node');
  await seqlnSwap({ side: 'buy', asset: 'GOLD', amount: 5 });
  assert.deepEqual(signersOf(last()), [], 'a swap that names no node');
  await seqlnJobStatus('/swap/5b0c7c5e');
  assert.deepEqual(signersOf(last()), [], 'a job read');
  await seqlnNodeOnchain(STRANGER);
  assert.deepEqual(signersOf(last()), [], 'a node of another wallet: this one has no key to sign with, and the service refuses it');
  // A resolver that hands back a key for a node it is not the key of signs nothing for it.
  setDeviceKeyResolver(() => btcId.transportPrivkey);
  await seqlnNodeOnchain(STRANGER);
  assert.deepEqual(signersOf(last()), [], 'another device\'s node is never signed for with this wallet\'s key');
  // Its own node mixed with a stranger's: its own signature only (the service then refuses the request).
  await seqlnListNodes([btcKey, STRANGER]);
  assert.deepEqual(signersOf(last()), [btcPub]);
  setDeviceKeyResolver(null);
  console.log('ok: a request that names no node is unsigned, and no key of the wallet signs for a node that is not its own');

  // (d) Behind a proxy that takes a prefix off, what is signed is what the service receives.
  initSeqln({ lspUrl: base + '/nope-prefix', token: 'T0KEN', sdk: SDK });
  await nodeGetinfo(btcKey).catch(() => {});   // the stand-in has no such prefix and answers 404
  assert.equal(last().path, `/nope-prefix/node/getinfo?node=${encodeURIComponent(btcKey)}`);
  assert.deepEqual(signersOf(last(), '/nope-prefix'), [btcPub], 'the path after the service\'s base, with its query as sent');
  initSeqln({ lspUrl: base, token: 'T0KEN', sdk: SDK });

  // (e) A clock that is off: the service says its time once, and the request is signed again.
  globalThis.__seqlnStubTime = Math.floor(Date.now() / 1000) + 7200;   // the service is two hours ahead of this clock
  const before10 = seen.length;
  const answered = await seqlnNodeOnchain(btcKey);
  assert.equal(answered.ok, true, 'the second signature was taken');
  const tries = seen.slice(before10);
  assert.equal(tries.length, 2, 'one refusal, one more try');
  assert.ok(Math.abs(Number(tries[1].headers[AUTH_HEADERS.timestamp]) - globalThis.__seqlnStubTime) < 5, 'signed with the service\'s time');
  assert.notEqual(tries[1].headers[AUTH_HEADERS.nonce], tries[0].headers[AUTH_HEADERS.nonce]);
  globalThis.__seqlnClockAhead = 7200;
  assert.deepEqual(signersOf(tries[1]), [btcPub]);
  const before10b = seen.length;
  await seqlnNodePay({ node_key: btcKey, bolt11: 'lntb500n1example' });
  assert.equal(seen.length - before10b, 1, 'from then on the first signature carries the service\'s time');
  globalThis.__seqlnStubTime = 0; globalThis.__seqlnClockAhead = 0;
  forgetDeviceKeys();
  console.log('ok: the signed path is the one the service receives, and a clock that is off costs one more try');

  // (f) Disconnect clears cached device keys without needing forgetDeviceKeys().
  disconnectProvisioned();
  await connectProvisioned({ key: sKey, deviceSigningSeed: sId.signingSeed, deviceTransportPrivkey: sId.transportPrivkey, wsUrl: 'wss://example/ws', hostStaticPubkey: '02' + 'ab'.repeat(32) });
  await seqlnNodeOnchain(sKey);
  assert.deepEqual(signersOf(last()), [sPub], 'connected provisioned node signs with its transport key');
  disconnectProvisioned(sKey);
  await seqlnNodeOnchain(sKey);
  assert.deepEqual(signersOf(last()), [], 'disconnectProvisioned drops the cached transport key');

  await connectDevice({ node: 'btc', deviceSigningSeed: btcId.signingSeed, deviceTransportPrivkey: btcId.transportPrivkey, wsUrl: 'wss://example/ws', hostStaticPubkey: '02' + 'cd'.repeat(32) });
  await seqlnNodeOnchain(btcKey);
  assert.deepEqual(signersOf(last()), [btcPub], 'connected fixed node signs with its transport key');
  disconnectDevice('btc');
  await seqlnNodeOnchain(btcKey);
  assert.deepEqual(signersOf(last()), [], 'disconnectDevice drops the cached transport key');

  // (g) setPaymentRates explicitly clears removed rates on live signers while preserving config overrides.
  const rateUpdates = [];
  class RateTrackingSigner extends RealKeySigner {
    static async fromMnemonic(seed, opts) { const x = new RateTrackingSigner(); x._opts = opts || {}; return x; }
    setPaymentLimits(lim) { rateUpdates.push(lim); }
  }
  initSeqln({ lspUrl: base, token: 'T0KEN', sdk: { SeqlnSigner: RateTrackingSigner }, paymentLimits: { rates: { pinned: 42 } } });
  await connectProvisioned({ key: tKey, deviceSigningSeed: tId.signingSeed, deviceTransportPrivkey: tId.transportPrivkey, wsUrl: 'wss://example/ws', hostStaticPubkey: '02' + 'ef'.repeat(32) });
  setPaymentRates({ [ASSET_S]: 1000, [ASSET_T]: 2000 });
  assert.deepEqual(rateUpdates.at(-1), { rates: { [ASSET_S]: 1000, [ASSET_T]: 2000, pinned: 42 } });
  setPaymentRates({ [ASSET_T]: 2500 });
  assert.deepEqual(rateUpdates.at(-1), { rates: { [ASSET_T]: 2500, pinned: 42, [ASSET_S]: null } });
  setPaymentRates({});
  initSeqln({ lspUrl: base, token: 'T0KEN', sdk: SDK });
  disconnectProvisioned();

  // (h) Forgotten keys sign nothing: another wallet opened in the page starts with none.
  await seqlnNodeOnchain(btcKey);
  assert.deepEqual(signersOf(last()), [], 'no key is kept past forgetDeviceKeys');
  assert.equal(registerDeviceKey(btcId.transportPrivkey), btcPub, 'registerDeviceKey answers the public key the service pins');
  await seqlnNodeOnchain(btcKey);
  assert.deepEqual(signersOf(last()), [btcPub]);
  forgetDeviceKeys(); disconnectProvisioned();
  console.log('ok: device keys are held only while the wallet is open');
}

srv.close();
console.log('\nALL PASS');

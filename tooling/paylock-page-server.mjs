#!/usr/bin/env node
// This checkout's page on one origin over the regtest network of tooling/paylock_browser.py: two
// Esplora shims, SeqDEX's relay and the completion service, for trying the payment lock by hand in
// a browser. Faults are switched on at /__fault?path=<prefix>&mode=down|slow|off.
//   PPS='{"port":8090,"relay":...,"service":...,"seq":{url,auth},"btc":{url,auth},"policy":...,"assets":{}}'
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { startEsploraShim, rpcCall } from './esplora-shim.mjs';
import { btc as signer } from '../btc.js';
import { buildUnifiedBook } from './lsp/unified-book.mjs';

const P = JSON.parse(process.env.PPS);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const seq = await startEsploraShim({ rpc: P.seq, port: 0 }), btc = await startEsploraShim({ rpc: P.btc, port: 0 });
const genesis = await rpcCall(P.seq, 'getblockhash', [0]);
const faults = new Map();
const CONFIG = `<script>
  window.SEQ_DEV_CHAIN = ${JSON.stringify({ policyAsset: P.policy, genesis })};
  window.SEQ_PAYLOCK = { services: [{ url: location.origin + '/paylock' }] };
  window.SEQ_ARCA = null; window.SEQ_BTC_ARK = null; window.SEQ_REPORT_URL = null;
</script>`;
const log = [];
// The page names both chains' addresses as testnet does, and the regtest nodes do not read them:
// every read by address becomes one by script, and an address's totals are counted from its history.
async function byAddress(shim, address, rest){
  const spk = Buffer.from(signer.OutScript.encode(signer.Address({ ...signer.TEST_NETWORK, bech32: address.startsWith('ert1') ? 'ert' : 'tb' }).decode(address))).toString('hex');
  const at = `${shim}/scripthash/${createHash('sha256').update(Buffer.from(spk, 'hex')).digest('hex')}`;
  if (rest){
    const j = await (await fetch(at + rest)).json();
    const net = { ...signer.TEST_NETWORK, bech32: address.startsWith('ert1') ? 'ert' : 'tb' };
    const name = (o) => { try { o.scriptpubkey_address = signer.Address(net).encode(signer.OutScript.decode(Buffer.from(o.scriptpubkey, 'hex'))); } catch {} };
    for (const t of Array.isArray(j) ? j : []){ if (Array.isArray(t.vout)) t.vout.forEach(name); (t.vin || []).forEach((i) => name(i.prevout)); }
    return j;
  }
  const stats = () => ({ funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 });
  const out = { address, chain_stats: stats(), mempool_stats: stats() };
  for (const t of await (await fetch(at + '/txs')).json()){
    const x = t.status.confirmed ? out.chain_stats : out.mempool_stats; x.tx_count++;
    for (const o of t.vout) if (o.scriptpubkey === spk){ x.funded_txo_count++; x.funded_txo_sum += o.value; }
    for (const i of t.vin) if (i.prevout && i.prevout.scriptpubkey === spk){ x.spent_txo_count++; x.spent_txo_sum += i.prevout.value; }
  }
  return out;
}
const srv = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); let p = decodeURIComponent(url.pathname);
  const send = (code, data, type = 'application/json') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(data); };
  const chunks = []; for await (const c of req) chunks.push(c);
  try {
    if (p === '/__fault'){ const k = url.searchParams.get('path'), m = url.searchParams.get('mode'); if (m === 'off') faults.delete(k); else faults.set(k, m); return send(200, JSON.stringify([...faults])); }
    if (p === '/__log') return send(200, JSON.stringify(log.splice(0)));
    for (const [k, m] of faults) if (p.startsWith(k)){ if (m === 'down') return send(502, 'switched off', 'text/plain'); await new Promise((r) => setTimeout(r, 8000)); }
    const proxy = async (target) => {
      const r = await fetch(target + url.search, { method: req.method, headers: req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}, body: chunks.length ? Buffer.concat(chunks) : undefined });
      const b = Buffer.from(await r.arrayBuffer());
      if (req.method === 'POST') log.push(`${p} ${r.status} ${b.toString().slice(0, 200)}`);
      return send(r.status, b, r.headers.get('content-type') || 'application/json');
    };
    const m = p.match(/^(\/testnet4)?\/api\/address\/([^/]+)(\/.*)?$/);
    if (m) return send(200, JSON.stringify(await byAddress(m[1] ? btc.url : seq.url, m[2], m[3] || '')));
    if (p.startsWith('/api/')) return await proxy(seq.url + p.slice(4));
    if (p === '/testnet4/api/fee-estimates') return send(200, '{"1":3,"2":2}');
    if (p.startsWith('/testnet4/api/')) return await proxy(btc.url + p.slice(13));
    if (p.startsWith('/paylock/')) return await proxy(P.service + p.slice(8));
    if (p.startsWith('/seqob/')) return await proxy(P.relay + p.slice(6));
    if (/^\/seqob-[a-z]+\//.test(p)) return p.endsWith('/v1/markets') ? send(200, '{"markets":[]}') : p.endsWith('/orderbook') ? send(200, '{"offers":[]}') : send(404, '{}');
    // The LSP's one merged book, over this network's one relay; the page reaches it at /seqob, the mount of :9955.
    if (p === '/lsp/book/unified'){
      const asset = url.searchParams.get('asset'), quote = url.searchParams.get('quote') || 'BTC', raw = new Map();
      for (const m of [`${asset}/${quote}`, `${quote}/${asset}`]){
        const r = await fetch(`${P.relay}/v1/market/${m}/orderbook`); if (!r.ok) continue;
        for (const o of (await r.json()).offers || []) raw.set(o.maker_pubkey + ':' + o.offer_id, { ...o, _relay: 'http://127.0.0.1:9955' });
      }
      const b = buildUnifiedBook([...raw.values()], { quote });
      return send(200, JSON.stringify({ ok: true, asset, quote, asks: b.asks, bids: b.bids, best_ask: b.asks[0] || null, best_bid: b.bids[0] || null, counts: { asks: b.asks.length, bids: b.bids.length } }));
    }
    if (p.startsWith('/anchor/')){ const h = await rpcCall(P.seq, 'getblockheader', [p.slice(8)]); return send(200, JSON.stringify({ anchorheight: h.anchorheight, anchorstatus: 'ok' })); }
    if (p === '/feerates') return send(200, JSON.stringify(await rpcCall(P.seq, 'getfeeexchangerates')));
    if (p === '/prices') return send(200, JSON.stringify(P.prices || {}));
    if (p === '/registry/index.minimal.json') return send(200, JSON.stringify(Object.fromEntries(Object.entries(P.assets).map(([id, [t, n, d]]) => [id, ['regtest.invalid', t, n, d, true, false]]))));
  } catch (e){ return send(502, String(e && e.message), 'text/plain'); }
  if (p === '/') p = '/wallet/';
  if (!p.startsWith('/wallet/')) return send(404, '{}');
  p = p.slice(8) || 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(404, 'not found', 'text/plain');
  let b = fs.readFileSync(f);
  if (p === 'index.html') b = b.toString().replace('<script src="./jsqr.js"></script>', '<script src="./jsqr.js"></script>\n' + CONFIG).replace("'https://sequentiatestnet.com/lsp'", "location.origin + '/lsp'").replaceAll("'wss://sequentiatestnet.com/", "location.origin.replace(/^http/, 'ws') + '/");
  send(200, b, TYPES[path.extname(f)] || 'application/octet-stream');
});
srv.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/seqob/') || faults.has('/seqob/')) return socket.destroy();
  const r = new URL(P.relay);
  const up = net.connect(Number(r.port), r.hostname, () => {
    up.write(`${req.method} ${req.url.slice(6)} HTTP/1.1\r\nhost: ${r.host}\r\n` + Object.entries(req.headers).filter(([k]) => k !== 'host').map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
    if (head.length) up.write(head);
    socket.pipe(up).pipe(socket);
  });
  for (const s of [socket, up]) s.on('error', () => { socket.destroy(); up.destroy(); });
});
srv.listen(P.port, '127.0.0.1', () => console.log('serving on', P.port));

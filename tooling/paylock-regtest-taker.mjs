#!/usr/bin/env node
// The web wallet's side of a payment-lock swap against real nodes: the page's own paylock.js and
// paylock-host.js, SWK's wasm, SeqDEX's courier, and two Esplora shims over the nodes' RPC.
// tooling/paylock_webwallet.py runs it as a taker; by hand:
//
//   PLT='{"cmd":"run","side":"buy",...}' LWK_PKG=<a nodejs build of lwk_wasm> node tooling/paylock-regtest-taker.mjs
//
// PLT: cmd (spk | balance | run | resume | restore: finds the wallet's sales with no record), side, base, offer, atoms, relay, services, seq and btc
// ({url, auth}), policy, rates, store (a file), mnemonic, stopAt (a status, or "locked": the
// process ends there, as a closed page).
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { startEsploraShim, rpcCall } from './esplora-shim.mjs';
import { HDKey, mnemonicToSeedSync, btc } from '../btc.js';
import * as seqob from '../seqob.js';
import * as xc from '../xcourier.js';
import { createPayLock, PayLockUnsupported, describe } from '../paylock.js';
import { bitcoinSide, sequentiaSide, browserStore, exclusively, ownSpends } from '../paylock-host.js';
import { createRecovery } from '../paylock-recover.js';

const P = JSON.parse(process.env.PLT);
const lwk = createRequire(import.meta.url)(process.env.LWK_PKG);
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const hex = (a) => Buffer.from(a).toString('hex');

const seqShim = await startEsploraShim({ rpc: P.seq, port: 0 }), btcShim = await startEsploraShim({ rpc: P.btc, port: 0 });
const network = lwk.Network.regtestWithGenesis(new lwk.AssetId(P.policy), await rpcCall(P.seq, 'getblockhash', [0]));
const signer = new lwk.Signer(new lwk.Mnemonic(P.mnemonic), network);
const wollet = new lwk.Wollet(network, signer.wpkhSlip77Descriptor());
const client = new lwk.EsploraClient(network, seqShim.url, false, 1, false);
const sync = async () => { const u = await client.fullScan(wollet); if (u) wollet.applyUpdate(u); };
const ownSpk = () => { const a = wollet.address(0).address(); return hex(a.toUnconfidential().scriptPubkey().bytes()); };

// The page's Bitcoin keys, m/84'/1'/0'.
const root = HDKey.fromMasterSeed(mnemonicToSeedSync(P.mnemonic));
const node = (change, i) => root.derive(`m/84'/1'/0'/${change}/${i}`);
const pay = (change, i) => btc.p2wpkh(node(change, i).publicKey, btc.TEST_NETWORK);
let nextChange = 0;
async function gather(){
  const out = [];
  for (const c of [0, 1]) for (let i = 0; i < 6; i++){
    const p = pay(c, i), h = hex(await crypto.subtle.digest('SHA-256', p.script));
    for (const u of await (await fetch(`${btcShim.url}/scripthash/${h}/utxo`)).json())
      out.push({ txid: u.txid, vout: u.vout, value: BigInt(u.value), script: p.script, priv: node(c, i).privateKey, confirmed: u.status.confirmed });
  }
  return out;
}

if (P.cmd === 'spk'){ console.log(JSON.stringify({ seq: ownSpk(), btc: hex(pay(0, 0).script) })); process.exit(0); }
if (P.cmd === 'balance'){
  await sync();
  const b = {};
  for (const u of wollet.utxos()){ const o = u.unblinded(), a = o.asset().toString(); b[a] = (b[a] || 0) + Number(o.value()); }
  console.log(JSON.stringify({ seq: b, btc: Number((await gather()).filter((u) => u.confirmed).reduce((s, u) => s + u.value, 0n)) })); process.exit(0);
}

const file = { getItem: () => (existsSync(P.store) ? readFileSync(P.store, 'utf8') : null), setItem: (_k, v) => writeFileSync(P.store, v) };
let last = '';
const services = P.services.map((url) => ({ url }));
const btcSide = bitcoinSide(btcShim.url, { gather, feeRate: () => 2, changeAddress: () => pay(1, nextChange).address, usedChange: () => { nextChange++; } }),
  seqSide = sequentiaSide(seqShim.url, { lwk, network: () => network, wollet: () => wollet, signer: () => signer, exclusive: (f) => f(), ownSpk,
    feeRateOf: (a) => { if (!P.rates[a]) throw new Error('no fee rate for ' + a); return P.rates[a]; }, feeRate: 2000, policy: () => P.policy });
if (P.cmd === 'move'){       // the wallet sends its largest UTXO to an address of its own
  const top = (await gather()).filter((u) => u.confirmed).sort((a, b) => (a.value < b.value ? 1 : -1))[0];
  const p = await btcSide.build({ address: pay(0, P.to).address, sats: top.value - 1000n, lockTime: 0, aside: [top] });
  await btcSide.broadcast(p.hex); console.log(JSON.stringify({ txid: p.txid, from: top.txid })); process.exit(0);
}
const engine = createPayLock({
  wasm: lwk, signer: () => signer, btcNetwork: 'testnet', services, pollMs: 1000, btc: btcSide, seq: seqSide, root: () => root,
  store: browserStore(file), exclusive: (id, f) => exclusively(id, f, null), walletId: () => 'w', log: (...a) => say('  log', ...a),
  onChange: (s) => {
    const line = `${s.status}: ${describe(s).text}`;
    if (line !== last) say((last = line));
    if (P.stopAt && (s.status === P.stopAt || (P.stopAt === 'locked' && s.lock))){ say('PAGE CLOSED'); process.exit(0); }
  },
});

const finish = (s) => { say('END', s ? s.status : 'none', JSON.stringify({ claim: s && s.claim_txid, refund: s && s.refund_txid, paid_by: s && s.paid_by })); process.exit(0); };
if (P.cmd === 'restore'){
  await sync();
  const checked = new Set();
  const found = await createRecovery({ wasm: lwk, btcNetwork: 'testnet', signer: () => signer, btc: btcSide, seq: seqSide, root: () => root, services,
    ask: engine.ask, ownSpends: () => ownSpends(wollet), known: () => new Set(), checked, log: (...a) => say('  log', ...a) }).find();
  say('FOUND', found.length, 'CHECKED', checked.size);
  for (const r of found) engine.adopt(r);
  if (!found.length) process.exit(0);
}
if (P.cmd === 'resume' || P.cmd === 'restore'){
  engine.resume();
  for (;;){
    const s = engine.list().at(-1);
    if (!engine.active().length) finish(s);
    await new Promise((r) => setTimeout(r, 500));
  }
}

await sync();
seqob.setSeqobBase(P.relay);
const { offers } = await seqob.fetchBook(P.base, 'BTC');
const offer = offers.find((o) => o._verified && (o.offer_id || o.offerId) === P.offer);
if (!offer) throw new Error('the offer is not in the book');
const buying = P.side === 'buy';
const whole = BigInt(offer.base_amount), price = BigInt(buying ? offer.want_amount : offer.offer_amount), atoms = BigInt(P.atoms || whole);
const sats = buying ? (price * atoms + whole - 1n) / whole : price * atoms / whole;
const session = await xc.openCourierSession(offer, atoms, '');
try {
  const s = await engine[buying ? 'buy' : 'sell']({ session, asset: P.base, atoms, sats, confirm: async (t) => { say('confirm', JSON.stringify(t)); return !P.refuse; } });
  finish(s);
} catch (e){
  if (e instanceof PayLockUnsupported){ say('UNSUPPORTED', e.reply ? e.reply.type : 'refused'); process.exit(3); }
  say('FAILED', e && e.message, e && e.stack); process.exit(1);
}

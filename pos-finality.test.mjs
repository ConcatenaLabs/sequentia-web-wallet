import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { __test__ as taker } from './xswap.js';
import { __test__ as maker } from './xmaker.js';

const txid = 'a'.repeat(64), hash = 'b'.repeat(64);
const standing = {
  poscertified: false, posfinal: true, posstatus: 'final', anchorstatus: 'standing',
  unresolvedconflict: false, chain_operational: true, healthy_chain: false,
  proofheight: 25, anchordepth: 0,
};
taker.setSwap({ seq_leg: { txid } });

const cases = [
  ['unknown', {}, null],
  ['legacy', { poscertified: true }, true],
  ['legacy null', { poscertified: true, posfinal: null }, true],
  ['legacy pending', { poscertified: false }, false],
  ['certified only', { ...standing, posfinal: false, posstatus: 'certified' }, false],
  ['final', standing, true],
  ['unavailable depth', { ...standing, anchordepth: -1 }, false],
];
for (const [field, bad] of Object.entries({
  posfinal: false, chain_operational: false, unresolvedconflict: true, anchorstatus: 'undecided',
})) {
  for (const value of [bad, 'true', ...(field === 'posfinal' ? [] : [null, undefined])]) {
    cases.push([field + ' = ' + value, { ...standing, poscertified: true, [field]: value }, false]);
  }
}

for (const [name, header, expected] of cases) {
  test(name, async t => {
    const { anchorstatus, ...fields } = header;
    const relay = { ok: true, anchor_height: 88, on_active_chain: true,
      anchor_status: 'ok', pos_anchor_status: anchorstatus, ...fields };
    t.mock.method(globalThis, 'fetch', async url => ({
      ok: true, json: async () => url.endsWith('/anchor/' + hash) ? header : relay,
    }));
    assert.equal((await taker.fetchLegAnchorEvidence()).certified, expected, 'taker');
    assert.equal((await maker.legAnchorEvidence(txid, hash)).certified, expected, 'maker');
    assert.equal(await maker.posCertifiedOf(hash), expected, 'explorer');
  });
}

// Exercise the server route without starting its unrelated services.
test('RPC to /lsp/anchor to both claimants keeps node and block status separate', async t => {
  const source = readFileSync(new URL('./tooling/lsp/lsp-server.mjs', import.meta.url), 'utf8');
  const route = source.slice(source.indexOf("if (req.method === 'GET' && url.pathname === '/anchor')"),
    source.indexOf('// PUBLIC, read-only: what the room-to-receive'));
  let health = 'ok';
  const handle = runInNewContext('(async url => { ' + route + ' })', {
    req: { method: 'GET' }, res: {}, send: (_, status, body) => new Response(JSON.stringify(body), { status }),
    seqRpcCall: async (method, params) => {
      if (method === 'getrawtransaction') return { blockhash: hash };
      if (method === 'getanchorstatus') return { anchorstatus: health };
      assert.equal(method, 'getblockheader');
      assert.equal(params[0], hash);
      assert.equal(params[1], true);
      return { ...standing, height: 21, anchorheight: 88, confirmations: 2 };
    },
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async path => {
    requests.push(path);
    return handle(new URL(path.slice('/lsp'.length), 'http://localhost'));
  });
  const payload = await (await fetch('/lsp/anchor?block=' + hash)).json();
  assert.equal(payload.anchor_status, 'ok');
  for (const [k, v] of Object.entries(standing))
    assert.equal(payload[k === 'anchorstatus' ? 'pos_anchor_status' : k], v, k);
  for (health of ['ok', 'undecided']) {
    for (const ev of [await taker.fetchLegAnchorEvidence(), await maker.legAnchorEvidence(txid, hash)]) {
      assert.equal(ev.certified, true);
      assert.equal(ev.statusOk, health === 'ok');
      assert.equal(ev.anchor, 88);
    }
  }
  assert.deepEqual(requests.slice(1), Array(4).fill('/lsp/anchor?tx=' + txid));
});

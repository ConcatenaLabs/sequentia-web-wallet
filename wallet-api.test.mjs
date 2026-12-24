// wallet-api.js: the page API's methods, its refusals and its approvals, against a fake
// leaf module; the library itself is driven in a browser by tooling/leaves-drive.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mountPageApi, NOT_DEVELOPER, NOT_JOINED, METHODS, PUBLIC_ERROR_CODES, publicErrorCode, formatDelegationState } from './wallet-api.js'

const X = '75'.repeat(32)
const hex = (v) => Buffer.from(JSON.stringify(v)).toString('hex')

function fakeLeaves ({ mode = 'developer', open = true } = {}) {
  const calls = []
  const answers = {
    info: { genesis_hash: 'g', operator: 'o' },
    balance: { arca: { [X]: { live: '700' } }, sequentia_onchain: { [X]: '50' }, total: null },
    schedule: { now: 10, next_sync_at: 20, due: false },
    board_quote: { fee: { asset: X, amount: '30' }, vsize: 270, inputs: 1 },
    board: { leaf_id: 'l1', fee: { asset: X, amount: '30' } },
    exit_quote: { asset: X, value: '1000', fee_asset: X, steps: [{ vsize: 375, fee: [{ asset: X, amount: '40' }], paid_by: 'a fee coin of the wallet\'s' }],
      unroll: { [X]: '40' }, claim: { fee: [{ asset: X, amount: '22' }], pays: '978' }, exit_delay_seconds: 512 },
    exit: { state: 'unrolling', broadcast: [] },
    receive: { request: 'request:00' },
    send: { sent: { asset: X, value: '5' } },
  }
  const L = {
    calls, state: { mode, open },
    mode: () => L.state.mode,
    isOpen: () => L.state.open,
    command: async (cmd, args) => { calls.push([cmd, args || {}]); return answers[cmd] },
    address: async () => ({ address: 'el1qq', script_pubkey: '0014aa' }),
  }
  return L
}

function mount (L, decisions = []) {
  const shown = []
  const p = mountPageApi({
    leaves: L, assetMeta: () => ({ ticker: 'X', precision: 0 }), fmtAtoms: (a) => String(a),
    confirm: async (d) => { shown.push(d); return decisions.length ? decisions.shift() : true },
  })
  return { p, shown }
}

test('the mode reads silently; the leaf methods answer in developer mode only, with the operator joined', async () => {
  const L = fakeLeaves({ mode: 'user' })
  const { p, shown } = mount(L)
  assert.deepEqual(await p.request({ method: 'getWalletMode' }), { mode: 'user' })
  for (const method of ['getLeafBalances', 'getLeafAddress', 'requestLeafReceive', 'boardLeaves', 'exitLeaf']) {
    const params = method === 'boardLeaves' ? { asset: X, amount: '1000' } : method === 'exitLeaf' ? { leaf_id: 'l1' } : {}
    await assert.rejects(p.request({ method, params }), { message: NOT_DEVELOPER }, method)
  }
  await assert.rejects(p.request({ method: 'sendLeaves', params: { request: 'request:' + hex({ kind: 'request' }) } }), { message: NOT_DEVELOPER })
  L.state.mode = 'developer'; L.state.open = false
  await assert.rejects(p.request({ method: 'getLeafBalances' }), { message: NOT_JOINED })
  assert.equal(shown.length, 0, 'nothing refused ever reached the user as a decision')
  assert.deepEqual(L.calls, [], 'nothing refused ever reached the library')
  assert.deepEqual((await p.request({ method: 'getCapabilities' })).methods, METHODS)
})

test('a board shows the library\'s quote and goes ahead only on the fee shown', async () => {
  const L = fakeLeaves()
  const { p, shown } = mount(L)
  await assert.rejects(p.request({ method: 'boardLeaves', params: { asset: 'zz', amount: '1' } }), /64-hex/)
  await assert.rejects(p.request({ method: 'boardLeaves', params: { asset: X, amount: '0' } }), /positive/)
  const v = await p.request({ method: 'boardLeaves', params: { asset: X, amount: '1000' } })
  assert.equal(v.leaf_id, 'l1')
  assert.equal(shown[0].title, 'Board a coin into your leaves?')
  assert.ok(shown[0].rows.some(([k, val]) => k === 'Fee' && /30 X \(30 atoms\)/.test(val)), JSON.stringify(shown[0].rows))
  assert.deepEqual(L.calls, [['board_quote', { asset: X, amount: '1000' }], ['board', { asset: X, amount: '1000', shown: { asset: X, amount: '30' } }]])
})

test('an exit shows each transaction\'s fee and the claim\'s, and broadcasts only on the fees shown', async () => {
  const L = fakeLeaves()
  const { p, shown } = mount(L)
  await p.request({ method: 'exitLeaf', params: { leaf_id: 'l1' } })
  const rows = Object.fromEntries(shown[0].rows)
  assert.match(rows['Transaction 1'], /375 vB, fee 40 X \(40 atoms\), paid from a fee coin/)
  assert.match(rows['Claim, later'], /22 X/)
  assert.equal(rows['Exit delay'], '0.1 h after the leaf’s transaction is in a block')
  assert.deepEqual(L.calls[1], ['exit', { leaf_id: 'l1', shown: { [X]: '40' }, fee_asset: X }])
})

test('a rejected approval runs nothing', async () => {
  const L = fakeLeaves()
  const { p } = mount(L, [false])
  await assert.rejects(p.request({ method: 'exitLeaf', params: { leaf_id: 'l1' } }), /rejected/)
  assert.deepEqual(L.calls.map((c) => c[0]), ['exit_quote'])
})

test('the leaf address is silent; balances in the provider\'s shape', async () => {
  const L = fakeLeaves()
  const { p, shown } = mount(L)
  assert.deepEqual(await p.request({ method: 'getLeafAddress' }), { address: 'el1qq', script_pubkey: '0014aa' })
  const b = await p.request({ method: 'getLeafBalances' })
  assert.deepEqual(b.leaves, { [X]: { total: '700', states: { live: '700' } } })
  assert.equal(shown.length, 0)
})

test('mode and leaf events: the mode always, the leaf events in developer mode only, and the mode over the channel', async () => {
  const L = fakeLeaves()
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  const p = mountPageApi({ leaves: L, assetMeta: () => ({}), fmtAtoms: String, confirm: async () => true, channel: ch })
  const heard = []
  p.api.on('modeChanged', (d) => heard.push(['modeChanged', d])).on('leafArrived', (d) => heard.push(['leafArrived', d]))
  p.leafEvent('leafArrived', { value: '1' })
  L.state.mode = 'user'
  p.modeChanged('user')
  p.leafEvent('leafArrived', { value: '2' })
  assert.deepEqual(heard, [['leafArrived', { value: '1' }], ['modeChanged', { mode: 'user' }]])
  assert.equal(posted.length, 1)
  assert.deepEqual({ ...posted[0], wallet: undefined }, { type: 'event', event: 'modeChanged', data: { mode: 'user' }, wallet: undefined })
  ch.onmessage({ data: { type: 'request', id: 7, from: 'p1', method: 'getWalletMode' } })
  ch.onmessage({ data: { type: 'request', id: 8, from: 'p1', method: 'getLeafBalances' } })
  assert.deepEqual({ ...posted[1], wallet: undefined }, { type: 'answer', id: 7, to: 'p1', ok: true, result: { mode: 'user' }, wallet: undefined })
  assert.equal(posted[2].ok, false)
  assert.match(posted[2].error, /only getWalletMode/)
})

// A site of this origin: hello, connect behind the dialog, every action behind it, refusals.
test('a site over the channel: connects and trades only with the owner’s approval, one wallet page answering', async () => {
  const L = fakeLeaves({ mode: 'user' })
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  const shown = []
  let approve = true
  const orders = {
    quoted: [], dropped: [], confirmed: [],
    async quote (p, page) { this.quoted.push([p, page]); return { id: 'q1', display: { title: 'Trade?', rows: [['You pay', '1 X']] } } },
    drop (id) { this.dropped.push(id) },
    async confirm (id) { this.confirmed.push(id); return { trade: 't1', filled: 1, failed: [], order: null, order_error: null, gave: '1', got: '2' } },
    async follow () {}, async orders () { return { orders: [], trades: [] } },
  }
  const site = { unlocked: () => true, account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }), balances: async () => ({ assets: {}, btc: '0', leaves: { [X]: '700' } }), orders }
  mountPageApi({ leaves: L, assetMeta: () => ({}), fmtAtoms: String, confirm: async (d) => { shown.push(d); return approve }, channel: ch, site })
  const ask = async (msg) => { const n = posted.length; ch.onmessage({ data: msg }); for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1)); return posted[posted.length - 1] }
  ch.onmessage({ data: { type: 'hello', from: 's1' } })
  const here = posted.pop()
  assert.equal(here.type, 'here'); assert.equal(here.to, 's1'); assert.equal(here.provider, 'sequentia-web-wallet')
  const W = here.wallet
  const page = 'https://sequentiatestnet.com/dex/market.html?pair=a'
  // Another wallet page's id: this page stays silent.
  ch.onmessage({ data: { type: 'request', id: 1, from: 's1', wallet: 'other', page, method: 'getBalances' } })
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(posted.length, 0)
  let a = await ask({ type: 'request', id: 2, from: 's1', wallet: W, page, method: 'getBalances' })
  assert.equal(a.ok, false); assert.match(a.error, /not connected/)
  a = await ask({ type: 'request', id: 3, from: 's1', wallet: W, page, method: 'getAccounts' })
  assert.deepEqual(a.result, { accounts: [] })
  approve = false
  a = await ask({ type: 'request', id: 4, from: 's1', wallet: W, page, method: 'connect' })
  assert.equal(a.ok, false); assert.equal(a.error, 'the user rejected the request')
  assert.match(shown[0].title, /^Connect SeqDEX/)
  approve = true
  a = await ask({ type: 'request', id: 5, from: 's1', wallet: W, page, method: 'connect' })
  assert.deepEqual(a.result, { network: 'sequentia-testnet', address: 'tb1qx' })
  a = await ask({ type: 'request', id: 6, from: 's1', wallet: W, page, method: 'getBalances' })
  assert.deepEqual(a.result.leaves, { [X]: '700' })
  // A trade declined: the review is let go and nothing is confirmed.
  approve = false
  a = await ask({ type: 'request', id: 7, from: 's1', wallet: W, page, method: 'placeOrder', params: { type: 'market' } })
  assert.equal(a.error, 'the user rejected the request')
  assert.deepEqual(orders.dropped, ['q1']); assert.deepEqual(orders.confirmed, [])
  assert.equal(orders.quoted[0][1], 'https://sequentiatestnet.com/dex/market.html')
  approve = true
  a = await ask({ type: 'request', id: 8, from: 's1', wallet: W, page, method: 'placeOrder', params: { type: 'market' } })
  assert.equal(a.result.trade, 't1'); assert.deepEqual(orders.confirmed, ['q1'])
  assert.equal(shown.length, 4)
})

// A site asks the wallet to sign a message: its own dialog shows the site, the exact message and
// the address, with no connection needed first; what cannot be shown whole is refused.
test('a site over the channel: signMessage behind its own dialog, and only a readable line', async () => {
  const L = fakeLeaves({ mode: 'user' })
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  const shown = []
  let approve = true, unlocked = true
  const signed = []
  const site = { unlocked: () => unlocked, account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }),
    signMessage: async (m) => { signed.push(m); return { address: 'tb1qx', signature: 'SIG' } } }
  mountPageApi({ leaves: L, assetMeta: () => ({}), fmtAtoms: String, confirm: async (d) => { shown.push(d); return approve }, channel: ch, site })
  const ask = async (msg) => { const n = posted.length; ch.onmessage({ data: msg }); for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1)); return posted[posted.length - 1] }
  ch.onmessage({ data: { type: 'hello', from: 's2' } })
  const W = posted.pop().wallet
  const page = 'https://sequentiatestnet.com/emissio/tasks/link-web-wallet'
  const sign = (id, message) => ask({ type: 'request', id, from: 's2', wallet: W, page, method: 'signMessage', params: { message } })
  let a = await ask({ type: 'request', id: 1, from: 's2', wallet: W, page, method: 'getCapabilities' })
  assert.ok(a.result.methods.includes('signMessage')); assert.ok(a.result.features.includes('sign-message'))
  for (const bad of ['', '   ', 'two\nlines', 'tab\there', 'a‮b', 'x'.repeat(1001), 42]) {
    a = await sign(2, bad)
    assert.equal(a.ok, false, JSON.stringify(bad)); assert.match(a.error, /message/)
  }
  assert.equal(shown.length, 0)
  approve = false
  a = await sign(3, 'Emissio 0123456789')
  assert.equal(a.error, 'the user rejected the request'); assert.deepEqual(signed, [])
  assert.equal(shown[0].title, 'Sign a message for Emissio?')
  assert.equal(shown[0].text, 'This proves the wallet is yours. It moves no coins.')
  assert.deepEqual(shown[0].rows, [['Site', page], ['Message', 'Emissio 0123456789'], ['Signed by', 'tb1qx']])
  approve = true
  a = await sign(4, 'Emissio 0123456789')
  assert.deepEqual(a.result, { address: 'tb1qx', signature: 'SIG' }); assert.deepEqual(signed, ['Emissio 0123456789'])
  // Signing connects nothing: the site still sees no account and no balances.
  a = await ask({ type: 'request', id: 5, from: 's2', wallet: W, page, method: 'getAccounts' })
  assert.deepEqual(a.result, { accounts: [] })
  unlocked = false
  a = await sign(6, 'Emissio 0123456789')
  assert.match(a.error, /locked/); assert.equal(shown.length, 2)
})

// A site that builds its own transactions (Pignus): its network, address and coins; a transaction
// it composed, signed behind this page's dialog with what the wallet kit reads it commits the
// wallet to (site.scope, the kit's Wollet.signingScope, faked here as the kit answers it); the
// broadcast; coins moved onto the chain for it.
test('a site over the channel: a transaction it built, signed behind this page’s dialog; coins moved onto the chain only on approval', async () => {
  const { readFileSync } = await import('node:fs')
  const PSET = readFileSync(new URL('./tooling/fixtures/levo-buy.pset', import.meta.url), 'utf8').trim()
  const A = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de'
  const B = 'a'.repeat(64)
  const L = fakeLeaves({ mode: 'user' })
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  const shown = []
  let approve = true
  // The kit's answers: the levo-buy fixture as the kit reads it for the wallet holding input 1.
  const ALL = { signedTxid: 't', lockTime: 0, digest: 'D1', covered: [0, 1, 2, 3, 4], coversAllOutputs: true, coversAllInputs: true, issuances: [],
    signed: [{ index: 1, outpoint: 'o:1', asset: A, value: '500000000000', sighash: 1, sighashName: 'all', output: null, thisInputOnly: false }],
    outputs: [{ index: 0, script: '5120aa', mine: false, mineUnopened: false, fee: false, asset: A, value: '25000000000' }, { index: 1, script: '5120cd', mine: false, mineUnopened: false, fee: false, asset: B, value: '90000000000' },
      { index: 2, script: '0014bd', mine: true, mineUnopened: false, fee: false, asset: A, value: '474999000000' }, { index: 3, script: '0014bd', mine: true, mineUnopened: false, fee: false, asset: B, value: '10000000000' },
      { index: 4, script: '', mine: false, mineUnopened: false, fee: true, asset: A, value: '1000000' }],
    balance: { [A]: '-25001000000', [B]: '10000000000' }, fees: [{ asset: A, value: '1000000' }] }
  const SINGLE = { ...ALL, digest: 'D2', covered: [1], coversAllOutputs: false, coversAllInputs: false, fees: [], balance: { [A]: '-500000000000' },
    signed: [{ ...ALL.signed[0], sighash: 0x83, sighashName: 'single|anyonecanpay', output: 1, thisInputOnly: true }] }
  let scopeNow = ALL, refuseNow = null
  const calls = []
  const site = {
    unlocked: () => true, account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }),
    network: () => ({ network: 'sequentia-testnet', genesis: 'g' }),
    address: async () => ({ address: 'tb1qx', index: 0 }),
    utxos: async () => [{ txid: 't', vout: 0, asset: A, value: '5', scriptPubkey: '0014', explicit: true }, { txid: 't', vout: 1, asset: B, value: '7', scriptPubkey: '0014', explicit: true }],
    scope: (b64, allow) => { calls.push(['scope', allow]); return refuseNow ? { refusal: refuseNow } : scopeNow },
    scriptAddress: (hex) => 'addr:' + hex.slice(0, 6),
    signPset: async (b64, allow, digest) => { calls.push(['sign', b64, allow, digest]); return 'SIGNED' },
    broadcast: async (a) => { calls.push(['broadcast', a]); return { txid: 'T' } },
    shortOnChain: async (coins) => coins.filter((c) => c.asset === B).map((c) => ({ asset: B, atoms: c.atoms - 7n, fee: { asset: B, atoms: 30000n } })).filter((c) => c.atoms > 0n),
    prepareCoins: async (coins, name) => { calls.push(['prepare', coins.map((c) => [c.asset, String(c.atoms)]), name]) },
  }
  // As index.html's assetMeta answers: an asset with no record gets a ticker made from its id and
  // is marked unnamed; Q's real name, from its owner, happens to look like the start of its id.
  const Q = 'abcdef12'.padEnd(64, '0')
  const meta = (h) => (h === A ? { ticker: 'USDX', precision: 8 } : h === B ? { ticker: 'GOLD', precision: 8 } : h === Q ? { ticker: 'abcdef12…', name: 'Mine', precision: 8 }
    : { ticker: String(h).slice(0, 8) + '…', name: 'Asset', precision: 0, unnamed: true })
  mountPageApi({ leaves: L, assetMeta: meta, fmtAtoms: (a, p) => (Number(a) / 10 ** p).toString(), confirm: async (d) => { shown.push(d); return approve }, channel: ch, site })
  const ask = async (msg) => { const n = posted.length; ch.onmessage({ data: msg }); for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1)); return posted[posted.length - 1] }
  ch.onmessage({ data: { type: 'hello', from: 's3' } })
  const W = posted.pop().wallet
  const page = 'https://sequentiatestnet.com/lending/#borrow'
  const key = 'https://sequentiatestnet.com/lending/'
  const req = (id, method, params) => ask({ type: 'request', id, from: 's3', wallet: W, page, method, params })
  let a = await req(1, 'getCapabilities')
  for (const m of ['getNetwork', 'getAddress', 'getUtxos', 'signPset', 'broadcast', 'prepareCoins']) assert.ok(a.result.methods.includes(m), m)
  assert.ok(a.result.features.includes('pset-site-built'))
  a = await req(2, 'getNetwork')
  assert.deepEqual(a.result, { network: 'sequentia-testnet', genesis: 'g' })
  for (const m of ['getAddress', 'getUtxos', 'signPset', 'broadcast', 'prepareCoins']) {
    a = await req(3, m, { pset: PSET })
    assert.equal(a.ok, false); assert.match(a.error, /not connected/, m)
  }
  a = await req(4, 'connect')
  assert.equal(shown.pop().text, 'Pignus wants to see your address and balances, and to ask you to sign what you borrow, lend and repay there. Each transaction is shown here for you to approve.')
  a = await req(5, 'getUtxos', { asset: B })
  assert.deepEqual(a.result.utxos.map((u) => u.vout), [1])
  a = await req(6, 'getUtxos', { asset: 'zz' })
  assert.match(a.error, /64-hex/)
  // The dialog: what the wallet sends (the fee apart), what it receives, each covered payment, the fee, the site.
  approve = false
  a = await req(7, 'signPset', { pset: PSET })
  assert.equal(a.error, 'the user rejected the request')
  assert.deepEqual(calls.filter(([k]) => k === 'sign'), [])
  const d = shown.pop()
  assert.equal(d.title, 'Sign a transaction for Pignus?')
  assert.equal(d.text, 'Pignus built this transaction. This is what your signature commits you to; approve it only if it is what you asked for there.')
  assert.deepEqual(d.rows, [
    ['You send', '250.01 USDX'],
    ['You receive', '100 GOLD'],
    ['Payment', '250 USDX to addr:5120aa'],
    ['Payment', '900 GOLD to addr:5120cd'],
    ['Network fee', '0.01 USDX for the whole transaction; what your coins pay of it is in You send'],
    ['Asked by', key],
  ])
  approve = true
  calls.length = 0
  a = await req(8, 'signPset', { pset: PSET })
  assert.deepEqual(a.result, { pset: 'SIGNED' })
  assert.deepEqual(calls, [['scope', []], ['sign', PSET, [], 'D1']], 'the site’s own bytes, signed only as the digest shown')
  calls.length = 0
  // A declared resting order: the coin, the one payment, how long it stays valid.
  scopeNow = SINGLE
  a = await req(85, 'signPset', { pset: PSET, allowSighash: 'single|anyonecanpay' })
  assert.deepEqual(a.result, { pset: 'SIGNED' })
  assert.deepEqual(calls.at(-1), ['sign', PSET, ['single|anyonecanpay'], 'D2'])
  assert.deepEqual(shown.pop().rows, [
    ['Your signature', 'covers only this coin and this one payment. Everything else in the transaction can still change after you sign: other coins and payments can be added, removed or replaced.'],
    ['Your coin it spends', '5000 USDX'],
    ['The one payment it covers', '900 GOLD to addr:5120cd'],
    ['Note', 'It stays valid until this coin is spent: to cancel the order, send all your USDX to yourself, which spends this coin too.'],
    ['Note', 'What you send and receive here counts only what all of your signatures cover.'],
    ['You send', '5000 USDX'],
    ['Network fee', 'not covered by your signature: whoever completes the transaction sets it'],
    ['Asked by', key]])
  // Another coin issuing an asset this wallet has no name for: its smallest units, said so.
  const Z = '841a695e'.padEnd(64, '0')
  scopeNow = { ...ALL, digest: 'D3', issuances: [{ index: 0, asset: Z, amount: '5000000000', token: B, tokenAmount: '0', reissuance: true }] }
  a = await req(86, 'signPset', { pset: PSET })
  assert.deepEqual(a.result, { pset: 'SIGNED' })
  assert.deepEqual(shown.pop().rows.at(-2), ['Note', 'Another coin in this transaction creates 5 000 000 000 of the smallest units of an asset this wallet has no name for (841a695e…); none of yours are used for it.'])
  // A name the wallet has, whatever it looks like, is the name.
  scopeNow = { ...ALL, digest: 'D4', balance: { [Q]: '-100000000' }, fees: [{ asset: Q, value: '100000' }] }
  a = await req(87, 'signPset', { pset: PSET })
  assert.deepEqual(shown.pop().rows.slice(0, 4), [
    ['You send', '1 abcdef12…'],
    ['Payment', '250 USDX to addr:5120aa'],
    ['Payment', '900 GOLD to addr:5120cd'],
    ['Network fee', '0.001 abcdef12… for the whole transaction; what your coins pay of it is in You send'],
  ])
  scopeNow = ALL
  // The kit's refusals reach the site before any dialog, in its words; nothing is signed.
  const before = shown.length
  calls.length = 0
  for (const [refusal, why] of [
    [{ code: 'sighash-covers-no-output', input: 1, sighash: 2, sighashName: 'none' }, 'input 1 asks for a signature with hash type none: it would cover none of the outputs, so anyone could send the coin anywhere; this wallet never signs that'],
    [{ code: 'witness-utxo-mismatch', input: 0 }, 'input 0 describes this wallet\'s coin differently from the coin the wallet holds; it signs nothing'],
    [{ code: 'no-own-input' }, 'this wallet holds none of the inputs in that transaction']]) {
    refuseNow = refusal
    a = await req(9, 'signPset', { pset: PSET })
    assert.equal(a.error, why)
  }
  refuseNow = null
  assert.equal(shown.length, before)
  assert.deepEqual(calls.filter(([k]) => k === 'sign'), [])
  scopeNow = ALL
  a = await req(11, 'broadcast', { pset: 'SIGNED' })
  assert.deepEqual(a.result, { txid: 'T' })
  a = await req(12, 'broadcast', { hex: 'zz' })
  assert.match(a.error, /pset or hex/)
  a = await req(13, 'broadcast', { hex: '00', chain: 'bitcoin' })
  assert.match(a.error, /Sequentia transactions only/)
  // Coins onto the chain: nothing to ask when they are there; otherwise asked, and moved on approval.
  a = await req(14, 'prepareCoins', { coins: [{ asset: B, amount: '7' }] })
  assert.deepEqual(a.result, { moved: [] })
  approve = false
  a = await req(15, 'prepareCoins', { coins: [{ asset: B, amount: '1000000007' }] })
  assert.equal(a.error, 'the user rejected the request')
  const m = shown.pop()
  assert.equal(m.title, 'Get coins ready for Pignus?')
  assert.deepEqual(m.rows, [['Moves', '10 GOLD'], ['Fee for the move', '0.0003 GOLD'], ['Asked by', key]])
  approve = true
  a = await req(16, 'prepareCoins', { coins: [{ asset: B, amount: '1000000007' }] })
  assert.deepEqual(a.result, { moved: [{ asset: B, amount: '1000000000' }] })
  assert.deepEqual(calls.at(-1), ['prepare', [[B, '1000000007']], 'Pignus'])
  a = await req(17, 'prepareCoins', { coins: [{ asset: B, amount: '0' }] })
  assert.match(a.error, /positive/)
})

test('a wallet page that cannot sign a site’s transaction serves none of those methods', async () => {
  const L = fakeLeaves({ mode: 'user' })
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  mountPageApi({ leaves: L, assetMeta: () => ({}), fmtAtoms: String, confirm: async () => true, channel: ch, site: { unlocked: () => true, account: () => ({ address: 'tb1qx' }) } })
  ch.onmessage({ data: { type: 'hello', from: 's4' } })
  const W = posted.pop().wallet
  ch.onmessage({ data: { type: 'request', id: 1, from: 's4', wallet: W, page: 'p/', method: 'getCapabilities' } })
  await new Promise((r) => setTimeout(r, 5))
  assert.ok(!posted.pop().result.methods.includes('signPset'))
})

// Each site of this origin is named in the wallet's dialogs by the path it is served at.
test('a site over the channel: the dialogs name SeqDEX, Emissio, Compages, Pignus and Staking Pools by their paths', async () => {
  const L = fakeLeaves({ mode: 'user' })
  for (const [page, name] of [['https://sequentiatestnet.com/dex/', 'SeqDEX'], ['https://sequentiatestnet.com/emissio/tasks/', 'Emissio'],
    ['https://sequentiatestnet.com/bridge/', 'Compages'], ['https://sequentiatestnet.com/lending/', 'Pignus'],
    ['https://sequentiatestnet.com/pools/', 'Staking Pools'], ['https://sequentiatestnet.com/levo/', 'This site']]) {
    const posted = []
    const ch = { postMessage: (m) => posted.push(m), onmessage: null }
    const shown = []
    mountPageApi({ leaves: L, assetMeta: () => ({}), fmtAtoms: String, confirm: async (d) => { shown.push(d); return false }, channel: ch,
      site: { unlocked: () => true, account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }) } })
    ch.onmessage({ data: { type: 'hello', from: 's' } })
    const W = posted.pop().wallet
    ch.onmessage({ data: { type: 'request', id: 1, from: 's', wallet: W, page, method: 'connect' } })
    for (let i = 0; i < 50 && !shown.length; i++) await new Promise((r) => setTimeout(r, 1))
    assert.equal(shown[0].title, 'Connect ' + name + '?')
    if (name === 'Staking Pools') {
      assert.match(shown[0].text, /to delegate or leave a staking pool\. Every action is shown here for your approval\./)
    }
  }
})

test('a site over the channel: staking delegation methods (getStakerPublicKey, getDelegationState, delegateToPool, undelegatePool)', async () => {
  const POOL_A = '02' + 'aa'.repeat(32)
  const POOL_B = '03' + 'bb'.repeat(32)
  const OWN_STAKER = '02' + 'cc'.repeat(32)
  const TX_REC = '11'.repeat(32)
  const TX_JOIN = '22'.repeat(32)
  const TX_MOVE = '33'.repeat(32)
  const TX_LEAVE = '44'.repeat(32)

  const L = fakeLeaves({ mode: 'user' })
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  const shown = []
  const calls = []
  let approve = true
  let currentStakingState = { state: 'none', row: 10, record: null, waiting: null, privateKey: 'secret-never-exposed' }

  const site = {
    unlocked: () => true,
    account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }),
    staking: {
      stakerPublicKey: () => OWN_STAKER,
      delegationState: async () => {
        calls.push(['delegationState'])
        return {
          stakerPubkey: OWN_STAKER,
          stakingState: currentStakingState,
          stakedAtoms: '5000000000',
          liquidTseqAtoms: '250000000',
          mnemonic: 'secret-mnemonic',
        }
      },
      prepareJoinReview: async (signer) => {
        calls.push(['prepareJoinReview', signer])
        return { id: 'join-1', kind: 'join', signer, kept: '1000000', recordAtoms: '1000000', fee: '15000', coin: 'ab:0' }
      },
      prepareSpendReview: async (rotateTo) => {
        calls.push(['prepareSpendReview', rotateTo])
        if (rotateTo) {
          return { id: 'move-1', kind: 'move', signer: rotateTo, from: POOL_A, record: TX_REC + ':0', keeps: '985000', fee: '15000', waiting: [] }
        }
        return { id: 'leave-1', kind: 'leave', signer: POOL_A, from: POOL_A, record: TX_REC + ':0', back: '985000', fee: '15000', waiting: [] }
      },
      dropRecordReview: (id) => { calls.push(['dropRecordReview', id]) },
      confirmRecordReview: async (id, s) => {
        calls.push(['confirmRecordReview', id, s])
        return { kind: s.kind, txid: s.kind === 'join' ? TX_JOIN : s.kind === 'move' ? TX_MOVE : TX_LEAVE }
      },
    },
  }
  const fmtAtoms = (atoms, d) => {
    const base = 10n ** BigInt(d)
    const n = BigInt(atoms)
    const frac = (n % base).toString().padStart(d, '0').replace(/0+$/, '')
    return (n / base).toString() + (frac ? '.' + frac : '')
  }
  mountPageApi({ leaves: L, assetMeta: () => ({}), fmtAtoms, confirm: async (d) => { shown.push(d); return approve }, channel: ch, site })
  const ask = async (msg) => {
    const n = posted.length
    ch.onmessage({ data: msg })
    for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1))
    return posted[posted.length - 1]
  }
  ch.onmessage({ data: { type: 'hello', from: 'pools1' } })
  const W = posted.pop().wallet
  const page = 'https://sequentiatestnet.com/pools/?view=list'
  const pageKey = 'https://sequentiatestnet.com/pools/'
  const req = (id, method, params) => ask({ type: 'request', id, from: 'pools1', wallet: W, page, method, params })

  // 1. Capabilities advertise all staking methods.
  let a = await req(1, 'getCapabilities')
  for (const m of ['getStakerPublicKey', 'getDelegationState', 'delegateToPool', 'undelegatePool']) {
    assert.ok(a.result.methods.includes(m), `capabilities missing ${m}`)
  }

  // 2. Unconnected site is rejected before any wallet work or dialog.
  for (const [m, p] of [['getStakerPublicKey', {}], ['getDelegationState', {}], ['delegateToPool', { signer: POOL_A }], ['undelegatePool', {}]]) {
    a = await req(2, m, p)
    assert.equal(a.ok, false)
    assert.match(a.error, /not connected/)
  }
  assert.equal(calls.length, 0)
  assert.equal(shown.length, 0)

  // Connect Staking Pools.
  a = await req(3, 'connect')
  assert.equal(a.ok, true)
  assert.equal(shown.pop().title, 'Connect Staking Pools?')

  // 3. Silent getStakerPublicKey and getDelegationState (no secrets, exact 11 fields).
  a = await req(4, 'getStakerPublicKey')
  assert.deepEqual(a.result, { staker_pubkey: OWN_STAKER })
  a = await req(5, 'getDelegationState')
  assert.deepEqual(a.result, {
    stakerPubkey: OWN_STAKER,
    state: 'none',
    poolSigner: null,
    recordAtoms: '0',
    recordTxid: null,
    stakedAtoms: '5000000000',
    liquidTseqAtoms: '250000000',
    canJoin: true,
    canMove: false,
    canLeave: false,
    pendingNotice: null,
  })
  assert.equal(JSON.stringify(a.result).includes('secret'), false)
  assert.equal(shown.length, 0)

  // Rejoin state sanitizes to 'none' with canJoin: true and pendingNotice.
  currentStakingState = { state: 'rejoin', row: 6, record: null, waiting: null }
  a = await req(6, 'getDelegationState')
  assert.equal(a.result.state, 'none')
  assert.equal(a.result.canJoin, true)
  assert.ok(a.result.pendingNotice)
  currentStakingState = { state: 'none', row: 10, record: null, waiting: null }

  // 4. Malformed signer pubkeys rejected with INVALID_PARAMS before any wallet work.
  calls.length = 0
  for (const bad of [undefined, null, '', '04' + 'aa'.repeat(64), '01' + 'aa'.repeat(32), '02' + 'aa'.repeat(31), '02' + 'zz'.repeat(32), ' ' + POOL_A, 123]) {
    a = await req(7, 'delegateToPool', { signer: bad })
    assert.equal(a.ok, false)
    assert.equal(a.code, 'INVALID_PARAMS')
    assert.match(a.error, /INVALID_PARAMS/)
  }
  assert.equal(calls.length, 0)
  assert.equal(shown.length, 0)

  // Self-delegation rejected with SELF_DELEGATION before any review or dialog.
  a = await req(8, 'delegateToPool', { signer: OWN_STAKER })
  assert.equal(a.ok, false)
  assert.equal(a.code, 'SELF_DELEGATION')
  assert.equal(shown.length, 0)

  // 5. Join pool: cancel rejects without confirming and drops review; approve confirms.
  calls.length = 0
  approve = false
  a = await req(9, 'delegateToPool', { signer: POOL_A })
  assert.equal(a.ok, false)
  assert.equal(a.error, 'the user rejected the request')
  assert.deepEqual(calls.map((c) => c[0]), ['delegationState', 'prepareJoinReview', 'dropRecordReview'])
  const joinDialog = shown.pop()
  assert.equal(joinDialog.title, 'Join staking pool for Staking Pools?')
  const joinRows = Object.fromEntries(joinDialog.rows)
  assert.equal(joinRows['Site'], pageKey)
  assert.equal(joinRows['Action'], 'Join pool')
  assert.equal(joinRows['Target pool'], POOL_A)
  assert.match(joinRows['Delegation record'], /1000000 atoms/)
  assert.match(joinRows['Max network fee'], /15000 atoms/)

  calls.length = 0
  approve = true
  a = await req(10, 'delegateToPool', { signer: POOL_A.toUpperCase() })
  assert.deepEqual(a.result, { txid: TX_JOIN, action: 'join', poolSigner: POOL_A })
  assert.deepEqual(calls.map((c) => c[0]), ['delegationState', 'prepareJoinReview', 'confirmRecordReview'])
  shown.pop()

  // 6. Undelegate when not in a pool is rejected before dialog.
  a = await req(11, 'undelegatePool')
  assert.equal(a.ok, false)
  assert.equal(a.code, 'NOT_DELEGATED')
  assert.equal(shown.length, 0)

  // 7. In-pool: already delegated rejected with ALREADY_DELEGATED; switch shows pot forfeit warning.
  currentStakingState = { state: 'in-pool', row: 4, record: { txid: TX_REC, vout: 0, signer: POOL_A, atoms: '1000000', confirmed: true }, waiting: null }
  calls.length = 0
  a = await req(12, 'delegateToPool', { signer: POOL_A })
  assert.equal(a.ok, false)
  assert.equal(a.code, 'ALREADY_DELEGATED')
  assert.equal(shown.length, 0)

  calls.length = 0
  approve = false
  a = await req(13, 'delegateToPool', { signer: POOL_B })
  assert.equal(a.ok, false)
  assert.equal(a.error, 'the user rejected the request')
  assert.deepEqual(calls.map((c) => c[0]), ['delegationState', 'prepareSpendReview', 'dropRecordReview'])
  const switchDialog = shown.pop()
  assert.equal(switchDialog.title, 'Switch staking pool for Staking Pools?')
  const switchRows = Object.fromEntries(switchDialog.rows)
  assert.equal(switchRows['Action'], 'Switch pool')
  assert.equal(switchRows['Current pool'], POOL_A)
  assert.equal(switchRows['Target pool'], POOL_B)
  assert.match(switchDialog.warning, /proportional pot/i)
  assert.match(switchDialog.warning, /forfeit/i)

  calls.length = 0
  approve = true
  a = await req(14, 'delegateToPool', { signer: POOL_B })
  assert.deepEqual(a.result, { txid: TX_MOVE, action: 'move', poolSigner: POOL_B })
  assert.deepEqual(calls[1], ['prepareSpendReview', POOL_B])
  assert.equal(calls[2][0], 'confirmRecordReview')
  shown.pop()

  // 8. Undelegate from in-pool: cancel drops review; approve leaves and returns { txid, action: 'leave' }.
  calls.length = 0
  approve = false
  a = await req(15, 'undelegatePool')
  assert.equal(a.ok, false)
  assert.equal(a.error, 'the user rejected the request')
  assert.deepEqual(calls.map((c) => c[0]), ['delegationState', 'prepareSpendReview', 'dropRecordReview'])
  assert.deepEqual(calls[1], ['prepareSpendReview', null])
  const leaveDialog = shown.pop()
  assert.equal(leaveDialog.title, 'Leave staking pool for Staking Pools?')
  const leaveRows = Object.fromEntries(leaveDialog.rows)
  assert.equal(leaveRows['Action'], 'Leave pool')
  assert.equal(leaveRows['Current pool'], POOL_A)
  assert.match(leaveDialog.warning, /proportional pot/i)
  assert.match(leaveDialog.warning, /forfeit/i)

  calls.length = 0
  approve = true
  a = await req(16, 'undelegatePool')
  assert.deepEqual(a.result, { txid: TX_LEAVE, action: 'leave' })
  assert.deepEqual(calls[1], ['prepareSpendReview', null])
  assert.equal(calls[2][0], 'confirmRecordReview')
  shown.pop()

  // 9. Pending replacement warning in dialog (row 6 rejoin with review.again, and row 3 unseen move/leave).
  currentStakingState = { state: 'rejoin', row: 6, record: null, waiting: null }
  const origJoin = site.staking.prepareJoinReview
  site.staking.prepareJoinReview = async (signer) => ({ ...(await origJoin(signer)), again: true })
  approve = false
  a = await req(17, 'delegateToPool', { signer: POOL_A })
  assert.equal(a.ok, false)
  const rejoinDialog = shown.pop()
  assert.ok(Object.fromEntries(rejoinDialog.rows)['Pending step'])
  assert.match(rejoinDialog.warning, /only one can go through/i)
  site.staking.prepareJoinReview = origJoin

  currentStakingState = { state: 'in-pool', row: 3, record: { txid: TX_REC, vout: 0, signer: POOL_A, atoms: '1000000', confirmed: true }, waiting: { kind: 'move', signer: POOL_B, unseen: true } }
  approve = false
  a = await req(18, 'undelegatePool')
  assert.equal(a.ok, false)
  const row3LeaveDialog = shown.pop()
  assert.ok(Object.fromEntries(row3LeaveDialog.rows)['Pending step'])
  assert.match(row3LeaveDialog.warning, /only one can go through/i)

  // 10. PENDING_DELEGATION and STAKING_UNAVAILABLE error codes.
  currentStakingState = { state: 'waiting', row: 5, record: null, waiting: { kind: 'join', signer: POOL_A } }
  a = await req(19, 'delegateToPool', { signer: POOL_B })
  assert.equal(a.ok, false)
  assert.equal(a.code, 'PENDING_DELEGATION')
  a = await req(20, 'undelegatePool')
  assert.equal(a.ok, false)
  assert.equal(a.code, 'PENDING_DELEGATION')

  currentStakingState = { state: 'unknown', row: 1, record: null, waiting: null }
  a = await req(21, 'delegateToPool', { signer: POOL_A })
  assert.equal(a.ok, false)
  assert.equal(a.code, 'STAKING_UNAVAILABLE')
  a = await req(22, 'undelegatePool')
  assert.equal(a.ok, false)
  assert.equal(a.code, 'STAKING_UNAVAILABLE')

  // 11. Single-flight STAKING_BUSY mutex on concurrent delegateToPool/undelegatePool.
  currentStakingState = { state: 'none', row: 10, record: null, waiting: null }
  let releaseConfirm
  const slowCh = { postMessage: (m) => posted.push(m), onmessage: null }
  mountPageApi({
    leaves: L, assetMeta: () => ({}), fmtAtoms, channel: slowCh, site,
    confirm: (d) => {
      if (/^Connect /.test(d.title)) return Promise.resolve(true)
      return new Promise((resolve) => { releaseConfirm = resolve })
    },
  })
  slowCh.onmessage({ data: { type: 'hello', from: 'busy1' } })
  const W2 = posted.pop().wallet
  const ask2 = async (msg) => {
    const n = posted.length
    slowCh.onmessage({ data: msg })
    for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1))
    return posted[posted.length - 1]
  }
  await ask2({ type: 'request', id: 1, from: 'busy1', wallet: W2, page, method: 'connect' })
  slowCh.onmessage({ data: { type: 'request', id: 2, from: 'busy1', wallet: W2, page, method: 'delegateToPool', params: { signer: POOL_A } } })
  for (let i = 0; i < 50 && !releaseConfirm; i++) await new Promise((r) => setTimeout(r, 1))
  assert.ok(releaseConfirm, 'first staking request waiting on dialog')
  const busyAns = await ask2({ type: 'request', id: 3, from: 'busy1', wallet: W2, page, method: 'delegateToPool', params: { signer: POOL_B } })
  assert.equal(busyAns.ok, false)
  assert.equal(busyAns.code, 'STAKING_BUSY')
  releaseConfirm(false)
  for (let i = 0; i < 50 && !posted.some((m) => m.id === 2 && m.to === 'busy1'); i++) await new Promise((r) => setTimeout(r, 1))
})

test('error-code allowlist strips internal and numeric codes; formatDelegationState and index.html signerHints/seed invariants hold', async () => {
  for (const code of PUBLIC_ERROR_CODES) {
    assert.equal(publicErrorCode(Object.assign(new Error('x'), { code })), code)
  }
  for (const bad of ['join-short', 'not-now', 'NO_WALLET', 'step-changed', 'no-answer', 11, 19, null, undefined, '', {}]) {
    assert.equal(publicErrorCode(Object.assign(new Error('x'), { code: bad })), undefined, `must strip ${String(bad)}`)
  }

  // Channel drops internal and numeric error codes while forwarding allowlisted codes (e.g. UNSUPPORTED_WALLET).
  const L = fakeLeaves({ mode: 'user' })
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  let throwErr = null
  const site = {
    unlocked: () => true,
    account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }),
    staking: {
      stakerPublicKey: () => '02' + 'cc'.repeat(32),
      delegationState: async () => ({ stakerPubkey: '02' + 'cc'.repeat(32), stakingState: { state: 'none', row: 10 }, stakedAtoms: '0', liquidTseqAtoms: '0' }),
      prepareJoinReview: async () => { throw throwErr },
      prepareSpendReview: async () => { throw throwErr },
      confirmRecordReview: async () => ({}),
    },
  }
  mountPageApi({ leaves: L, assetMeta: () => ({}), fmtAtoms: String, confirm: async () => true, channel: ch, site })
  const ask = async (msg) => {
    const n = posted.length
    ch.onmessage({ data: msg })
    for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1))
    return posted[posted.length - 1]
  }
  ch.onmessage({ data: { type: 'hello', from: 'allow1' } })
  const W = posted.pop().wallet
  const page = 'https://sequentiatestnet.com/pools/'
  await ask({ type: 'request', id: 1, from: 'allow1', wallet: W, page, method: 'connect' })

  for (const internal of ['join-short', 'not-now', 'NO_WALLET', 11, 19]) {
    throwErr = Object.assign(new Error('internal failure'), { code: internal })
    const res = await ask({ type: 'request', id: 2, from: 'allow1', wallet: W, page, method: 'delegateToPool', params: { signer: '02' + 'aa'.repeat(32) } })
    assert.equal(res.ok, false)
    assert.equal('code' in res, false, `channel must strip non-allowlisted code ${String(internal)}`)
  }
  throwErr = Object.assign(new Error('electrum wallet unsupported'), { code: 'UNSUPPORTED_WALLET' })
  const allowedRes = await ask({ type: 'request', id: 3, from: 'allow1', wallet: W, page, method: 'delegateToPool', params: { signer: '02' + 'aa'.repeat(32) } })
  assert.equal(allowedRes.ok, false)
  assert.equal(allowedRes.code, 'UNSUPPORTED_WALLET')

  // formatDelegationState alignment: in-pool with missing record does not claim confirmed/canMove/canLeave.
  const noRec = formatDelegationState({ stakerPubkey: '02' + 'cc'.repeat(32), stakingState: { state: 'in-pool', row: 4, record: null } })
  assert.equal(noRec.canMove, false)
  assert.equal(noRec.canLeave, false)

  // index.html siteStakingDeps: no rememberSigner before approval; bip39Phrase checked before opening dialog.
  const { readFileSync } = await import('node:fs')
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const start = html.indexOf('function siteStakingDeps(){')
  const end = html.indexOf('// ---------- user mode: the composer ----------', start)
  assert.ok(start > 0 && end > start)
  const block = html.slice(start, end)
  const prepJoin = block.slice(block.indexOf('prepareJoinReview:'), block.indexOf('prepareSpendReview:'))
  const prepSpend = block.slice(block.indexOf('prepareSpendReview:'), block.indexOf('dropRecordReview:'))
  const confirmBlk = block.slice(block.indexOf('confirmRecordReview:'))
  assert.equal(prepJoin.includes('rememberSigner'), false, 'prepareJoinReview must not write signerHints before approval')
  assert.equal(prepSpend.includes('rememberSigner'), false, 'prepareSpendReview must not write signerHints before approval')
  assert.match(confirmBlk, /rememberSigner\(r\.plan\.signer\)/)
  assert.match(confirmBlk, /rememberSigner\(r\.plan\.target\)/)
  assert.match(prepJoin, /checkSignableSeed\(\)/)
  assert.match(prepSpend, /checkSignableSeed\(\)/)
  assert.match(block, /bip39Phrase\(\)/)
  assert.match(block, /UNSUPPORTED_WALLET/)
  assert.match(block, /STAKING = \{ \.\.\.st, key: pub, at: Date\.now\(\) \}/)
  assert.match(prepSpend, /again: now\.row === 3/)
  assert.match(block, /poolInfo: async \(target\)=>/)
})

test('delegateToPool renders poolInfo label and pool-board warnings in the approval dialog and tolerates poolInfo failure', async () => {
  const POOL_A = '02' + 'aa'.repeat(32)
  const L = fakeLeaves({ mode: 'user' })
  const posted = []
  const ch = { postMessage: (m) => posted.push(m), onmessage: null }
  const shown = []
  let poolInfoImpl = async () => ({
    label: 'Alpha Pool (Pool 02aaaaaa)',
    warnings: ['This signer has not declared itself a pool: it keeps everything its blocks earn.'],
  })
  const site = {
    unlocked: () => true,
    account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }),
    staking: {
      stakerPublicKey: () => '02' + 'cc'.repeat(32),
      delegationState: async () => ({ stakerPubkey: '02' + 'cc'.repeat(32), stakingState: { state: 'none', row: 10 }, stakedAtoms: '0', liquidTseqAtoms: '1000000' }),
      prepareJoinReview: async (signer) => ({ id: 'j1', kind: 'join', signer, kept: '1000000', recordAtoms: '1000000', fee: '15000', coin: 'ab:0' }),
      dropRecordReview: () => {},
      confirmRecordReview: async () => ({ kind: 'join', txid: '22'.repeat(32) }),
      poolInfo: (signer) => poolInfoImpl(signer),
    },
  }
  mountPageApi({
    leaves: L, assetMeta: () => ({}), fmtAtoms: String, channel: ch, site,
    confirm: async (d) => { shown.push(d); return /^Connect /.test(d.title) },
  })
  const ask = async (msg) => {
    const n = posted.length
    ch.onmessage({ data: msg })
    for (let i = 0; i < 50 && posted.length === n; i++) await new Promise((r) => setTimeout(r, 1))
    return posted[posted.length - 1]
  }
  ch.onmessage({ data: { type: 'hello', from: 'pinfo1' } })
  const W = posted.pop().wallet
  const page = 'https://sequentiatestnet.com/pools/'
  await ask({ type: 'request', id: 1, from: 'pinfo1', wallet: W, page, method: 'connect' })
  shown.pop()

  // Renders pool label and warnings from poolInfo
  let a = await ask({ type: 'request', id: 2, from: 'pinfo1', wallet: W, page, method: 'delegateToPool', params: { signer: POOL_A } })
  assert.equal(a.ok, false)
  const d1 = shown.pop()
  assert.equal(Object.fromEntries(d1.rows)['Pool'], 'Alpha Pool (Pool 02aaaaaa)')
  assert.match(d1.warning, /has not declared itself a pool/i)

  // Gracefully tolerates poolInfo throwing, falling back to Pool <prefix>
  poolInfoImpl = async () => { throw new Error('network error') }
  a = await ask({ type: 'request', id: 3, from: 'pinfo1', wallet: W, page, method: 'delegateToPool', params: { signer: POOL_A } })
  assert.equal(a.ok, false)
  const d2 = shown.pop()
  assert.equal(Object.fromEntries(d2.rows)['Pool'], 'Pool 02aaaaaa')
})

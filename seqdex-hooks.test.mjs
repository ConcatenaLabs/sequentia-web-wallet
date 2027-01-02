// seqdex-hooks.js behind seqdex-provider.js: a site asks, a venue quotes, and the wallet checks the
// quote with SWK's verifiers before the one dialog and again after it. What is refused before any
// dialog, what stops a signature once approved, and what never reaches the site.
//
// SWK's package with the perpetuals is not in this repository, so `wasm` below is the same integer
// rules written out (lwk_wollet/src/perp), held to the figures of lwk_wasm/src/perp.rs's own tests.
// Its signatures, digests and taproot scripts are stand-ins: they bind what they cover, no more.
//
//   node --test seqdex-hooks.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createSeqdexHooks, formatSeqdexApproval, APPROVAL_MS } from './seqdex-hooks.js'
import { createSeqdexProvider, SEQDEX_METHODS, SEQDEX_FEATURES } from './seqdex-provider.js'
import { mountPageApi } from './wallet-api.js'

// ---- SWK's perpetuals ----
const sha = (...parts) => createHash('sha256').update(parts.map((p) => typeof p === 'string' ? p : JSON.stringify(p)).join('|')).digest('hex')
const abs = (n) => n < 0n ? -n : n
const ceil = (n, d) => (n + d - 1n) / d
const floor = (n, d) => n >= 0n ? n / d : -ceil(-n, d)
const must = (ok, why) => { if (!ok) throw new Error(why) }
const num = (s) => { must(typeof s === 'string' && String(BigInt(s)) === s, 'not a canonical decimal'); return BigInt(s) }
const unit = (decimals) => 10n ** BigInt(decimals)
const sign = (key, digest) => sha('signature', key, digest).repeat(2)
const FUND = 1n << 32n
const DECIMALS = { 0: 8, 1: 8, 2: 6, 3: 8 }

const taken = (f) => {
  must(f.decimals === (DECIMALS[f.market_id] ?? f.decimals), 'market scale')
  must(num(f.delta) !== 0n && num(f.price) > 0n, 'quantity or price')
  return f.role === 'maker' ? 0n : ceil(abs(num(f.delta)) * num(f.price), unit(f.decimals))
}
function minimumFee (fills, scale) {
  const charge = (n) => n / BigInt(scale) * 2n / 10000n
  must(fills.length && new Set(fills.map((f) => f.market_id)).size === fills.length, 'duplicate market')
  const all = fills.map(taken)
  const paired = fills.length === 2 && fills.some((f) => f.market_id === 0) && num(fills[0].delta) * num(fills[1].delta) < 0n
  return paired ? charge(all[0] > all[1] ? all[0] : all[1]) : all.reduce((sum, n) => sum + charge(n), 0n)
}
function hedgeOf (q, base, btc, decimals) {
  const n = abs(q) * base * 10n ** 8n, d = btc * unit(decimals), h = (2n * n + d) / (2n * d)
  return q > 0n ? -h : h
}
const total = (s) => num(s.trader) + num(s.reserve) + num(s.fees) + num(s.release_bond)
function validate (s, sum, feeFloor) {
  must([s.trader, s.reserve, s.fees, s.release_bond].every((n) => num(n) >= 0n) && total(s) === num(sum) && total(s) > 0n && num(s.fees) >= num(feeFloor), 'portfolio')
  must(s.pledge ? num(s.release_bond) >= num(s.pledge.b_rel_min_atoms) : s.release_bond === '0', 'release bond')
  must(s.positions.every((p, i) => !i || s.positions[i - 1].market_id < p.market_id), 'position order')
}
const pnlOf = (p, mark, funding, decimals) =>
  floor(num(p.quantity) * ((num(mark) - num(p.entry_price)) * FUND - (num(funding) - num(p.entry_funding))), unit(decimals) * FUND)
function apply (s, step, scale) {
  validate(s, String(total(s)), '0')
  must(step.time >= s.state_time_s && step.height >= s.min_seq_height && step.aux_prices.length === s.aux.length, 'transition')
  must(num(step.fee) >= minimumFee(step.fills, scale) && num(step.fee) <= num(s.trader), 'fee')
  const slots = new Map(s.positions.map((p) => [p.market_id, p]))
  let realized = num(s.realized_pnl_usd)
  for (const f of step.fills) {
    const old = slots.get(f.market_id), fresh = { market_id: f.market_id, quantity: f.delta, entry_price: f.price, entry_funding: f.funding }
    if (!old) { slots.set(f.market_id, fresh); continue }
    const had = num(old.quantity), q = had + num(f.delta), less = q * had > 0n && abs(q) < abs(had)
    realized += pnlOf(less ? { ...old, quantity: String(-num(f.delta)) } : old, f.price, f.funding, f.decimals)
    if (q === 0n) slots.delete(f.market_id)
    else slots.set(f.market_id, { ...(less ? old : fresh), quantity: String(q) })
  }
  return { ...s, state_seq: String(num(s.state_seq) + 1n), state_time_s: step.time, min_seq_height: step.height,
    trader: String(num(s.trader) - num(step.fee)), fees: String(num(s.fees) + num(step.fee)), realized_pnl_usd: String(realized),
    aux: s.aux.map((a, i) => ({ ...a, price: step.aux_prices[i] })), positions: [...slots.values()].sort((a, b) => a.market_id - b.market_id) }
}
function verifyCross (step, opening) {
  const legs = (fills) => {
    must(fills.length === 2 && fills.filter((f) => f.market_id === 0).length === 1, 'cross legs')
    return fills[0].market_id ? fills : [fills[1], fills[0]]
  }
  let [a, b] = legs(step.fills)
  if (opening) {
    const [x, y] = legs(opening)
    must(x.market_id === a.market_id && num(x.delta) === -num(a.delta) && num(y.delta) === -num(b.delta), 'cross close')
    a = x; b = y
  }
  must(num(b.delta) === hedgeOf(num(a.delta), num(a.price), num(b.price), a.decimals), 'BTC hedge')
}
function evaluate (risk, s, kind) {
  validate(s, risk.settle_total, risk.fee_floor)
  must(risk.aux.length === s.aux.length && (!risk.btc_credit_active || s.pledge), 'collateral descriptor')
  const at = (id) => { const m = risk.markets.find((x) => x.median.market.market_id === id); must(m, 'missing market'); return m }
  let pnl = num(s.realized_pnl_usd), im = 0n, mm = 0n, penalty = 0n
  for (const p of s.positions) {
    const m = at(p.market_id), d = m.median.market.decimals, n = ceil(abs(num(p.quantity)) * num(m.median[kind]), unit(d))
    const charge = (bps) => ceil(n * BigInt(bps), 10000n)
    pnl += pnlOf(p, m.median[kind], m.median.funding, d)
    im += charge(m.imr_bps * (m.median.flags & 1 ? 1 : 2)); mm += charge(m.mmr_bps); penalty += charge(m.liq_pen_bps)
  }
  let raw = 0n, initial = pnl, maintenance = pnl
  const credit = (balance, price, d, init, maint) => {
    const v = num(balance) * num(price)
    raw += v / unit(d); initial += v * BigInt(init) / (unit(d) * 10000n); maintenance += v * BigInt(maint) / (unit(d) * 10000n)
  }
  credit(s.trader, risk.settle_scale, 0, 10000, 10000)
  s.aux.forEach((c, i) => { const a = risk.aux[i]; credit(c.balance, at(a.market_id).median[kind], a.decimals, a.init_weight_bps, a.maint_weight_bps) })
  if (risk.btc_credit_active) credit(s.pledge.v_btc_sat, at(0).median[kind], 8, 9000, 9500)
  const out = { pnl, raw_collateral: raw, raw_equity: raw + pnl, initial_equity: initial, maintenance_equity: maintenance, im, mm, penalty }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, String(v)]))
}
function admit (risk, s, step) {
  const next = apply(s, step, risk.settle_scale), held = (x, id) => num(x.positions.find((p) => p.market_id === id)?.quantity ?? '0')
  let increasing = false
  for (const f of step.fills) {
    const leaf = risk.markets.find((m) => m.median.market.market_id === f.market_id).median
    must(f.decimals === leaf.market.decimals && f.funding === leaf.funding, 'fill basis')
    const a = held(s, f.market_id), b = held(next, f.market_id)
    if (b === 0n || (a * b > 0n && abs(b) < abs(a))) continue
    must(!(leaf.flags & 2), 'halted exposure')
    increasing = true
  }
  const v = evaluate(risk, next, 'mark')
  must(num(v.raw_collateral) <= 10n * num(risk.liq_bond_atoms) * num(risk.settle_scale), 'admission limits')
  must(!increasing || num(v.initial_equity) >= num(v.im), 'admission limits')
  return next
}
const rootOf = ({ leaf, siblings }) => siblings.reduce((node, s, bit) => leaf.market.market_id & (1 << bit) ? sha(s, node) : sha(node, s), sha(leaf))
function verifyQuorum ({ committee, attestations, time_floor: floorS }) {
  must(committee.length === 7 && attestations.length === 5, 'quorum')
  const times = attestations.map((a) => a.message.time)
  attestations.forEach((a, i) => {
    must((!i || attestations[i - 1].signer < a.signer) && committee[a.signer] === a.message.key, 'oracle signer')
    must(a.signature === sign(a.message.key, sha(a.message)), 'oracle signature')
  })
  must(Math.min(...times) >= floorS && Math.max(...times) - Math.min(...times) <= 120, 'oracle synchronization')
  return attestations.map((a) => a.message.markets_root)
}
const digestOf = (s, genesis, vaultId, epoch) => sha('state', s, genesis, vaultId, epoch)
const scriptOf = (vault) => '5120' + sha('taproot', vault)
const J = JSON.parse
const WASM = {
  perpMinimumFee: (fills, scale) => String(minimumFee(J(fills), scale)),
  perpValidatePortfolio: (s, sum, feeFloor) => validate(J(s), sum, feeFloor),
  perpAdmit: (risk, s, step) => JSON.stringify(admit(J(risk), J(s), J(step))),
  perpEvaluate: (risk, s, kind) => JSON.stringify(evaluate(J(risk), J(s), kind)),
  perpVerifyTransition: (s, next, step, scale) => must(JSON.stringify(apply(J(s), J(step), scale)) === next, 'transition'),
  perpVerifyCrossTransition: (s, next, step, scale, opening) => { verifyCross(J(step), J(opening)); WASM.perpVerifyTransition(s, next, step, scale) },
  perpPortfolioDigest: (s, genesis, vaultId, epoch) => digestOf(J(s), genesis, vaultId, epoch),
  perpVerifyPortfolioSignatures (s, genesis, vaultId, epoch, ...auths) {
    for (const a of auths.map(J)) must(a.signature === sign(a.key, digestOf(J(s), genesis, vaultId, epoch)), 'state signature')
  },
  perpVerifyMarket (quorum, expected, proofs) {
    const roots = verifyQuorum(J(quorum)), set = J(proofs), market = J(expected)
    set.forEach((p, i) => must(JSON.stringify(p.leaf.market) === expected && rootOf(p) === roots[i], 'market proof'))
    const median = (k) => set.map((p) => num(p.leaf[k])).sort((a, b) => a < b ? -1 : a > b ? 1 : 0)[2].toString()
    const most = (bit) => set.filter((p) => p.leaf.flags & bit).length >= 3 ? bit : 0
    return JSON.stringify({ market, mark: median('mark'), twap60: median('twap60'), funding: median('funding'), flags: most(1) | most(2) })
  },
  perpVaultSpendInfo: (vault) => JSON.stringify({ script_pubkey: scriptOf(J(vault)) }),
  perpRegisterPledge (registration) {
    const r = J(registration), usd = num(r.coin.value) * num(r.initial_price) / 10n ** 8n
    must(r.coin.script_pubkey === scriptOf(r.vault), 'funding script')
    must(num(r.coin.value) >= 50000n && r.vault.h_btc_longstop - r.h_fund >= 4320 && r.vault.h_btc_longstop - r.h_fund <= 4608, 'pledge')
    const least = ceil(usd, 10n) > 10n ** 10n ? ceil(usd, 10n) : 10n ** 10n
    return JSON.stringify({ vault: r.vault, token_asset: sha('receipt', r.vault.reg_outpoint), v_btc_sat: r.coin.value, btc_outpoint: r.btc_outpoint,
      clearing_btc_spk: r.clearing_btc_spk, h_fund: r.h_fund, b_rel_min_atoms: String(ceil(least, num(r.settle_scale))), q_vault_btc: scriptOf(r.vault).slice(4) })
  },
  perpValidatePledge: (pledge) => JSON.stringify({ hash: sha(J(pledge)) }),
}

// ---- a wallet, its venue, its sellers and a site ----
const PAGE = 'https://sequentiatestnet.com/dex/'
const TIME = 1_798_000_000
const USDC = 'ab'.repeat(32), GOLD = 'cd'.repeat(32), CREDIT = 'ef'.repeat(32), TXID = '34'.repeat(32)
const key = (n) => n.toString(16).padStart(2, '0').repeat(32)
const COMMITTEE = [1, 2, 3, 4, 5, 6, 7].map(key)
const TRADER = key(8), CLEARING = key(9), VAULT = '12'.repeat(32), GENESIS = '77'.repeat(32)
const PSET = 'cHNldP8BSecretPset', BLINDING = 'blinding-key-of-the-wallet'
const PRIVATE = /cHNldP8|blinding-key|abandon abandon/
const clone = (v) => structuredClone(v)
const MARKETS = [[0, 8, 250, 125, 50], [1, 8, 400, 200, 60], [2, 6, 500, 250, 75]]
  .map(([market_id, decimals, imr_bps, mmr_bps, liq_pen_bps]) => ({ market_id, base: key(20 + market_id), quote: key(19), decimals, imr_bps, mmr_bps, liq_pen_bps }))
const MARKS = { 0: '10000000000000', 1: '300000000000', 2: '50000000000' }

// Five signers' roots over the same 256 slots, and the openings of the markets asked for.
function oracle ({ marks = MARKS, time = TIME, flags = 1, ids = [0, 1, 2] } = {}) {
  const leaves = MARKETS.map(({ market_id, base, quote, decimals }) =>
    ({ market: { market_id, base, quote, decimals }, mark: marks[market_id], twap60: marks[market_id], funding: '0', flags }))
  const levels = [Array.from({ length: 256 }, (_, i) => leaves[i] ? sha(leaves[i]) : key(0))]
  while (levels.at(-1).length > 1) levels.push(levels.at(-1).flatMap((n, i, all) => i % 2 ? [] : [sha(n, all[i + 1])]))
  const proof = (id) => ({ leaf: leaves[id], siblings: levels.slice(0, 8).map((l, bit) => l[(id >> bit) ^ 1]) })
  const attestations = [0, 1, 3, 4, 6].map((signer) => {
    const message = { key: COMMITTEE[signer], time, markets_root: levels[8][0], seq_no: '42', beacon: key(30) }
    return { signer, message, signature: sign(message.key, sha(message)) }
  })
  return clone({ attestations, proofs: ids.map((id) => Array(5).fill(proof(id))) })
}

const order = { market_id: 1, side: 'buy', type: 'market', size: '100000000', priced_in: 'BTC', price: '31000000000',
  price_decimals: 12, rest: false, reduce_only: false, leverage: 10 }
const usdOrder = { ...order, priced_in: 'USD', price: '310000000000', price_decimals: 8 }
const fill = (market_id, delta, price = MARKS[market_id], role = 'taker') => ({ market_id, decimals: DECIMALS[market_id], delta, price, role, funding: '0' })
const PAIR = [fill(1, '100000000'), fill(0, '-3000000')]
const spot = { base: GOLD, quote: 'BTC', offerId: 'offer-1', side: 'buy', takeBase: '10000' }
const paylock = { priceSat: '1000', feeMode: 'PREPAID_CREDIT' }
const covenant = { ...paylock, priceSatNum: '1', priceSatDen: '10', minLot: '6000', bond: { asset: GOLD, atoms: '10' } }
const ASKS = {
  dexFillPayLock: { ...spot, paylock }, dexSwapConfidentialBtc: { ...spot, paylock, side: 'sell' },
  getFeeCreditStatus: { asset: 'BTC' }, getPerpAccount: {}, openPerpAccount: { asset: USDC, amount: '5000000000' },
  placePerpOrder: order, splicePerpAccount: { direction: 'withdraw', asset: USDC, amount: '1000000000' },
  pledgePerpBtc: { sats: '1000000' }, exitPerpAccount: {},
}
const SIGNS = Object.keys(ASKS).filter((m) => !/^get/.test(m))
const PERP_SIGNS = SIGNS.filter((m) => !/^dex/.test(m))
const COSIGNED = ['openPerpAccount', 'placePerpOrder', 'splicePerpAccount']

const STATE = { state_seq: '7', state_time_s: TIME - 600, min_seq_height: 900, trader: '5000000000', reserve: '5000000000', fees: '0',
  release_bond: '0', realized_pnl_usd: '0', aux: [], pledge: null, positions: [] }
function vaultOf (state = {}, more = {}) {
  const v = { vault_id: VAULT, epoch: '3', settle_asset: USDC, fee_floor: '0', liq_bond_atoms: '10000000000', aux: [], btc_credit_active: false,
    trader_key: TRADER, clearing_key: CLEARING, cross_openings: [], secret: BLINDING, ...more, state: { ...STATE, ...state } }
  const digest = digestOf(v.state, GENESIS, v.vault_id, v.epoch)
  return { ...v, settle_total: String(total(v.state)), signatures: { trader: sign(TRADER, digest), clearing: sign(CLEARING, digest) } }
}
const held = (...positions) => positions.map(([market_id, quantity, entry_price = MARKS[market_id]]) => ({ market_id, quantity, entry_price, entry_funding: '0' }))

// What an honest venue answers. `w.tamper` may change it before the wallet sees it.
function venueQuote ({ method, params: p }) {
  const transaction = { kind: method, pset: PSET, blinding: BLINDING, fee: { asset: USDC, atoms: '200' } }
  const clock = { time: TIME, height: 1000 }
  switch (method) {
    case 'placePerpOrder': {
      const q = BigInt(p.size) * (p.side === 'buy' ? 1n : -1n), fills = [fill(p.market_id, String(q))]
      if (p.priced_in === 'BTC') fills.push(fill(0, String(hedgeOf(q, BigInt(MARKS[p.market_id]), BigInt(MARKS[0]), DECIMALS[p.market_id]))))
      return { step: { ...clock, fills, aux_prices: [], fee: String(minimumFee(fills, 100)) }, oracle: oracle(), secret: BLINDING }
    }
    case 'openPerpAccount':
      return { vault_id: VAULT, trader_key: TRADER, clearing_key: CLEARING, reserve: '4000000000', liq_bond_atoms: '10000000000', ...clock, transaction }
    case 'pledgePerpBtc':
      return { btc_vault: { vault_id: VAULT, reg_outpoint: { txid: key(40), vout: 0 }, trader: TRADER, clearing: CLEARING, oracles: COMMITTEE, h_rel: key(41), h_btc_longstop: 5400 },
        btc_outpoint: { txid: key(42), vout: 1 }, clearing_btc_spk: '51', h_fund: 1000, transaction: { ...transaction, btcFee: '140', height: 1000 }, oracle: oracle() }
    default: return { ...clock, transaction, oracle: oracle() }
  }
}
const KINDS = { openPerpAccount: ['open'], splicePerpAccount: ['deposit', 'withdraw'], pledgePerpBtc: ['pledge'], exitPerpAccount: ['exit'] }

// What the seller's transactions really say, as SWK's verifier would read them.
function swapFacts ({ method, params: p }) {
  const t = p.paylock || p.paylock_covenant, c = p.paylock_covenant
  return { side: p.side, base: p.base, atoms: p.takeBase, price_sat: t.priceSat, fee_mode: t.feeMode, confidential: method === 'dexSwapConfidentialBtc',
    floor: 1000, deadline: 1012, btc_fee_sats: '120', fee: { asset: GOLD, atoms: '20' }, unblinded: BLINDING,
    ...(t.feeMode === 'PREPAID_CREDIT' ? { credit: { asset: CREDIT, atoms: t.priceSat } } : { drip_atoms: '2' }),
    ...(c ? { covenant: { price_num: c.priceSatNum, price_den: c.priceSatDen, min_lot: c.minLot, bond: c.bond } } : {}),
    ...(method === 'dexSwapConfidentialBtc' ? { supervised: false } : {}) }
}

// `w.calls` records what reached a signature or the network. `w.during` runs while the dialog is open.
function wallet ({ vault = vaultOf(), deps: more = {}, ttlMs } = {}) {
  const w = { vault, session: 'wallet-1/unlock-1', gen: 0, clock: TIME * 1000, shown: [], calls: [], quotes: 0,
    tamper: (q) => q, facts: (f) => f, during: () => true, atCosign: () => {} }
  const live = (fn) => { fn(); w.atCosign() }
  const swaps = () => ({
    quote: async (ask) => { w.quotes++; return w.tamper({ offer: ask.params.offerId, pset: PSET, blinding: BLINDING }) },
    verify: async (ask) => w.facts(swapFacts(ask)),
    commit: async ({ operation, live: check }) => { live(check); w.calls.push(['commit', operation]); return { swapId: TXID, state: 'pending', pset: PSET } },
  })
  w.policy = { genesis: GENESIS, height: 1000, committee: COMMITTEE, markets: MARKETS,
    settlement_assets: [{ id: USDC, ticker: 'USDC', precision: 6 }, { id: GOLD, ticker: 'USDC.e', precision: 6 }] }
  w.deps = {
    session: () => w.session, now: () => w.clock, ttlMs, wasm: WASM, paylock: swaps(), confidential: swaps(),
    credits: { assetOf: async () => CREDIT, balance: async () => ({ available: '2500', locked: '1000', mnemonic: 'abandon abandon' }) },
    perp: {
      policy: async () => w.policy,
      vault: async () => w.vault,
      traderKey: async () => TRADER,
      quote: async (ask) => { w.quotes++; return w.tamper(venueQuote(ask)) },
      verifyTransaction: async ({ kind, transaction: t }) => {
        must(KINDS[t.kind].includes(kind), 'the transaction does something else')
        return { fee: t.fee, pset: t.pset, ...(kind === 'pledge' ? { btc_fee_sats: t.btcFee, fund_height: t.height } : {}) }
      },
      cosign: async ({ operation, live: check }) => {
        live(check)
        w.calls.push(['cosign', operation])
        return { trader: sign(operation.trader_key, operation.digest), clearing: sign(operation.clearing_key, operation.digest) }
      },
      // A step's commit signs nothing, so an adapter need not ask there.
      commit: async ({ operation, live: check }) => {
        if (operation.kind !== 'step') check()
        w.calls.push(['commit', operation])
        return { txid: TXID, pset: PSET }
      },
    },
    ...more,
  }
  w.hooks = createSeqdexHooks(w.deps)
  w.provider = createSeqdexProvider({
    backend: w.hooks, siteName: () => 'SeqDEX', assetMeta: (a) => a === USDC ? { ticker: 'USDC', precision: 6 } : { ticker: 'GOLD', precision: 2 },
    requireSite: () => {}, walletGen: () => w.gen, exclusive: (fn) => fn(),
    approve: async (d) => { w.shown.push(d); if (!(await w.during(d))) throw new Error('the user rejected the request') },
  })
  w.ask = (method, params = ASKS[method]) => w.provider.request(PAGE, method, params)
  w.kinds = () => w.calls.map(([kind]) => kind)
  // A refusal with no dialog and no signature.
  w.refused = async (method, params, code) => {
    await assert.rejects(w.ask(method, params), (e) => {
      assert.doesNotMatch(e.message, PRIVATE)
      assert.ok(code ? e.code === code : /^SEQDEX_(MISMATCH|FAILED)$/.test(e.code), e.code + ' ' + e.message)
      return true
    })
    assert.deepEqual([w.shown, w.calls], [[], []], 'refused before the dialog')
  }
  return w
}
// The hook's own reason, which the provider does not pass on.
const reason = (w, method, why, params = ASKS[method]) => assert.rejects(w.hooks[method].prepare({ origin: PAGE, method, params }), { message: why })
const walletFor = (method, more = {}) => wallet({ ...(method === 'openPerpAccount' ? { vault: null } : {}), ...more })
const rowsOf = (d) => Object.fromEntries(d.rows)
const patch = (fn) => (q) => { const c = clone(q); fn(c); return c }

test('the verifiers used here count as SWK does', () => {
  // The figures of lwk_wasm/src/perp.rs's tests.
  const f = (market_id, delta, price) => ({ market_id, decimals: 8, delta, price, role: 'taker', funding: '0' })
  const a = f(1, '100000000', '100000000'), b = f(0, '-50000000', '200000000')
  const fee = (fills, scale = '1') => WASM.perpMinimumFee(JSON.stringify(fills), scale)
  assert.equal(fee([a, b]), '20000')
  assert.equal(fee([a, b], '100'), '200')
  assert.equal(fee([a, f(0, '50000000', '200000000')]), '40000')
  assert.equal(fee([f(1, '-100000000', '9999'), f(0, '50000000', '20000')]), '2')
  assert.throws(() => fee([a, a]))
  assert.equal(hedgeOf(1n, 1n, 2n, 8), -1n)
  assert.equal(hedgeOf(-1n, 1n, 2n, 8), 1n)
  assert.equal(hedgeOf(1n, 1n, 3n, 8), 0n)

  const s = { ...STATE, state_seq: '9007199254740993', state_time_s: TIME, min_seq_height: 1, trader: '100', reserve: '900' }
  const step = (fills, n) => ({ time: TIME, height: 2, fills, aux_prices: [], fee: n })
  const fills = [f(1, '100000000', '100000'), f(0, '-50000000', '200000')], open = step(fills, '20')
  const next = apply(s, open, '1')
  assert.deepEqual([next.state_seq, next.trader, next.positions[0].quantity], ['9007199254740994', '80', '-50000000'])
  assert.throws(() => apply(s, step(fills, '19'), '1'))
  const close = step([f(0, '50000000', '240000'), f(1, '-100000000', '110000')], '24'), closed = apply(next, close, '1')
  assert.deepEqual([closed.positions, closed.realized_pnl_usd], [[], '-10000'])
  verifyCross(open, null)
  verifyCross(close, fills)
  assert.throws(() => verifyCross(close, null))

  const risk = { settle_scale: '1', settle_total: '1000', fee_floor: '0', liq_bond_atoms: '1000', aux: [], btc_credit_active: false,
    markets: [{ median: { market: { market_id: 25, decimals: 0 }, mark: '1000', twap60: '1000', funding: '0', flags: 3 }, imr_bps: 1000, mmr_bps: 500, liq_pen_bps: 100 }] }
  assert.deepEqual(evaluate(risk, { ...s, positions: [{ market_id: 25, quantity: '1', entry_price: '1000', entry_funding: '0' }] }, 'mark'),
    { pnl: '0', raw_collateral: '100', raw_equity: '100', initial_equity: '100', maintenance_equity: '100', im: '100', mm: '50', penalty: '10' })
})

test('the hooks back all nine methods, each only with what it needs', () => {
  const w = wallet()
  assert.deepEqual([...w.provider.methods].sort(), [...SEQDEX_METHODS].sort())
  assert.deepEqual(w.provider.features, SEQDEX_FEATURES)
  for (const [alias, method] of [['fillPayLock', 'dexFillPayLock'], ['fillConfidentialBtcSwap', 'dexSwapConfidentialBtc'], ['submitPerpOrder', 'placePerpOrder']]) {
    assert.ok(w.hooks[alias] && w.hooks[alias] === w.hooks[method])
  }
  const methods = (deps) => wallet({ deps }).provider.methods
  const perps = SEQDEX_METHODS.filter((m) => /Perp/.test(m))
  // One verifier missing, as in SWK's package today, and none of the vault's methods is offered.
  for (const name of Object.keys(WASM)) assert.ok(!methods({ wasm: { ...WASM, [name]: undefined } }).some((m) => perps.includes(m)), name)
  assert.ok(!methods({ perp: { ...w.deps.perp, verifyTransaction: undefined } }).some((m) => perps.includes(m)))
  assert.ok(!methods({ paylock: { ...w.deps.paylock, verify: undefined } }).includes('dexFillPayLock'))
  assert.ok(!methods({ confidential: null }).includes('dexSwapConfidentialBtc'))
  assert.deepEqual(methods({ credits: undefined }), SEQDEX_METHODS.filter((m) => perps.includes(m)))
  assert.deepEqual(createSeqdexHooks({ session: () => 1 }), {})
  assert.throws(() => createSeqdexHooks({}), /session/)
})

test('the happy path of every method, through the provider', async () => {
  const answers = {
    dexFillPayLock: { swapId: TXID, state: 'pending' }, dexSwapConfidentialBtc: { swapId: TXID, state: 'pending' },
    getFeeCreditStatus: { asset: 'BTC', creditAsset: CREDIT, availableAtoms: '2500', lockedAtoms: '1000' },
    getPerpAccount: { settle: { ticker: 'USDC', decimals: 6, balance: '5000000000' }, realized_pnl_usd: '0', btc_pledge: null, collateral: [], positions: [] },
    openPerpAccount: { txid: TXID }, placePerpOrder: { filled: '100000000', state_seq: '8' },
    splicePerpAccount: { txid: TXID }, pledgePerpBtc: { txid: TXID }, exitPerpAccount: { txid: TXID },
  }
  for (const method of SEQDEX_METHODS) {
    const w = walletFor(method)
    const a = await w.ask(method)
    assert.deepEqual(a, answers[method], method)
    assert.equal(w.shown.length, SIGNS.includes(method) ? 1 : 0, 'one dialog for a change, none for a read')
    assert.equal(w.quotes, SIGNS.includes(method) ? 1 : 0, 'the quote that was approved is the one used')
    assert.deepEqual(w.kinds(), { openPerpAccount: ['cosign', 'commit'], splicePerpAccount: ['cosign', 'commit'], placePerpOrder: ['cosign', 'commit'],
      getPerpAccount: [], getFeeCreditStatus: [] }[method] ?? ['commit'], method)
    assert.doesNotMatch(JSON.stringify([a, w.shown]), PRIVATE, method)
  }
})

test('the hooks work behind the page API as a site reaches it', async () => {
  const w = wallet(), posted = [], shown = []
  const channel = { postMessage: (m) => posted.push(clone(m)), onmessage: null }
  mountPageApi({ leaves: { mode: () => 'user', isOpen: () => false }, assetMeta: () => null, fmtAtoms: String, channel,
    site: { unlocked: () => true, account: () => ({ network: 'sequentia-testnet', address: 'tb1qx' }), seqdex: w.hooks },
    confirm: async (d) => { shown.push(d.title); return true } })
  channel.onmessage({ data: { type: 'hello', from: 's' } })
  const id = posted.pop().wallet
  const ask = async (method, params) => {
    channel.onmessage({ data: { type: 'request', id: method, from: 's', wallet: id, page: PAGE, method, params } })
    for (let i = 0; i < 500 && !posted.some((m) => m.id === method); i++) await new Promise((resolve) => setTimeout(resolve, 1))
    return posted.find((m) => m.id === method)
  }
  const caps = (await ask('getCapabilities')).result
  assert.ok(SEQDEX_METHODS.every((m) => caps.methods.includes(m)) && SEQDEX_FEATURES.every((f) => caps.features.includes(f)))
  assert.ok(!caps.methods.includes('submitPerpOrder'), 'the other names are not advertised')
  await ask('connect')
  assert.deepEqual((await ask('placePerpOrder', order)).result, { filled: '100000000', state_seq: '8' })
  assert.deepEqual(shown, ['Connect SeqDEX?', 'Sign a perpetuals trade for SeqDEX?'])
})

test('a BTC pair: one signature over both legs, one fee, and the figures of the verified state', async () => {
  const w = wallet()
  await w.ask('placePerpOrder')
  const rows = rowsOf(w.shown[0])
  assert.equal(rows.Market, 'ETH-BTC')
  assert.equal(rows['ETH-USD'], 'Buy 1 ETH at 3000 USD (3000 USD, taker)')
  assert.equal(rows['BTC-USD'], 'Sell 0.03 BTC at 100000 USD (3000 USD, taker)')
  assert.equal(rows['Trading fee'], '0.6 USDC (600000 atoms) of ' + USDC)
  // 4999.4 USDC less 4% of 3000 USD and 2.5% of 3000 USD.
  assert.equal(rows['Available margin after'], '4804.4 USD')
  const [[, signed], [, kept]] = w.calls
  assert.deepEqual(signed, kept)
  assert.equal(signed.digest, digestOf(signed.state, GENESIS, VAULT, '3'))
  assert.deepEqual(signed.state.positions.map((p) => [p.market_id, p.quantity]), [[0, '-3000000'], [1, '100000000']])
  assert.deepEqual([signed.state.state_seq, signed.state.trader, signed.state.fees], ['8', '4999400000', '600000'])
})

test('a USD market: one leg, and a maker pays nothing', async () => {
  const w = wallet()
  assert.deepEqual(await w.ask('placePerpOrder', usdOrder), { filled: '100000000', state_seq: '8' })
  assert.equal('BTC-USD' in rowsOf(w.shown[0]), false)
  assert.deepEqual(w.calls[0][1].state.positions.map((p) => p.market_id), [1])
  w.tamper = patch((q) => { q.step.fills[0].role = 'maker'; q.step.fee = '0' })
  assert.deepEqual(await w.ask('placePerpOrder', { ...usdOrder, side: 'sell', price: '290000000000' }), { filled: '100000000', state_seq: '8' })
  assert.match(rowsOf(w.shown[1])['Trading fee'], /^0 USDC/)
})

test('the legs of a BTC pair are exactly the market and its opposite BTC hedge', async () => {
  const count = /needs its market and its BTC hedge/, first = /first leg is not the order/, slot = /must be BTC-USD/, sides = /opposite sides/
  for (const [why, params, fills, said] of [
    ['same side', order, [PAIR[0], fill(0, '3000000')], sides],
    ['no hedge', order, [PAIR[0]], count],
    ['a hedge of nothing', order, [PAIR[0], fill(0, '0')], sides],
    ['the hedge in another market', order, [PAIR[0], fill(2, '-6000000')], slot],
    ['the legs swapped', order, [PAIR[1], PAIR[0]], first],
    ['the market twice', order, [PAIR[0], PAIR[0]], slot],
    ['a third leg', order, [...PAIR, fill(2, '1000000')], count],
    ['another market first', order, [fill(2, '100000000'), PAIR[1]], first],
    ['a hedge one satoshi short', order, [PAIR[0], fill(0, '-2999999')], /perpVerifyCrossTransition refused/],
    ['the other direction', order, [fill(1, '-100000000'), fill(0, '3000000')], first],
    ['a smaller fill', order, [fill(1, '50000000'), fill(0, '-1500000')], first],
    ['a hedge nobody asked for', usdOrder, PAIR, /one leg/],
    ['no legs', usdOrder, [], /one leg/],
    ['another size precision', usdOrder, [{ ...PAIR[0], decimals: 6 }], /size precision/],
    ['no role', usdOrder, [{ ...PAIR[0], role: 'free' }], /maker or taker/],
    ['a size that is no integer', usdOrder, [{ ...PAIR[0], delta: '1e8' }], /decimal integer string/],
  ]) {
    const w = wallet()
    w.tamper = patch((q) => { q.step.fills = fills; try { q.step.fee = String(minimumFee(fills, 100)) } catch {} })
    await assert.doesNotReject(w.refused('placePerpOrder', params), why)
    await reason(w, 'placePerpOrder', said, params)
  }
})

test('the fee is 2 basis points once, on the larger taker notional', async () => {
  // Both legs charged, an atom either way, and nothing.
  for (const fee of ['1200000', '600001', '599999', '0']) {
    const w = wallet()
    w.tamper = patch((q) => { q.step.fee = fee })
    await w.refused('placePerpOrder', order, 'SEQDEX_MISMATCH')
  }
  // A BTC price of its own makes the legs differ by a rounding: the larger one is charged.
  const roles = async (base, btc, fee) => {
    const w = wallet()
    w.tamper = patch((q) => { q.step.fills[0].role = base; q.step.fills[1].role = btc; q.step.fee = fee })
    await w.ask('placePerpOrder')
    return rowsOf(w.shown[0])['Trading fee']
  }
  assert.match(await roles('taker', 'maker', '600000'), /^0.6 USDC/)
  assert.match(await roles('maker', 'taker', '600000'), /^0.6 USDC/)
  assert.match(await roles('maker', 'maker', '0'), /^0 USDC/)
  // A library that counts otherwise stops the trade even when the quote agrees with the wallet.
  const w = wallet({ deps: { wasm: { ...WASM, perpMinimumFee: () => '600001' } } })
  await w.refused('placePerpOrder', order, 'SEQDEX_MISMATCH')
})

test('a drifted pair closes only against the opening this wallet kept', async () => {
  // 1 ETH bought against 0.04 BTC sold, when one was worth 4000 USD. Now it is worth 3000.
  const opening = [fill(1, '100000000', '400000000000'), fill(0, '-4000000')]
  const positions = held([0, '-4000000'], [1, '100000000', '400000000000'])
  const close = { ...order, side: 'sell', price: '29000000000', reduce_only: true }
  const quote = patch((q) => { q.step.fills = [fill(1, '-100000000'), fill(0, '4000000')]; q.step.fee = '800000'; q.opening = opening })
  const w = wallet({ vault: vaultOf({ positions }, { cross_openings: [opening] }) })
  w.tamper = quote
  assert.deepEqual(await w.ask('placePerpOrder', close), { filled: '100000000', state_seq: '8' })
  assert.match(w.shown[0].warning, /closes both positions in full/)
  assert.deepEqual(w.calls[0][1].state.positions, [])

  const unknown = wallet({ vault: vaultOf({ positions }) })
  unknown.tamper = quote
  await unknown.refused('placePerpOrder', close, 'SEQDEX_FAILED')
})

test('a price without a verified quorum is never quoted', async () => {
  const cases = {
    'a forged root': (o) => { o.attestations[2].message.markets_root = key(99) },
    'a forged signature': (o) => { o.attestations[0].signature = '00'.repeat(64) },
    'a signer outside the committee': (o) => { const m = o.attestations[1].message; m.key = key(50); o.attestations[1].signature = sign(m.key, sha(m)) },
    'the same signer twice': (o) => { o.attestations[1] = o.attestations[0] },
    'four signers': (o) => { o.attestations.pop() },
    'a changed mark': (o) => { for (const p of o.proofs[1]) p.leaf.mark = '1' },
    'another market in the slot': (o) => { for (const p of o.proofs[1]) p.leaf.market.base = key(60) },
    'no proof of a market': (o) => { o.proofs = [] },
  }
  for (const [why, spoil] of Object.entries(cases)) {
    for (const method of ['placePerpOrder', 'splicePerpAccount', 'pledgePerpBtc', 'exitPerpAccount']) {
      const w = wallet({ vault: vaultOf({ positions: held([0, '-3000000'], [1, '100000000']) }) })
      w.tamper = patch((q) => spoil(q.oracle))
      await assert.doesNotReject(w.refused(method), why + ': ' + method)
    }
  }
  for (const time of [TIME - 121, TIME + 121]) {
    const w = wallet()
    w.tamper = (q) => ({ ...q, oracle: oracle({ time }) })
    await w.refused('placePerpOrder')
  }
  const none = wallet()
  none.tamper = ({ oracle: _, ...q }) => q
  await none.refused('placePerpOrder')
  // Quotes cannot bring their own committee, and a fill rests on the verified funding.
  const own = wallet()
  own.tamper = patch((q) => { q.oracle.committee = [key(50)]; q.step.fills[0].funding = '5' })
  await own.refused('placePerpOrder', order, 'SEQDEX_FAILED')
})

test('an answer of a verifier that is not a clear yes refuses', async () => {
  for (const name of ['perpVerifyMarket', 'perpAdmit', 'perpVerifyCrossTransition', 'perpVerifyPortfolioSignatures', 'perpEvaluate', 'perpPortfolioDigest']) {
    for (const answer of [() => false, async () => { throw new Error(PSET) }, ...(/^perpVerify(Cross|Port)/.test(name) ? [] : [() => undefined, () => '{', () => '{}'])]) {
      if (name === 'perpPortfolioDigest' && /\{/.test(String(answer))) continue
      await wallet({ deps: { wasm: { ...WASM, [name]: answer } } }).refused('placePerpOrder')
    }
  }
  const only = (name, answer) => wallet({ deps: { wasm: { ...WASM, [name]: answer } } })
  await only('perpVerifyTransition', () => false).refused('placePerpOrder', usdOrder, 'SEQDEX_FAILED')
  await only('perpValidatePledge', () => false).refused('pledgePerpBtc', undefined, 'SEQDEX_FAILED')
  const other = (name, change) => only(name, (...args) => JSON.stringify(change(J(WASM[name](...args)))))
  await reason(other('perpVerifyMarket', (m) => ({ ...m, market: { ...m.market, market_id: 2 } })), 'placePerpOrder', /another market/)
  await reason(other('perpRegisterPledge', (p) => ({ ...p, v_btc_sat: '999999' })), 'pledgePerpBtc', /another amount/)
})

test('a trade past the margin, the price limit or the clock is refused', async () => {
  const poor = wallet({ vault: vaultOf({ trader: '100000000' }) })
  await poor.refused('placePerpOrder', order, 'SEQDEX_FAILED')
  await wallet().refused('placePerpOrder', { ...order, price: '29999999999' }, 'SEQDEX_MISMATCH')
  for (const late of [{ time: TIME + 121 }, { height: 1001 }, { time: TIME - 601 }, { height: 899 }, { time: 1.5 }, { height: -0 }]) {
    const w = wallet()
    w.tamper = (q) => ({ ...q, step: { ...q.step, ...late } })
    await w.refused('placePerpOrder')
  }
})

test('a declined dialog signs nothing, and its quote cannot be used later', async () => {
  for (const method of SIGNS) {
    const w = walletFor(method)
    w.during = () => false
    await assert.rejects(w.ask(method), { message: 'the user rejected the request' })
    assert.equal(w.shown.length, 1)
    assert.deepEqual(w.calls, [], method)
  }
})

test('an approval that comes too late signs nothing', async () => {
  for (const method of SIGNS) {
    const w = walletFor(method)
    w.during = () => { w.clock += APPROVAL_MS; return true }
    await assert.rejects(w.ask(method), { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ })
    assert.deepEqual(w.calls, [], method)
  }
  const late = async (ms, { ttlMs, expires } = {}) => {
    const w = wallet({ ttlMs })
    w.tamper = (q) => ({ ...q, ...(expires ? { expires_at: TIME * 1000 + expires } : {}) })
    w.during = () => { w.clock += ms; return true }
    await w.ask('placePerpOrder')
  }
  await late(APPROVAL_MS - 1)
  await late(999, { ttlMs: 1000 })
  await assert.rejects(late(1000, { ttlMs: 1000 }), { code: 'SEQDEX_MISMATCH' })
  await late(29_999, { expires: 30_000 })
  await assert.rejects(late(30_000, { expires: 30_000 }), { code: 'SEQDEX_MISMATCH' })
  await assert.rejects(late(APPROVAL_MS, { expires: 10 * APPROVAL_MS }), { code: 'SEQDEX_MISMATCH' }, 'a quote cannot make an approval last longer')
  await assert.rejects(late(-1), { code: 'SEQDEX_MISMATCH' }, 'a clock set back')
  // Too late already when the dialog would open.
  const w = wallet()
  w.tamper = (q) => ({ ...q, expires_at: TIME * 1000 })
  await w.refused('placePerpOrder', order, 'SEQDEX_MISMATCH')
})

test('a wallet locked or changed during the approval signs nothing', async () => {
  for (const method of SIGNS) {
    for (const next of [null, 'wallet-1/unlock-2', 'wallet-2/unlock-1']) {
      const w = walletFor(method)
      // Only the hooks' own session moves: the provider's generation is checked by itself too.
      w.during = () => { w.session = next; return true }
      await assert.rejects(w.ask(method), { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ })
      assert.deepEqual(w.calls, [], method)
    }
    const w = walletFor(method)
    w.during = () => { w.gen++; return true }
    await assert.rejects(w.ask(method), { code: 'SEQDEX_MISMATCH' })
    assert.deepEqual(w.calls, [])
  }
  // While the venue was quoting, and while a silent read was under way.
  const w = wallet()
  w.tamper = (q) => { w.session = 'wallet-2'; return q }
  await w.refused('placePerpOrder')
  const r = wallet()
  r.deps.credits.balance = async () => { r.session = 'wallet-2'; return { available: '1', locked: '1' } }
  await r.refused('getFeeCreditStatus')
  const locked = wallet()
  locked.session = null
  for (const method of SEQDEX_METHODS) await locked.refused(method)
})

test('a wallet locked at the signature itself: nothing signed is said only when it is so', async () => {
  // At the guard, before the first signature.
  for (const method of SIGNS) {
    const w = walletFor(method)
    const desk = { dexFillPayLock: 'paylock', dexSwapConfidentialBtc: 'confidential' }[method] ?? 'perp'
    const step = PERP_SIGNS.includes(method) && !['pledgePerpBtc', 'exitPerpAccount'].includes(method) ? 'cosign' : 'commit'
    w.deps[desk][step] = async ({ live }) => { w.session = null; live(); w.calls.push(['signed']) }
    await assert.rejects(w.ask(method), { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ }, method)
    assert.deepEqual(w.calls, [], method)
  }
  // After it: a co-signed step is in force, so it is kept. A vault's transaction is not sent.
  const step = wallet()
  step.atCosign = () => { step.session = null }
  assert.deepEqual(await step.ask('placePerpOrder'), { filled: '100000000', state_seq: '8' })
  assert.deepEqual(step.kinds(), ['cosign', 'commit'])
  // Kept too by an adapter that always asks, whatever ended the approval while it was co-signed.
  for (const end of [(w) => { w.session = null }, (w) => { w.session = 'wallet-2/unlock-1' }, (w) => { w.clock += APPROVAL_MS }]) {
    const w = wallet(), { commit } = w.deps.perp
    w.deps.perp.commit = async (ask) => { ask.live(); return commit(ask) }
    w.atCosign = () => end(w)
    assert.deepEqual(await w.ask('placePerpOrder'), { filled: '100000000', state_seq: '8' })
    assert.deepEqual(w.kinds(), ['cosign', 'commit'])
    assert.equal(w.calls[1][1].state.state_seq, '8')
  }
  const splice = wallet()
  splice.atCosign = () => { splice.session = null }
  await assert.rejects(splice.ask('splicePerpAccount'), { code: 'SEQDEX_FAILED', message: /Check your wallet/ })
  assert.deepEqual(splice.kinds(), ['cosign'])
})

test('the same terms prepared twice are two approvals of one quote', async () => {
  const digest = key(1)
  for (const method of SIGNS) {
    const intent = { origin: PAGE, method, params: ASKS[method] }
    const twice = async () => {
      const w = walletFor(method), hook = w.hooks[method], first = await hook.prepare(intent)
      w.clock += 1000
      const second = await hook.prepare(intent)
      assert.deepEqual([first.params, first.review], [second.params, second.review], 'the same terms')
      assert.notEqual(first.commitment, second.commitment, method)
      return [w, hook, ...[first, second].map((plan) => ({ ...intent, ...plan, digest }))]
    }
    const signed = COSIGNED.includes(method) ? ['cosign', 'commit'] : ['commit']
    const used = { code: 'SEQDEX_MISMATCH', message: 'no such quote' }

    // Approved both at once, in either order: signed once.
    for (const order of [(a, b) => [a, b], (a, b) => [b, a]]) {
      const [w, hook, ...plans] = await twice()
      const both = await Promise.allSettled(order(...plans).map((p) => hook.confirm(p)))
      assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected'], method)
      assert.deepEqual([both[1].reason.code, both[1].reason.message], [used.code, used.message])
      assert.deepEqual(w.kinds(), signed, method)
    }

    // The first expires on its own time, and its refusal leaves the newer one.
    const [w, hook, first, second] = await twice()
    w.clock = TIME * 1000 + APPROVAL_MS
    await assert.rejects(hook.confirm(first), { code: 'SEQDEX_MISMATCH', message: 'the approval expired' })
    assert.deepEqual(w.calls, [], method)
    await hook.confirm(second)
    for (const p of [first, second]) await assert.rejects(hook.confirm(p), used)
    assert.deepEqual(w.kinds(), signed, method)
  }
})

test('what is unavailable after the approval says so, and a vault that is gone is a change', async () => {
  const coded = (code) => async () => { throw Object.assign(new Error(PSET), { code }) }
  const vault = [['perp', 'policy'], ['perp', 'vault']], moves = [...vault, ['perp', 'verifyTransaction']]
  const adapters = { dexFillPayLock: [['paylock', 'verify'], ['credits', 'assetOf']], dexSwapConfidentialBtc: [['confidential', 'verify'], ['credits', 'assetOf']],
    openPerpAccount: [...moves, ['perp', 'traderKey']], placePerpOrder: vault, splicePerpAccount: moves, pledgePerpBtc: moves, exitPerpAccount: moves }
  for (const method of SIGNS) {
    for (const [group, name] of adapters[method]) {
      for (const [code, expected] of [
        ['SEQDEX_UNAVAILABLE', { code: 'SEQDEX_UNAVAILABLE', message: 'This operation is unavailable in this wallet.' }],
        ['SEQDEX_OTHER', { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ }],
      ]) {
        const w = walletFor(method)
        w.during = () => { w.deps[group][name] = coded(code); return true }
        await assert.rejects(w.ask(method), expected, method + ' ' + name)
        assert.deepEqual([w.shown.length, w.calls], [1, []], method + ' ' + name)
      }
    }
    if (!PERP_SIGNS.includes(method)) continue
    const moved = walletFor(method)
    moved.during = () => { moved.vault = moved.vault ? null : vaultOf(); return true }
    await assert.rejects(moved.ask(method), { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ }, method)
    assert.deepEqual(moved.calls, [], method)
  }
})

test('a vault is never funded, and a step never kept, without both valid signatures', async () => {
  for (const method of ['openPerpAccount', 'splicePerpAccount', 'placePerpOrder']) {
    for (const spoil of [(s) => ({ ...s, clearing: '00'.repeat(64) }), ({ trader }) => ({ trader }), () => null]) {
      const w = walletFor(method), { cosign } = w.deps.perp
      w.deps.perp.cosign = async (ask) => spoil(await cosign(ask))
      await assert.rejects(w.ask(method), { code: 'SEQDEX_FAILED' })
      assert.deepEqual(w.kinds(), ['cosign'], method)
    }
  }
})

test('what the site asks is read once', async () => {
  let reads = 0
  const params = { ...order, get size () { return reads++ ? '900000000' : order.size } }
  const w = wallet()
  assert.deepEqual(await w.ask('placePerpOrder', params), { filled: '100000000', state_seq: '8' })
  assert.equal(reads, 1)
  // Asked of the hook itself, without the provider's own copy.
  reads = 0
  const plan = await wallet().hooks.submitPerpOrder.prepare({ origin: PAGE, method: 'submitPerpOrder', params })
  assert.deepEqual([plan.params.size, plan.review.fills[0].delta, reads], ['100000000', '100000000', 1])
  const { prepare } = wallet().hooks.openPerpAccount
  for (const bad of [new (class { asset = USDC; amount = '5' })(), new Map(), new Date(), [], null, 'text', { asset: USDC, amount: () => '5' }, { asset: USDC, amount: 5n }, Object.create({ asset: USDC, amount: '5' })]) {
    await assert.rejects(prepare({ origin: PAGE, method: 'openPerpAccount', params: bad }))
  }
  await assert.rejects(wallet().hooks.placePerpOrder.prepare({ origin: PAGE, method: 'placePerpOrder', params: { ...usdOrder, market_id: -0 } }))
  await assert.rejects(wallet().hooks.placePerpOrder.prepare({ origin: PAGE, method: 'openPerpAccount', params: order }))
  await assert.rejects(wallet().hooks.placePerpOrder.prepare({ method: 'placePerpOrder', params: order }))
})

test('a quote is read once too: a getter cannot show one fee and sign another', async () => {
  let reads = 0
  const w = wallet()
  w.tamper = (q) => ({ ...q, step: { ...q.step, get fee () { return reads++ ? '4000000000' : '600000' } } })
  await w.ask('placePerpOrder')
  assert.equal(reads, 1)
  assert.equal(w.calls[0][1].step.fee, '600000')
  // Changing it later changes nothing either, and what is signed is frozen.
  const x = wallet()
  let quote
  x.tamper = (q) => { quote = q; return q }
  x.during = () => { quote.step.fee = '4000000000'; quote.step.fills[0].delta = '1'; return true }
  await x.ask('placePerpOrder')
  const { step } = x.calls[0][1]
  assert.deepEqual([step.fee, step.fills[0].delta], ['600000', '100000000'])
  assert.throws(() => { step.fee = '1' }, TypeError)
  const odd = wallet()
  odd.tamper = (q) => ({ ...q, step: { ...q.step, fills: [{ ...q.step.fills[0] }, { ...q.step.fills[1], market_id: -0 }] } })
  await odd.refused('placePerpOrder')
  // Plain JSON data only, wherever in the quote it is.
  for (const memo of [-0, 0.5, NaN, 5n, undefined, () => '', new Date(), new Map(), new (class { a = 1 })(), JSON.parse('{"__proto__":{}}')]) {
    const w = wallet()
    w.tamper = (q) => ({ ...q, transaction: { ...q.transaction, memo } })
    await reason(w, 'exitPerpAccount', /expected (plain data|a plain object|whole numbers)/)
  }
  // And only so deep and so wide. The quote is at depth 0, so `memo` is at 1.
  const nested = (n, leaf) => n ? { a: nested(n - 1, leaf) } : leaf, lists = (n) => n ? [lists(n - 1)] : []
  const entries = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => ['k' + i, i]))
  const noted = (memo) => { const w = wallet(); w.tamper = (q) => ({ ...q, memo }); return w }
  for (const memo of [nested(14, {}), nested(15, 'text'), lists(14), entries(4096), Array(4096).fill(0)]) {
    assert.deepEqual(await noted(memo).ask('exitPerpAccount'), { txid: TXID })
  }
  for (const memo of [nested(15, {}), lists(15)]) await reason(noted(memo), 'exitPerpAccount', 'expected plain data')
  for (const memo of [entries(4097), Array(4097).fill(0)]) await reason(noted(memo), 'exitPerpAccount', 'too many entries')
})

test('a vault or a transaction that changed during the approval signs nothing', async () => {
  const w = wallet()
  w.during = () => { w.vault = vaultOf({ state_seq: '8' }); return true }
  await assert.rejects(w.ask('placePerpOrder'), { code: 'SEQDEX_MISMATCH' })
  assert.deepEqual(w.calls, [])
  // Locked while the operation was being checked again.
  const slow = wallet()
  slow.during = () => { slow.deps.perp.vault = async () => { slow.session = null; return slow.vault }; return true }
  await assert.rejects(slow.ask('exitPerpAccount'), { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ })
  assert.deepEqual(slow.calls, [])
  const gone = wallet()
  gone.during = () => { gone.vault = null; return true }
  await assert.rejects(gone.ask('exitPerpAccount'), { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ })
  const swap = wallet()
  swap.during = () => { swap.facts = (f) => ({ ...f, btc_fee_sats: '121' }); return true }
  await assert.rejects(swap.ask('dexFillPayLock'), { code: 'SEQDEX_MISMATCH' })
  assert.deepEqual(swap.calls, [])
})

test('an approval is for one quote, one site, one method and one use', async () => {
  const intent = { origin: PAGE, method: 'openPerpAccount', params: ASKS.openPerpAccount }, digest = key(1)
  const fresh = async () => {
    const w = walletFor('openPerpAccount'), plan = await w.hooks.openPerpAccount.prepare(intent)
    assert.deepEqual(Object.keys(plan), ['params', 'review', 'commitment'])
    return [w, { ...intent, ...plan, digest }]
  }
  for (const change of [{ origin: PAGE + 'x' }, { params: { ...intent.params, amount: '6000000000' } }, { commitment: key(2) }, { digest: undefined }, { digest: 'x' }, { method: 'exitPerpAccount' }]) {
    const [w, payload] = await fresh()
    await assert.rejects(w.hooks.openPerpAccount.confirm({ ...payload, ...change }), { code: 'SEQDEX_MISMATCH' })
    assert.deepEqual(w.calls, [], JSON.stringify(change))
  }
  const [r, seen] = await fresh()
  await assert.rejects(r.hooks.openPerpAccount.confirm({ ...seen, review: { ...seen.review, margin_usd: '1' } }), { code: 'SEQDEX_MISMATCH' })
  await assert.rejects(r.hooks.openPerpAccount.confirm(seen), { code: 'SEQDEX_MISMATCH' }, 'a refused attempt used it up')
  const [x, other] = await fresh()
  await assert.rejects(x.hooks.exitPerpAccount.confirm({ ...other, method: 'exitPerpAccount' }), { code: 'SEQDEX_MISMATCH' })
  const [w, payload] = await fresh()
  const both = await Promise.allSettled([w.hooks.openPerpAccount.confirm(payload), w.hooks.openPerpAccount.confirm(payload)])
  assert.deepEqual(both.map((b) => b.status), ['fulfilled', 'rejected'])
  assert.deepEqual(w.kinds(), ['cosign', 'commit'])
})

test('a new vault is only ever for the key of this wallet', async () => {
  const own = /not for a key of this wallet/
  // The venue's own key as the trader's, no key at all, and the wallet's key as the venue's.
  for (const [spoil, why] of [[{ trader_key: key(71) }, own], [{ trader_key: CLEARING }, own], [{ trader_key: null }, own], [{ trader_key: '' }, own],
    [{ clearing_key: TRADER }, own], [{ clearing_key: TRADER.toUpperCase() }, own], [{ clearing_key: 'x' }, /clearing key/]]) {
    const w = walletFor('openPerpAccount')
    w.tamper = patch((q) => Object.assign(q, spoil))
    await w.refused('openPerpAccount')
    await reason(w, 'openPerpAccount', why)
  }
  const none = walletFor('openPerpAccount')
  none.tamper = ({ trader_key: _, ...q }) => q
  await none.refused('openPerpAccount', undefined, 'SEQDEX_MISMATCH')

  // However the venue writes its ids, the wallet signs, keeps and shows one spelling.
  const upper = walletFor('openPerpAccount')
  upper.tamper = patch((q) => { q.vault_id = key(0xab).toUpperCase(); q.clearing_key = key(0xcd).toUpperCase() })
  await upper.ask('openPerpAccount')
  for (const [, op] of upper.calls) assert.deepEqual([op.vault_id, op.clearing_key], [key(0xab), key(0xcd)])
  assert.equal(upper.calls.length, 2)
  const plan = await upper.hooks.openPerpAccount.prepare({ origin: PAGE, method: 'openPerpAccount', params: ASKS.openPerpAccount })
  assert.equal(plan.review.vault_id, key(0xab))
  for (const vault_id of ['x', null, VAULT + '00']) {
    const w = walletFor('openPerpAccount')
    w.tamper = patch((q) => { q.vault_id = vault_id })
    await w.refused('openPerpAccount')
    await reason(w, 'openPerpAccount', /vault id/)
  }

  // The wallet is asked for the key of this site, and it is that one which is signed for.
  const w = walletFor('openPerpAccount'), asked = []
  w.deps.perp.traderKey = async (ask) => { asked.push(ask); return TRADER }
  await w.ask('openPerpAccount')
  assert.deepEqual(asked, [{ origin: PAGE }, { origin: PAGE }], 'before the dialog and again after it')
  assert.equal(w.calls[0][1].trader_key, TRADER)
  // Another key by the time it is approved.
  const moved = walletFor('openPerpAccount')
  moved.during = () => { moved.deps.perp.traderKey = async () => key(71); return true }
  await assert.rejects(moved.ask('openPerpAccount'), { code: 'SEQDEX_MISMATCH', message: /Nothing was signed/ })
  assert.deepEqual(moved.calls, [])
})

test('a wallet that cannot name its own trader key opens no vault', async () => {
  const { perp } = wallet().deps
  const w = walletFor('openPerpAccount', { deps: { perp: { ...perp, traderKey: undefined } } })
  assert.ok(!w.hooks.openPerpAccount && !w.provider.methods.some((m) => /Perp/.test(m)), 'nothing of the vault is offered')
  await assert.rejects(w.ask('openPerpAccount'))
  assert.deepEqual([w.shown, w.calls, w.quotes], [[], [], 0])
  for (const traderKey of [async () => null, async () => undefined, async () => '', async () => 'x', async () => '02' + TRADER, async () => { throw new Error(PSET) }]) {
    const w = walletFor('openPerpAccount')
    w.deps.perp.traderKey = traderKey
    await w.refused('openPerpAccount')
  }
})

test('two approvals on one state: the second is checked against what the first left', async () => {
  const digest = key(1)
  const plan = async (w, method, params = ASKS[method]) => {
    const intent = { origin: PAGE, method, params }
    return { ...intent, ...await w.hooks[method].prepare(intent), digest }
  }
  const outcome = (ps) => Promise.allSettled(ps).then((rs) => rs.map((r) => r.status === 'fulfilled' ? 'done' : r.reason.code))
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5))

  // Both were quoted at state 7. Two different states 8 would leave the venue to pick one.
  const w = wallet(), { cosign } = w.deps.perp
  w.deps.perp.cosign = async (ask) => { const s = await cosign(ask); await pause(); return s }
  w.deps.perp.commit = async ({ operation, signatures }) => {
    await pause()
    w.calls.push(['commit', operation])
    w.vault = { ...w.vault, state: operation.state, signatures }
    return {}
  }
  const pair = await plan(w, 'placePerpOrder'), single = await plan(w, 'placePerpOrder', usdOrder), leave = await plan(w, 'exitPerpAccount')
  assert.deepEqual([pair, single, leave].map((p) => p.review.state_seq), ['7', '7', '7'])
  assert.deepEqual(await outcome([w.hooks.placePerpOrder.confirm(pair), w.hooks.placePerpOrder.confirm(single), w.hooks.exitPerpAccount.confirm(leave)]),
    ['done', 'SEQDEX_MISMATCH', 'SEQDEX_MISMATCH'])
  assert.deepEqual(w.kinds(), ['cosign', 'commit'])
  assert.equal(w.vault.state.state_seq, '8')
  // The stale ones are used up, and a new quote rests on state 8.
  assert.deepEqual(await outcome([w.hooks.placePerpOrder.confirm(single)]), ['SEQDEX_MISMATCH'])
  assert.deepEqual(await w.hooks.placePerpOrder.confirm(await plan(w, 'placePerpOrder', usdOrder)), { filled: '100000000', state_seq: '9' })

  // One that failed does not stop the next, and one that waited too long is refused.
  for (const [wait, second] of [[0, 'done'], [APPROVAL_MS, 'SEQDEX_MISMATCH']]) {
    const f = wallet()
    f.deps.paylock.commit = async ({ live }) => { live(); await pause(); f.clock += wait; throw new Error(PSET) }
    const plans = [await plan(f, 'dexFillPayLock'), await plan(f, 'dexSwapConfidentialBtc')]
    assert.deepEqual(await outcome(plans.map((p) => f.hooks[p.method].confirm(p))), ['SEQDEX_FAILED', second])
  }
})

test('the vault moves: what each dialog says is what the verified state will be', async () => {
  const open = walletFor('openPerpAccount')
  await open.ask('openPerpAccount')
  let [, op] = open.calls[0]
  assert.deepEqual([op.kind, op.origin, op.epoch, op.state.state_seq, op.state.trader], ['open', PAGE, '0', '0', '5000000000'])
  assert.equal(rowsOf(open.shown[0])['Available margin after'], '5000 USD')

  // Fees past the flush leave the vault, the rest stays as the next floor.
  for (const [fees, left] of [['1440', '1440'], ['1441', '0']]) {
    const w = wallet({ vault: vaultOf({ fees, positions: held([1, '100000000']) }) })
    await w.ask('splicePerpAccount')
    op = w.calls[0][1]
    assert.deepEqual([op.kind, op.epoch, op.state.state_seq, op.state.trader, op.state.fees], ['withdraw', '4', '0', '4000000000', left])
    assert.deepEqual(op.state.positions, held([1, '100000000']))
    assert.equal(rowsOf(w.shown[0])['Available margin after'], '3880 USD')
  }
  const deposit = wallet()
  await deposit.ask('splicePerpAccount', { ...ASKS.splicePerpAccount, direction: 'deposit' })
  assert.equal(deposit.calls[0][1].state.trader, '6000000000')

  const pledge = wallet()
  await pledge.ask('pledgePerpBtc')
  // 1000 USD of bitcoin: 900 of margin, less the release bond of 100.
  let rows = rowsOf(pledge.shown[0])
  assert.equal(rows['Available margin after'], '5800 USD')
  assert.equal(rows.Value, '1000 USD at 100000 USD per BTC')
  assert.equal(rows['Bitcoin network fee'], '0.0000014 BTC (140 sats)')
  assert.equal(pledge.calls[0][1].pledge.v_btc_sat, '1000000')

  const exit = wallet({ vault: vaultOf({ positions: held([0, '-3000000'], [1, '100000000']) }) })
  await exit.ask('exitPerpAccount')
  rows = rowsOf(exit.shown[0])
  assert.equal(rows['Open positions'], '6000 USD gross notional')
  assert.equal(rows['Available margin now'], '4805 USD')
  assert.deepEqual(exit.calls[0][1].signatures, exit.vault.signatures)
})

test('a vault move the wallet cannot verify is refused before the dialog', async () => {
  const bad = async (method, { params, vault, tamper, code } = {}) => {
    const w = walletFor(method, vault === undefined ? {} : { vault })
    if (tamper) w.tamper = patch(tamper)
    await w.refused(method, params, code)
  }
  const move = ASKS.splicePerpAccount
  await bad('splicePerpAccount', { params: { ...move, amount: '5000000001' }, code: 'SEQDEX_MISMATCH' })
  await bad('splicePerpAccount', { params: { ...move, amount: '4900000000' }, vault: vaultOf({ positions: held([1, '100000000']) }), code: 'SEQDEX_MISMATCH' })
  await bad('splicePerpAccount', { params: { ...move, asset: GOLD }, code: 'SEQDEX_MISMATCH' })
  await bad('openPerpAccount', { params: { asset: CREDIT, amount: '5' }, code: 'SEQDEX_MISMATCH' })
  for (const method of ['openPerpAccount', 'splicePerpAccount']) {
    await bad(method, { tamper: (q) => { q.height = 1001 }, code: 'SEQDEX_MISMATCH' })
    await bad(method, { tamper: (q) => { q.time = TIME + 121 }, code: 'SEQDEX_MISMATCH' })
  }
  for (const method of ['openPerpAccount', 'splicePerpAccount', 'pledgePerpBtc', 'exitPerpAccount']) {
    await bad(method, { tamper: (q) => { q.transaction.kind = method === 'exitPerpAccount' ? 'openPerpAccount' : 'exitPerpAccount' }, code: 'SEQDEX_FAILED' })
    await bad(method, { tamper: (q) => { q.transaction.fee.atoms = '-1' }, code: 'SEQDEX_MISMATCH' })
  }
  for (const spoil of [{ vault_id: key(70) }, { trader: key(71) }, { clearing: key(72) }, { oracles: [...COMMITTEE].reverse() }]) {
    await bad('pledgePerpBtc', { tamper: (q) => { Object.assign(q.btc_vault, spoil) }, code: 'SEQDEX_MISMATCH' })
  }
  await bad('pledgePerpBtc', { tamper: (q) => { q.btc_vault.h_btc_longstop = 5609 }, code: 'SEQDEX_FAILED' })
  await bad('pledgePerpBtc', { tamper: (q) => { q.h_fund = 1001 }, code: 'SEQDEX_MISMATCH' })
  await bad('pledgePerpBtc', { vault: vaultOf({ trader: '99999999' }), code: 'SEQDEX_MISMATCH' })
  // The wallet's own record has to carry both signatures.
  for (const method of PERP_SIGNS.filter((m) => m !== 'openPerpAccount')) {
    await bad(method, { vault: { ...vaultOf(), state: { ...STATE, trader: '9000000000', reserve: '1000000000' } }, code: 'SEQDEX_FAILED' })
    await bad(method, { vault: null, code: 'SEQDEX_UNAVAILABLE' })
  }
  await bad('openPerpAccount', { vault: vaultOf(), code: 'SEQDEX_UNAVAILABLE' })
  await bad('exitPerpAccount', { vault: { ...vaultOf(), settle_total: '1' }, code: 'SEQDEX_FAILED' })
  await bad('splicePerpAccount', { tamper: (q) => { q.time = STATE.state_time_s - 1 }, code: 'SEQDEX_MISMATCH' })
  await bad('splicePerpAccount', { tamper: (q) => { q.height = STATE.min_seq_height - 1 }, code: 'SEQDEX_MISMATCH' })
  await reason(wallet({ vault: vaultOf({ pledge: { v_btc_sat: '50000', b_rel_min_atoms: '1' }, release_bond: '1' }) }), 'pledgePerpBtc', /a pledge already/)
  const odd = wallet()
  odd.policy = { ...odd.policy, settlement_assets: [{ id: USDC, ticker: 'USDC', precision: 7 }] }
  await reason(odd, 'exitPerpAccount', /settlement precision/)
})

test('PayLock fills: interactive, from the lock, and out of a covenant', async () => {
  const w = wallet()
  assert.deepEqual(await w.ask('dexFillPayLock'), { swapId: TXID, state: 'pending' })
  assert.equal(rowsOf(w.shown[0])['You receive'], '100 GOLD (10000 atoms) of ' + GOLD)
  await w.ask('dexFillPayLock', { ...spot, paylock: { ...paylock, feeMode: 'SEQ_DRIP' } })
  assert.match(rowsOf(w.shown[1])['Settlement fee'], /\(2 atoms\).*to stakers$/)
  await w.ask('dexFillPayLock', { ...spot, paylock_covenant: covenant })
  assert.equal(rowsOf(w.shown[2])['Reservation bond'], '0.1 GOLD (10 atoms) of ' + GOLD)
  assert.equal(w.calls[0][1].facts.price_sat, '1000')
})

test('a swap whose transactions say something else is refused before the dialog', async () => {
  const bad = async (method, facts, params = ASKS[method]) => {
    const w = wallet()
    w.facts = (f) => ({ ...f, ...facts })
    await w.refused(method, params)
  }
  for (const method of ['dexFillPayLock', 'dexSwapConfidentialBtc']) {
    const secret = method === 'dexSwapConfidentialBtc'
    for (const facts of [
      { atoms: '9999' }, { price_sat: '1001' }, { base: USDC }, { side: secret ? 'buy' : 'sell' }, { fee_mode: 'SEQ_DRIP' }, { confidential: !secret },
      { credit: { asset: CREDIT, atoms: '999' } }, { credit: { asset: USDC, atoms: '1000' } }, { credit: undefined }, { deadline: 1002 }, { fee: null },
      { btc_fee_sats: '-1' }, { covenant: { price_num: '1' } },
    ]) await bad(method, facts)
    const w = wallet()
    w.deps[secret ? 'confidential' : 'paylock'].verify = async () => { throw new Error('bad proof ' + PSET) }
    await w.refused(method, ASKS[method], 'SEQDEX_FAILED')
  }
  for (const supervised of [true, undefined, null]) await bad('dexSwapConfidentialBtc', { supervised })
  const terms = { price_num: '1', price_den: '10', min_lot: '6000', bond: covenant.bond }
  for (const c of [{ price_num: '2' }, { price_den: '9' }, { min_lot: '5999' }, { bond: { asset: GOLD, atoms: '11' } }, { bond: { asset: USDC, atoms: '10' } }]) {
    await bad('dexFillPayLock', { covenant: { ...terms, ...c } }, { ...spot, paylock_covenant: covenant })
  }
  // The credit itself cannot be what is swapped.
  await wallet().refused('dexFillPayLock', { ...spot, base: CREDIT, paylock }, 'SEQDEX_MISMATCH')
})

test('a confidential swap shows the unblinded amounts and keeps the openings', async () => {
  const w = wallet()
  assert.deepEqual(await w.ask('dexSwapConfidentialBtc'), { swapId: TXID, state: 'pending' })
  const rows = rowsOf(w.shown[0])
  assert.equal(rows['You send'], '100 GOLD (10000 atoms) of ' + GOLD)
  assert.match(w.shown[0].warning, /Only the Sequentia leg is confidential/)
  assert.doesNotMatch(JSON.stringify(w.shown), PRIVATE)
  w.deps.confidential.commit = async ({ live }) => { live(); return { swapId: TXID, state: 'lost' } }
  await assert.rejects(w.ask('dexSwapConfidentialBtc'), { code: 'SEQDEX_FAILED' })
})

test('fee credits: the balances alone, of the credit the wallet derives', async () => {
  const w = wallet()
  assert.deepEqual(await w.ask('getFeeCreditStatus', { asset: GOLD.toUpperCase() }), { asset: GOLD, creditAsset: CREDIT, availableAtoms: '2500', lockedAtoms: '1000' })
  for (const balance of [{ available: '-1', locked: '0' }, { available: 1, locked: '0' }, { available: '1' }, null]) {
    w.deps.credits.balance = async () => balance
    await w.refused('getFeeCreditStatus', undefined, 'SEQDEX_FAILED')
  }
  await assert.rejects(w.hooks.getFeeCreditStatus({ origin: PAGE, method: 'getPerpAccount', params: { asset: 'BTC' } }), /not a request for this hook/)
  // A read names its site as a signature does.
  for (const method of ['getFeeCreditStatus', 'getPerpAccount']) {
    for (const origin of [undefined, null, '', 1, {}, [PAGE]]) {
      const intent = { method, params: ASKS[method], ...(origin === undefined ? {} : { origin }) }
      await assert.rejects(wallet().hooks[method](intent), { code: 'SEQDEX_MISMATCH', message: 'not a request for this hook' })
    }
  }
  w.deps.credits.assetOf = async () => 'BTC'
  await w.refused('getFeeCreditStatus', undefined, 'SEQDEX_FAILED')
})

test('the account: what was co-signed, in SeqDEX units, or an empty one to open', async () => {
  const pledge = { v_btc_sat: '1000000', b_rel_min_atoms: '100000000' }
  const w = wallet({ vault: vaultOf({ pledge, release_bond: '100000000', realized_pnl_usd: '-5', aux: [{ balance: '200', price: MARKS[1] }], positions: held([0, '-3000000']) },
    { btc_credit_active: true, settle_asset: GOLD, aux: [{ market_id: 1, decimals: 8, init_weight_bps: 8000, maint_weight_bps: 9000 }] }) })
  assert.deepEqual(await w.ask('getPerpAccount'), {
    settle: { ticker: 'USDC', decimals: 6, balance: '5000000000' },   // bridged USDC counts as USDC
    realized_pnl_usd: '-5', btc_pledge: { sats: '1000000', credit_active: true },
    collateral: [{ market_id: 1, balance: '200', init_bps: 8000, maint_bps: 9000 }],
    positions: [{ market_id: 0, size: '-3000000', entry_price: MARKS[0], entry_funding: '0' }],
  })
  w.vault = null
  assert.deepEqual(await w.ask('getPerpAccount'), { settle: { ticker: 'USDC', decimals: 6, balance: '0' }, realized_pnl_usd: '0', btc_pledge: null, collateral: [], positions: [] })
  w.policy = { ...w.policy, settlement_assets: [] }
  await w.refused('getPerpAccount', undefined, 'SEQDEX_UNAVAILABLE')
  const forged = wallet({ vault: { ...vaultOf(), state: { ...STATE, realized_pnl_usd: '5' } } })
  await forged.refused('getPerpAccount', undefined, 'SEQDEX_FAILED')
})

test('the summary of an action is the dialog the provider shows, and holds nothing private', async () => {
  const alias = { dexFillPayLock: 'fillPayLock', dexSwapConfidentialBtc: 'fillConfidentialBtcSwap', placePerpOrder: 'submitPerpOrder' }
  for (const method of SIGNS) {
    const w = walletFor(method)
    const plan = await w.hooks[method].prepare({ origin: PAGE, method, params: ASKS[method] })
    assert.doesNotMatch(JSON.stringify(plan), PRIVATE)
    await w.ask(method)
    const summary = { page: PAGE, siteName: 'SeqDEX', assetMeta: (a) => a === USDC ? { ticker: 'USDC', precision: 6 } : { ticker: 'GOLD', precision: 2 }, params: plan.params, review: plan.review }
    for (const name of [method, alias[method] ?? method]) assert.deepEqual(formatSeqdexApproval(name, summary), w.shown[0], name)
    // It has no place for anything else, whoever puts it there.
    for (const extra of [{ pset: PSET }, { mnemonic: 'abandon abandon' }, { blinding_key: BLINDING }]) {
      assert.throws(() => formatSeqdexApproval(method, { ...summary, review: { ...plan.review, ...extra } }), { code: 'INVALID_PARAMS' })
    }
  }
  for (const name of ['getPerpAccount', 'getFeeCreditStatus', 'constructor', 'signPset', undefined]) assert.throws(() => formatSeqdexApproval(name, {}), /no approval/)
})

// BTC IN DEFAULT MODE LIVES ON THE BITCOIN ARK: native bitcoin, held in a Bark wallet of the same
// phrase on the Bitcoin ark the page names (window.SEQ_BTC_ARK: the ark server, reached over
// gRPC-web, and an Esplora server for testnet4). Never pegged: the coins are bitcoin on Bitcoin,
// and the holder can always take them on chain alone.
//
//   - Receiving: BTC that lands at the wallet's tb1 address and is confirmed is boarded by itself
//     (the page's own key signs the funding, one transaction from the address to the ark), shown
//     as arriving until the ark takes it; a Lightning invoice made in default mode is paid into
//     the ark directly.
//   - Sending: to an invoice, over Lightning from the ark; to an Ark address, inside the ark, in
//     seconds; to a Bitcoin address, out of the ark to the chain. When the ark cannot (too little
//     there, the server unreachable), the old way is taken.
//   - Trading: the BTC desk's hold invoices are paid from the ark (lightning(), the composer's
//     deps.btc), so a BTC-for-asset trade runs from ark BTC.
//
// Nothing here computes a fee or a coin: the wallet (btc-ark/worker.js) answers, and this module
// names the route, shows the answer, and holds what the wallet does by itself to the wallet's own
// ceilings, whatever the ark's server publishes (arkFeeWithin, arkPayHold). It has no DOM, so it
// runs under Node (btc-ark.test.mjs).

import { readPayCode } from './pay-code.js'

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
// A positive whole number of sats as a bigint, else null. Never throws.
const positive = (v) => (typeof v === 'bigint' ? (v > 0n ? v : null)
  : (Number.isSafeInteger(v) || typeof v === 'string') && /^[1-9]\d*$/.test(String(v)) ? BigInt(v) : null)
// A whole number of sats, zero included, as a bigint, else null. Never throws.
const whole = (v) => (typeof v === 'bigint' ? (v >= 0n ? v : null)
  : (Number.isSafeInteger(v) || typeof v === 'string') && /^(0|[1-9]\d*)$/.test(String(v)) ? BigInt(v) : null)

// Every string default mode shows for BTC here, in one place, so the words default mode never
// says can be checked against all of them (btc-ark.test.mjs; docs/DEFAULT_MODE.md).
export const BTC_WORDS = Object.freeze({
  arriving: (amount) => `${amount} BTC arriving`,
  review: (amount) => `Send ${amount} BTC?`,
  to: 'To', fee: 'Fee', noFee: 'No fees', send: 'Send', sending: 'Sending…',
  toInvoice: 'An invoice',
  toCode: 'A receive code',
  arrivesNow: 'It arrives in seconds.',
  arrivesBlock: 'It arrives after a Bitcoin block.',
  sent: (amount, secs) => `Sent ${amount} BTC (${secs} s).`,
  sentBlock: (amount) => `Sent ${amount} BTC. It arrives after a Bitcoin block.`,
  upTo: (amount) => `You can send up to ${amount} BTC this way now.`,
  fromAddress: 'From your Bitcoin address',
  fromInstant: 'From what you hold for instant payments',
  inTwo: 'Your Bitcoin address does not hold all of it, so the rest comes from what you hold for instant payments.',
  sentPart: (amount, why) => `Sent ${amount} BTC; the rest did not go out: ${why}. Send the rest again.`,
  failed: (why) => `Nothing was sent: ${why}`,
  // The ark's server refused the payment (arkRefused, #522): said in one sentence, never in the
  // server's words, with the way that still works.
  refusedLater: 'Nothing was sent: this payment could not go out just now. Try again in a few minutes.',
  refusedChain: (amount) => `Nothing was sent: this payment could not go out just now. Your Bitcoin address holds ${amount} BTC: a payment to an address of up to that goes from there.`,
  faucetLater: 'The faucet could not send BTC just now. Try again in a few minutes.',
  recvTitle: 'Receive BTC with an invoice',
  recvSub: 'Make an invoice for BTC. Once it is paid, the BTC is yours in seconds.',
  invoiceReady: (amount) => `Invoice ready. Share it to receive ${amount} BTC.`,
  received: (amount) => `Received ✓ ${amount} BTC.`,
  invoiceWait: 'Making the invoice…',
  amountHint: 'Amount in BTC (optional)',
  payTitle: 'Pay an invoice',
  paySub: 'Paste an invoice to pay it with your BTC.',
  paying: 'Paying…',
  paid: (amount, fee) => `Paid ✓ ${amount} BTC · fee ${fee} BTC`,
  // The payee holds the payment and has not taken it yet (a hold invoice): it is not paid until
  // they do, and comes back if they do not.
  payWaiting: 'On its way: waiting for the other side to accept it.',
  payCameBack: 'Not paid: the payment came back, and the BTC is in your balance again.',
  payUpTo: (amount) => `You can pay up to ${amount} BTC this way now.`,
  // An invoice above the most one payment may move this way now (the operator's limit, #525): a
  // bare invoice has no address to fall back to, so the payee is asked for one.
  payTooLarge: 'This invoice is more than can be paid in seconds now. Ask for a receive code or a Bitcoin address instead, and pay that from Send.',
  payHint: 'Paste an invoice',
  notBtc: (ticker) => `This invoice asks for ${ticker}. Only invoices for BTC are paid here.`,
  // When the ark refuses the wallet or stops answering and BTC there would soon need renewing,
  // the wallet moves it to the wallet's own Bitcoin address by itself (exitNoteOf).
  exitStarted: (amount, fee) => `The service holding ${amount} BTC for instant payments stopped renewing it, so it is moving to your Bitcoin address. Bitcoin network fees: about ${fee} BTC, paid from your Bitcoin address.`,
  exitMoving: (amount) => `Moving ${amount} BTC to your Bitcoin address, one Bitcoin block at a time.`,
  exitArrived: (amount, fee) => `${amount} BTC arrived at your Bitcoin address, moved there because the service holding it for instant payments stopped renewing it.` + (fee ? ` Bitcoin network fees: about ${fee} BTC.` : ''),
  exitNeedsFees: (amount, need) => `The service holding ${amount} BTC for instant payments stopped renewing it, and it needs renewing within a day. To move it to your Bitcoin address yourself, first receive about ${need} BTC at your Bitcoin address: it pays the Bitcoin network fees once confirmed.`,
  exitNotWorth: (amount) => `The service holding ${amount} BTC for instant payments stopped renewing it. Moving that out alone would cost more than it holds, so it stays there and is renewed once the service answers again.`,
  // The ark's server asked more than the wallet pays by itself (arkFeeWithin): to take BTC in from
  // the address, or to renew what it holds.
  boardFeeHeld: (amount, fee) => `The service for instant payments asked ${fee} BTC to take in ${amount} BTC, more than the wallet pays by itself, so that BTC stays at your Bitcoin address.`,
  // A renewal the wallet already paid (read from its own record).
  renewFeeHeld: (amount, fee) => `The service holding BTC for instant payments charged ${fee} BTC to renew ${amount} BTC, more than the wallet pays by itself, so the wallet no longer renews it. To avoid that fee, send your BTC to your Bitcoin address.`,
  // A renewal refused before anything was signed or sent: the service asked for the fee, and nothing was charged.
  renewFeeAsked: (amount, fee) => `The service holding BTC for instant payments asked for ${fee} BTC to renew ${amount} BTC, more than the wallet pays by itself, so the wallet no longer renews it. To avoid that fee, send your BTC to your Bitcoin address.`,
})

// What default mode says about a coin leaving the Ark alone, from the wallet's answer to
// `exit_auto` (`r`), what it holds leaving (`pendingSats`), and the cost and amount the last start
// priced (`lastCost`, `lastAmount`, sats). `fmt(sats)` formats a BTC amount. -> { kind, text } or null.
export function exitNoteOf (r, { pendingSats = 0n, lastCost = null, lastAmount = null, fmt = fmtBtc } = {}) {
  if (!r) return null
  const claimed = r.progress && r.progress.claimed
  if (claimed) return { kind: 'arrived', text: BTC_WORDS.exitArrived(fmt(big(claimed.amount)), lastCost != null ? fmt(big(lastCost)) : null) }
  if (r.action === 'started' && r.started) return { kind: 'started', text: BTC_WORDS.exitStarted(fmt(big(r.started.amount)), fmt(big(r.started.cost))) }
  if (leaving(r)) {
    const amount = big(pendingSats) > 0n ? big(pendingSats) : big(lastAmount)
    if (amount > 0n) return { kind: 'moving', text: BTC_WORDS.exitMoving(fmt(amount)) }
  }
  if (r.action === 'cannot_start') {
    const need = r.needed != null ? big(r.needed) - big(r.available) : null
    if (need != null && need > 0n) return { kind: 'needs', text: BTC_WORDS.exitNeedsFees(fmt(big(r.amount)), fmt(need)) }
    return null
  }
  const small = (r.not_worth || []).reduce((n, c) => n + big(c.amount), 0n)
  if (r.ark && r.ark !== 'answering' && small > 0n) return { kind: 'not-worth', text: BTC_WORDS.exitNotWorth(fmt(small)) }
  return null
}

// Whether a coin is still on its way out (a claim already sent is not).
const LEAVING = ['starting', 'on_its_way', 'waiting_out_its_delay', 'claimable']
export function leaving (r) {
  return !!(r && r.progress && (r.progress.exits || []).some((e) => LEAVING.includes(e.state)))
}

// A BTC amount from sats, as the page shows BTC: eight decimals, trailing zeros dropped.
export function fmtBtc (sats) {
  const n = big(sats), neg = n < 0n, a = neg ? -n : n
  const frac = (a % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '')
  return (neg ? '-' : '') + (a / 100_000_000n).toString() + (frac ? '.' + frac : '')
}

// How often default mode asks the wallet whether a coin must leave the Ark alone (`exit_auto`),
// and how often while one is leaving.
export const EXIT_CHECK_MS = 5 * 60_000
export const EXIT_MOVING_MS = 60_000

// How long a worker request may take before the page stops waiting on it (a payment waits for
// its route; everything else answers in seconds).
export const RUN_TIMEOUT_MS = 90_000
// The history read that only adds a paid receive's net and fee: never worth holding "paid" back for.
export const RECEIVE_HISTORY_TIMEOUT_MS = 5_000
export const PAY_TIMEOUT_MS = 180_000
// How often the balance is read again while the page is open (the wallet's own store: cheap), and
// how often the wallet is asked to sync with its server and the chain besides its daemon.
export const REFRESH_MS = 3_000
export const SYNC_MS = 30_000
// How often the wallet asks its server what the phrase's other wallets did (`catch_up`: the coins
// they made or received, and the coins of this store they spent; and the boards the phrase's own
// Bitcoin coins funded that no wallet registered, found on the chain), besides once at each open.
// A browser that opened the phrase before another one boarded or was paid learns of it this way,
// and so does one restored after the browser that boarded lost its data.
export const CATCH_UP_MS = 5 * 60_000
// The least a board leaves the on-chain fee and the ark's board fee, over the ark's own least.
export const BOARD_MARGIN_SATS = 1_000n
// testnet4's fee floor for the board's funding (sat/vB).
export const BOARD_FEERATE = 2
// P2WPKH dust threshold (sats): a board keeping an exit reserve always leaves change above this so
// the funding transaction creates a change output at the wallet's own Bitcoin address.
export const BTC_DUST_SATS = 294n
// Confirmed BTC kept at the wallet's Bitcoin address so unilateral exits can pay their CPFP anchor
// fees if the ark refuses or stops answering (#450). One coin in a round of 64 takes about 1,700 vB
// to exit (bark-wasm exit.rs); one freshly boarded coin adds about 350 vB (exit tx + CPFP child).
// A 20% headroom covers P2WPKH-vs-P2TR child weight and modest fee movement.
export const EXIT_RESERVE_VBYTES = 1_700n
export const EXIT_RESERVE_BOARD_VBYTES = 350n
export const EXIT_RESERVE_FLOOR_SATS = 1_000n

// The most the ark's server is paid for a board or a renewal the wallet makes by itself, whatever
// fees it publishes: a share of what is boarded or renewed (ARK_FEE_MOST_PPM), never less than
// ARK_FEE_FLOOR_SATS (a base fee on a small coin) nor more than ARK_FEE_MOST_SATS. The testnet ark
// charges a board the larger of 330 sat and 100 sat plus 0.1%, and a renewal 150 sat plus 0.8% at
// most, well inside it.
export const ARK_FEE_MOST_PPM = 10_000n
export const ARK_FEE_MOST_BPS = ARK_FEE_MOST_PPM / 100n
export const ARK_FEE_FLOOR_SATS = 1_000n
export const ARK_FEE_MOST_SATS = 100_000n
export const ARK_FEE_LIMIT = Object.freeze({
  bps: Number(ARK_FEE_MOST_BPS),
  floor_sats: Number(ARK_FEE_FLOOR_SATS),
  cap_sats: Number(ARK_FEE_MOST_SATS),
})
// The most a board or renewal of `amount` sats may cost: rounded up to a whole sat, matching
// bark-wasm's `min(cap_sats, max(floor_sats, ceil(amount * bps / 10000)))`. -> sats
export function arkFeeMost (amount) {
  const a = whole(amount) ?? 0n
  const share = (a * ARK_FEE_MOST_BPS + 9_999n) / 10_000n
  const most = share > ARK_FEE_FLOOR_SATS ? share : ARK_FEE_FLOOR_SATS
  return most < ARK_FEE_MOST_SATS ? most : ARK_FEE_MOST_SATS
}
// Whether `fee` (the server's figure, sats) is one the wallet pays by itself for `amount`: a whole
// number within arkFeeMost. A fee it cannot read is not.
export function arkFeeWithin (fee, amount) {
  const f = whole(fee)
  return f != null && whole(amount) != null && f <= arkFeeMost(amount)
}

// The most blocks a payment from the ark may lock the wallet's own coins to its server. The
// server's HTLC-send expiry delta is read from the fee quote or the ark's info (258 on the testnet
// ark). The payment is refused when that delta is missing or longer than this, and when the onward
// route is longer than the delta. Nothing is substituted for a delta the wallet was not given.
export const ARK_HTLC_SEND_MOST_BLOCKS = 288
// How long a payment from the ark can keep its preimage from the wallet, in blocks: the wallet's
// own HTLC to the server (its HTLC-send expiry delta; the onward route, `max_route_delay`, is that
// less the server's own margin) and the exit delay in which the wallet forces the preimage onto
// the chain after it. A purchase paid this way sizes the lock of what it buys on this, never on
// the onward route alone. `info` is the wallet's `info`, `fee` its `pay_fee` answer.
// -> blocks, or null when the ark's figures allow no payment the wallet can bound.
export function arkPayHold (info, fee = null) {
  const exit = Number(info && info.vtxo_exit_delta)
  if (!Number.isSafeInteger(exit) || exit <= 0) return null
  const route = Number((fee && fee.max_route_delay) ?? (info && info.max_route_delay) ?? 0)
  const published = (fee && fee.htlc_send_expiry_delta) ?? (info && info.htlc_send_expiry_delta)
  const send = Number(published)
  if (published == null || !Number.isSafeInteger(route) || route < 0 || !Number.isSafeInteger(send) || send <= 0) return null
  if (send > ARK_HTLC_SEND_MOST_BLOCKS || route > send) return null
  return send + exit
}

// What each renewal the wallet made cost, from its own record (`movements`, the `history` answer):
// a round's refresh, its fee, and what it renewed. What it renewed is the renewal's amount in
// `scheduled` (schedule_refreshes' answer) when it is one of those, else its coins in `coins`
// (the `coins` answer's list): those renewed while still listed, else those it made, its fee added.
// Renewals in `seen` (movement ids), failed or cancelled ones, and those whose amount cannot be
// told are left out. -> [{ id, fee, amount }] in sats
export function renewalCosts (movements, { scheduled = [], coins = [], seen = new Set() } = {}) {
  const key = (ids) => ids.map(String).sort().join(',')
  const groups = new Map((scheduled || []).filter((g) => g && Array.isArray(g.vtxos)).map((g) => [key(g.vtxos), whole(g.amount)]))
  const listed = new Map((coins || []).filter((c) => c && c.id != null).map((c) => [String(c.id), whole(c.amount)]))
  const sum = (ids) => {
    let n = 0n
    for (const id of ids) { const v = listed.get(String(id)); if (v == null) return null; n += v }
    return ids.length ? n : null
  }
  const out = []
  for (const m of Array.isArray(movements) ? movements : []) {
    if (!m || typeof m !== 'object' || !m.subsystem || m.subsystem.name !== 'bark.round' || m.subsystem.kind !== 'refresh') continue
    if (m.status === 'failed' || m.status === 'canceled') continue
    const id = String(m.id ?? '')
    const fee = whole(m.offchain_fee)
    if (!id || seen.has(id) || fee == null) continue
    const ins = Array.isArray(m.input_vtxos) ? m.input_vtxos : []
    let amount = (ins.length ? groups.get(key(ins)) : null) ?? sum(ins)
    if (amount == null) {
      const made = sum(Array.isArray(m.output_vtxos) ? m.output_vtxos : [])
      if (made != null) amount = made + fee
    }
    if (amount == null || amount <= 0n) continue
    out.push({ id, fee, amount })
  }
  return out
}

// The page's Bitcoin ark, as configured, or null when it names none (or names it wrongly).
export function arkConfig (cfg) {
  if (!cfg || typeof cfg !== 'object') return null
  const { server, esplora, network } = cfg
  if (typeof server !== 'string' || !/^https?:\/\//.test(server)) return null
  if (typeof esplora !== 'string' || !/^https?:\/\//.test(esplora)) return null
  if (!['testnet4', 'signet', 'regtest', 'bitcoin'].includes(network)) return null
  // A plain http server can publish any fee schedule and any lock. Only regtest may use one.
  if (network !== 'regtest' && !/^https:\/\//.test(server)) return null
  // `towers`: the Bitcoin ark watchtowers the wallet may deposit its coins with (their base URLs);
  // `tower_deposits`: whether it does. Off unless set: the wallet still asks the plan, so a coin a
  // tower already holds is never given a scheduled renewal too (towerPass).
  const towers = Array.isArray(cfg.towers) ? cfg.towers.filter((u) => typeof u === 'string' && /^https?:\/\//.test(u)).map((u) => u.replace(/\/+$/, '')) : []
  return { server: server.replace(/\/+$/, ''), esplora: esplora.replace(/\/+$/, ''), network, towers, towerDeposits: cfg.tower_deposits === true }
}

// The coins `schedule_refreshes` must leave out after a tower pass: those a tower holds a deposit
// for (`covered`), and those whose deposit a tower accepted in this pass (`accepted`, coin ids).
// A coin the plan meant for a deposit that no tower took is renewed as any other: a coin gets
// either a tower or a scheduled renewal, never both, and never neither.
export function towerExcept (plan, accepted = []) {
  const ids = new Set(accepted)
  for (const c of (plan && plan.covered) || []) if (c && c.vtxo) ids.add(String(c.vtxo))
  return [...ids]
}

// Where a BTC payment to `text` goes: 'invoice' (a Bitcoin Lightning invoice), 'ark' (an Ark
// address), 'chain' (a Bitcoin address), or null. `decode` is bolt11.js decodeBolt11.
export function routeOf (text, decode) {
  return destination(text, decode)?.route ?? null
}

// The route and the destination a BTC payment to `text` takes: a receive code (pay-code.js) is
// paid at its Ark address when it has one, else at its address. -> { route, dest } or null.
export function destination (text, decode) {
  let s = String(text || '').trim()
  if (/^bitcoin:/i.test(s)) {
    let c = null
    try { c = readPayCode(s) } catch { return null }
    if (!c) return null
    s = c.ark || c.address || ''
  }
  const r = bareRoute(s, decode)
  return r ? { route: r, dest: s.replace(/^lightning:/i, '') } : null
}

function bareRoute (s, decode) {
  if (!s) return null
  if (/^(lightning:)?ln(tb|bc|bcrt|tbs)[0-9a-z]+$/i.test(s)) {
    const d = decode ? decode(s.replace(/^lightning:/i, '')) : null
    return d && d.ok && d.chain === 'btc' ? 'invoice' : null
  }
  if (/^t?ark1[02-9ac-hj-np-z]{20,}$/i.test(s)) return 'ark'
  if (/^(tb1|bc1|bcrt1)[02-9ac-hj-np-z]{8,}$/i.test(s) || /^[mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s)) return 'chain'
  return null
}

// Whether an error is the ark's server refusing or failing a request (its gRPC status, passed on by
// the wallet as "An error occurred while communicating with the server: code: '…', message: …", or
// a send-expiry / lock refusal when the ark's figures exceed what the wallet allows), rather than
// something the page itself can say more about. Default mode then says BTC_WORDS' refusal, never
// the server's text.
export function arkRefused (message) {
  return /communicating with the server|code: '[^']+', message:|bad user input|status: (Unavailable|Internal|Unknown|InvalidArgument|FailedPrecondition)|transport error|refused: (?:a payment from the ark (?:could|may)|the ark did not name a send expiry|the payment names no (?:send expiry|lock bound)|the wallet's own ark htlc coins would stay locked)|'max_send_expiry' is not a positive whole number/i.test(String(message || ''))
}

// One figure from the wallet's balance: everything it holds in the ark, spendable or on its way.
export function arkFigures (b) {
  if (!b) return { total: 0n, spendable: 0n, arriving: 0n, claimable: 0n }
  const spendable = big(b.spendable)
  const arriving = big(b.pending_board) + big(b.claimable_lightning_receive) + big(b.pending_in_round)
  return { total: big(b.total), spendable, arriving, claimable: big(b.claimable_lightning_receive) }
}

// How a payment of `sats` is split between where it is paid from first (`firstCap`, the most it
// can send there, its fee off) and second (`secondCap`): all from the first when it covers it,
// else what the first holds and the rest from the second. A part is never under `dust`: the
// second's part is raised to it, out of the first's. -> [first, second], or null when the two
// together fall short.
export function splitPay (sats, firstCap, secondCap, dust = 0n) {
  const s = big(sats), f = big(firstCap) > 0n ? big(firstCap) : 0n, c = big(secondCap) > 0n ? big(secondCap) : 0n, d = big(dust)
  if (s <= 0n) return null
  if (s <= f) return [s, 0n]
  let a = f, b = s - f
  if (b < d) { b = d; a = s - d }
  if (a < d) { a = 0n; b = s }
  return b <= c ? [a, b] : null
}

const rateOf = (v) => {
  const p = positive(v)
  if (p != null) return p
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return BigInt(Math.ceil(v))
  return null
}

// Confirmed sats kept at the wallet's Bitcoin address for unilateral-exit CPFP fees (#450), from
// bark-wasm's `exit_estimate` answer (`est`, or null when unavailable). Always returns a positive
// reserve well above dust: at least one round coin (~1,700 vB at max(fast fee rate, feerate)) plus
// 20% headroom, or the estimated exit broadcast fees of existing coins (rescaled upward to the
// floored rate when `est.fee_rate < feerate`) plus one newly boarded coin (~350 vB) plus 20%
// headroom, whichever is larger.
export function exitReserve (est, feerate = BOARD_FEERATE) {
  const floorRate = rateOf(feerate) ?? BigInt(BOARD_FEERATE)
  const rawRate = est && est.fee_rate
  const estRate = rateOf(rawRate)
  const rate = estRate != null && estRate > floorRate ? estRate : floorRate
  let existing = whole(est && est.worth && est.worth.fees)
  if (existing == null) existing = whole(est && est.worth && est.worth.cost)
  if (existing == null && est && Array.isArray(est.coins)) {
    let sum = 0n
    for (const c of est.coins) {
      if (c && c.worth) sum += whole(c.cost) ?? 0n
    }
    existing = sum
  }
  // When est.fee_rate is below the effective floor rate, rescale existing fees upward to `rate`
  // (using a conservative floor-rounded rational denominator for fractional numeric rates so we
  // never underestimate the fee needed if the mempool moves up to `floorRate`).
  if (existing != null && existing > 0n && estRate != null) {
    if (typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate > 0 && !Number.isInteger(rawRate)) {
      if (rawRate < Number(rate)) {
        let scale = 1000n
        while (rawRate * Number(scale) < 1 && scale < 10n ** 18n) scale *= 1000n
        const denom = BigInt(Math.max(1, Math.floor(rawRate * Number(scale))))
        existing = (existing * rate * scale + denom - 1n) / denom
      }
    } else if (rate > estRate) {
      existing = (existing * rate + estRate - 1n) / estRate
    }
  }
  const floor = EXIT_RESERVE_VBYTES * rate
  const base = existing != null && existing > 0n ? existing + EXIT_RESERVE_BOARD_VBYTES * rate : 0n
  const raw = base > floor ? base : floor
  const padded = raw + (raw + 4n) / 5n
  return padded > EXIT_RESERVE_FLOOR_SATS ? padded : EXIT_RESERVE_FLOOR_SATS
}

// Whether `est` is a complete `exit_estimate` answer safe to size an exit reserve from: requires a
// positive fee rate, valid coins/worth fields (never accepting malformed fees/coins or missing
// boolean worth classifications), and no coin whose exit failed to price (only dust / too-small
// coins may omit a cost).
export function exitEstimateUsable (est) {
  if (!est || typeof est !== 'object') return false
  if (rateOf(est.fee_rate) == null) return false
  if (typeof est.fee_rate === 'number' && est.fee_rate < 1e-9) return false
  if (est.coins !== undefined && est.coins !== null && !Array.isArray(est.coins)) return false
  const hasCoins = Array.isArray(est.coins)
  const hasWorth = est.worth != null && typeof est.worth === 'object'
  if (!hasCoins && !hasWorth) return false
  if (est.worth != null) {
    if (!hasWorth) return false
    if (est.worth.fees !== undefined && est.worth.fees !== null && whole(est.worth.fees) == null) return false
    if (est.worth.cost !== undefined && est.worth.cost !== null && whole(est.worth.cost) == null) return false
    if (whole(est.worth.fees) == null && whole(est.worth.cost) == null) return false
  }
  if (hasCoins) {
    for (const c of est.coins) {
      if (!c || typeof c !== 'object') return false
      if (typeof c.worth !== 'boolean') return false
      const why = String(c.why_not || '')
      if (/cannot be priced/i.test(why)) return false
      const cost = whole(c.cost)
      if (c.worth && cost == null) return false
      if (cost == null && !/too small/i.test(why)) return false
    }
  }
  return true
}

// What a board of the confirmed coins `utxos` (each { value }) carries: what is left after the
// funding's fee at `feerate` (one P2WPKH input each, one taproot output, plus a P2WPKH change
// output when `reserve > 0`), the exit `reserve`, and the ark's board fee, or null when that is
// below the ark's least board. `cap`, when set, is the most it carries (the page's limit,
// ark-limits.js); the coins left over come back as change. -> { amount, chainFee, inputs } or null.
export function boardAmount (utxos, info, boardFee, feerate = BOARD_FEERATE, cap = null, reserve = 0n) {
  const conf = (utxos || []).filter((u) => u && u.confirmed !== false)
  if (!conf.length || !info) return null
  const sum = conf.reduce((n, u) => n + big(u.value), 0n)
  const res = big(reserve)
  const keep = res > 0n ? (res > BTC_DUST_SATS ? res : BTC_DUST_SATS + 1n) : 0n
  const vbytes = BigInt(Math.ceil(10.75 + 68 * conf.length + 43 + (keep > 0n ? 31 : 0)))
  const chainFee = vbytes * BigInt(feerate)
  let amount = sum - chainFee - keep
  const min = big(info.min_board_sat) + big(boardFee) + BOARD_MARGIN_SATS
  if (cap != null && amount > big(cap)) amount = big(cap)
  const max = info.max_vtxo_sat != null ? big(info.max_vtxo_sat) : null
  if (max != null && amount > max) amount = max
  if (amount < min) return null
  return { amount, chainFee, inputs: conf.length }
}

// Plans a board of confirmed `utxos` while keeping `reserve` sats at the wallet's Bitcoin address:
// when a reserve-sized confirmed UTXO (between `reserve` and `2 * reserve`, and not boardable alone)
// already exists alongside other confirmed UTXOs that can board on their own, keeps that UTXO
// untouched so confirmed exit funding never drops to 0 while the board confirms. Otherwise (first
// board, or when the required reserve grew past any existing UTXO) spends all confirmed UTXOs to
// produce a single clean change output of at least `reserve` (> dust), avoiding UTXO fragmentation
// and multi-input CPFP overhead at exit time (at the tradeoff of 1 block of change confirmation).
export function selectBoardPlan (utxos, info, boardFee, feerate = BOARD_FEERATE, cap = null, reserve = 0n) {
  const conf = (utxos || []).filter((u) => u && u.confirmed !== false)
  if (!conf.length || !info) return null
  const res = big(reserve)
  const keep = res > 0n ? (res > BTC_DUST_SATS ? res : BTC_DUST_SATS + 1n) : 0n
  if (keep > 0n && conf.length >= 2) {
    let keptIdx = -1, keptVal = null
    for (let i = 0; i < conf.length; i++) {
      const v = big(conf[i].value)
      if (v >= keep && v <= keep * 2n && (keptVal == null || v < keptVal)) {
        if (boardAmount([conf[i]], info, boardFee, feerate, cap, keep) == null) {
          keptIdx = i
          keptVal = v
        }
      }
    }
    if (keptIdx >= 0) {
      const rest = conf.filter((_, i) => i !== keptIdx)
      const plan = boardAmount(rest, info, boardFee, feerate, cap, 0n)
      if (plan) return { ...plan, utxos: rest, reserve: 0n, kept: conf[keptIdx] }
    }
  }
  const plan = boardAmount(conf, info, boardFee, feerate, cap, keep)
  if (!plan) return null
  return { ...plan, utxos: conf, reserve: keep, kept: null }
}

// A board the page just put on the network spends its coins `hold.inputs` ('txid:vout') and may
// leave `hold.change` ({ txid, vout, value, address }) at its change address. The ark counts the
// board as arriving at once, while a read of an address can lag the broadcast by up to a minute.
// So an address the board touched is figured from its own coin list (`utxos`, each { txid, vout,
// value }), less the board's inputs still listed, plus its change not listed yet: the same answer
// whether that read has seen the board or not, so the board is counted once (#533).
export function heldBesideBoard (utxos, hold, address) {
  const listed = new Set()
  let held = 0n
  for (const u of utxos || []) {
    const op = u.txid + ':' + u.vout
    listed.add(op)
    if (!hold || !hold.inputs.has(op)) held += big(u.value)
  }
  const c = hold && hold.change
  if (c && c.address === address && !listed.has(c.txid + ':' + c.vout)) held += big(c.value)
  return held
}
// Whether the lists of the addresses a board touched (`lists`: address -> coins) show it whole:
// none of its inputs listed, and its change, if any, listed. The hold can then end.
export function boardSeen (lists, hold) {
  if (!hold) return true
  let changeSeen = !hold.change
  for (const [, utxos] of lists) {
    for (const u of utxos || []) {
      const op = u.txid + ':' + u.vout
      if (hold.inputs.has(op)) return false
      if (hold.change && op === hold.change.txid + ':' + hold.change.vout) changeSeen = true
    }
  }
  return changeSeen
}

// The wallet in its worker, and what the page does with it.
//
// deps:
//   makeWorker()            a new Worker running btc-ark/worker.js (module type)
//   mnemonic()              the page's phrase
//   config                  arkConfig(window.SEQ_BTC_ARK)
//   decode(bolt11)          bolt11.js decodeBolt11
//   onChange()              called when the balance changes
//   log(...)
//   fmt(sats)               formats a BTC amount for exitNote() (fmtBtc by default)
//   store                   { get(key), set(key, value) }: where the cost of a leaving coin and the
//                           deposits the towers hold are kept across reloads (none by default)
//   fetch                   for the towers (the global fetch by default)
export function mountBtcArk ({ makeWorker, mnemonic, config, decode, onChange = () => {}, log = () => {}, now = () => Date.now(), fmt = fmtBtc, store = null, fetch: fetchFn = (...a) => fetch(...a) }) {
  let worker = null, seq = 0, opened = null, isOpen = false, figures = arkFigures(null), info = null, timer = null, read = false
  const waiting = new Map()

  function call (op, args, timeout = RUN_TIMEOUT_MS) {
    if (!worker) {
      worker = makeWorker()
      worker.onmessage = (ev) => {
        const { id, ok, value, error } = ev.data || {}
        const w = waiting.get(id); if (!w) return
        waiting.delete(id); clearTimeout(w.t)
        if (ok) w.resolve(value)
        else {
          const err = new Error((error && error.message) || 'the wallet refused')
          if (error && error.refusal && typeof error.refusal === 'object') err.refusal = error.refusal
          w.reject(err)
        }
      }
    }
    const id = ++seq
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { waiting.delete(id); reject(new Error('the wallet did not answer in time')) }, timeout)
      waiting.set(id, { resolve, reject, t })
      worker.postMessage({ id, op, args })
    })
  }
  const run = (command, args = {}, timeout) => call('run', { command, args }, timeout)

  // The other wallets of the phrase, caught up from the server; the figure follows.
  function catchUp () {
    const t0 = now()
    return run('catch_up', {}, PAY_TIMEOUT_MS)
      .then((r) => {
        const got = (r && r.recovered) || [], gone = (r && r.spent_elsewhere) || []
        log('[btc ark] caught up in', now() - t0, 'ms:', got.length, 'coin(s) taken in (', (r && r.recovered_sat) || '0', 'sat),', gone.length, 'spent elsewhere')
        // Boards no wallet of the phrase registered, found on the chain (a browser whose data was
        // lost before its board's confirmations): each taken in, or why not.
        const boards = r && r.boards
        if (Array.isArray(boards)) for (const b of boards) log('[btc ark] board on the chain', b.funding, b.amount, 'sat:', b.outcome)
        else if (boards && boards.error) log('[btc ark] boards on the chain:', boards.error)
        return refresh()
      })
      .catch((e) => log('[btc ark] catch up:', e && e.message))
  }

  // A coin left past its expiry is swept by the server's watchman. Bark's server still takes it in
  // a round when the wallet refreshes it later, but by its own choice, so the wallet has its coins
  // renewed before they expire, whether or not the page is open. When it opens and after
  // each sync it schedules, for every coin that has none yet, a renewal the server runs by
  // itself shortly before the coin's expiry (`schedule_refreshes`), and the wallet takes the
  // renewed coin in at its next sync. Then Bark's own refresh renews, in the server's next round,
  // a coin that is due and has no renewal scheduled (`refresh`), an expired one included. One
  // pass at a time; nothing is renewed when nothing is due.
  //
  // The wallet prices each renewal before it commits (`fee_limit`), and each pass also reads what
  // renewals already cost from the wallet's own record (renewalCosts) before it asks for another.
  // One above the wallet's ceiling (arkFeeWithin) holds every renewal, a coin that is due included,
  // across reloads (`btcArk.renewHeld`): paying it would hand the same fee over again. Default mode
  // says so (feeNote) and the coins are sent to the Bitcoin address instead. What is due is renewed
  // before anything later is scheduled, and any refusal, error, or timeout on `refresh` stops the
  // pass before `schedule_refreshes`. So does an offboard in that answer that did not succeed: a fee
  // refusal holds every later renewal, and any other error stops the pass without a hold. A record
  // that cannot be read stops the pass the same way: nothing is renewed and nothing is scheduled.
  // A refusal whose record could not be read afterwards keeps its hold until that record is read
  // and a later renewal is newer than it (`boundaryPending`). Movements already judged stay judged
  // (`btcArk.renewSeen`, oldest evicted first), and ending a hold records a cleared watermark
  // (`btcArk.renewCleared`) so ancient movements rotated out of `renewSeen` cannot re-trigger it.
  let renewing = null
  function renewDue () {
    if (!isOpen || renewing) return renewing || Promise.resolve(null)
    const t0 = now()
    renewing = (async () => {
      const except = await towerPass()
      // Read even while renewals are held: a later one within the ceiling ends the hold. One
      // already judged does not set it again, and nothing is renewed until the hold has ended.
      // A record that cannot be read ends the pass: nothing is renewed and nothing is scheduled.
      const verdict = await judgeRenewals(null, null)
      if (!verdict.ok) return null
      let s = null, r = null
      if (!verdict.held) {
        let refreshErr = null
        try {
          r = await run('refresh', { fee_limit: ARK_FEE_LIMIT }, PAY_TIMEOUT_MS)
          if (r && r.refreshed) log('[btc ark] renewed', r.refreshed, 'coin(s) near their expiry in', now() - t0, 'ms')
        } catch (e) {
          refreshErr = e
          log('[btc ark] renewing coins near their expiry:', e && e.message)
          if (e && e.refusal) holdFromRefusal(e.refusal, verdict.moves)
        }
        const offRefused = offboardRefusalOf(r)
        const offErrored = offboardErrored(r)
        if (offRefused) holdFromRefusal(offRefused, verdict.moves)
        // Never fall through to schedule_refreshes once refresh threw, timed out, refused, or
        // reported an offboard that did not succeed.
        if (refreshErr || offRefused || offErrored) {
          const kept = (refreshErr && refreshErr.refusal) || offRefused || null
          const judged = await judgeRenewals(null, r, kept ? { keepRefusal: kept } : undefined)
          // The hold still names the record from before this refresh. A renewal this same call made
          // must not end it once the record can be read: the boundary is taken from that read first.
          if (!judged.ok && kept && renewHeld) holdRenewals({ ...renewHeld, boundaryPending: true })
          await refresh().catch(() => {})
          return r
        }
        if (r && r.refreshed) {
          const after = await judgeRenewals(null, r)
          if (!after.ok || after.held) { await refresh(); return r }
        }
      }
      // A fee just found over the ceiling schedules nothing: a scheduled renewal cannot be taken back.
      if (!renewHeld) {
        try {
          s = await run('schedule_refreshes', { except, fee_limit: ARK_FEE_LIMIT }, PAY_TIMEOUT_MS)
          const n = ((s && s.scheduled) || []).reduce((k, g) => k + ((g.vtxos && g.vtxos.length) || 0), 0)
          if (n) log('[btc ark] renewal scheduled for', n, 'coin(s), heights', s.scheduled.map((g) => g.height).join(','))
        } catch (e) {
          log('[btc ark] scheduling renewals:', e && e.message)
          if (e && e.refusal) holdFromRefusal(e.refusal, lastMoves)
        }
        if (s && (s.scheduled || []).length) await judgeRenewals(s, null)
      }
      if (r && (r.refreshed || (r.offboarded && r.offboarded.length))) await refresh()
      return r
    })()
      .catch((e) => { log('[btc ark] renewing coins near their expiry:', e && e.message); return null })
      .finally(() => { renewing = null })
    return renewing
  }

  // The renewals' costs, judged once each (`judged`, movement ids, kept across reloads).
  // -> { ok, held, unreadable }. ok is false when the record could not be read: the hold is left
  // as it was, and the pass renews and schedules nothing.
  const RENEW_HELD_KEY = 'btcArk.renewHeld'
  const RENEW_SEEN_KEY = 'btcArk.renewSeen'
  const RENEW_CLEARED_KEY = 'btcArk.renewCleared'
  const RENEW_SEEN_MOST = 200
  let seenIds = [], lastMoves = null
  try {
    const v = JSON.parse((store && store.get(RENEW_SEEN_KEY)) || '[]')
    if (Array.isArray(v)) {
      const uniq = [], have = new Set()
      for (let i = v.length - 1; i >= 0 && uniq.length < RENEW_SEEN_MOST; i--) {
        const s = String(v[i] || '')
        if (s && !have.has(s)) { have.add(s); uniq.push(s) }
      }
      seenIds = uniq.reverse()
    }
  } catch { seenIds = [] }
  const judged = new Set(seenIds)
  const createdAt = (m) => {
    const at = Date.parse(m && m.time && m.time.created_at)
    return Number.isFinite(at) ? at : null
  }
  // Whether movement `a` is strictly newer than movement `b`. Time orders them when both name
  // one (with whole-number movement id breaking an equal timestamp); otherwise a whole-number
  // movement id does. Otherwise the order is not shown.
  function afterMove (a, b) {
    if (!a || !b) return false
    const ta = createdAt(a), tb = createdAt(b)
    if (ta != null && tb != null) {
      if (ta !== tb) return ta > tb
      const sa = whole(a.id), sb = whole(b.id)
      return sa != null && sb != null && sa > sb
    }
    if (ta != null || tb != null) return false
    const sa = whole(a.id), sb = whole(b.id)
    return sa != null && sb != null && sa > sb
  }
  // Bark's `history` lists newest movements first (`ORDER BY created_at DESC, id DESC`). Keep
  // `seenIds` ordered oldest-to-newest so trimming to `RENEW_SEEN_MOST` always evicts the oldest
  // movement IDs first and retains the newest ones.
  function remember (ids, moves = null) {
    const incoming = (ids || []).map((id) => String(id || '')).filter(Boolean)
    if (!incoming.length) return
    const wanted = new Set([...seenIds, ...incoming])
    let combined
    if (Array.isArray(moves) && moves.length) {
      const inMoves = moves.filter((m) => m && m.id != null && wanted.has(String(m.id)))
      const orderedMoves = [...inMoves].reverse().sort((a, b) => (afterMove(a, b) ? 1 : afterMove(b, a) ? -1 : 0))
      const inMovesSet = new Set()
      const orderedIds = []
      for (let i = orderedMoves.length - 1; i >= 0; i--) {
        const s = String(orderedMoves[i].id)
        if (!inMovesSet.has(s)) { inMovesSet.add(s); orderedIds.push(s) }
      }
      orderedIds.reverse()
      combined = [...seenIds.filter((s) => !inMovesSet.has(s)), ...orderedIds]
    } else {
      const fresh = [], added = new Set()
      for (const s of [...incoming].reverse()) {
        if (!judged.has(s) && !added.has(s)) { added.add(s); fresh.push(s) }
      }
      combined = [...seenIds, ...fresh]
    }
    const next = combined.slice(-RENEW_SEEN_MOST)
    if (next.length === seenIds.length && next.every((s, i) => s === seenIds[i])) return
    seenIds = next
    judged.clear()
    for (const s of seenIds) judged.add(s)
    try { if (store) store.set(RENEW_SEEN_KEY, JSON.stringify(seenIds)) } catch {}
  }
  // When the renewal the hold names was made, so only a strictly later one can end the hold.
  // `at` is its created_at in milliseconds; `seq` is its movement id when that id is a whole
  // number (the wallet's ids count up). A hold with neither cannot be shown to have ended.
  function readHeld (raw) {
    try {
      const v = JSON.parse(raw || 'null')
      if (!v || whole(v.amount) == null) return null
      const fee = whole(v.fee)
      const ceiling = whole(v.ceiling)
      if (fee == null && !(v.fee === null && ceiling != null)) return null
      const h = { fee: fee == null ? null : String(fee), amount: String(whole(v.amount)) }
      if (ceiling != null) h.ceiling = String(ceiling)
      if (typeof v.code === 'string' && v.code) h.code = v.code
      if (typeof v.what === 'string' && v.what) h.what = v.what
      if (v.preflight === true) h.preflight = true
      if (v.boundaryPending === true) h.boundaryPending = true
      if (v.id != null && String(v.id)) h.id = String(v.id)
      if (Number.isFinite(v.at)) h.at = v.at
      if (whole(v.seq) != null) h.seq = String(whole(v.seq))
      return h
    } catch { return null }
  }
  function readCleared (raw) {
    try {
      const v = JSON.parse(raw || 'null')
      if (!v || typeof v !== 'object') return null
      const out = {}
      if (Number.isFinite(v.clearedAt)) out.at = v.clearedAt
      else if (Number.isFinite(v.at)) out.at = v.at
      if (whole(v.clearedSeq) != null) out.seq = String(whole(v.clearedSeq))
      else if (whole(v.seq) != null) out.seq = String(whole(v.seq))
      return out.at != null || out.seq != null ? out : null
    } catch { return null }
  }
  let renewHeld = readHeld(store && store.get(RENEW_HELD_KEY))
  let renewCleared = readCleared(store && store.get(RENEW_CLEARED_KEY))
  function holdRenewals (v) {
    renewHeld = v
    try { if (store) store.set(RENEW_HELD_KEY, v ? JSON.stringify(v) : null) } catch {}
    try { onChange(figures) } catch {}
  }
  function saveCleared (marker) {
    if (!marker || (marker.at == null && marker.seq == null)) return
    const next = {}
    const prevAt = renewCleared && Number.isFinite(renewCleared.at) ? renewCleared.at : null
    const nextAt = Number.isFinite(marker.at) ? marker.at : null
    if (prevAt != null && nextAt != null) next.at = Math.max(prevAt, nextAt)
    else if (nextAt != null) next.at = nextAt
    else if (prevAt != null) next.at = prevAt
    const prevSeq = renewCleared && renewCleared.seq != null ? BigInt(renewCleared.seq) : null
    const nextSeq = marker.seq != null && whole(marker.seq) != null ? whole(marker.seq) : null
    if (prevSeq != null && nextSeq != null) next.seq = String(prevSeq > nextSeq ? prevSeq : nextSeq)
    else if (nextSeq != null) next.seq = String(nextSeq)
    else if (prevSeq != null) next.seq = String(prevSeq)
    renewCleared = next
    const stored = {}
    if (next.at != null) stored.clearedAt = next.at
    if (next.seq != null) stored.clearedSeq = next.seq
    try { if (store) store.set(RENEW_CLEARED_KEY, JSON.stringify(stored)) } catch {}
  }
  function markerOf (m) {
    if (!m) return {}
    const at = createdAt(m)
    const seq = whole(m.id)
    const out = {}
    if (m.id != null && String(m.id)) out.id = String(m.id)
    if (at != null) out.at = at
    if (seq != null) out.seq = String(seq)
    return out
  }
  function newestWatermark (moves) {
    if (!Array.isArray(moves)) return {}
    if (!moves.length) return { at: 0, seq: '0' }
    let maxAt = null, maxSeq = null
    for (const m of moves) {
      const at = createdAt(m)
      if (at != null && (maxAt == null || at > maxAt)) maxAt = at
      const seq = whole(m && m.id)
      if (seq != null && (maxSeq == null || seq > maxSeq)) maxSeq = seq
    }
    const out = {}
    if (maxAt != null) out.at = maxAt
    if (maxSeq != null) out.seq = String(maxSeq)
    return out
  }
  function offboardEntries (r) {
    return r && Array.isArray(r.offboarded) ? r.offboarded.filter((o) => o && typeof o === 'object') : []
  }
  function offboardRefusalOf (r) {
    const list = offboardEntries(r).map((o) => o.refused).filter((x) => x && typeof x === 'object')
    if (!list.length) return null
    return list.reduce((a, b) => {
      const fa = whole(a.fee), fb = whole(b.fee)
      if (fb == null) return b
      if (fa == null) return a
      return fb > fa ? b : a
    })
  }
  // An offboard that did not succeed and did not carry a fee refusal. The pass stops; no hold is set.
  function offboardErrored (r) {
    return offboardEntries(r).some((o) => o.error != null && o.error !== '' && !(o.refused && typeof o.refused === 'object'))
  }
  function holdFromRefusal (refusal, moves) {
    if (!refusal || typeof refusal !== 'object') return
    const fee = whole(refusal.fee)
    const amount = whole(refusal.amount) ?? 0n
    const ceiling = whole(refusal.ceiling) ?? arkFeeMost(amount)
    const marker = newestWatermark(moves)
    if (renewHeld) {
      if (Number.isFinite(renewHeld.at) && (!Number.isFinite(marker.at) || renewHeld.at > marker.at)) marker.at = renewHeld.at
      if (renewHeld.seq != null && (marker.seq == null || BigInt(renewHeld.seq) > BigInt(marker.seq))) marker.seq = renewHeld.seq
      if (renewHeld.id != null && marker.id == null) marker.id = renewHeld.id
    }
    const held = {
      fee: fee == null ? null : String(fee),
      amount: String(amount),
      ceiling: String(ceiling),
      preflight: true,
      ...(typeof refusal.code === 'string' && refusal.code ? { code: refusal.code } : {}),
      ...(typeof refusal.what === 'string' && refusal.what ? { what: refusal.what } : {}),
      ...marker,
    }
    log('[btc ark] a renewal was refused before commit (', held.what || 'renewal', '): fee', held.fee ?? 'unpriced', 'sat for', held.amount, 'sat, ceiling', held.ceiling, 'sat')
    holdRenewals(held)
  }
  // Whether `m` is strictly newer than the renewal the hold names.
  function afterHold (m, held) {
    if (!m || !held) return false
    if (Number.isFinite(held.at)) {
      const at = createdAt(m)
      if (at != null) {
        if (at !== held.at) return at > held.at
        const seq = whole(m.id)
        return held.seq != null && seq != null && seq > BigInt(held.seq)
      }
      if (held.at > 0) return false
    }
    const seq = whole(m.id)
    return held.seq != null && seq != null && seq > BigInt(held.seq)
  }
  // Whether `m` is proven to be at or before the watermark of an earlier cleared hold. When order
  // cannot be determined, returns false (fail-closed: an un-ordered over-ceiling movement holds).
  function beforeOrAtClear (m, cleared) {
    if (!m || !cleared) return false
    const at = createdAt(m)
    if (at != null && Number.isFinite(cleared.at)) {
      if (at !== cleared.at) return at <= cleared.at
      const seq = whole(m.id)
      if (seq != null && cleared.seq != null) return seq <= BigInt(cleared.seq)
      return true
    }
    const seq = whole(m.id)
    if (seq != null && cleared.seq != null) return seq <= BigInt(cleared.seq)
    return false
  }
  function verdict (moves = null) {
    return { ok: true, held: !!renewHeld, unreadable: false, moves }
  }
  function unreadable (why) {
    log('[btc ark] renewal costs:', why)
    return { ok: false, held: !!renewHeld, unreadable: true, moves: null }
  }
  async function judgeRenewals (s, r, { keepRefusal = null } = {}) {
    let moves
    try { moves = await run('history') } catch (e) { return unreadable(e && e.message) }
    if (!Array.isArray(moves)) return unreadable('the record could not be read')
    lastMoves = moves
    // A renewal already made is priced from what it renewed: the schedule when this pass made it,
    // otherwise the coins still listed or the ones it made. The coins have to be read too: a fee
    // that cannot be priced is not treated as one inside the ceiling.
    let listed
    try { listed = await run('coins') } catch (e) { return unreadable(e && e.message) }
    if (!listed || !Array.isArray(listed.coins)) return unreadable('the VTXOs could not be read')
    // A refusal whose post-call record could not be read still names the watermark from before that
    // call. The first record that can be read moves the watermark forward to it, and does not end
    // the hold: only a renewal strictly newer than that record can.
    if (renewHeld && renewHeld.boundaryPending) {
      const marker = newestWatermark(moves)
      const next = { ...renewHeld, boundaryPending: false }
      if (Number.isFinite(marker.at) && (!Number.isFinite(next.at) || marker.at > next.at)) next.at = marker.at
      if (marker.seq != null && (next.seq == null || BigInt(marker.seq) > BigInt(next.seq))) next.seq = String(marker.seq)
      holdRenewals(next)
    }
    const costs = renewalCosts(moves, { scheduled: s && s.scheduled, coins: listed.coins, seen: judged })
    const byId = (id) => moves.find((m) => m && String(m.id) === String(id))
    const over = costs.filter((c) => !arkFeeWithin(c.fee, c.amount) && !beforeOrAtClear(byId(c.id), renewCleared))
    if (over.length) {
      const worst = over.reduce((a, b) => (b.fee > a.fee ? b : a))
      let chosen = null
      for (const c of over) {
        const m = byId(c.id)
        if (m && (!chosen || afterMove(m, chosen))) chosen = m
      }
      // Keep the marker already stored when this pass's renewal is not strictly newer: an older
      // one must not move the hold backward, or a renewal between the two could end it.
      let marker = markerOf(chosen)
      if (renewHeld && (Number.isFinite(renewHeld.at) || renewHeld.seq != null) && !afterHold(chosen, renewHeld)) {
        marker = {}
        if (renewHeld.id != null) marker.id = renewHeld.id
        if (Number.isFinite(renewHeld.at)) marker.at = renewHeld.at
        if (renewHeld.seq != null) marker.seq = renewHeld.seq
      }
      log('[btc ark] a renewal cost', String(worst.fee), 'sat for', String(worst.amount), 'sat, more than the', String(arkFeeMost(worst.amount)), 'sat the wallet pays by itself: renewals are no longer scheduled')
      holdRenewals({ fee: String(worst.fee), amount: String(worst.amount), ceiling: String(arkFeeMost(worst.amount)), ...marker })
    }
    // A renewal inside the ceiling ends the hold only when it is strictly newer than the one the
    // hold names. An older one whose amount becomes readable later leaves the hold as it is.
    if (!keepRefusal && renewHeld) {
      let clearing = null
      for (const c of costs) {
        if (!arkFeeWithin(c.fee, c.amount)) continue
        const m = byId(c.id)
        if (afterHold(m, renewHeld) && (!clearing || afterMove(m, clearing))) clearing = m
      }
      if (clearing) {
        log('[btc ark] a renewal cost no more than the wallet pays by itself: renewals are scheduled again')
        saveCleared(markerOf(clearing))
        holdRenewals(null)
      }
    }
    if (keepRefusal && !over.length) holdFromRefusal(keepRefusal, moves)
    // After the hold is stored. Marking them seen first would drop an over-ceiling fee if the
    // page stopped between the two writes, and the next pass would never hold for it.
    remember(costs.map((c) => c.id), moves)
    return verdict(moves)
  }

  // Bitcoin ark watchtowers, before renewals are scheduled: the library's plan (`tower_plan`) says
  // which deposits to send, which to take back (a coin spent, or one left to its renewal), and which
  // coins a tower covers. Deposits are sent only when the config turns them on; withdrawals always,
  // so a deposit made once never outlives its coin. -> the coins to leave out of the renewals.
  const TOWERS_KEY = 'btcArk.towers'
  let lastPlan = null
  function keptDeposits () { try { const v = JSON.parse((store && store.get(TOWERS_KEY)) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }
  function keepDeposits (l) { try { if (store) store.set(TOWERS_KEY, l.length ? JSON.stringify(l) : null) } catch {} }
  async function towerPass () {
    let kept = keptDeposits()
    try {
      const on = !!(config && config.towerDeposits)
      const towers = []
      if (on) {
        for (const url of config.towers || []) {
          try { const r = await fetchFn(url + '/v1/info'); if (r.ok) towers.push({ url, info: await r.json() }) } catch (e) { log('[btc ark] tower', url, e && e.message) }
        }
      }
      const plan = await run('tower_plan', { towers, deposited: kept }, PAY_TIMEOUT_MS)
      lastPlan = plan
      log('[btc ark] tower plan:', (plan.covered || []).length, 'covered,', (plan.uncovered || []).length, 'not covered,', (plan.not_worth || []).length, 'not worth it,', on ? 'deposits on' : 'deposits off')
      const accepted = []
      if (on) {
        for (const d of plan.deposit || []) {
          try {
            const r = await fetchFn(d.tower + '/v1/deposit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d.body) })
            if (r.ok) { accepted.push(String(d.vtxo)); kept.push({ tower: d.tower, vtxo: d.vtxo, claim_txid: d.claim_txid }) } else log('[btc ark] tower', d.tower, 'refused a deposit:', r.status)
          } catch (e) { log('[btc ark] tower', d.tower, e && e.message) }
        }
      }
      for (const w of plan.withdraw || []) {
        try {
          const r = await fetchFn(w.tower + '/v1/withdraw', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(w.body) })
          if (r.ok || r.status === 404) kept = kept.filter((k) => !(k.tower === w.tower && k.vtxo === w.vtxo))
        } catch (e) { log('[btc ark] tower', w.tower, e && e.message) }
      }
      keepDeposits(kept)
      return towerExcept(plan, accepted)
    } catch (e) {
      // No plan (a library without towers, or the wallet busy): the coins a tower may hold are left
      // out all the same.
      log('[btc ark] tower plan:', e && e.message)
      return [...new Set(kept.map((k) => String(k.vtxo)))]
    }
  }

  // A coin leaves the Ark alone only by the wallet's one rule (`exit_auto`): when the Ark refused
  // the wallet or cannot be reached, for the coins worth it within a day of needing renewal. Its fees
  // are paid from the wallet's own Bitcoin address, and it arrives there. Every few minutes, and
  // every minute while a coin is leaving; nothing is asked. Developer mode starts one by hand
  // (exitEstimate, exitStart).
  let exitNote = null, exitBusy = null, exitAt = 0, exitPending = false, exitHolds = false
  const kept = (k) => { try { return store ? store.get(k) : null } catch { return null } }
  const keep = (k, v) => { try { if (store) store.set(k, v) } catch {} }
  const keptCost = () => kept('btcArk.exitCost')
  const keepCost = (c, a) => { keep('btcArk.exitCost', c); keep('btcArk.exitAmount', a) }
  function exitCheck (force) {
    if (!isOpen) return Promise.resolve(null)
    if (exitBusy) return exitBusy
    if (!force && now() - exitAt < (exitPending ? EXIT_MOVING_MS : EXIT_CHECK_MS)) return Promise.resolve(null)
    exitAt = now()
    exitBusy = run('exit_auto', {}, PAY_TIMEOUT_MS)
      .then(async (r) => {
        if (r && r.action === 'started' && r.started) { keepCost(String(r.started.cost), String(r.started.amount)); log('[btc ark] leaving alone:', r.started.started, 'cost', r.started.cost) }
        const b = await run('balance').catch(() => null)
        const pending = big(b && b.pending_exit)
        exitPending = pending > 0n || leaving(r) || !!(r && r.progress && r.progress.pending > 0)
        const note = exitNoteOf(r, { pendingSats: pending, lastCost: keptCost(), lastAmount: kept('btcArk.exitAmount'), fmt })
        if (note && note.kind === 'arrived' && !leaving(r)) keepCost(null, null)
        // What arrived stays said until something else happens; a coin too small to leave is said after it.
        if (exitNote && exitNote.kind === 'arrived' && (!note || note.kind === 'not-worth')) {
          if (note) exitNote = { kind: 'arrived', text: exitNote.text.split(' The service holding')[0] + ' ' + note.text }
        } else exitNote = note
        exitHolds = exitPending || !!(r && (r.action === 'started' || r.action === 'cannot_start'))
        await refresh().catch(() => {})
        try { onChange(figures) } catch {}
        return r
      })
      .catch((e) => { log('[btc ark] leaving alone:', e && e.message); return null })
      .finally(() => { exitBusy = null })
    return exitBusy
  }

  // The server's limits (its largest coin, its least board, the confirmations a board waits for),
  // read again at each sync: an operator that changes them is followed without a reload. A read
  // that fails keeps the last answer.
  function readInfo () {
    return run('info').then((i) => { if (i) info = i }, (e) => log('[btc ark] info:', e && e.message))
  }

  async function refresh () {
    if (!isOpen) return figures
    const b = await run('balance')
    const f = arkFigures(b)
    // An in-progress unilateral exit persists across reloads: hold boarding before open() resolves
    // so confirmed BTC needed for subsequent CPFP steps is never drained ahead of exitCheck(true).
    if (big(b && b.pending_exit) > 0n) { exitPending = true; exitHolds = true }
    const changed = f.total !== figures.total || f.spendable !== figures.spendable || f.arriving !== figures.arriving
    figures = f; read = true
    if (changed) { try { onChange(f) } catch {} }
    return f
  }

  function open () {
    if (opened) return opened
    if (!config) return Promise.reject(new Error('the page names no Bitcoin ark'))
    const t0 = now()
    opened = call('open', { network: config.network, mnemonic: mnemonic(), server: config.server, esplora: config.esplora }, 120_000)
      .then(async () => {
        isOpen = true
        info = await run('info')
        await refresh()
        log('[btc ark] open in', now() - t0, 'ms')
        catchUp().then(() => renewDue()).then(() => exitCheck(true))
        if (!timer) {
          let lastSync = now(), lastCatchUp = now()
          timer = setInterval(() => {
            if (now() - lastCatchUp >= CATCH_UP_MS) { lastCatchUp = now(); catchUp() }
            else if (now() - lastSync >= SYNC_MS) { lastSync = now(); run('sync').then(() => readInfo()).then(() => refresh()).then(() => renewDue()).then(() => exitCheck()).catch(() => {}) } else refresh().catch(() => {})
          }, REFRESH_MS)
        }
        return true
      })
      .catch((e) => { opened = null; isOpen = false; throw e })
    return opened
  }

  // Can the ark pay `sats` to `to` now? -> { route, fee, sats } or { route, short: why } or null
  // when the destination is not one the ark pays.
  async function quote (to, sats) {
    const d0 = destination(to, decode)
    if (!d0 || !isOpen) return null
    const { route, dest } = d0
    let amount = big(sats)
    if (route === 'invoice') {
      const d = decode(dest)
      if (d.amountMsat == null) return { route, short: 'This invoice names no amount.' }
      amount = (big(d.amountMsat) + 999n) / 1000n
    }
    if (amount <= 0n) return { route, short: 'Enter an amount.' }
    const fee = await feeOf(route, dest, amount)
    await refresh().catch(() => {})
    if (figures.spendable < amount + fee) return { route, dest, sats: amount, fee, short: 'not enough here' }
    return { route, dest, sats: amount, fee }
  }
  async function feeOf (route, dest, amount) {
    if (route === 'ark') return big((await run('send_fee', { sats: String(amount) })).fee)
    if (route === 'invoice') return big((await run('pay_fee', { sats: String(amount) })).fee)
    return big((await run('offboard_fee', { address: dest, sats: String(amount) })).fee)
  }

  // The most the ark can pay `to` now, its fee taken off: Send's Max. -> sats (0n when the fee
  // takes it all), or null when the ark does not pay this destination or an invoice names it.
  async function max (to) {
    const d0 = destination(to, decode)
    if (!d0 || !isOpen || d0.route === 'invoice') return null
    await refresh().catch(() => {})
    const have = figures.spendable
    let amount = have
    let best = 0n
    // A fee may grow with the amount: price the amount, take the fee off, price again, keeping
    // the largest amount that fits with its own fee.
    for (let i = 0; i < 6 && amount > 0n; i++) {
      const fee = await feeOf(d0.route, d0.dest, amount)
      if (amount + fee <= have && amount > best) best = amount
      const next = have - fee
      if (next === amount) break
      amount = next
    }
    return best
  }

  // Pays what quote() priced. -> { route, txid? , preimage? }
  async function send (to, sats) {
    const q = await quote(to, sats)
    if (!q) throw new Error('the ark does not pay this destination')
    if (q.short) throw new Error(q.short)
    const dest = q.dest
    let r
    if (q.route === 'ark') r = await run('send', { address: dest, sats: String(q.sats) })
    else if (q.route === 'invoice') {
      const d = decode(dest)
      const hash = d && d.ok ? d.paymentHash : null
      // The fee quote or the ark's info must name the send expiry. The payment is not created
      // when it is missing or longer than the wallet allows.
      let hold = null
      try {
        const f = await run('pay_fee', { sats: String(q.sats) })
        hold = arkPayHold(info, f)
      } catch (e) { log('[btc ark] payment lock:', e && e.message) }
      if (hold == null) throw new Error(`refused: a payment from the ark could hold the wallet's VTXOs longer than the ${ARK_HTLC_SEND_MOST_BLOCKS} blocks and the exit delay it allows`)
      try {
        r = await run('pay', { invoice: dest, max_fee_sats: String(q.fee), sats: String(q.sats), max_send_expiry: ARK_HTLC_SEND_MOST_BLOCKS, max_delay: hold, wait: true }, PAY_TIMEOUT_MS)
      } catch (e) {
        // The call failed or timed out, but the payment may have left. A payee holding it keeps
        // the wallet's `pay` running past the call's time, and the wallet answers one command at
        // a time: a timed-out payment is on its way until payOutcome, asking behind it, learns how
        // it ended. Otherwise what the wallet records for the hash decides: on its way, taken or
        // come back is followed; never sent, the error stands.
        if (hash && /did not answer in time/.test(String(e && e.message))) {
          log('[btc ark] payment', hash, 'still running after', PAY_TIMEOUT_MS / 1000, 's: followed')
          return { route: q.route, fee: q.fee, sats: q.sats, state: 'pending', hash }
        }
        const st = hash ? await run('pay_status', { hash, drive: true }).catch(() => null) : null
        if (!st || !['pending', 'complete', 'failed'].includes(st.state)) throw e
        log('[btc ark] payment', hash, 'is', st.state, 'after:', e && e.message)
        r = { state: st.state === 'failed' ? 'pending' : st.state, preimage: st.preimage }
      }
      if (r.state === 'failed') throw new Error(r.reason || 'the payment failed')
      // 'complete' once the payee took it; 'pending' while they hold it (payOutcome follows it).
      r = { ...r, hash }
    } else {
      const sendingWorker = worker
      r = await sendOffboard(run, dest, q.sats, undefined, { active: () => isOpen && worker === sendingWorker })
    }
    refresh().catch(() => {})
    return { route: q.route, fee: q.fee, sats: q.sats, ...r }
  }

  // A payment the payee holds, followed to its end: 'complete' when they take it, 'came-back' when
  // it fails back (the wallet's coins are its own again), or 'pending' still at `untilMs`.
  async function payOutcome (hash, { untilMs = 30 * 60_000, everyMs = 3000 } = {}) {
    const t0 = now()
    for (;;) {
      let r = null
      try { r = await run('pay_status', { hash, drive: true }) } catch (e) { log('[btc ark] payment status:', e && e.message) }
      if (r && r.state === 'complete') { refresh().catch(() => {}); return { state: 'complete', preimage: r.preimage } }
      if (r && (r.state === 'none' || r.state === 'failed')) { refresh().catch(() => {}); return { state: 'came-back' } }
      if (now() - t0 >= untilMs) return { state: 'pending' }
      await new Promise((resolve) => setTimeout(resolve, everyMs))
    }
  }

  // Boards the page's confirmed on-chain BTC, signed by the page's own key, keeping an exit-fee
  // reserve at the wallet's Bitcoin address so unilateral exits stay funded (#450). `chain`:
  //   utxos()                        the page's coins, each { value, confirmed }
  //   buildUnsigned(address, sats, { utxos, reserve }) -> { psbtHex, txid, finish() -> { hex } }:
  //                                  builds from the selected `utxos` snapshot with `sats` to the
  //                                  board address and change >= `reserve` (> dust) when reserve > 0
  //   broadcast(hex)                 -> txid
  //   cap                            optional: the most the board carries, in sats
  // -> the board's answer, or null when nothing is boarded.
  //
  // The ark's board fee is held to the wallet's ceiling (arkFeeWithin) twice: as the server quotes
  // it, before anything is built, and as the cosigned board carries it, before the funding is
  // signed. Above it nothing is signed or sent, the BTC stays at the address, default mode says so
  // (feeNote), and nothing more is boarded by itself until the page opens again.
  let boarding = null, boardHeld = null
  const minExitReserve = exitReserve(null)
  function board (chain) {
    if (boarding) return boarding
    boarding = (async () => {
      const blocked = () => !isOpen || boardHeld || exitHolds
      if (blocked()) return null
      const utxos = (await chain.utxos()).filter((u) => u && u.confirmed)
      if (blocked()) return null
      // Pre-check at the strict lower bound of exitReserve (BOARD_FEERATE, empty ark) so
      // steady-state ticks holding only the exit reserve return null without hitting exit_estimate.
      if (!selectBoardPlan(utxos, info, 0n, BOARD_FEERATE, chain.cap ?? null, minExitReserve)) return null
      let est = null, estErr = null
      try { est = await run('exit_estimate', {}, PAY_TIMEOUT_MS) } catch (e) {
        estErr = e
        log('[btc ark] exit reserve:', e && e.message)
      }
      if (blocked()) return null
      let reserve
      if (estErr) {
        // Fail closed on RPC/Esplora errors. Only fall back to the empty-ark floor if the worker
        // explicitly lacks `exit_estimate` AND a fresh balance read confirms exact zero total and
        // exact zero pending_exit.
        const unsupported = /^(?:unknown command|no (?:exit )?command)\s+['"]?exit_estimate['"]?$/i.test(String(estErr && estErr.message || estErr).trim())
        if (!unsupported) return null
        const b = await run('balance').catch(() => null)
        if (blocked() || !b || whole(b.total) !== 0n || whole(b.pending_exit) !== 0n) return null
        reserve = exitReserve(null)
      } else {
        if (!exitEstimateUsable(est)) return null
        reserve = exitReserve(est)
      }
      const first = selectBoardPlan(utxos, info, 0n, BOARD_FEERATE, chain.cap ?? null, reserve)
      if (!first) return null
      let ba = await run('board_address', { sats: String(first.amount) })
      if (blocked()) return null
      const quoted = whole(ba && ba.fee)
      if (quoted == null || !arkFeeWithin(quoted, first.amount)) refuseBoard(quoted, first.amount, 'quotes')
      let plan = boardAmount(first.utxos, info, quoted, BOARD_FEERATE, chain.cap ?? null, first.reserve)
      let chosen = first
      // If keeping a reserve UTXO untouched barely missed the minimum once the server's board fee
      // was quoted, retry once consolidating all confirmed UTXOs with `reserve` returned as change.
      if (!plan && first.kept) {
        const keep = reserve > BTC_DUST_SATS ? reserve : BTC_DUST_SATS + 1n
        const allPlan = boardAmount(utxos, info, quoted, BOARD_FEERATE, chain.cap ?? null, keep)
        if (!allPlan) return null
        ba = await run('board_address', { sats: String(allPlan.amount) })
        if (blocked()) return null
        const quoted2 = whole(ba && ba.fee)
        if (quoted2 == null || !arkFeeWithin(quoted2, allPlan.amount)) refuseBoard(quoted2, allPlan.amount, 'quotes')
        plan = boardAmount(utxos, info, quoted2, BOARD_FEERATE, chain.cap ?? null, keep)
        if (!plan) return null
        chosen = { ...plan, utxos, reserve: keep, kept: null }
      } else if (!plan) {
        return null
      }
      const built = await chain.buildUnsigned(ba.address, plan.amount, { utxos: chosen.utxos, reserve: chosen.reserve })
      if (blocked()) return null
      // The server cosigns the board before the funding is signed and sent: the wallet then waits
      // for the funding to appear on the chain.
      const r = await run('board_psbt', { psbt: built.psbtHex, key_index: ba.key_index, expiry_height: ba.expiry_height })
      if (blocked()) return null
      // What the cosigned coin holds: the board less the fee the server took.
      const net = whole(r && r.amount)
      if (net == null || net > plan.amount || !arkFeeWithin(plan.amount - net, plan.amount)) refuseBoard(net == null || net > plan.amount ? null : plan.amount - net, plan.amount, 'took')
      const { hex } = built.finish()
      const txid = await chain.broadcast(hex)
      log('[btc ark] boarded', String(plan.amount), 'sat in', txid)
      // The wallet counts a board once it has seen its funding: it looks now, before the page reads
      // its own coins again, so the figure does not dip between the two.
      await run('sync').catch(() => {})
      await refresh().catch(() => {})
      return { ...r, txid, amount: String(plan.amount) }
    })().finally(() => { boarding = null })
    return boarding
  }
  function refuseBoard (fee, amount, how) {
    boardHeld = { fee: fee == null ? null : String(fee), amount: String(amount) }
    try { onChange(figures) } catch {}
    throw new Error(`refused: the ark's server ${how} ${fee == null ? 'an unreadable' : fee + ' sat'} fee to board ${amount} sat, more than the ${arkFeeMost(amount)} sat the wallet pays by itself`)
  }

  // What default mode says while the service asks more than the wallet pays by itself
  // (board, renewDue), or null. A fee already paid is said as charged; one refused before
  // anything was signed is said as asked for.
  function feeNote () {
    const notes = []
    if (renewHeld && whole(renewHeld.fee) != null) {
      const say = renewHeld.preflight ? BTC_WORDS.renewFeeAsked : BTC_WORDS.renewFeeHeld
      notes.push(say(fmt(big(renewHeld.amount)), fmt(big(renewHeld.fee))))
    }
    if (boardHeld && whole(boardHeld.fee) != null) notes.push(BTC_WORDS.boardFeeHeld(fmt(big(boardHeld.amount)), fmt(big(boardHeld.fee))))
    return notes.length ? notes.join(' ') : null
  }

  // The ark estimates the deduction and net amount in satoshis.
  async function receiveFee (sats) {
    await open()
    return run('receive_fee', { sats: String(sats) })
  }

  // A Lightning invoice paid into the ark. -> { invoice, payment_hash, expires_at }
  async function invoice (sats, description = 'Receive BTC') {
    await open()
    return run('invoice', { sats: String(sats), description })
  }
  // A Lightning invoice paid into the ark that commits to `descriptionHash` (64 hex characters) in
  // place of a memo: a payment name's, whose payer checks it against the LNURL-pay metadata it was
  // served. The wallet refuses an invoice without that hash (a server that cannot make
  // one), and so does this, so no other invoice is ever handed on. -> { invoice, payment_hash, expires_at }
  async function invoiceCommitted (sats, descriptionHash) {
    const want = String(descriptionHash || '').toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(want)) throw new Error('a description hash is 64 hex characters')
    await open()
    const r = await run('invoice', { sats: String(sats), description_hash: want })
    const d = decode ? decode(String(r.invoice || '')) : null
    if (!d || !d.ok || d.descriptionHash !== want) throw new Error('the ark made an invoice that does not commit to the description asked for')
    return r
  }
  // What a paid receive kept and what it cost, from the wallet's history: { net, receiveFee } in
  // sats, or {} when the history does not say.
  async function settledNet (hash, amount) {
    const paid = positive(amount)
    if (paid == null) return {}
    const movements = await run('history', {}, RECEIVE_HISTORY_TIMEOUT_MS).catch(() => [])
    const want = String(hash).toLowerCase()
    // Of several successful receives of the hash, the largest figure that is a net of the amount paid.
    let net = null
    for (const m of Array.isArray(movements) ? movements : []) {
      const h = m?.metadata?.payment_hash
      if (m?.status !== 'successful' || m.subsystem?.name !== 'bark.lightning_receive' || typeof h !== 'string' || h.toLowerCase() !== want) continue
      const v = positive(m.effective_balance)
      if (v != null && v <= paid && (net == null || v > net)) net = v
    }
    return net == null ? {} : { net: String(net), receiveFee: String(paid - net) }
  }
  // Whether it was paid: the wallet's daemon claims a payment as soon as the server holds it. Once
  // paid, `amount` is what was paid; `net` and `receiveFee` are added when the history says.
  async function received (hash) {
    const r = await run('receive_status', { hash, claim: true })
    if (r.state !== 'paid') return r
    refresh().catch(() => {})
    return { ...r, ...await settledNet(hash, r.amount) }
  }

  // The composer's deps.btc (user-trade-btc.js), on the ark: its invoices, its payments.
  function lightning () {
    if (!isOpen) return null
    const read = (inv) => {
      const d = decode(inv)
      if (!d || !d.ok) throw new Error((d && d.error) || 'the invoice does not decode')
      if (d.chain !== 'btc') throw new Error('the invoice is not a Bitcoin invoice')
      if (d.amountMsat == null) throw new Error('the invoice names no amount')
      return { sats: big(d.amountMsat) / 1000n, msat: big(d.amountMsat), payment_hash: d.paymentHash, expires_at: d.timestamp + d.expiry, min_final_cltv: d.minFinalCltv }
    }
    return {
      async balance () { return (await refresh()).spendable },
      async invoice ({ sats, description = 'trade' }) { return invoice(sats, description) },
      async decode (inv) { return read(inv) },
      async invoiceStatus (hash) {
        const r = await run('receive_status', { hash, claim: true })
        if (r.state === 'paid') return { status: 'paid', preimage: r.preimage, ...await settledNet(hash, r.amount) }
        if (r.state === 'unknown') return { status: 'unknown' }
        return { status: 'unpaid' }
      },
      async cancelInvoice () {},
      // `maxDelay`: the most blocks the payment may keep the wallet's coins locked before its
      // preimage is out (payRoute's `delay`, and a margin). An ark whose figures no longer keep to
      // it is not paid: nothing leaves. `wait`: defaults to true (wait for settlement); pass false
      // for hold-invoice purchases so Bark sends the HTLC and returns 'pending' immediately.
      async pay ({ invoice: inv, maxFeeSats = 0n, maxDelay, wait = true }) {
        // When `maxDelay` is passed, including null, it must be a positive whole number of blocks.
        // Zero, negative, NaN, a non-integer, a string or a boolean fails closed before anything
        // moves. Omitting the argument is a direct send and names no trade bound.
        const hasMax = maxDelay !== undefined
        if (hasMax && (!Number.isSafeInteger(maxDelay) || maxDelay <= 0)) {
          return { state: 'failed', reason: `refused: the payment's lock bound (${String(maxDelay)}) is not a positive whole number of blocks` }
        }
        const bound = hasMax ? maxDelay : null
        // The fee quote or the ark's info must name the send expiry. A missing one is not taken
        // to be the most the wallet allows, and the payment is not created.
        let hold = null, sats = null
        try {
          const d = read(inv)
          sats = d.sats
          const f = await run('pay_fee', { sats: String(d.sats) })
          hold = arkPayHold(info, f)
        } catch (e) { log('[btc ark] payment lock:', e && e.message) }
        const exit = Number(info && info.vtxo_exit_delta)
        const sendCap = !Number.isSafeInteger(exit) || exit <= 0 ? 0
          : hasMax ? Math.min(ARK_HTLC_SEND_MOST_BLOCKS, bound - exit) : ARK_HTLC_SEND_MOST_BLOCKS
        if (hold == null || sendCap <= 0 || (hasMax && hold > bound)) {
          const why = hold == null ? 'longer than it allows' : hold + ' blocks'
          const allowed = hasMax ? bound : ARK_HTLC_SEND_MOST_BLOCKS
          return { state: 'failed', reason: `refused: a payment from the ark may now hold the wallet's VTXOs ${why}, more than the ${allowed} the trade allowed` }
        }
        const waitFlag = wait !== false
        let r
        try {
          r = await run('pay', { invoice: inv, max_fee_sats: String(maxFeeSats), sats: String(sats), max_send_expiry: sendCap, max_delay: hasMax ? bound : hold, wait: waitFlag }, PAY_TIMEOUT_MS)
        } catch (e) {
          if (/^refused:/i.test(String(e && e.message))) return { state: 'failed', reason: e.message }
          throw e
        }
        refresh().catch(() => {})
        if (r.state === 'complete') return { state: 'complete', preimage: r.preimage }
        if (r.state === 'failed') return { state: 'failed', reason: r.reason }
        // Bark keeps a payment from before its first HTLC until it is paid or revoked, so 'none'
        // means the payment was failed back and revoked for certain.
        if (r.state === 'none') return { state: 'failed', reason: 'the payment did not go through, and its VTXOs came back' }
        return { state: 'pending' }
      },
      async payStatus (hash) {
        const r = await run('pay_status', { hash, drive: true })
        if (r.state === 'complete') return { state: 'complete', preimage: r.preimage }
        if (r.state === 'none') return { state: 'none' }
        return { state: 'pending' }
      },
      // The fee the ark charges, and how long the payment can keep its preimage from the wallet
      // (arkPayHold): the wallet's own lock to the server and the exit after it, which a purchase
      // sizes the lock of what it buys on. Refused when the ark's figures allow no bound.
      async payRoute (inv) {
        const d = read(inv)
        const f = await run('pay_fee', { sats: String(d.sats) })
        const hold = arkPayHold(info, f)
        if (hold == null) throw new Error(`refused: a payment from the ark could hold the wallet's VTXOs longer than the ${ARK_HTLC_SEND_MOST_BLOCKS} blocks and the exit delay it allows`)
        return { fee: big(f.fee), delay: hold }
      },
      async payFee (inv) { return (await this.payRoute(inv)).fee },
    }
  }

  return {
    open, isOpen: () => isOpen, read: () => isOpen && read, refresh, renewDue, figures: () => figures, info: () => info,
    route: (to) => routeOf(to, decode), quote, max, send, payOutcome, board, receiveFee, invoice, invoiceCommitted, received, lightning, run,
    // What default mode says while the ark's server charges more than the wallet pays by itself.
    feeNote,
    // The last Bitcoin ark watchtower plan (covered, uncovered, not worth it), for developer mode.
    towerPlan: () => lastPlan,
    // Leaving the Ark alone: what default mode says (exitNote), whether the wallet keeps what arrives
    // at its address out of the Ark meanwhile (exitHolds), and developer mode's own steps.
    exitCheck, exitNote: () => exitNote && exitNote.text, exitHolds: () => exitHolds,
    exitEstimate: () => run('exit_estimate', {}, PAY_TIMEOUT_MS),
    exitStart: (vtxos) => run('exit_start', vtxos ? { vtxos } : {}, PAY_TIMEOUT_MS).then((r) => { keepCost(String(r.cost), String(r.amount)); exitAt = 0; exitPending = true; exitHolds = true; return r }),
    exitStatus: () => run('exit_status', {}),
    close () { if (timer) clearInterval(timer); timer = null; if (worker) worker.terminate(); worker = null; isOpen = false; opened = null },
  }
}

// The wasm interface exposes history and sync, but not pending_offboards. Only a new
// movement for this destination and amount can resolve a parked send.
export async function sendOffboard(run, address, sats, pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
  { active = () => true, parkedWaitMs = 600_000, now = Date.now } = {}) {
  const uint = v => /^(0|[1-9]\d*)$/.test(String(v)) ? BigInt(v) : null;
  const magnitude = v => uint(String(v).replace(/^-/, ''));
  const before = await run('history').catch(() => null);
  const ids = new Set((Array.isArray(before) ? before : []).map(m => m.id));
  const startedAt = now(), deadline = startedAt + parkedWaitMs;
  const pending = { state: 'pending', pending: true };
  if (!active()) return pending;
  let original;
  try { return await run('offboard', { address, sats: String(sats) }, PAY_TIMEOUT_MS); }
  catch(e) { original = e; }
  const parked = /offboard \S+ could not complete yet \(parked in [\s\S]+\); it remains pending and will be retried on wallet sync/.test(String(original?.message || original));
  const match = rows => (Array.isArray(rows) ? rows : []).find(m => {
    if (!m || ids.has(m.id) || m.subsystem?.name !== 'bark.offboard') return false;
    const recent = Date.parse(m.time?.created_at) >= startedAt;
    if (before === null && !recent) return false;
    if (Array.isArray(m.sent_to) && m.sent_to.some(d =>
      (typeof d?.destination === 'string' ? d.destination : d?.destination?.value) === address
      && uint(d?.amount) !== null && uint(d.amount) === uint(sats))) return true;
    return parked && recent && Array.isArray(m.sent_to) && !m.sent_to.length
      && [m.intended_balance, m.effective_balance].some(v => magnitude(v) === uint(sats) || magnitude(v) === 0n);
  });
  // Reads on a terminated worker may never settle. Bound them independently too.
  const followRun = op => new Promise(resolve => {
    let settled = false;
    const finish = value => { if (!settled) { settled = true; clearInterval(timer); resolve(value); } };
    const timer = setInterval(() => { if (!active() || now() >= deadline) finish(null); }, 100);
    Promise.resolve().then(() => run(op)).then(finish, () => finish(null));
  });
  let delay = 3000;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!active()) return pending;
    const movement = match(await followRun('history'));
    if (!active()) return pending;
    if (!parked && !movement && attempt === 0) throw original;
    if (movement?.status === 'successful') return { state: 'complete' };
    if (['failed', 'canceled'].includes(movement?.status)) throw original;
    if (now() >= deadline) return pending;
    // Short slices allow a closed/replaced worker to cancel during backoff.
    let remaining = Math.min(delay, deadline - now());
    while (remaining > 0) {
      if (!active()) return pending;
      const slice = Math.min(250, remaining);
      await pause(slice);
      if (!active()) return pending;
      remaining -= slice;
    }
    if (now() >= deadline || !active()) return pending;
    await followRun('sync');
    if (!active()) return pending;
    delay = Math.min(10000, delay * 2);
  }
  return pending;
}

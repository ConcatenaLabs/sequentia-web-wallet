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
// Nothing here computes a fee, a coin or a verdict: the wallet (btc-ark/worker.js) answers, and
// this module names the route and shows the answer. It has no DOM, so it runs under Node
// (btc-ark.test.mjs).

import { readPayCode } from './pay-code.js'

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
// A positive whole number of sats as a bigint, else null. Never throws.
const positive = (v) => (typeof v === 'bigint' ? (v > 0n ? v : null)
  : (Number.isSafeInteger(v) || typeof v === 'string') && /^[1-9]\d*$/.test(String(v)) ? BigInt(v) : null)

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

// The page's Bitcoin ark, as configured, or null when it names none (or names it wrongly).
export function arkConfig (cfg) {
  if (!cfg || typeof cfg !== 'object') return null
  const { server, esplora, network } = cfg
  if (typeof server !== 'string' || !/^https?:\/\//.test(server)) return null
  if (typeof esplora !== 'string' || !/^https?:\/\//.test(esplora)) return null
  if (!['testnet4', 'signet', 'regtest', 'bitcoin'].includes(network)) return null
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
// the wallet as "An error occurred while communicating with the server: code: '…', message: …"),
// rather than something the page itself can say more about. Default mode then says BTC_WORDS'
// refusal, never the server's text.
export function arkRefused (message) {
  return /communicating with the server|code: '[^']+', message:|bad user input|status: (Unavailable|Internal|Unknown|InvalidArgument|FailedPrecondition)|transport error/i.test(String(message || ''))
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

// What a board of the confirmed coins `utxos` (each { value }) carries: what is left after the
// funding's fee at `feerate` (one P2WPKH input each, one taproot output) and the ark's board fee,
// or null when that is below the ark's least board. `cap`, when set, is the most it carries (the
// page's limit, ark-limits.js); the coins left over come back as change. -> { amount, chainFee } or null.
export function boardAmount (utxos, info, boardFee, feerate = BOARD_FEERATE, cap = null) {
  const conf = (utxos || []).filter((u) => u && u.confirmed !== false)
  if (!conf.length || !info) return null
  const sum = conf.reduce((n, u) => n + big(u.value), 0n)
  const vbytes = BigInt(Math.ceil(10.75 + 68 * conf.length + 43))
  const chainFee = vbytes * BigInt(feerate)
  let amount = sum - chainFee
  const min = big(info.min_board_sat) + big(boardFee) + BOARD_MARGIN_SATS
  if (cap != null && amount > big(cap)) amount = big(cap)
  if (amount < min) return null
  const max = info.max_vtxo_sat != null ? big(info.max_vtxo_sat) : null
  return { amount: max != null && amount > max ? max : amount, chainFee, inputs: conf.length }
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
        ok ? w.resolve(value) : w.reject(new Error((error && error.message) || 'the wallet refused'))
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
  let renewing = null
  function renewDue () {
    if (!isOpen || renewing) return renewing || Promise.resolve(null)
    const t0 = now()
    renewing = towerPass()
      .then((except) => run('schedule_refreshes', { except }, PAY_TIMEOUT_MS))
      .then((s) => {
        const n = ((s && s.scheduled) || []).reduce((k, r) => k + ((r.vtxos && r.vtxos.length) || 0), 0)
        if (n) log('[btc ark] renewal scheduled for', n, 'coin(s), heights', s.scheduled.map((r) => r.height).join(','))
      })
      .catch((e) => log('[btc ark] scheduling renewals:', e && e.message))
      .then(() => run('refresh', {}, PAY_TIMEOUT_MS))
      .then((r) => { if (r && r.refreshed) { log('[btc ark] renewed', r.refreshed, 'coin(s) near their expiry in', now() - t0, 'ms'); return refresh().then(() => r) } return r })
      .catch((e) => { log('[btc ark] renewing coins near their expiry:', e && e.message); return null })
      .finally(() => { renewing = null })
    return renewing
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
        exitPending = leaving(r) || !!(r && r.progress && r.progress.pending > 0)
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
      try {
        r = await run('pay', { invoice: dest, max_fee_sats: String(q.fee), wait: true }, PAY_TIMEOUT_MS)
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

  // Boards the page's confirmed on-chain BTC, signed by the page's own key. `chain`:
  //   utxos()                        the page's coins, each { value, confirmed }
  //   buildUnsigned(address, sats)   -> { psbtHex, txid, finish() -> { hex } }: one output to the
  //                                  address, the page's coins in, no change
  //   broadcast(hex)                 -> txid
  //   cap                            optional: the most the board carries, in sats
  // -> the board's answer, or null when nothing is boarded.
  let boarding = null
  function board (chain) {
    if (boarding) return boarding
    boarding = (async () => {
      if (!isOpen) return null
      const utxos = (await chain.utxos()).filter((u) => u.confirmed)
      const first = boardAmount(utxos, info, 0n, BOARD_FEERATE, chain.cap ?? null)
      if (!first) return null
      const ba = await run('board_address', { sats: String(first.amount) })
      const plan = boardAmount(utxos, info, big(ba.fee), BOARD_FEERATE, chain.cap ?? null)
      if (!plan) return null
      const built = await chain.buildUnsigned(ba.address, plan.amount)
      // The server cosigns the board before the funding is signed and sent: the wallet then waits
      // for the funding to appear on the chain.
      const r = await run('board_psbt', { psbt: built.psbtHex, key_index: ba.key_index, expiry_height: ba.expiry_height })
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
      async pay ({ invoice: inv, maxFeeSats = 0n, maxDelay }) {
        const r = await run('pay', { invoice: inv, max_fee_sats: String(maxFeeSats), ...(maxDelay ? { max_delay: Number(maxDelay) } : {}), wait: true }, PAY_TIMEOUT_MS)
        refresh().catch(() => {})
        if (r.state === 'complete') return { state: 'complete', preimage: r.preimage }
        if (r.state === 'failed') return { state: 'failed', reason: r.reason }
        // Paid with `wait`, Bark answers only once the payment is done: one it no longer knows was
        // failed back and revoked (Bark keeps a payment from before its first HTLC until it is paid or
        // revoked), so it failed for certain.
        if (r.state === 'none') return { state: 'failed', reason: 'the payment did not go through, and its coins came back' }
        return { state: 'pending' }
      },
      async payStatus (hash) {
        const r = await run('pay_status', { hash, drive: true })
        if (r.state === 'complete') return { state: 'complete', preimage: r.preimage }
        if (r.state === 'none') return { state: 'none' }
        return { state: 'pending' }
      },
      // The fee the ark charges and the longest lock its server's payment may take.
      async payRoute (inv) {
        const d = read(inv)
        const f = await run('pay_fee', { sats: String(d.sats) })
        return { fee: big(f.fee), delay: Number(f.max_route_delay) }
      },
      async payFee (inv) { return (await this.payRoute(inv)).fee },
    }
  }

  return {
    open, isOpen: () => isOpen, read: () => isOpen && read, refresh, renewDue, figures: () => figures, info: () => info,
    route: (to) => routeOf(to, decode), quote, max, send, payOutcome, board, receiveFee, invoice, invoiceCommitted, received, lightning, run,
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

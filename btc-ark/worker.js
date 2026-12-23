// The Bitcoin ark wallet's dedicated worker.
//
// It runs Bark's wallet on Bitcoin, compiled to wasm (./pkg, built from the operator
// repository's `bark-wasm/`), and nothing else. The wallet keeps its store in IndexedDB,
// reaches its ark server over gRPC-web and reads the chain from an Esplora server; its
// daemon runs here for as long as the page is open: it claims Lightning payments the
// server holds for the wallet, takes in payments sent to it in the ark, follows its boards
// to the chain, and refreshes no coin by itself. When the page asks (btc-ark.js renewDue: at open
// and after each sync) it renews in the server's next round a coin that is due (`refresh`), then
// schedules with the server a renewal of each later coin, which the server runs by itself shortly
// before that coin's expiry, page open or not (`schedule_refreshes`), both held to `fee_limit`. A
// fee over the wallet's ceiling stops both before anything is signed. A Lightning payment is
// created only when the fee quote or the ark's info names a send expiry within the blocks the page
// allows.
//
// Messages, one at a time, in order: { id, op, args } with op
//   'open' { network, mnemonic, server, esplora, log? } -> opens (or creates) the wallet
//   'run'  { command, args }                            -> the wallet's answer (JSON)
//   'close'                                             -> stops the wallet
// Answer: { id, ok: true, value } or { id, ok: false, error: { message, refusal? } }, the error in
// the wallet's own words and any fee-limit refusal figures beside them.

import init, { BtcArk, setLogLevel } from './pkg/bark_wasm.js'
import { installClaimLogging } from './claim-logging.js'

installClaimLogging(console)

let wallet = null
let ready = null
let broken = null   // a wasm panic leaves the module unusable until the worker is replaced
let chain = Promise.resolve()

function errorOf (e) {
  if (e instanceof WebAssembly.RuntimeError) {
    broken = 'the wallet stopped (' + e.message + '); reload the page to start it again'
    return { message: broken }
  }
  const out = { message: typeof e === 'string' ? e : (e && e.message) ? e.message : String(e) }
  if (e && typeof e === 'object' && e.refusal && typeof e.refusal === 'object') out.refusal = e.refusal
  return out
}

// The wallet's pay compares `max_delay` with the onward route. The send expiry that locks the
// coins is the one named on the fee quote, or on the ark's info when the quote names none. The
// payment is created only when that figure is a positive whole number of blocks within
// `max_send_expiry`, the route is no longer than it, and, when `max_delay` is passed, `send + exit`
// stays within it. `max_delay` left out still requires `send` within `max_send_expiry`. A passed
// `max_delay` that is not a positive whole number of blocks, null included, is refused.
async function assertSendExpiry (payArgs) {
  const cap = payArgs && payArgs.max_send_expiry
  if (!Number.isSafeInteger(cap) || cap <= 0) throw 'refused: the payment names no send expiry the wallet allows'
  const hasMaxDelay = !!(payArgs && payArgs.max_delay !== undefined)
  const maxDelay = hasMaxDelay ? payArgs.max_delay : null
  if (hasMaxDelay && (!Number.isSafeInteger(maxDelay) || maxDelay <= 0)) {
    throw 'refused: the payment names no lock bound the wallet allows'
  }
  let info = null, fee = null
  try {
    info = JSON.parse(await wallet.run('info', '{}'))
    if (payArgs.sats != null) fee = JSON.parse(await wallet.run('pay_fee', JSON.stringify({ sats: String(payArgs.sats) })))
  } catch {
    throw 'refused: the ark did not name a send expiry within the blocks the wallet allows'
  }
  const exit = Number(info && info.vtxo_exit_delta)
  const published = (fee && fee.htlc_send_expiry_delta) ?? (info && info.htlc_send_expiry_delta)
  const send = typeof published === 'boolean' ? NaN : Number(published)
  const route = Number((fee && fee.max_route_delay) ?? (info && info.max_route_delay) ?? 0)
  if (published == null || !Number.isSafeInteger(exit) || exit <= 0 || !Number.isSafeInteger(route) || route < 0 ||
      !Number.isSafeInteger(send) || send <= 0 || send > cap || route > send || (hasMaxDelay && send + exit > maxDelay)) {
    throw 'refused: the ark did not name a send expiry within the blocks the wallet allows'
  }
}

async function handle (op, args) {
  if (broken) throw broken
  if (!ready) ready = init()
  await ready
  switch (op) {
    case 'open':
      setLogLevel(args.log || 'warn')
      if (wallet) { wallet.close(); wallet.free(); wallet = null }
      wallet = await BtcArk.open(String(args.network), String(args.mnemonic), String(args.server), String(args.esplora))
      return true
    case 'run':
      if (!wallet) throw 'no wallet is open'
      if (String(args.command) === 'pay') await assertSendExpiry(args.args || {})
      return JSON.parse(await wallet.run(String(args.command), JSON.stringify(args.args || {})))
    case 'close':
      if (wallet) { wallet.close(); wallet.free(); wallet = null }
      return true
    default:
      throw 'no operation ' + op
  }
}

self.onmessage = (ev) => {
  const { id, op, args } = ev.data || {}
  chain = chain.then(async () => {
    try {
      self.postMessage({ id, ok: true, value: await handle(op, args || {}) })
    } catch (e) {
      self.postMessage({ id, ok: false, error: errorOf(e) })
    }
  })
}

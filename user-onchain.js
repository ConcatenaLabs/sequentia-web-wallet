// The user composer's on-chain wallet, for transparent covenant orders taken on the chain
// ('onchain-fill'): the page's own coins pay the order in one FILL transaction, with no operator
// and no leaves. This is the engine's `deps.onchain` (user-trade.js); covenant-order.js plans and
// checks the FILL against the coin on the chain, covenant-fill-host.js selects the coins, signs and
// broadcasts.
//
// ctx: { wasm, wollet(), network(), mnemonic(), esploraFetch(path), noteOwnTx, receiveAddress(),
//        balance(asset) -> atoms the page can spend on the chain now,
//        feeRateFor(asset) -> the asset's fee rate (throws when the node takes no fee in it),
//        feerate -> the reference fee rate in sat/kvB, rateScale -> the rates' scale }
import { makeCovenantHooks } from './covenant-fill-host.js'
import { settleFill } from './covenant-order.js'
import { repostAnswer, txInputs, spentElsewhere, inBlockNow } from './own-txs.js'

// What one FILL weighs, for its fee: the same estimate the developer composer's take uses.
export const EST_FILL_VSIZE = 1500n

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
const ceilDiv = (a, b) => (a + b - 1n) / b
const display = (h) => String(h || '').toLowerCase().match(/../g).reverse().join('')

// What a failed broadcast means: the FILL is out when the node already holds it ({ txid }); the
// node's refusal of it is a refusal, nothing moved ({ error } of kind 'refused'); anything else
// (the esplora not answering, or failing for itself) leaves it unknown ({ error } as it came).
export function broadcastAnswer (e, txid) {
  const m = String((e && e.message) || e)
  if (txid && /already in (the )?mempool|txn-already-known|txn-already-in-mempool|already known/i.test(m)) return { txid }
  // Only the node's own refusal, as esplora passes it on (its sendrawtransaction error, or the
  // reason it names), is a refusal; an esplora that failed for itself leaves the FILL unknown.
  if (/^broadcast failed:/.test(m) && /sendrawtransaction|bad-txns|txn-mempool-conflict|non-final|min relay fee|insufficient fee|missing-?inputs|missingorspent|dust/i.test(m)) {
    const x = new Error('refused: the node took no FILL: ' + m.slice('broadcast failed:'.length).trim()); x.kind = 'refused'; return { error: x }
  }
  return { error: e }
}

// What a FILL's first post answered, for the trade: its txid when the node holds it, or refused it
// (no answer to a post ends a trade: it waits as sent and is posted again); the error when nothing is
// known of it (no txid yet, or the explorer failed for itself).
export function fillPostAnswer (e, txid) {
  const v = broadcastAnswer(e, txid)
  if (v.txid) return v.txid
  if (v.error && v.error.kind === 'refused' && txid) return txid
  throw v.error
}

// Minutes between two posts of a transaction the explorer does not show (as the page's own sends).
const REPOST_BACKOFF_MIN = [1, 2, 4, 8, 10]

export function makeUserOnchain (ctx) {
  // One FILL's network fee, in the asset paid for the order: the covenant-fill host pays the fee
  // in that asset, and the order's own asset never. An asset the node takes no fee in cannot pay
  // a FILL, and the order is not offered that way.
  function fee (payAsset) {
    const rate = big(ctx.feeRateFor(payAsset))
    if (rate <= 0n) throw new Error('no fee rate for the asset paid')
    const reference = (big(ctx.feerate) * EST_FILL_VSIZE) / 1000n
    return { asset: payAsset, atoms: ceilDiv(reference * big(ctx.rateScale), rate) }
  }

  // The FILL at the fee the ticket showed (`shown`), never another.
  async function take (matched, { fee: shown, onTxid } = {}) {
    const ct = matched.covenant || matched.Covenant || {}
    const pay = display(ct.asset_b || ct.assetB)
    const f = shown && shown.asset === pay ? { asset: pay, atoms: big(shown.atoms) } : fee(pay)
    const hooks = makeCovenantHooks({
      wasm: ctx.wasm, wollet: ctx.wollet(), network: ctx.network(), mnemonic: ctx.mnemonic(),
      esploraFetch: ctx.esploraFetch, noteOwnTx: ctx.noteOwnTx, receiveAddress: ctx.receiveAddress, withWollet: ctx.withWollet,
      fee: { asset: f.asset, atoms: f.atoms },
    })
    // The FILL's txid is recorded before it is broadcast, so a broadcast that does not answer is
    // looked for on the chain rather than taken for failed.
    const build = hooks.buildCovenantFillTx
    let txid = null
    hooks.buildCovenantFillTx = async (recipe) => {
      const built = await build(recipe)
      if (built && built.txid) { txid = String(built.txid); if (onTxid) { try { onTxid(txid, built.rawHex ? String(built.rawHex) : null) } catch {} } }
      return built
    }
    // A FILL the node already holds was broadcast. One the node refuses is not a failure of the
    // trade either: no answer to a post ends anything (a coin spent, a parent that node lacks and its
    // own fee floor read alike). Its txid and bytes are kept (onTxid above), so the trade waits as sent
    // and is posted again (status) until a block holds it, or holds another transaction spending its
    // coins: another taker's fill, or the maker taking the order back at its timeout; or the person
    // pays with those coins elsewhere. Only a FILL never built moved nothing for certain.
    const broadcast = hooks.broadcast
    hooks.broadcast = async (rawHex) => {
      try { return await broadcast(rawHex) } catch (e) { return fillPostAnswer(e, txid) }
    }
    const r = await settleFill(matched, hooks)
    return { txid: r.txid }
  }

  // Where a FILL stands: 'final' once it is in a block (a block of this chain is final as soon as it
  // is certified; only a Bitcoin reorganisation undoes it), 'pending' in the mempool. When the
  // explorer does not know it (404 on /tx/<id>; its /status answers for any id) and its bytes are
  // given, it is posted again, which only revives it: taken, it is 'pending'. It is 'gone' only on a
  // fact: a block holds another transaction spending one of its coins (another taker took the order
  // first). Otherwise it is 'unknown', and a 5xx or no answer is 'unreadable': nothing is concluded.
  // `out` (when given) is told the spender that made it 'gone': { by, height }. It is posted on the
  // page's back-off for its own sends (1, 2, 4, 8, then every 10 minutes), which starts over only once
  // the explorer shows it; between posts a 404 is 'unknown'.
  const posted = new Map()
  const clock = () => (ctx.now ? ctx.now() : Date.now())
  async function status (txid, hex, out) {
    let res
    try { res = await ctx.esploraFetch(`/tx/${txid}`) } catch { return 'unreadable' }
    if (res && res.ok) posted.delete(txid)
    if (res && res.status === 404) {
      if (!hex) return 'unknown'
      const b = posted.get(txid) || { next: 0, n: 0 }
      if (clock() < b.next) return 'unknown'
      b.next = clock() + REPOST_BACKOFF_MIN[Math.min(b.n, REPOST_BACKOFF_MIN.length - 1)] * 60_000; b.n++; posted.set(txid, b)
      try {
        const p = await ctx.esploraFetch('/tx', { method: 'POST', body: hex })
        if (repostAnswer(p.status, await p.text().catch(() => '')).kind === 'live') return 'pending'
        const read = async (path) => { const r = await ctx.esploraFetch(path); if (r.status === 404) return null; if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() }
        const sp = await spentElsewhere(read, txid, txInputs(hex))
        if (sp && sp.final && out) { out.by = sp.by; out.height = sp.height }
        return sp && sp.final ? 'gone' : 'unknown'
      } catch { return 'unreadable' }
    }
    if (!res || !res.ok) return 'unreadable'
    const t = await res.json().catch(() => null)
    if (!t || !t.status) return 'unreadable'
    return t.status.confirmed ? 'final' : 'pending'
  }

  // Whether the transaction that ended a FILL is still in a block (a Bitcoin reorganisation can take
  // that block back), with the chain's tip: { in, height, tip }. A failed read throws.
  async function ended (by) {
    const read = async (path) => { const r = await ctx.esploraFetch(path); if (r.status === 404) return null; if (!r.ok) throw new Error('HTTP ' + r.status); return path.startsWith('/blocks/tip') ? r.text() : r.json() }
    const b = await inBlockNow(read, by)
    return { ...b, tip: Number(await read('/blocks/tip/height')) }
  }

  return { balance: (asset) => ctx.balance(asset), fee, take, status, ended }
}

// Chain-money, move-in, release and restore hooks for the default-mode trade engine
// (user-trade.js) and composer (user-composer.js), with no DOM and no page globals, so
// any Sequentia wallet (this page, the browser extension, Ambra) can vendor this module
// unchanged alongside default-arca.js and restricted-host.js.
import { boardMinutes, boardCandidates, boardAll, boardSpent } from './default-arca.js'

export const MOVES_KEY = 'swk.leaves.moves'   // + '.' + tag: each board's fee by asset, for an hour (bringIn)
export const MOVES_KEPT_MS = 60 * 60_000
export const BRING_EVERY_MS = 10_000
export const BRING_FINAL_MS = 3_000

const big = (v) => { try { return BigInt(v ?? 0) } catch { return 0n } }
const tagged = (k, t) => `${k}.${t || 'default'}`

// Move-fee ledger: records each board's fee and spent amount per asset for MOVES_KEPT_MS so a
// payment or trade that asked for a move counts the move's fee in its all-in total.
export function createMoveLedger ({ store = null, tag = () => '', now = () => Date.now() } = {}) {
  function movesKept () {
    if (!store) return {}
    try { return JSON.parse(store.getItem(tagged(MOVES_KEY, tag())) || '{}') || {} } catch { return {} }
  }
  function noteMove (asset, b) {
    if (!store) return
    const all = movesKept()
    const t = now()
    const list = (all[asset] || []).filter((m) => t - Number(m.at) < MOVES_KEPT_MS)
    list.push({
      at: t,
      fee: String(b && b.fee != null ? b.fee : 0),
      spent: String(b && b.spent != null ? b.spent : 0),
      txid: (b && b.txid) || null,
    })
    all[asset] = list.slice(-10)
    try { store.setItem(tagged(MOVES_KEY, tag()), JSON.stringify(all)) } catch {}
  }
  function movesSince (asset, since) {
    return (movesKept()[asset] || []).filter((m) => Number(m.at) >= Number(since || 0))
  }
  function movedFees (asset, since) {
    return movesSince(asset, since).reduce((n, m) => n + big(m.fee), 0n)
  }
  return { movesKept, noteMove, movesSince, movedFees }
}

// DOM-free move-in and planned-coin release host over a leaf wallet's `run` and store.
// Callers must pass a mutable `state` (`S`) whose `info` (operator server_info) and `open`
// fields stay updated by the host; `bringIn` shares `S.bringWaits`, `S.bringLocks`, `S.busy`,
// `S.balance`, `S.coins`, `S.lastBoard`, `S.releasing` and `S.upkeepLater` with the host.
//
// `bringIn(asset, { until, final, want, need, since, stop })` resolves:
//   - `{ boarded }` when this call boarded on-chain coins into the operator's tree,
//   - `{ already: true }` when moves since `since` already cover `want` or the tree already holds `need`,
//   - `{ refused }` when the library refused the board or nothing remained after the fee, with
//     `tooSmall: true` when what is on the chain is no more than the fee itself (it cannot move at
//     all, neither into the tree nor to an address),
//   - `null` when `!S.open`, `dev()`, `stop()` became true, or nothing boarded before `until`.
// With `final: true`, also waits until no board of `asset` is pending and `waitSettled({ asset })` resolves.
export function createBringHost (ctx = {}) {
  const S = ctx.state || { open: true, stopped: false, busy: false, balance: null, info: null, coins: null }
  const run = ctx.run
  const tag = ctx.tag || (() => '')
  const now = ctx.now || (() => Date.now())
  const sleep = ctx.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)))
  const log = ctx.log || (() => {})
  const dev = ctx.dev || (() => false)
  const asking = ctx.asking || ((f) => f())
  const roundWait = ctx.roundWait || ((f) => f())
  const coverReceiveKeys = ctx.coverReceiveKeys || (async () => 0)
  const keepBoard = ctx.keepBoard || (() => {})
  const waitSettled = ctx.waitSettled || (async () => {})
  const waitReleased = ctx.waitReleased || (async () => {})
  const reload = ctx.reload || (async () => {})
  const emit = ctx.emit || (() => {})
  const onChange = ctx.onChange || (() => {})
  const upkeepSoon = ctx.upkeepSoon || (() => {})

  const ledger = createMoveLedger({ store: ctx.store, tag, now })
  const { movesKept, noteMove, movesSince, movedFees } = ledger

  async function bringIn (asset, { until = now() + 10 * 60_000, final = false, want = 0n, need = 0n, since = now(), stop = null } = {}) {
    if (!S.open || dev()) return null
    const gone = () => { try { return !!(stop && stop()) } catch { return false } }
    const stopped = () => !S.open || S.stopped || dev() || gone()
    const expired = () => now() >= until
    const waitMs = (ms) => sleep(ms, { stop: () => stopped() || expired() })
    if (final) {
      const v = await bringIn(asset, { until, want, need, since, stop })
      if (!v || v.refused) return v
      // The moved coin is spendable once the operator calls it live (its transaction final by the
      // operator's rule); until then a payment from it is refused ("pending, not live"). The
      // library's settle_first can answer ready before that (at anchor depth 0), so the coin's own
      // state is read until no board of the asset is pending, then settle_first as before.
      for (;;) {
        if (stopped()) return null
        while (S.busy) {
          if (stopped() || expired()) return null
          await waitMs(50)
        }
        if (stopped()) return null
        S.busy = true
        let coins = null
        try { try { await run('sync') } catch {} if (!stopped()) coins = await run('coins') } catch {} finally { S.busy = false }
        if (stopped()) return null
        if (Array.isArray(coins)) S.coins = coins
        const pending = (coins || []).filter((c) => c && c.asset === asset && c.kind === 'board' && c.state === 'pending')
        if (Array.isArray(coins) && !pending.length) break
        if (expired()) return null
        await waitMs(BRING_FINAL_MS)
      }
      if (stopped()) return null
      await asking(() => roundWait(() => waitSettled({ asset })))
      return stopped() ? null : v
    }
    const ABORTED = Symbol('bring-aborted')
    // The network fee the last board quote named, in the asset moved.
    let quotedFee = null
    // The amount the last board quote or board asked for: the one a refusal of it is about.
    let askedAmount = null
    const checkedRun = async (cmd, args) => {
      if (stopped() || expired()) { const e = new Error('bring cancelled'); e.code = ABORTED; throw e }
      if (cmd === 'board_quote' || cmd === 'board') askedAmount = big(args.amount)
      const res = await run(cmd, args)
      if (cmd === 'board_quote' && res && res.fee && res.fee.asset === args.asset) quotedFee = big(res.fee.amount)
      if (cmd !== 'board' && (stopped() || expired())) { const e = new Error('bring cancelled'); e.code = ABORTED; throw e }
      return res
    }
    const locks = S.bringLocks || (S.bringLocks = new Map())
    S.bringWaits = (S.bringWaits || 0) + 1
    try {
      // What the moves made since this ask began took off the chain: an ask whose `want` they cover
      // (another ask's move, or upkeep's) is answered { already }; otherwise it waits for the rest.
      const moved = () => movesSince(asset, since).reduce((n, m) => n + big(m.spent), 0n)
      // What the tree holds of it that a payment can be made from, now or once final: live and
      // pending coins only (a resting order's coins, ones exiting, returning or kept safe are listed
      // under the same asset and are not money moved in).
      const inTree = () => { const a = (S.balance && S.balance.arca && S.balance.arca[asset]) || {}; return big(a.live) + big(a.pending) }
      const covered = () => { const m = moved(); return (m > 0n && m >= big(want)) || (big(need) > 0n && inTree() >= big(need)) }
      const rest = () => { const r = big(want) - moved(); return r > 0n ? r : 0n }
      while (!stopped()) {
        if (covered()) return { already: true }
        let quiet = false
        try { quiet = !!(ctx.onchainQuiet && ctx.onchainQuiet()) } catch {}
        let c0 = null, pending = 0n
        if (!quiet) {
          while (S.busy) {
            if (stopped() || expired()) return null
            await waitMs(50)
          }
          if (stopped()) return null
          S.busy = true
          try {
            await coverReceiveKeys()
            if (stopped() || expired()) return null
            // With nothing of it on the chain to move, now and then a sync too: a move another device
            // of the phrase made is learnt there (`need`).
            if (big(need) > 0n && S.bringNoCoin && now() - (S.bringSynced || 0) >= 3 * BRING_EVERY_MS) {
              S.bringSynced = now()
              try { await run('sync') } catch {}
              if (stopped() || expired()) return null
            }
            S.balance = await run('balance')
          } catch (e) { log('[leaves] balance before moving in: ' + (e && e.message)) } finally { S.busy = false }
          if (stopped()) return null
          c0 = boardCandidates(S.balance, S.info).find((x) => x.asset === asset) || null
          pending = big(((S.balance && S.balance.arca && S.balance.arca[asset]) || {}).pending)
          S.bringNoCoin = !c0
          if (covered()) return { already: true }
        }
        if (c0 && c0.onchain >= rest()) {
          // One board of the asset at a time: a second asker waits for the first, then reads again.
          while (locks.has(asset)) {
            if (stopped() || expired()) return null
            await locks.get(asset).catch(() => {})
          }
          if (stopped() || expired()) return null
          if (covered()) return { already: true }
          let done
          const p = new Promise((resolve) => { done = resolve })
          locks.set(asset, p)
          try {
            const v = await asking(async () => {
              while (S.busy) {
                if (stopped() || expired()) return { aborted: true }
                await waitMs(50)
              }
              if (stopped() || expired()) return { aborted: true }
              S.balance = await run('balance')
              if (stopped() || expired()) return { aborted: true }
              const c1 = boardCandidates(S.balance, S.info).find((x) => x.asset === asset)
              if (!c1 || c1.onchain < rest()) return null
              let room = null; try { room = ctx.boardRoom ? ctx.boardRoom(asset) : null } catch {}
              const c = room != null && room < c1.onchain ? { ...c1, onchain: room } : c1
              quotedFee = null
              askedAmount = null
              let b
              try { b = await boardAll(checkedRun, c) } catch (e) {
                // The library's own refusal for want of coins: "holds H … and needs N", N being the
                // amount the failing quote or board asked for and its fee.
                const m = /holds (\d+) of asset \S+ on-chain that it can spend, and needs (\d+)/.exec(String((e && e.message) || ''))
                if (m && askedAmount != null && askedAmount > 0n) {
                  const held = big(m[1]), needs = big(m[2]), fee = needs - askedAmount
                  // No fee, or enough held after all: the figures do not fit, and say nothing of the size.
                  if (fee > 0n && held < needs && held <= fee) return { refused: String(e.message), tooSmall: true }
                }
                throw e
              }
              if (!b) return { refused: 'nothing to board after the fee', ...(quotedFee != null && c1.onchain <= quotedFee ? { tooSmall: true } : {}) }
              S.lastBoard = { at: now(), asset, value: b }
              noteMove(asset, b)
              if (b.spent) keepBoard(asset, boardSpent(c.onchain, b.spent, now(), b.txid))
              log(`[leaves] moved in ${asset.slice(0, 8)} for a person: boarded ${b.value || b.amount || ''}, fee ${b.fee || '?'}`)
              emit('leafArrived', { asset, value: String(c.onchain), kind: 'board' })
              try { await reload() } catch {}
              if (ctx.onBoarded) try { ctx.onBoarded() } catch {}
              return { boarded: b }
            }).catch((e) => {
              if (e && e.code === ABORTED) return { aborted: true }
              // The network out of reach for a moment: read again at the next turn. Any other answer
              // is the library's refusal, said at once, never asked again for minutes.
              if (['unreachable', 'node', 'io'].includes(e && e.kind)) { log('[leaves] moving in: ' + (e && e.message)); return null }
              return { refused: String((e && e.message) || e) }
            })
            if (v && v.aborted) return null
            if (v && v.refused) {
              // Refused because the coins moved under it (another tab or device of the phrase boarded
              // them a moment before): read again, the move found, and it is answered as moved in.
              log('[leaves] moving in refused: ' + v.refused)
              const was = c0.onchain
              while (S.busy) {
                if (stopped() || expired()) return null
                await waitMs(50)
              }
              if (stopped()) return null
              S.busy = true
              try { try { await run('sync') } catch {} if (!stopped()) S.balance = await run('balance') } catch {} finally { S.busy = false }
              if (stopped()) return null
              const c2 = boardCandidates(S.balance, S.info).find((x) => x.asset === asset)
              const after = big(((S.balance && S.balance.arca && S.balance.arca[asset]) || {}).pending)
              if (covered() || after > pending || !c2 || c2.onchain !== was) {
                log('[leaves] the coins moved meanwhile (another tab or device): read again')
                if (covered() || (!(big(need) > 0n) && after > pending)) return { already: true }
              }
              // Catch-up found too little to pay: end this attempt instead of restarting the countdown.
              if (!c2 || c2.onchain < rest() || c2.onchain === was) return v
            } else if (v) return v
          } finally { locks.delete(asset); done() }
        } else if (!c0 && !quiet && pending > 0n && !(big(want) > 0n)) {
          // Nothing of it on the chain the library reads, none asked for in particular, and a board
          // of it still pending: moved in.
          return { already: true }
        }
        if (expired()) return null
        await waitMs(BRING_EVERY_MS)
      }
      return null
    } finally {
      S.bringWaits--
      if (!S.bringWaits && S.upkeepLater) upkeepSoon(0)
    }
  }

  // A trade from coins an open plan keeps (the trade engine's `release`): they are given up in the
  // next round for leaves no plan names, and the trade is asked again once that round is final.
  // One release at a time; a second ask while one runs answers the one running.
  function releaseFor (asset, leaves) {
    if (S.releasing) return { releasing: S.releasing.coins.length, asset: S.releasing.asset }
    if (!S.open || !Array.isArray(leaves) || !leaves.length) return null
    S.releasing = { coins: leaves.slice(), asset, since: now(), command: 'trade' }
    onChange()
    ;(async () => {
      try {
        S.releasing.answer = await run('plan_release', { leaves })
        log(`[leaves] ${leaves.length} planned coin(s) of ${String(asset).slice(0, 8)} given up in the next round to be traded`)
        await waitReleased(leaves, { yieldToPerson: true })
      } catch (e) { log(`[leaves] release for a trade: ${e && e.message}`) } finally { S.releasing = null; onChange() }
    })()
    return { releasing: leaves.length, asset }
  }

  return {
    movesKept,
    noteMove,
    movesSince,
    movedFees,
    bringIn,
    releaseFor,
    bringing: () => (S.bringWaits || 0) > 0,
  }
}

// Pure DOM-free chain-money helpers and default-mode engine/composer hook builders.
export function makeChainHooks (ctx = {}) {
  const leaves = () => (typeof ctx.leaves === 'function' ? ctx.leaves() : ctx.leaves) || null
  const availableFor = ctx.availableFor || (() => 0n)
  const devMode = ctx.devMode || (() => false)
  const isOampAsset = ctx.isOampAsset || (() => false)
  const arkRoom = ctx.arkRoom || (() => null)
  const feeMarginAtoms = ctx.feeMarginAtoms || (() => 0n)
  const onItsWay = ctx.onItsWay || (() => 0n)

  // Default mode: what the wallet holds of an asset on the chain, which a payment or a trade can
  // use at once (paid there, or moved in first): the wallet's reading, less what a board just took.
  function chainHeld (hex) {
    let n = big(availableFor(hex))
    const l = leaves()
    try { if (hex !== 'BTC' && l && l.onchainLessBoards) n = big(l.onchainLessBoards(hex, n)) } catch {}
    return n > 0n ? n : 0n
  }

  // What its issuer has frozen of it on the chain for this wallet (moves nowhere).
  function frozenOnchain (hex) {
    const l = leaves()
    try { return (hex !== 'BTC' && l && l.frozenOnchain) ? big(l.frozenOnchain(hex)) : 0n } catch { return 0n }
  }

  // Of chainHeld, what can move at all: less what its issuer has frozen for this wallet.
  function chainSpendable (hex) {
    const n = chainHeld(hex) - frozenOnchain(hex)
    return n > 0n ? n : 0n
  }

  // What a payment or a trade moved in first keeps back for its fees: the move's, and the
  // payment's or the trade's own in the tree (twice what transactions of 4,000 vB pay).
  function bringMargin (hex) {
    try { return big(feeMarginAtoms(hex, 4000)) } catch { return 0n }
  }

  // Of chainSpendable, what the wallet can move into the tree now (the operator takes the asset,
  // at least its smallest coin, within the wallet's limit on what the tree holds); 0n otherwise
  // and in developer mode.
  function chainMovable (hex) {
    const l = leaves()
    if (hex === 'BTC' || devMode() || !l || !(l.isOpen && l.isOpen()) || !l.bringIn) return 0n
    const n = chainSpendable(hex)
    try {
      if (!(n > 0n) || !l.boardable || !l.boardable(hex, n)) return 0n
      const room = arkRoom(hex)
      if (room != null && BigInt(room) < n) return BigInt(room) > 0n ? BigInt(room) : 0n
    } catch { return 0n }
    return n
  }

  // Why none of what the wallet holds of an asset on the chain can be moved in, when none can:
  // 'dust' (the network takes the asset in, but not this little once its fee is paid) or
  // 'unserved' (it takes none of it in); null when some can, or nothing is there, or in dev mode.
  function chainStays (hex) {
    try {
      const l = leaves()
      if (hex === 'BTC' || devMode() || !l || !(l.isOpen && l.isOpen()) || !l.boardable) return null
      const n = chainSpendable(hex)
      if (!(n > 0n) || chainMovable(hex) > bringMargin(hex)) return null
      if (!l.boardable(hex, 10n ** 30n)) return 'unserved'
      return (!l.boardable(hex, n) || n <= bringMargin(hex)) ? 'dust' : null
    } catch { return null }
  }

  // What a payment of `atoms` needs from the chain when what the wallet holds in the tree (and
  // what is on its way there; for an offboard, `final`, only what it can spend now) falls short:
  // the rest, and the margin for the fees.
  function bringWant (hex, atoms, final = false) {
    let inTree = 0n
    const l = leaves()
    try { inTree = big(l && l.leafAtoms && l.leafAtoms(hex)) - big(l && l.arriving && l.arriving(hex)) + (final ? 0n : big(onItsWay(hex))) } catch {}
    const w = BigInt(atoms) + bringMargin(hex) - inTree
    return w > 0n ? w : 0n
  }

  // How long moving money in takes, in minutes: a block, and its anchor buried as the operator asks.
  function bringMinutes () {
    let d = null
    const l = leaves()
    try { d = l && l.anchorDepth ? l.anchorDepth() : null } catch {}
    return boardMinutes(d)
  }

  // The one wait of a trade paid with money moved in first, in minutes: the move and the
  // settlement of what is on its way run at once, so the longer of the two.
  function tradeBringMinutes (hex) {
    let s = 0
    const l = leaves()
    if (big(onItsWay(hex)) > 0n) { try { s = (l && l.settleMinutes && l.settleMinutes()) || 0 } catch {} }
    return Math.max(bringMinutes(), s)
  }

  // The one wait of a payment to a receive code moved in first, in minutes: the move's, and,
  // when part of what pays is still on its way (it settles first once the money is in), the
  // settle's after it.
  function bringWait (hex) {
    let s = 0
    const l = leaves()
    if (big(onItsWay(hex)) > 0n) { try { s = (l && l.settleMinutes && l.settleMinutes()) || 0 } catch {} }
    return bringMinutes() + s
  }

  // The trade engine's `chain(asset)` hook (user-trade.js createEngine).
  function chain (a) {
    if (devMode() || isOampAsset(a)) return null
    return {
      atoms: chainHeld(a),
      movable: chainMovable(a),
      margin: bringMargin(a),
      minutes: tradeBringMinutes(a),
      stays: chainStays(a),
      frozen: frozenOnchain(a),
    }
  }

  // Optional hooks supplied to user-trade.js `createEngine(deps)`.
  function engineHooks () {
    return {
      anchorDepth: () => { const l = leaves(); return l && l.anchorDepth ? l.anchorDepth() : null },
      restoring: () => { const l = leaves(); return !!(l && l.stillRestoring && l.stillRestoring()) },
      chain,
      bringIn: (a, want, o = {}) => {
        const l = leaves()
        return (l && !devMode() && l.bringIn)
          ? l.bringIn(a, { want: want || 0n, until: o.until, since: o.since, stop: o.stop })
          : null
      },
      movedFees: (a, since) => {
        const l = leaves()
        return (l && l.movedFees) ? l.movedFees(a, since) : 0n
      },
      release: (a, leafIds) => {
        const l = leaves()
        return (l && l.releaseFor) ? l.releaseFor(a, leafIds) : null
      },
    }
  }

  // Optional hooks supplied to user-composer.js `mountUserComposer(ctx)`.
  function composerHooks () {
    const out = { onItsWay: (a) => big(onItsWay(a)) }
    if (ctx.opening) out.opening = ctx.opening
    return out
  }

  return {
    chainHeld,
    frozenOnchain,
    chainSpendable,
    chainMovable,
    chainStays,
    bringMargin,
    bringWant,
    bringMinutes,
    tradeBringMinutes,
    bringWait,
    chain,
    engineHooks,
    composerHooks,
  }
}

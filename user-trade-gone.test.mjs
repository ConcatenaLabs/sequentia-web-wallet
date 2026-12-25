// A maker that answers "the offer is gone" (the operator refused its completion, web wallet #685):
// the trade takes its coins back at once and is priced again for what the person accepted, going
// ahead in the same record only at that price or better, the maker's own offer made in its place
// taken first; otherwise it comes back with the words it has. Never the two minutes' wait for an
// answer that cannot change.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEngine, tradeStateWord, acceptRefusalGone } from './user-trade.js'
import { tradeRows } from './instant-history.js'

const X = 'aa'.repeat(32), Y = 'bb'.repeat(32)

// A stand-in library and maker. The maker's first completion is refused by the operator: it
// answers 409 gone, with an offer made in its place at `again` (null: none), and later asks of the
// same acceptance get the same answer.
function standIn ({ again = 'same', rateNum = 4n, always = false, respend = 0n, whose = 'taker', unknown = 0, refusals = 1 } = {}) {
  const coins = [{ leaf_id: 'dead', asset: X, value: '3000000', state: 'live', kind: 'transfer' }]
  const swaps = new Map()
  const calls = []
  const posts = []
  let n = 0
  let refusedOnce = false
  let refusedN = 0
  const lib = {
    command (cmd, a) {
      calls.push(cmd)
      switch (cmd) {
        case 'coins': return coins.map((c) => ({ ...c }))
        case 'plans': return { plans: [] }
        case 'swap_read': {
          const [, id, gets, gives] = a.offer.split(':')
          return { swap: id, gets: { asset: Y, value: gets }, gives: { asset: X, value: gives }, pays: { asset: X, margins: '192' },
            change: { asset: X, value: '1000' }, dates: { expiry: 1800000000 }, hops: 1 }
        }
        case 'info': return { server_info: { depth_limit: 5 } }
        case 'swap_accept': {
          const [, id] = a.offer.split(':')
          swaps.set(id, { swap: id, role: 'taker', state: 'accepted' })
          // The first acceptance names the coin a second device gave to a round; later ones the coin
          // that replaced it, which the cancel's catch-up brought.
          const c = coins.find((x) => x.state === 'live')
          c.state = 'offered'; c.note = 'swap ' + id
          return { swap: id, accept: 'swap-accept:' + id }
        }
        case 'swaps': return [...swaps.values()].map((s) => ({ ...s }))
        case 'sync': return {}
        case 'swap_cancel': {
          const s = swaps.get(a.swap)
          // The answer to the cancel's respend has not come: the library does not know yet.
          if (unknown > 0) { unknown--; return { swap: a.swap, cancelled: false, acceptance_stands: true, unknown: true } }
          s.state = 'cancelled'
          // The library's cancel: the respend is refused for the dead coin, the wallet catches up
          // (the dead coin spent, the round's coin taken), and the acceptance is cancelled.
          const d = coins.find((x) => x.note === 'swap ' + a.swap)
          // The maker's coin was refused: the taker's own coin is respent to a fresh one of its own,
          // which leaves the transfer's margins.
          if (respend > 0n) {
            const v = BigInt(d.value) - respend
            d.state = 'spent'
            coins.push({ leaf_id: 'self' + (++n), asset: X, value: String(v), state: 'live', kind: 'transfer' })
            return { swap: a.swap, cancelled: true, respent: [d.leaf_id] }
          }
          d.state = 'spent'
          coins.push({ leaf_id: 'round' + (++n), asset: X, value: '3000000', state: 'live', kind: 'batch' })
          return { swap: a.swap, cancelled: true, spent_elsewhere: [d.leaf_id], freed: [] }
        }
        default: throw new Error('no command ' + cmd)
      }
    },
  }
  const made = new Map()
  // A maker that quotes nothing for a while (reading its coins again after a trade).
  const silent = { on: false }
  const offer = (give, rn = 4n) => {
    const id = 'o' + (++n); const want = (BigInt(give) * rn + 2n) / 3n
    const o = { swap: id, offer: `swap-offer:${id}:${give}:${want}`, give: String(give), want: String(want), expires_at: 4102444800 }
    made.set(id, o)
    return o
  }
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/quotes')) return { quotes: [{ give_asset: Y, want_asset: X, rate_num: String(rateNum), rate_den: '3', max_give: '1000000', min_give: '10000' }] }
    const b = init && init.body ? JSON.parse(init.body) : {}
    posts.push([url.split('/v1/')[1], b])
    if (url.endsWith('/v1/firm')) return offer(b.give, posts.filter(([p]) => p === 'firm').length > 1 ? rateNum + (again === 'worse' ? 1n : 0n) : 4n)
    if (url.endsWith('/v1/release')) return {}
    if (url.endsWith('/v1/accept')) {
      const s = swaps.get(b.swap)
      if (!refusedOnce || refusedN < refusals || s.gone || always) {
        if (!s.gone) refusedN++
        refusedOnce = refusedN >= refusals
        if (!s.gone) {
          const first = made.get(b.swap)
          s.gone = { error: 'refused: the operator refused the swap\'s completion (409 double_spend): leaf dead… is already spent; the offer is withdrawn',
            swap: b.swap, gone: true, code: 'double_spend', whose, coin: 'dead', ...(again === 'same' ? { offer: offer(first.give) } : {}) }
        }
        const e = new Error(s.gone.error); e.status = 409; e.body = s.gone; throw e
      }
      s.state = 'done'
      coins.find((x) => x.note === 'swap ' + b.swap).state = 'spent'
      coins.push({ leaf_id: 'got-' + b.swap, asset: Y, value: '1', state: 'live', kind: 'transfer' })
      return { swap: b.swap, state: 'done' }
    }
    return {}
  }
  const store = { m: {}, getItem (k) { return this.m[k] ?? null }, setItem (k, v) { this.m[k] = v } }
  return { lib, fetchJson: async (u, i) => (silent.on && u.endsWith('/v1/quotes') ? { quotes: [] } : fetchJson(u, i)), store, calls, posts, swaps, coins, silent,
    markRefused: () => { refusedOnce = true; refusedN = refusals } }
}

const admitted = () => ({ pairs: { chains: { g: { pairs: [{ pay: X, receive: Y, sources: ['leaf-maker'] }] } } }, genesis: 'g' })

test('a gone offer: the coins come back at once and the maker\'s offer made in its place completes the trade in the same record', async () => {
  const s = standIn({ again: 'same' })
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.ok(q.ok, q.why)
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.state, 'sent')
  assert.equal(rec.gone && rec.gone.whose, 'taker', 'the first hand-over\'s answer is read')
  const firms = s.posts.filter(([p]) => p === 'firm').length
  const r = await eng.advance(eng.records()[0])
  // The clock stood still: acted on at once, not after the two minutes the engine gives a maker.
  assert.equal(t - rec.sentAt, 0)
  assert.ok(s.calls.includes('swap_cancel'), 'the dead acceptance is cancelled')
  assert.equal(s.posts.filter(([p]) => p === 'firm').length, firms, 'the offer made in its place is taken, no new one asked')
  assert.equal(eng.records().length, 1, 'one record: the trade is never made twice')
  assert.equal(r.id, rec.id)
  assert.notEqual(r.swap, rec.swap, 'it goes ahead on the new offer')
  assert.deepEqual(r.gave.map((g) => g.swap), [rec.swap])
  assert.ok(BigInt(r.ticket.amountOut) >= BigInt(q.ticket.amountOut) && BigInt(r.ticket.amountIn) <= BigInt(q.ticket.amountIn), 'no worse than the ticket')
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled', JSON.stringify(done))
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1, 'exactly one swap done')
})

test('a gone offer with no offer in its place, and the maker now asking more: returned with words, at once', async () => {
  const s = standIn({ again: 'worse' })
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned', JSON.stringify(r))
  assert.equal(r.whyKind, 'moved', 'said as a price that moved')
  assert.equal(t - rec.sentAt, 0, 'at once: the clock stood still')
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 0, 'nothing traded')
  assert.ok(!s.posts.some(([p, b]) => p === 'accept' && b.swap !== rec.swap), 'no other offer was accepted')
})

test('a maker whose offers are gone again and again: the trade comes back with words after three, never asking on and on', async () => {
  const s = standIn({ again: 'same', always: true })
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  await eng.confirm(q.choice, q.ticket)
  let r = null
  for (let i = 0; i < 6; i++) r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned', JSON.stringify(r))
  assert.equal(r.gave.length, 3)
  assert.notEqual(r.whyKind, 'moved', 'not said as a price that moved: it may not have')
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 0, 'nothing traded')
  assert.ok(s.posts.some(([p]) => p === 'release'), 'the last offer made in place of a gone one is let go of')
})

test('a maker that answers done after the wait: the trade settles, its coins never taken back', async () => {
  const s = standIn({ again: 'same' })
  let t = 1_000_000
  // The maker is away at the confirmation (no answer), and completes later, after the two minutes.
  const real = s.fetchJson
  let away = true
  const eng2 = createEngine({ leaves: s.lib, fetchJson: async (u, i) => { if (away && u.endsWith('/v1/accept')) throw new Error('fetch failed'); return real(u, i) },
    makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q2 = await eng2.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng2.confirm(q2.choice, q2.ticket)
  assert.equal(rec.state, 'sent')
  t += 130_000
  away = false
  // The stand-in completes an acceptance on its second hand-over only when it refused the first:
  // mark it refused-once already so this hand-over completes, answering done.
  s.markRefused()
  const r = await eng2.advance(eng2.records().find((x) => x.id === rec.id))
  assert.ok(!s.calls.includes('swap_cancel'), 'no cancel after a done answer')
  assert.equal(r.state, 'settled', JSON.stringify(r))
})

// A respend says the offer was gone on the maker's side: another maker prices the trade again.
test('a gone offer whose cancel respent the coins: the re-priced trade counts the respend\'s margins in what it paid and in its fees', async () => {
  const s = standIn({ again: 'same', respend: 500n, whose: 'maker' })
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m', 'http://n'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.gone && rec.gone.whose, 'maker')
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.cancelFees, '500', 'the respend left 500')
  const fees = (r.ticket.fees || []).filter((f) => f.asset === X).reduce((n, f) => n + BigInt(f.atoms), 0n)
  const before = (q.ticket.fees || []).filter((f) => f.asset === X).reduce((n, f) => n + BigInt(f.atoms), 0n)
  assert.equal(fees, before + 500n, 'the fee line counts the respend\'s margins: ' + JSON.stringify(r.ticket.fees))
  // The other maker's offer is sized afresh, within one received atom's price of what was accepted;
  // what is paid is that and the respend's margins.
  assert.deepEqual(r.avoid, [rec.maker], 'the maker whose offer was gone prices it no more')
  assert.notEqual(r.maker, rec.maker)
  const own = BigInt(r.ticket.amountIn) - 500n, aIn = BigInt(r.accepted.amountIn), aOut = BigInt(r.accepted.amountOut)
  assert.ok(own >= aIn && own <= aIn + (aIn + aOut - 1n) / aOut, 'what is paid counts them too, so the fees are included in it: ' + r.ticket.amountIn)
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled', JSON.stringify(done))
})

test('a gone offer whose earlier cancel left the coins sending: the respend\'s margins are still counted', async () => {
  const s = standIn({ again: 'same', respend: 700n, whose: 'maker' })
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  await eng.confirm(q.choice, q.ticket)
  // An earlier cancel's respend went unanswered: the coin waits for it.
  s.coins.find((c) => c.state === 'offered').state = 'sending'
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.cancelFees, '700', JSON.stringify(r))
})

test('a gone offer with no offer in its place while the maker quotes nothing: asked again, not returned, and goes ahead once it quotes', async () => {
  const s = standIn({ again: 'none' })
  let t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  s.silent.on = true
  t += 10_000
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'repricing', 'a maker quoting nothing this moment is asked again: ' + JSON.stringify(r))
  t += 20_000
  s.silent.on = false
  let r2 = r
  for (let i = 0; i < 3 && r2.state !== 'settled'; i++) { t += 5_000; r2 = await eng.advance(eng.records()[0]) }
  assert.equal(r2.state, 'settled', JSON.stringify(r2))
  assert.equal(r2.id, rec.id)
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1, 'exactly one swap done')
})

test('a cancel whose answer has not come: the trade waits, says so in words, and is never traded again until it is known', async () => {
  const s = standIn({ again: 'same', unknown: 2 })
  let t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'sent', JSON.stringify(r))
  assert.equal(r.swap, rec.swap, 'not traded again')
  t += 60_000
  assert.equal(tradeStateWord(r, t), 'Sent, waiting for an answer: nothing more is needed from you (1 min)')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'still not traded again')
  r = await eng.advance(eng.records()[0])
  assert.notEqual(r.swap, rec.swap, 'once the cancel is known, priced again')
  assert.ok(!r.awaiting)
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled', JSON.stringify(done))
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1, 'exactly one swap done')
})

// An undone trade's history row shows what was paid coming back: the swap's own amount, never the
// respend margins a cancel left (they are spent, and counted in the record's ticket once it was
// priced again). Whether the margins came before the ticket of the trade that settled (one gone) or
// over two gones of the same record, the row is the last swap's amount.
for (const gones of [1, 2]) {
  test(`an undone trade after ${gones} gone offer(s) with respends: its row shows the swap's amount coming back, not the margins`, async () => {
    const s = standIn({ again: 'same', respend: 500n, whose: 'maker', refusals: gones })
    const t = 1_000_000
    // One maker more than the gone offers: each respend leaves its maker out of the trade.
    const makers = ['http://m', 'http://n', 'http://p'].slice(0, gones + 1)
    const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => makers, admitted, store: s.store, now: () => t })
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
    await eng.confirm(q.choice, q.ticket)
    let r = null
    for (let i = 0; i < 6 && (!r || r.state !== 'settled'); i++) r = await eng.advance(eng.records()[0])
    assert.equal(r.state, 'settled', JSON.stringify(r))
    assert.equal(r.gave.length, gones)
    assert.equal(r.cancelFees, String(500n * BigInt(gones)))
    // Each other maker's offer is sized afresh, within one received atom's price of the ticket.
    const own = BigInt(r.ticket.amountIn) - 500n * BigInt(gones), aIn = BigInt(q.ticket.amountIn), aOut = BigInt(q.ticket.amountOut)
    assert.ok(own >= aIn && own <= aIn + (aIn + aOut - 1n) / aOut, 'the ticket counts every respend once: ' + r.ticket.amountIn)
    assert.equal(r.avoid.length, gones, 'each maker whose offer was gone at a respend is left out')
    // The swap that settled is dead (a rollback of its anchor): the trade is undone.
    s.swaps.get(r.swap).state = 'returning'
    await eng.resume()
    const u = eng.records()[0]
    assert.equal(u.state, 'undone')
    const row = tradeRows([u])[0]
    assert.deepEqual(row.legs, [{ asset: X, atoms: '-' + String(own) }], 'what comes back is the swap\'s amount')
  })
}

test('an acceptance refused before it is signed, its coin spent elsewhere, is priced again into the same record (#710)', async () => {
  // The wallet shapes its coin first by paying itself; the operator refuses that payment because a
  // second device gave the coin to a round. The library catches up: the coin is spent, the round's
  // coin held. The trade is priced again, as a maker's gone offer is, not returned.
  const s = standIn({ refusals: 0 })
  const DEAD = 'd0'.repeat(32)
  s.coins[0].leaf_id = DEAD
  s.markRefused()
  const lib = s.lib.command.bind(s.lib)
  let once = false
  s.lib.command = (cmd, a) => {
    if (cmd === 'swap_accept' && !once) {
      once = true
      s.coins[0].state = 'spent'
      s.coins.push({ leaf_id: 'roundcoin', asset: X, value: '3000000', state: 'live', kind: 'batch' })
      const e = new Error(`refused: the server refused cosign_transfer (409 double_spend): leaf ${DEAD} is already spent: the server co-signs one spend of a leaf`)
      e.kind = 'server_refused'; throw e
    }
    return lib(cmd, a)
  }
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.ok(q.ok, q.why)
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.state, 'repricing', 'not returned: priced again')
  assert.equal(rec.gave.length, 1)
  assert.ok(s.posts.some(([p, b]) => p === 'release' && b.swap === q.choice.offer.swap), 'the refused offer is let go of')
  let r = await eng.advance(eng.records()[0])
  assert.equal(eng.records().length, 1, 'one record')
  assert.equal(r.state, 'sent', JSON.stringify(r))
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled', JSON.stringify(r))
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1, 'exactly one swap done')
  assert.equal(tradeStateWord(r), tradeStateWord({ state: 'settled' }))
})

test('a gone offer whose cancel hits depth_limit (swap_cancel_refresh) avoids that maker and releases its replacement offer', async () => {
  // Even if the maker claims whose: "taker" and attaches a replacement offer, hitting depth_limit
  // on swap_cancel proves the taker's coin was live (not spent_elsewhere) and forces a round refresh.
  for (const makers of [['http://m'], ['http://m', 'http://n']]) {
    const s = standIn({ again: 'same', whose: 'taker', refusals: 1 })
    const orig = s.lib.command.bind(s.lib)
    let cancelCalls = 0
    s.lib.command = (cmd, a) => {
      if (cmd === 'swap_cancel') {
        cancelCalls++
        if (cancelCalls === 1) {
          return {
            swap: a.swap, cancelled: false, acceptance_stands: true,
            refresh: { participations: [{ participation: 'p-depth', state: 'pending' }] },
            note: 'the coins signed into the acceptance are at the operator\'s depth limit',
          }
        }
        const sw = s.swaps.get(a.swap); sw.state = 'cancelled'
        const d = s.coins.find((x) => x.note === 'swap ' + a.swap)
        d.state = 'spent'
        s.coins.push({ leaf_id: 'refreshed-coin', asset: X, value: '2999800', state: 'live', kind: 'batch' })
        // After round refresh completes, swap_cancel answers cancelled: true, freed: [] (no spent_elsewhere!).
        return { swap: a.swap, cancelled: true, freed: [] }
      }
      return orig(cmd, a)
    }
    const t = 1_000_000
    const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => makers, admitted, store: s.store, now: () => t })
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
    const rec = await eng.confirm(q.choice, q.ticket)
    const firstMaker = rec.maker
    // First advance: swap_cancel returns c.refresh (not cancelled yet), immediately marking firstMaker avoided and releasing gone.offer.
    let r = await eng.advance(eng.records()[0])
    assert.equal(r.state, 'sent')
    assert.deepEqual(r.avoid, [firstMaker], 'maker avoided as soon as swap_cancel hits depth_limit refresh')
    assert.ok(s.posts.some(([p, b]) => p === 'release' && b.swap && b.swap !== rec.swap), 'replacement offer released immediately')
    // Second advance: round refresh completed, swap_cancel answers cancelled: true without spent_elsewhere.
    r = await eng.advance(eng.records()[0])
    if (makers.length === 1) {
      assert.equal(r.state, 'returned', 'comes back at once when no other maker prices it')
      assert.match(r.error, /no other maker priced it after an offer was gone/)
      assert.equal(s.posts.filter(([p]) => p === 'accept').length, 1, 'replacement offer never accepted')
    } else {
      assert.notEqual(r.maker, firstMaker, 'other maker prices the trade')
      const done = await eng.advance(eng.records()[0])
      assert.equal(done.state, 'settled')
    }
  }
})

test('a swap_accept refused with kind "shaped" avoids that maker so a single bad maker cannot drain a second shaping fee', async () => {
  const s = standIn({ refusals: 0 })
  const orig = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => {
    if (cmd === 'swap_accept') {
      s.calls.push(cmd)
      const e = new Error('refused: the wallet paid itself a coin first, which left 792 in margins')
      e.kind = 'shaped'; e.asset = X; e.fee = '792'
      throw e
    }
    return orig(cmd, a)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => 1_000_000 })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.state, 'repricing')
  assert.deepEqual(rec.avoid, ['http://m'])
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned')
  assert.match(r.error, /no other maker priced it after an offer was gone/)
  assert.deepEqual(r.feesPaid, [{ asset: X, atoms: '792' }], 'only one shaping fee paid, never two')
  assert.equal(s.calls.filter((c) => c === 'swap_accept').length, 1)
})

test('acceptRefusalGone classifies terminal 409 refusals and never treats sending, cancelled, or transient errors as gone', () => {
  const err = (status, body, msg) => {
    const e = new Error(msg || (body && body.error) || 'HTTP ' + status)
    e.status = status
    e.body = body
    return e
  }
  // Structured gone: true passes through (canonicalizing mixed-case codes).
  const explicit = { gone: true, swap: 's1', code: 'double_spend', whose: 'taker', error: 'refused' }
  assert.deepEqual(acceptRefusalGone(err(409, explicit), 's1'), explicit)
  assert.equal(acceptRefusalGone(err(409, { gone: true, swap: 's1m', code: ' MARGIN ', error: 'refused' }), 's1m').code, 'margin')

  // Structured fast-requote codes without gone: true.
  for (const code of ['coin_spent', 'quote_stale', 'not_held', 'double_spend', 'margin']) {
    const g = acceptRefusalGone(err(409, { code, error: 'refused: ' + code }), 's2')
    assert.equal(g && g.gone, true, `code ${code} triggers fast re-quote`)
    assert.equal(g.code, code)
    assert.equal(g.swap, 's2')
  }

  // Legacy unstructured 409 "is live now, not held for the swap", double_spend, and 422 margin / top-up refusals.
  const notHeld = acceptRefusalGone(err(409, { error: 'refused: coin B4B758EA1234 is live now, not held for the swap', kind: 'refused' }), 's3')
  assert.equal(notHeld && notHeld.gone, true)
  assert.equal(notHeld.code, 'not_held')
  assert.equal(notHeld.coin, 'b4b758ea1234')

  const dbl = acceptRefusalGone(err(409, { error: 'the server refused cosign_transfer (409 double_spend): leaf c00d5a07abcd is already spent' }), 's4')
  assert.equal(dbl && dbl.gone, true)
  assert.equal(dbl.code, 'double_spend')
  assert.equal(dbl.coin, 'c00d5a07abcd')

  const opMargin = acceptRefusalGone(err(409, { error: `the server refused cosign_transfer (422 margin): a margin is outside the bounds: the reassignment leaves no margin that pays its fee: at least 580 of asset ${X}, or 3684 of asset ${Y}` }), 's4m')
  assert.equal(opMargin && opMargin.gone, true)
  assert.equal(opMargin.code, 'margin')
  assert.equal(opMargin.coin, null)

  const plainMargin = acceptRefusalGone(err(409, { error: ' 422 margin ', kind: 'refused' }), 's4p')
  assert.equal(plainMargin && plainMargin.gone, true)
  assert.equal(plainMargin.code, 'margin')

  const topUpMargin = acceptRefusalGone(err(409, { error: `refused: the acceptance takes 576 of asset ${Y} out of what the offer gives into the margin; its coins beyond the first take at most 288 at the operator's floor now`, kind: 'refused' }), 's4t')
  assert.equal(topUpMargin && topUpMargin.gone, true)
  assert.equal(topUpMargin.code, 'margin')
  assert.equal(topUpMargin.coin, null)

  const topUpOne = acceptRefusalGone(err(409, { error: `refused: the acceptance takes 100 of asset ${Y} out of what the offer gives into the margin, and pays from one coin, which the offer's margin covers`, kind: 'refused' }), 's4o')
  assert.equal(topUpOne && topUpOne.gone, true)
  assert.equal(topUpOne.code, 'margin')
  assert.equal(topUpOne.coin, null)

  // Safety exclusions: sending (including short ids), state-bearing bodies, non-refusal kinds (even with gone: true),
  // explicit gone: false, mismatched swap ids, malformed code types, historical/near-miss prose, 5xx, and network errors MUST return null.
  assert.equal(acceptRefusalGone(err(409, { error: 'refused: coin b4b758ea1234 is sending now, not held for the swap', kind: 'refused' }), 's5'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'refused: coin b4b758ea1234 is sending now, not held for the swap', code: 'margin', kind: 'refused' }), 's5m'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'coin ab is sending now, not held for the swap', code: 'margin', kind: 'refused' }), 's5s'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'coin ab is sending now, not  held for the swap', code: 'margin', kind: 'refused' }), 's5ws'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'the swap is cancelled here', state: 'cancelled' }), 's6'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'the swap is cancelled here', state: 'cancelled', code: 'margin' }), 's6m'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'the swap is unknown here', state: 'unknown', code: 'margin' }), 's6u'), null)
  assert.equal(acceptRefusalGone(err(409, { gone: true, state: 'unknown', error: 'unknown' }), 's6gu'), null)
  assert.equal(acceptRefusalGone(err(409, { gone: true, state: 'cancelled', error: 'cancelled' }), 's6gc'), null)
  assert.equal(acceptRefusalGone(err(409, { gone: false, code: 'margin', error: '422 margin' }), 's6gf'), null)
  assert.equal(acceptRefusalGone(err(409, { swap: 'other', code: 'margin', error: '422 margin' }), 's6sw'), null)
  assert.equal(acceptRefusalGone(err(409, { swap: ['s6sw'], code: 'margin', error: '422 margin' }), 's6sw'), null)
  assert.equal(acceptRefusalGone(err(409, { swap: null, code: 'margin', error: '422 margin' }), 's6swn'), null)
  assert.equal(acceptRefusalGone(err(409, { swap: 'other', gone: true, code: 'margin', error: '422 margin' }), 's6swg'), null)
  assert.equal(acceptRefusalGone(err(409, { swap: ['s6swg'], gone: true, code: 'margin', error: '422 margin' }), 's6swg'), null)
  assert.equal(acceptRefusalGone(err(409, { swap: null, gone: true, code: 'margin', error: '422 margin' }), 's6swgn'), null)
  assert.equal(acceptRefusalGone(err(409, { code: ['margin'], error: 'malformed' }), 's6arr'), null)
  assert.equal(acceptRefusalGone(err(409, { error: ['422 margin'] }, '422 margin'), 's6earr'), null)
  for (const kind of ['unreachable', 'internal', 'timeout', 'uncertain']) {
    assert.equal(acceptRefusalGone(err(409, { kind, code: 'margin', error: `the server refused cosign_transfer (422 margin): a margin is outside the bounds: the reassignment leaves no margin` }), 's6k'), null, `kind ${kind} must not be treated as gone`)
    assert.equal(acceptRefusalGone(err(409, { kind, gone: true, code: 'margin', error: 'refused' }), 's6kg'), null, `explicit gone with kind ${kind} must not be treated as gone`)
  }
  const bareDbl = acceptRefusalGone(err(409, { error: '409 double_spend', kind: 'refused' }), 's4bd')
  assert.equal(bareDbl && bareDbl.gone, true)
  assert.equal(bareDbl.code, 'double_spend')

  assert.equal(acceptRefusalGone(err(409, { error: 'refused: still waiting after previous (422 margin)', kind: 'refused' }), 's6h'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'earlier 409 double_spend; current result unknown', kind: 'refused' }), 's6hd'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'leaf abcdefNOTHEX is already spent', kind: 'refused' }), 's6nh'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'coin abcdef??? is live now, not held for the swap', kind: 'refused' }), 's6nq'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'the server refused cosign_transfer (422 margin) on an earlier attempt; current result unknown', kind: 'refused' }), 's6h2'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'a margin is outside the bounds: the reassignment leaves', kind: 'refused' }), 's6tr'), null)
  assert.equal(acceptRefusalGone(err(409, { error: '422 margin-adjusted units', kind: 'refused' }), 's6p'), null)
  assert.equal(acceptRefusalGone(err(409, { error: 'a margin is outside the bounds', kind: 'refused' }), 's6b'), null)
  assert.equal(acceptRefusalGone(err(409, { gone: 'false', error: 'not gone' }), 's6f'), null)
  assert.equal(acceptRefusalGone(err(409, { gone: 'false', code: 'margin', error: '422 margin' }), 's6fm'), null)
  assert.equal(acceptRefusalGone(err(409, { gone: true, code: 'margin', coin: ['abc'], error: 'malformed coin' }), 's6mc'), null)
  assert.equal(acceptRefusalGone(err(503, { gone: true, code: 'margin', error: 'service unavailable' }), 's7g'), null)
  assert.equal(acceptRefusalGone(err(503, { error: 'refused: coin b4b758ea1234 is live now, not held for the swap' }), 's7'), null)
  assert.equal(acceptRefusalGone(err(503, { error: `the server refused cosign_transfer (422 margin): a margin is outside the bounds: the reassignment leaves no margin` }), 's7m'), null)
  assert.equal(acceptRefusalGone(new Error('fetch failed'), 's8'), null)
})

test('advanceGone never reprices on ambiguous or malformed swap_cancel results ({cancelled: true, done: "true"}, {cancelled: true, unknown: true}, non-boolean cancelled)', async () => {
  const s = standIn({ again: 'same', refusals: 1 })
  const origCmd = s.lib.command.bind(s.lib)
  let step = 0
  s.lib.command = (cmd, a) => {
    if (cmd === 'swap_cancel') {
      step++
      if (step === 1) return { swap: a.swap, cancelled: true, unknown: true }
      if (step === 2) return { swap: a.swap, cancelled: 'false' }
      if (step === 3) return { swap: a.swap, cancelled: true, done: 'true', spent_elsewhere: ['dead'] }
      if (step === 4) return { swap: a.swap, cancelled: true, unknown: 'true', spent_elsewhere: ['dead'] }
      if (step === 5) return { swap: a.swap, cancelled: true, held: 'sending', spent_elsewhere: ['dead'] }
      if (step === 6) return { swap: [a.swap], cancelled: true, spent_elsewhere: ['dead'] }
      if (step === 7) return { swap: null, cancelled: true, spent_elsewhere: ['dead'] }
      const sw = s.swaps.get(a.swap); sw.state = 'done'
      return { swap: a.swap, cancelled: false, done: true }
    }
    return origCmd(cmd, a)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => 1_000_000 })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'contradictory cancelled+unknown must not reprice')
  assert.equal(r.awaiting, true)
  r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'non-boolean cancelled must not reprice')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'malformed done:"true" alongside cancelled:true must not reprice')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'malformed unknown:"true" alongside cancelled:true must not reprice')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'held:"sending" alongside cancelled:true must not reprice')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'array-valued swap id must not reprice')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.swap, rec.swap, 'explicit null swap id must not reprice')
  r = await eng.advance(eng.records()[0])
  assert.equal(r.gone, null)
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled')
  assert.equal(s.posts.filter(([p]) => p === 'accept').length, 1, 'no replacement acceptance was ever posted')
})

test('a 422 margin refusal on a later acceptance retry triggers immediate re-quote, and a swap_cancel discovering completion settles without double-trading (#693)', async () => {
  const s = standIn({ again: 'none', respend: 500n, refusals: 0 })
  s.markRefused()
  const baseFetch = s.fetchJson
  let calls = 0
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/accept') && url.startsWith('http://m')) {
      calls++
      if (calls === 1) throw new Error('fetch failed')
      const e = new Error(`the server refused cosign_transfer (422 margin): a margin is outside the bounds: the reassignment leaves no margin that pays its fee: at least 580 of asset ${Y}`)
      e.status = 409
      e.body = { error: e.message, kind: 'refused' }
      throw e
    }
    return baseFetch(url, init)
  }
  const origCmd = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => {
    if (cmd === 'swap_cancel') {
      const sw = s.swaps.get(a.swap)
      sw.state = 'done'
      return { swap: a.swap, cancelled: false, done: true }
    }
    return origCmd(cmd, a)
  }
  let t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m', 'http://n'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.gone, undefined, 'first network failure is not treated as gone')
  // Second /v1/accept hits 422 margin; advanceGone runs swap_cancel which discovers the swap is done.
  const r = await eng.advance(eng.records()[0])
  assert.equal(calls, 2)
  assert.equal(r.gone, null, 'done swap clears gone instead of repricing')
  assert.equal(r.swap, rec.swap, 'never creates a second trade when cancel discovers completion')
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled', JSON.stringify(done))
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1)
})

test('a maker answering 409 "422 margin" without gone: true triggers immediate re-quote instead of waiting out the completion window (#693)', async () => {
  const s = standIn({ again: 'none', respend: 500n, refusals: 0 })
  s.markRefused()
  const baseFetch = s.fetchJson
  const acceptCounts = new Map()
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/accept')) {
      const b = JSON.parse(init.body)
      acceptCounts.set(b.swap, (acceptCounts.get(b.swap) || 0) + 1)
      if (url.startsWith('http://m')) {
        const e = new Error(`the server refused cosign_transfer (422 margin): a margin is outside the bounds: the reassignment leaves no margin that pays its fee: at least 580 of asset ${Y}, or 3684 of asset ${X}`)
        e.status = 409
        e.body = { error: e.message, kind: 'refused' }
        throw e
      }
    }
    return baseFetch(url, init)
  }
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m', 'http://n'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.ok(q.ok, q.why)
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.state, 'sent')
  assert.equal(rec.gone && rec.gone.code, 'margin', 'terminal 422 margin refusal detected on first /v1/accept')
  const deadSwap = rec.swap
  const r = await eng.advance(eng.records()[0])
  assert.equal(t - rec.sentAt, 0, 're-quoted immediately with zero wait')
  assert.equal(acceptCounts.get(deadSwap), 1, 'dead acceptance was never retried')
  assert.notEqual(r.maker, 'http://m', 'switched away from the maker whose completion hit 422 margin')
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled', JSON.stringify(done))
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1)
})

test('a maker answering 409 "is live now, not held for the swap" without gone: true triggers immediate re-quote instead of 20 blind retries (#685)', async () => {
  const s = standIn({ again: 'none', respend: 500n, refusals: 0 })
  s.markRefused()
  const baseFetch = s.fetchJson
  const acceptCounts = new Map()
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/accept')) {
      const b = JSON.parse(init.body)
      acceptCounts.set(b.swap, (acceptCounts.get(b.swap) || 0) + 1)
      if (url.startsWith('http://m')) {
        const e = new Error('refused: coin b4b758ea1234 is live now, not held for the swap')
        e.status = 409
        e.body = { error: e.message, kind: 'refused' }
        throw e
      }
    }
    return baseFetch(url, init)
  }
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m', 'http://n'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.ok(q.ok, q.why)
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.state, 'sent')
  assert.ok(rec.gone && rec.gone.gone, 'terminal not-held refusal detected on first /v1/accept')
  const deadSwap = rec.swap
  const r = await eng.advance(eng.records()[0])
  assert.equal(t - rec.sentAt, 0, 're-quoted immediately with zero wait')
  assert.equal(acceptCounts.get(deadSwap), 1, 'dead acceptance was never retried')
  assert.notEqual(r.maker, 'http://m', 'switched away from the maker whose coin was not held')
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'settled', JSON.stringify(done))
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1)
})

test('bounded re-quote: makers repeatedly returning structured coin_spent stop after GONE_MOST without looping (#685)', async () => {
  const s = standIn({ again: 'none', refusals: 0 })
  s.markRefused()
  const baseFetch = s.fetchJson
  let acceptCalls = 0
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/accept')) {
      acceptCalls++
      const e = new Error('maker coin was already spent')
      e.status = 409
      e.body = { error: e.message, code: 'coin_spent' }
      throw e
    }
    return baseFetch(url, init)
  }
  const t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m', 'http://n', 'http://p', 'http://q'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  await eng.confirm(q.choice, q.ticket)
  let r = eng.records()[0]
  for (let i = 0; i < 6 && r.state !== 'returned'; i++) r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'returned', JSON.stringify(r))
  assert.equal(r.gave.length, 3, 'stopped after GONE_MOST (3) attempts')
  assert.equal(acceptCalls, 3, 'exactly one /v1/accept per dead swap, never retried 20 times')
})

test('a coin "is sending now, not held for the swap" is NOT treated as gone and still settles once done', async () => {
  const s = standIn({ again: 'none', refusals: 0 })
  s.markRefused()
  const baseFetch = s.fetchJson
  let sendingLeft = 2
  const fetchJson = async (url, init) => {
    if (url.endsWith('/v1/accept') && sendingLeft > 0) {
      sendingLeft--
      const e = new Error('refused: coin b4b758ea1234 is sending now, not held for the swap')
      e.status = 409
      e.body = { error: e.message, kind: 'refused' }
      throw e
    }
    return baseFetch(url, init)
  }
  let t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.gone, undefined, 'sending is not treated as gone')
  t += 5_000
  let r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'sent')
  assert.equal(r.swap, rec.swap, 'still waiting on the original swap')
  assert.ok(!s.calls.includes('swap_cancel'), 'never cancelled while coin is sending')
  t += 5_000
  r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'settled', JSON.stringify(r))
  assert.equal([...s.swaps.values()].filter((x) => x.state === 'done').length, 1)
})

test('a fresh /v1/firm response reusing an already-cancelled swap id is never re-signed or re-submitted', async () => {
  const s = standIn({ again: 'none', refusals: 1 })
  const baseFetch = s.fetchJson
  let confirmedOffer = null
  let replayConfirmed = false
  const fetchJson = async (u, i) => {
    if (u.endsWith('/v1/firm')) {
      if (replayConfirmed && confirmedOffer) return confirmedOffer
      const res = await baseFetch(u, i)
      confirmedOffer = res
      return res
    }
    return baseFetch(u, i)
  }
  const origCmd = s.lib.command.bind(s.lib)
  let acceptSigns = 0
  s.lib.command = (cmd, a) => {
    if (cmd === 'swap_accept') acceptSigns++
    return origCmd(cmd, a)
  }
  let t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  assert.ok(q.ok, q.why)
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(acceptSigns, 1)
  replayConfirmed = true
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.state, 'repricing', 'reused cancelled swap id is rejected without signing again')
  assert.equal(acceptSigns, 1, 'swap_accept is never called a second time on a cancelled swap id')
  assert.equal(s.posts.filter(([p]) => p === 'accept').length, 1, 'cancelled swap id is never re-posted to /v1/accept')
  t += 120_000
  const done = await eng.advance(eng.records()[0])
  assert.equal(done.state, 'returned')
  assert.equal(acceptSigns, 1)
})

test('a replacement offer whose outer swap id mismatches swap_read, lacks swap_read.swap, or reuses the cancelled swap id is rejected before signing', async () => {
  for (const spoof of ['same', 'mismatch', 'omitted']) {
    const s = standIn({ again: 'same', refusals: 1 })
    const origCmd = s.lib.command.bind(s.lib)
    const acceptedOffers = []
    let spoofedOfferText = null
    s.lib.command = (cmd, a) => {
      if (cmd === 'swap_accept') acceptedOffers.push(a.offer)
      const res = origCmd(cmd, a)
      if (cmd === 'swap_read' && spoof === 'omitted' && a.offer === spoofedOfferText) {
        const { swap: _drop, ...withoutSwap } = res
        return withoutSwap
      }
      return res
    }
    const fetchJson = async (u, i) => {
      try { return await s.fetchJson(u, i) } catch (e) {
        if (u.endsWith('/v1/accept') && e.body && e.body.offer) {
          spoofedOfferText = e.body.offer.offer
          const fakeSwap = spoof === 'same' ? e.body.swap : 'spoofed-id'
          e.body = { code: 'margin', error: '422 margin', swap: e.body.swap, offer: { ...e.body.offer, swap: fakeSwap } }
        }
        throw e
      }
    }
    const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => 1_000_000 })
    const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
    const rec = await eng.confirm(q.choice, q.ticket)
    const r = await eng.advance(eng.records()[0])
    assert.ok(!acceptedOffers.includes(spoofedOfferText), `spoofed replacement offer (${spoof}) must never reach swap_accept`)
    if (spoof === 'same') {
      // A replacement reusing the dead swap id is ignored; the engine asks /v1/firm for a fresh offer and settles cleanly.
      assert.notEqual(r.swap, rec.swap, 'never reuses cancelled swap id')
      const done = await eng.advance(eng.records()[0])
      assert.equal(done.state, 'settled', JSON.stringify(done))
    } else {
      // A replacement whose outer swap id mismatches swap_read or omits swap_read.swap is rejected before swap_accept.
      assert.equal(s.swaps.has('spoofed-id'), false)
      assert.equal([...s.swaps.values()].filter((x) => x.state === 'accepted').length, 0, 'no untracked accepted swap left behind')
    }
    // Never posts an acceptance where swap != accept's swap.
    for (const [p, b] of s.posts) {
      if (p === 'accept') assert.equal(b.accept, 'swap-accept:' + b.swap, 'posted swap must match signed acceptance')
    }
  }
})

test('malformed legacy code/coin arrays and mismatched swap on done /v1/accept fail closed', async () => {
  assert.equal(acceptRefusalGone({ status: 409, body: { code: ['margin'], error: '422 margin' } }, 's1'), null)
  assert.equal(acceptRefusalGone({ status: 409, body: { coin: ['ab'], error: '422 margin' } }, 's1'), null)

  const s = standIn({ again: 'same', refusals: 0 })
  const baseFetch = s.fetchJson
  const fetchJson = async (u, i) => {
    if (u.endsWith('/v1/accept')) return { swap: 'other-swap', state: 'done' }
    return baseFetch(u, i)
  }
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => 1_000_000 })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const rec = await eng.confirm(q.choice, q.ticket)
  assert.equal(rec.makerDone, undefined, 'done response naming another swap must not mark makerDone')
  const r = await eng.advance(eng.records()[0])
  assert.equal(r.makerDone, undefined, 'advanceSwap also rejects done response naming another swap')
})

test('a late acceptance refusal from another tab never overwrites a completed replacement trade', async () => {
  const s = standIn({ again: 'same', refusals: 1 })
  let releaseDelayedAccept = null
  let markAcceptBlocked = null
  const acceptBlocked = new Promise((resolve) => { markAcceptBlocked = resolve })
  let delayedOnce = false
  const fetchA = async (u, i) => {
    if (u.endsWith('/v1/accept') && !delayedOnce) {
      delayedOnce = true
      await new Promise((resolve) => { releaseDelayedAccept = resolve; markAcceptBlocked() })
      const err = new Error('422 margin')
      err.status = 409
      err.body = { gone: true, code: 'margin', swap: JSON.parse(i.body).swap, error: '422 margin' }
      throw err
    }
    return s.fetchJson(u, i)
  }
  const engA = createEngine({ leaves: s.lib, fetchJson: fetchA, makers: () => ['http://m'], admitted, store: s.store, now: () => 1_000_000 })
  const engB = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => 1_000_000 })

  const q = await engA.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  const pendingConfirmA = engA.confirm(q.choice, q.ticket)
  await Promise.race([
    acceptBlocked,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timed out waiting for delayed /v1/accept')), 2000).unref()),
  ])

  // Tab B advances the same trade, cancels the refused swap, reprices, and completes the replacement.
  const b1 = await engB.advance(engB.records()[0])
  assert.equal(b1.state, 'sent')
  assert.notEqual(b1.swap, q.choice.offer.swap)
  const b2 = await engB.advance(engB.records()[0])
  assert.equal(b2.state, 'settled', 'Tab B settled the replacement trade')

  // Now Tab A's delayed refusal for the original swap resolves.
  releaseDelayedAccept()
  const aDone = await pendingConfirmA
  assert.equal(aDone.state, 'settled', 'late response returns current settled record')
  assert.equal(aDone.swap, b2.swap, 'late response preserves replacement swap id')

  // Subsequent advance keeps the completed replacement trade settled, never returned.
  const final = await engB.advance(engB.records()[0])
  assert.equal(final.state, 'settled')
  assert.equal(final.swap, b2.swap)
})

test('a retry returning done persists makerDone/makerDoneAt across mailbox checks and still cancels after MAKER_COMPLETE_MS', async () => {
  const s = standIn({ again: 'same', refusals: 0 })
  const baseFetch = s.fetchJson
  let acceptCalls = 0
  const fetchJson = async (u, i) => {
    if (u.endsWith('/v1/accept')) {
      acceptCalls++
      if (acceptCalls === 1) throw new Error('temporary network drop')
      // Return done without actually marking the swap done in the library, simulating a lying/stalled maker.
      return { swap: JSON.parse(i.body).swap, state: 'done' }
    }
    return baseFetch(u, i)
  }
  const origCmd = s.lib.command.bind(s.lib)
  s.lib.command = (cmd, a) => (cmd === 'mailbox' ? {} : origCmd(cmd, a))
  let t = 1_000_000
  const eng = createEngine({ leaves: s.lib, fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const q = await eng.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  await eng.confirm(q.choice, q.ticket)
  assert.equal(acceptCalls, 1)

  // First advance retries /v1/accept, receives done, persists makerDone + makerDoneAt before mailbox reload.
  t += 5_000
  const r1 = await eng.advance(eng.records()[0])
  assert.equal(r1.state, 'sent')
  assert.equal(r1.makerDone, true)
  assert.equal(r1.makerDoneAt, t)
  assert.equal(acceptCalls, 2)

  // Second advance within MAKER_COMPLETE_MS does NOT re-POST /v1/accept.
  t += 10_000
  const r2 = await eng.advance(eng.records()[0])
  assert.equal(r2.state, 'sent')
  assert.equal(r2.makerDone, true)
  assert.equal(acceptCalls, 2)

  // Past MAKER_COMPLETE_MS, swap_cancel runs and returns funds instead of hanging forever.
  t += 130_000
  const r3 = await eng.advance(eng.records()[0])
  assert.equal(r3.state, 'returned', 'stalled makerDone swap cancels after MAKER_COMPLETE_MS')
  assert.ok(s.calls.includes('swap_cancel'))
})

test('a late swap_cancel error in another tab never overwrites a settled replacement trade', async () => {
  const s = standIn({ again: 'same', refusals: 1 })
  let t = 1_000_000
  let releaseCancelErr = null
  let markCancelBlocked = null
  const cancelBlocked = new Promise((resolve) => { markCancelBlocked = resolve })
  let delayCancelOnce = true
  const origCmd = s.lib.command.bind(s.lib)
  const libA = {
    async command (cmd, a) {
      if (cmd === 'swap_cancel' && delayCancelOnce) {
        delayCancelOnce = false
        await new Promise((resolve) => { releaseCancelErr = resolve; markCancelBlocked() })
        throw new Error('transient cancel error')
      }
      return origCmd(cmd, a)
    },
  }
  const fetchA = async (u, i) => {
    if (u.endsWith('/v1/accept')) throw new Error('network error')
    return s.fetchJson(u, i)
  }
  const engA = createEngine({ leaves: libA, fetchJson: fetchA, makers: () => ['http://m'], admitted, store: s.store, now: () => t })
  const engB = createEngine({ leaves: s.lib, fetchJson: s.fetchJson, makers: () => ['http://m'], admitted, store: s.store, now: () => t })

  const q = await engA.quote({ payAsset: X, receiveAsset: Y, amount: '400000' })
  await engA.confirm(q.choice, q.ticket)
  // Advance clock past MAKER_COMPLETE_MS so Tab A's advanceSwap enters swap_cancel.
  t += 130_000
  const pendingCancelA = engA.advance(engA.records()[0])
  await Promise.race([
    cancelBlocked,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timed out waiting for delayed swap_cancel')), 2000).unref()),
  ])

  // Meanwhile Tab B gets 409 gone, cancels the original swap, reprices, and settles the replacement.
  const b1 = await engB.advance(engB.records()[0])
  assert.equal(b1.state, 'sent')
  assert.notEqual(b1.swap, q.choice.offer.swap)
  const b2 = await engB.advance(engB.records()[0])
  assert.equal(b2.state, 'settled')

  // Tab A's delayed swap_cancel now rejects: must NOT revert stored record back to sent original swap.
  releaseCancelErr()
  const aRes = await pendingCancelA
  assert.equal(aRes.state, 'settled')
  assert.equal(aRes.swap, b2.swap)
  assert.equal(engB.records()[0].state, 'settled')
  assert.equal(engB.records()[0].swap, b2.swap)
})

// The SeqDEX methods' terms: what a site may ask, what the wallet's own quote must say, and the
// words of the approval dialog (docs/PAGE_API.md, "SeqDEX Bitcoin fills and perpetuals"). The site
// names an order or a change to its vault. Only the wallet supplies execution prices, fees, lock
// heights and the two legs of a BTC cross-pair. The rules are the browser extension's
// (its src/seqdex-terms.js). No DOM, no network, no keys.

const MAX_ATOMS = 400_000_000n * 100_000_000n
const MAX_SATS = 21_000_000n * 100_000_000n
const U64 = (1n << 64n) - 1n
const MAX = 10n ** 16n // SeqDEX price and size domains
const E8 = 100_000_000n
const abs = (n) => n < 0n ? -n : n
const ceil = (n, d) => (n + d - 1n) / d
// An exact decimal, with no locale and no grouping: the same facts give the same approval digest.
function decimal (n, places) {
  const v = BigInt(n), unit = 10n ** BigInt(places)
  const part = (abs(v) % unit).toString().padStart(places, '0').replace(/0+$/, '')
  return (v < 0n ? '-' : '') + abs(v) / unit + (places && part ? '.' + part : '')
}
const usd = (n) => decimal(n, 8) + ' USD'
const btc = (n) => decimal(n, 8) + ' BTC (' + n + ' sats)'

export function codedError (code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function check (ok, why) {
  if (!ok) throw codedError('INVALID_PARAMS', 'INVALID_PARAMS: ' + why)
}

function fields (v, names) {
  check(v && typeof v === 'object' && !Array.isArray(v), 'expected an object')
  const proto = Object.getPrototypeOf(v)
  check(proto === Object.prototype || proto === null, 'expected an object')
  for (const k of names) check(Object.hasOwn(v, k), k + ' is required')
  check(Object.keys(v).length === names.length, 'unexpected fields in request')
}

export function hex (v, name) {
  check(typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v), name + ' must be 64 hex characters')
  return v.toLowerCase()
}

function count (v, name, min = 1n, max = MAX_ATOMS) {
  check(typeof v === 'string' && /^-?(0|[1-9]\d{0,31})$/.test(v) && v !== '-0',
    name + ' must be a decimal integer string')
  check(BigInt(v) >= min && BigInt(v) <= max, name + ' is out of range')
  return v
}

function integer (v, name, min, max) {
  check(Number.isSafeInteger(v) && !Object.is(v, -0) && v >= min && v <= max, name + ' must be an integer from ' + min + ' to ' + max)
  return v
}

function coin (v, name, min = 0n) {
  fields(v, ['asset', 'atoms'])
  return { asset: hex(v.asset, name + ' asset'), atoms: count(v.atoms, name, min) }
}

// Names come from the wallet's asset record, which an issuer can influence. One that could hide,
// reorder or flood the dialog's text is not shown. The full asset id always is.
const UNREADABLE = /[\p{C}\p{Zl}\p{Zp}]/u
function assetWords (assetMeta) {
  const record = (asset) => {
    let m = null
    try { m = assetMeta(asset) } catch {}
    const named = m && !m.unnamed && typeof m.ticker === 'string' && m.ticker.trim() && m.ticker !== '?' &&
      m.ticker.length <= 32 && !UNREADABLE.test(m.ticker)
    return named ? m : null
  }
  return {
    name: (asset) => record(asset)?.ticker ?? null,
    amount ({ asset, atoms }) {
      const m = record(asset), places = m?.precision
      const label = Number.isInteger(places) && places >= 0 && places <= 18
        ? decimal(atoms, places) + ' ' + m.ticker + ' (' + atoms + ' atoms)' : atoms + ' atoms'
      return label + ' of ' + asset
    },
  }
}

function payLock (p, confidential) {
  const passive = Object.hasOwn(p, 'paylock_covenant')
  const kind = passive ? 'paylock_covenant' : 'paylock'
  fields(p, ['base', 'quote', 'offerId', 'takeBase', 'side', kind])
  check(p.quote === 'BTC', 'PayLock quote must be BTC')
  check(typeof p.offerId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(p.offerId), 'invalid offerId')
  check(p.side === 'buy' || p.side === 'sell', 'side must be buy or sell')
  check(!passive || (!confidential && p.side === 'buy'), 'a covenant fill buys an explicit Sequentia asset')
  const takeBase = count(p.takeBase, 'takeBase')
  const t = p[kind]
  fields(t, ['priceSat', 'feeMode', ...(passive ? ['priceSatNum', 'priceSatDen', 'minLot', 'bond'] : [])])
  check(t.feeMode === 'PREPAID_CREDIT' || (!confidential && t.feeMode === 'SEQ_DRIP'),
    confidential ? 'a confidential swap requires PREPAID_CREDIT' : 'unknown PayLock feeMode')
  const terms = { priceSat: count(t.priceSat, 'priceSat', 1n, MAX_SATS), feeMode: t.feeMode }
  if (passive) {
    terms.priceSatNum = count(t.priceSatNum, 'priceSatNum', 1n, U64)
    terms.priceSatDen = count(t.priceSatDen, 'priceSatDen', 1n, U64)
    terms.minLot = count(t.minLot, 'minLot', 2n, BigInt(takeBase))
    terms.bond = coin(t.bond, 'reservation bond', 1n)
    const price = (n) => ceil(BigInt(n) * BigInt(t.priceSatNum), BigInt(t.priceSatDen))
    check(price(t.minLot) >= 546n && price(takeBase) === BigInt(t.priceSat), 'covenant price or minimum lot mismatch')
  }
  return { base: hex(p.base, 'base asset'), quote: 'BTC', offerId: p.offerId, takeBase, side: p.side, [kind]: terms }
}

function swapDisplay (page, p, r, confidential, { name, amount }) {
  const t = p.paylock || p.paylock_covenant
  const prepaid = t.feeMode === 'PREPAID_CREDIT'
  fields(r, ['floor', 'deadline', 'btcFeeSats', 'fee', 'confidential', ...(prepaid ? [] : ['dripAtoms'])])
  check(r.confidential === confidential, 'confidential leg mismatch')
  const floor = integer(r.floor, 'Bitcoin funding height', 0, 499999708)
  const deadline = integer(r.deadline, 'Bitcoin deadline', floor + 3, 499999711)
  if (t.bond) check(deadline === floor + 12, 'covenant longstop must be 300 Bitcoin blocks after reservation')
  const buy = p.side === 'buy'
  const base = amount({ asset: p.base, atoms: p.takeBase })
  const price = btc(t.priceSat)
  const feeSats = count(r.btcFeeSats, 'Bitcoin fee', 0n, MAX_SATS)
  if (buy) check(BigInt(feeSats) + BigInt(t.priceSat) <= MAX_SATS, 'Bitcoin payment and fee exceed the money limit')
  if (!prepaid) count(r.dripAtoms, 'drip fee', 0n, MAX_ATOMS - BigInt(p.takeBase))
  const rows = [
    ['Site', page], ['Action', t.bond ? 'Reserve and fill a PayLock covenant' : 'Fill a PayLock order'],
    ['Market', (name(p.base) || 'Sequentia asset') + ' / BTC on Bitcoin testnet4'],
    ['Direction', buy ? 'Buy with bitcoin' : 'Sell for bitcoin'],
    ['You send', buy ? price : base], ['You receive', buy ? base : price],
    ['Bitcoin network fee', btc(feeSats)],
    ['Sequentia network fee', amount(coin(r.fee, 'Sequentia fee'))],
    ['Settlement fee', prepaid ? t.priceSat + ' BtcFeeCredit atoms from escrow are burned on claim'
      : amount({ asset: p.base, atoms: r.dripAtoms }) + ' paid from the lock to stakers'],
    ['Bitcoin heights', 'Funding floor ' + floor + ', target ' + deadline + ', cancellation lock time ' + (deadline - 2) +
      ', emergency refund from ' + (deadline + 288)],
    ['Offer', p.offerId],
  ]
  let warning = 'The Bitcoin payment is public. The seller can reclaim the locked asset after the emergency wait if the claim has not settled.'
  if (t.bond) {
    rows.push(['Price', t.priceSatNum + ' sats per ' + t.priceSatDen + ' atoms, minimum ' + t.minLot + ' atoms'],
      ['Reservation bond', amount(t.bond)])
    warning += ' You recover the bond on claim and lose it to the seller on refund.'
  }
  if (confidential) warning += ' Only the Sequentia leg is confidential. The credit burn reveals the BTC price.'
  return { rows, warning }
}

// Market id is the index in SeqDEX's launch catalog. Each row gives the
// underlying, its size precision and maximum leverage while open.
const MARKETS = [
  ['BTC', 8, 40], ['ETH', 8, 25], ['SOL', 6, 20], ['SEQ', 8, 10], ['XRP', 6, 20],
  ['HYPE', 6, 10], ['ZEC', 8, 10], ['DOGE', 4, 10], ['NVDA', 6, 20], ['TSLA', 6, 20],
  ['MSTR', 6, 15], ['AAPL', 6, 20], ['AMZN', 6, 20], ['GOOGL', 6, 20], ['META', 6, 20],
  ['MSFT', 6, 20], ['COIN', 6, 15], ['HOOD', 6, 15], ['SP500', 6, 40], ['US100', 6, 40],
  ['XAU', 6, 25], ['XAG', 6, 20], ['WTI', 6, 20], ['BRENT', 6, 20], ['COPPER', 6, 15],
]
const market = (id) => integer(id, 'market_id', 0, MARKETS.length - 1)

function perpOrder (p) {
  fields(p, ['market_id', 'side', 'type', 'size', 'priced_in', 'price', 'price_decimals', 'rest', 'reduce_only', 'leverage'])
  const id = market(p.market_id), cross = p.priced_in === 'BTC'
  check(p.priced_in === 'USD' || (cross && id !== 0), 'expected a USD market or a non-BTC market priced in BTC')
  check(p.price_decimals === (cross ? 12 : 8), 'price_decimals does not match priced_in')
  check(p.side === 'buy' || p.side === 'sell', 'side must be buy or sell')
  check(p.type === 'limit' || p.type === 'market', 'type must be limit or market')
  check(typeof p.rest === 'boolean' && (!p.rest || p.type === 'limit'), 'only a limit order can rest')
  check(typeof p.reduce_only === 'boolean', 'reduce_only must be boolean')
  return { market_id: id, side: p.side, type: p.type, size: count(p.size, 'size', 1n, MAX),
    priced_in: p.priced_in, price: count(p.price, 'price', 1n, cross ? U64 : MAX), price_decimals: p.price_decimals,
    rest: p.rest, reduce_only: p.reduce_only, leverage: integer(p.leverage, 'leverage', 1, MARKETS[id][2]) }
}

// The request as plain data, read once, with every field checked. No unknown field passes.
export function normalize (method, raw) {
  let p
  try { p = structuredClone(raw) } catch { check(false, 'unreadable request parameters') }
  check(p && typeof p === 'object' && !Array.isArray(p), 'expected request parameters')
  switch (method) {
    case 'getFeeCreditStatus':
      fields(p, ['asset'])
      return { asset: p.asset === 'BTC' ? 'BTC' : hex(p.asset, 'asset') }
    case 'dexFillPayLock':
    case 'dexSwapConfidentialBtc':
      return payLock(p, method === 'dexSwapConfidentialBtc')
    case 'getPerpAccount':
    case 'exitPerpAccount':
      fields(p, [])
      return {}
    case 'openPerpAccount':
      fields(p, ['asset', 'amount'])
      return { asset: hex(p.asset, 'settlement asset'), amount: count(p.amount, 'deposit') }
    case 'splicePerpAccount':
      fields(p, ['direction', 'asset', 'amount'])
      check(p.direction === 'deposit' || p.direction === 'withdraw', 'direction must be deposit or withdraw')
      return { direction: p.direction, asset: hex(p.asset, 'collateral asset'), amount: count(p.amount, 'collateral') }
    case 'pledgePerpBtc':
      fields(p, ['sats'])
      return { sats: count(p.sats, 'Bitcoin pledge in sats', 50_000n, MAX_SATS) }
    case 'placePerpOrder':
      return perpOrder(p)
    default: throw new Error('unknown method: ' + method)
  }
}

function tradeRows (p, r, rows) {
  const [base, decimals] = MARKETS[p.market_id], cross = p.priced_in === 'BTC'
  const unit = 10n ** BigInt(decimals), buy = p.side === 'buy'
  const q = BigInt(p.size) * (buy ? 1n : -1n)
  check(BigInt(r.state_seq) < U64, 'state sequence overflow')
  check(Array.isArray(r.fills) && r.fills.length === (cross ? 2 : 1), 'wrong number of legs for this pair')
  const legs = Array.from(r.fills, (f, i) => {
    fields(f, ['marketId', 'delta', 'price', 'aggressor', 'before'])
    check(market(f.marketId) === (i ? 0 : p.market_id), 'wrong market for trade leg')
    const delta = BigInt(count(f.delta, 'position change', -MAX, MAX))
    const before = BigInt(count(f.before, 'previous position', -MAX, MAX))
    check(delta !== 0n && abs(before + delta) <= MAX, 'invalid position size')
    if (p.reduce_only) check(before * delta < 0n && abs(delta) <= abs(before), 'each leg must reduce an existing position')
    check(typeof f.aggressor === 'boolean', 'missing maker or taker role')
    const price = BigInt(count(f.price, 'fill price', 1n, MAX))
    const notional = ceil(abs(delta) * price, i ? E8 : unit)
    return { before, delta, price, notional, taken: f.aggressor ? notional : 0n }
  })
  const [a, b] = legs
  check(a.delta === q, 'wrong direction or size')
  let closeWarning = ''
  if (cross) {
    // Hedge to the nearest satoshi, rounding ties away from zero. A complete
    // reduce-only close can unwind the original hedge after the ratio moves.
    const n = abs(q) * a.price * E8, d = b.price * unit
    const hedge = (2n * n + d) / (2n * d)
    check(q * b.delta < 0n, 'the BTC hedge must be on the opposite side')
    if (abs(b.delta) !== hedge) {
      check(p.reduce_only && legs.every((l) => l.before + l.delta === 0n), 'BTC hedge does not match the other leg')
      closeWarning = 'This closes both positions in full. The BTC amount differs from a new hedge at these prices. '
    }
  }
  const actual = cross ? a.price * 10n ** 12n : a.price
  const bound = BigInt(p.price) * (cross ? b.price : 1n)
  check(buy ? actual <= bound : actual >= bound, 'trade exceeds the requested price limit')

  // A cross-pair pays once on the larger taker notional, after conversion
  // to the settlement asset. A resting maker's leg contributes zero.
  check(r.settle_decimals === 6 || r.settle_decimals === 8, 'unknown settlement precision')
  const scale = r.settle_decimals === 6 ? 100n : 1n
  const charge = b && b.taken > a.taken ? b.taken : a.taken
  const bps = BigInt(integer(r.fee_bps, 'fee rate', 2, 10000))
  check(BigInt(r.fee.atoms) === charge / scale * bps / 10000n, 'trade fee mismatch')
  rows.push(['Market', base + '-' + p.priced_in],
    ['Direction', (buy ? 'Buy' : 'Sell') + (p.reduce_only ? ' to reduce only' : '')],
    [p.type === 'limit' ? 'Limit price' : 'Worst price', decimal(p.price, p.price_decimals) + ' ' + p.priced_in],
    ['Leverage', p.leverage + 'x'], ['Collateral change', 'No deposit or withdrawal. The fee comes from settlement collateral.'],
    ['Next state', String(BigInt(r.state_seq) + 1n)], ['USD notional', usd(a.notional)])
  if (cross) rows.push(['BTC notional', btc(abs(b.delta))])
  legs.forEach(({ before, delta, price, notional }, i) => {
    const symbol = i ? 'BTC' : base
    const position = (n) => n === 0n ? 'flat' : (n < 0n ? 'short ' : 'long ') + decimal(abs(n), i ? 8 : decimals)
    rows.push([symbol + '-USD', (delta > 0n ? 'Buy ' : 'Sell ') + decimal(abs(delta), i ? 8 : decimals) +
      ' ' + symbol + ' at ' + usd(price) + ' (' + usd(notional) + ', ' + (r.fills[i].aggressor ? 'taker' : 'maker') + ')'],
      [symbol + ' position', 'From ' + position(before) + ' to ' + position(before + delta)])
  })
  rows.push(['Fee rate', bps + ' basis points on ' + usd(charge) + ' of taker volume'])
  return (cross ? 'One signature covers both legs in one atomic state step. Both execute together or neither does. The BTC hedge changes your shared BTC-USD position. ' : '') +
    closeWarning + 'This signs one fill only. ' + (p.rest ? 'No order will remain on the book. ' : '') + 'Losses can use collateral across the vault.'
}

const TITLES = {
  dexFillPayLock: 'Fill a Bitcoin order with PayLock for ',
  dexSwapConfidentialBtc: 'Swap bitcoin with a confidential Sequentia payment for ',
  openPerpAccount: 'Open a perpetuals vault for ',
  placePerpOrder: 'Sign a perpetuals trade for ',
  splicePerpAccount: 'Change your vault collateral for ',
  pledgePerpBtc: 'Lock bitcoin as collateral for ',
  exitPerpAccount: 'Start a unilateral vault exit for ',
}

// The one dialog of a request: `p` is the site's request (normalize), `r` the wallet's own quote.
// It throws unless the quote is complete, exact and within the request.
export function approvalDisplay ({ page, siteName, assetMeta }, method, p, r) {
  const swap = !!(p.paylock || p.paylock_covenant), words = assetWords(assetMeta)
  const shown = swap ? swapDisplay(page, p, r, method === 'dexSwapConfidentialBtc', words) : vaultDisplay(page, method, p, r, words)
  return { title: TITLES[method] + siteName + '?',
    text: siteName + (swap ? ' asks you to swap across two chains.' : ' asks you to change your perpetuals account.'), ...shown }
}

function vaultDisplay (page, method, p, r, { amount }) {
  const extra = {
    openPerpAccount: [], splicePerpAccount: [], exitPerpAccount: ['notional_usd'],
    placePerpOrder: ['fills', 'fee_bps', 'settle_decimals'],
    pledgePerpBtc: ['fund_height', 'longstop', 'btc_price', 'btcFeeSats'],
  }
  fields(r, ['vault_id', 'funding_epoch', 'state_seq', 'fee', 'margin_usd', ...extra[method]])
  const vault = hex(r.vault_id, 'vault id')
  const epoch = count(r.funding_epoch, 'funding epoch', 0n, U64)
  const seq = count(r.state_seq, 'state sequence', 0n, U64)
  const trade = method === 'placePerpOrder', exit = method === 'exitPerpAccount'
  const action = {
    openPerpAccount: 'Open a cross-margin vault', splicePerpAccount: 'Splice vault collateral',
    placePerpOrder: 'Sign one perpetuals state step', pledgePerpBtc: 'Pledge bitcoin as collateral',
    exitPerpAccount: 'Start a unilateral exit',
  }[method]
  const rows = [['Site', page], ['Action', action], ['Funding epoch', epoch], ['State sequence', seq]]
  const fee = coin(r.fee, 'fee')
  const margin = usd(count(r.margin_usd, 'available margin', -(10n ** 26n), 10n ** 26n))
  let warning
  if (trade) {
    warning = tradeRows(p, r, rows)
  } else if (exit) {
    rows.push(['Open positions', usd(count(r.notional_usd, 'gross notional', 0n, 10n ** 26n)) + ' gross notional'],
      ['Collateral change', 'Moves into the exit contest. Final balances depend on settlement prices and losses.'])
    warning = 'Wait 120 Sequentia blocks before an uncontested exit can settle. A higher signed state, liquidation or closed markets can extend the wait. There is no immediate payout.'
  } else if (method === 'pledgePerpBtc') {
    const h = integer(r.fund_height, 'Bitcoin funding height', 1, 499999999 - 4320)
    const stop = integer(r.longstop, 'Bitcoin longstop', h + 4320, Math.min(499999999, h + 4608))
    const price = BigInt(count(r.btc_price, 'BTC price', 1n, MAX))
    const feeSats = count(r.btcFeeSats, 'Bitcoin fee', 0n, MAX_SATS - BigInt(p.sats))
    rows.push(['Collateral locked', btc(p.sats) + ' on Bitcoin testnet4'],
      ['Value', usd(BigInt(p.sats) * price / E8) + ' at ' + usd(price) + ' per BTC'],
      ['Bitcoin network fee', btc(feeSats)],
      ['Bitcoin heights', 'Funding ' + h + ', credit expires at ' + (stop - 1008) + ', seizure cutoff ' + (stop - 288) + ', reclaim at ' + stop])
    warning = 'Your BTC is locked and can be seized to cover losses. Without early release, you may have to wait about 30 to 32 days to reclaim it.'
  } else {
    const open = method === 'openPerpAccount'
    if (open) check(epoch === '0' && seq === '0', 'a new vault must start at epoch and state zero')
    else {
      check(BigInt(epoch) < U64, 'funding epoch overflow')
      rows.push(['Next funding epoch', String(BigInt(epoch) + 1n)])
    }
    const withdraw = p.direction === 'withdraw'
    rows.push([withdraw ? 'Withdraw from vault' : 'Deposit into vault', amount({ asset: p.asset, atoms: p.amount })])
    warning = open ? 'This locks your deposit as collateral for all positions. Losses can use the entire deposit.'
      : 'The old vault remains in force until the splice confirms.' + (withdraw ? ' Withdrawing reduces your protection against liquidation.' : '')
  }
  rows.push([exit ? 'Available margin now' : 'Available margin after', margin],
    [trade ? 'Trading fee' : 'Sequentia network fee', amount(fee)], ['Vault', vault])
  return { rows, warning }
}

// Return only public fields of this site's account. Amounts follow the
// integer units in SeqDEX's perp-feed and perp-math modules.
export function accountResult (a) {
  check(a && typeof a === 'object' && !Array.isArray(a), 'invalid account')
  const s = a.settle
  check(s && typeof s === 'object' && !Array.isArray(s), 'invalid settlement asset')
  const ticker = s.ticker
  const decimals = s.decimals
  const balance = count(s.balance, 'balance', 0n)
  check(['USDC', 'USDT'].includes(ticker) && [6, 8].includes(decimals), 'unknown settlement asset')
  const list = (items, max, read) => {
    check(Array.isArray(items) && items.length <= max, 'invalid account entries')
    const out = Array.from(items, read)
    check(new Set(out.map((x) => x.market_id)).size === out.length, 'duplicate market')
    return out
  }
  check(Object.hasOwn(a, 'btc_pledge'), 'btc_pledge is required')
  const b = a.btc_pledge
  let btcPledge = null
  if (b !== null) {
    check(b && typeof b === 'object' && !Array.isArray(b), 'invalid pledge')
    const creditActive = b.credit_active
    check(typeof creditActive === 'boolean', 'unknown pledge status')
    btcPledge = { sats: count(b.sats, 'pledged sats', 50000n, MAX_SATS), credit_active: creditActive }
  }
  const funding = 10n ** 20n * (1n << 32n)
  const realized = count(a.realized_pnl_usd, 'realized PnL', -(10n ** 18n), 10n ** 18n)
  const collateral = list(a.collateral, 2, (c) => ({
    market_id: market(c.market_id), balance: count(c.balance, 'collateral', 0n),
    init_bps: integer(c.init_bps, 'initial weight', 0, 10000), maint_bps: integer(c.maint_bps, 'maintenance weight', 0, 10000),
  }))
  const positions = list(a.positions, 16, (v) => {
    const size = count(v.size, 'position', -MAX, MAX)
    check(size !== '0', 'empty position')
    return { market_id: market(v.market_id), size, entry_price: count(v.entry_price, 'entry price', 1n, MAX),
      entry_funding: count(v.entry_funding, 'entry funding', -funding, funding) }
  })
  return {
    settle: { ticker, decimals, balance },
    realized_pnl_usd: realized,
    btc_pledge: btcPledge,
    collateral,
    positions,
  }
}

export function creditResult (p, r) {
  const asset = r.asset === 'BTC' ? 'BTC' : hex(r.asset, 'asset')
  check(asset === p.asset, 'wrong fee credit asset')
  return { asset, creditAsset: hex(r.creditAsset, 'credit asset'),
    availableAtoms: count(r.availableAtoms, 'available credits', 0n), lockedAtoms: count(r.lockedAtoms, 'locked credits', 0n) }
}

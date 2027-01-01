# The web wallet's page API

The web wallet serves its mode and its leaf rail to code running in its own pages, in the
shape the browser extension's provider serves them to sites (the extension's
`doc/PROVIDER.md`, sections "The wallet's mode" and "Leaves"). A page written against one
works against the other: the methods, their arguments, their answers and their refusals are
the same.

Two ways in:

- **On the wallet's page**, `window.sequentiaWallet` once the wallet is open:
  `request({ method, params })` answers a promise, `on(event, handler)` and
  `removeListener(event, handler)` subscribe and unsubscribe. `isSequentiaWallet` is `true`.
- **On another page of the wallet's origin**, the `BroadcastChannel` named
  `sequentia-wallet`, while a wallet page is open: post
  `{ type: 'request', id, from, method: 'getWalletMode' }` and the wallet answers
  `{ type: 'answer', id, to: from, ok: true, result: { mode } }`; it posts
  `{ type: 'event', event: 'modeChanged', data: { mode } }` whenever the mode changes. The leaf
  methods are not served over the channel: they are on the wallet's page.
- **A site of the wallet's origin** (SeqDEX at `/dex/`) trades through an open wallet page over
  the same channel, once the wallet's owner connects it there. See "Sites of this origin" below.

There is no connection step for the wallet's own page: the page API is the wallet's own, on its own
origin. A site of the origin connects first, as below.

## The mode

### `getWalletMode()`: silent

`{ mode: 'developer' | 'user' }`. The mode is one setting (Settings → Mode), kept for each
wallet, user mode until the user changes it. The words are the same in every Sequentia
wallet:

- **User mode**: The wallet chooses how value moves.
- **Developer mode**: Leaves as a rail you can choose, and the developer tools (the Leaves and
  Contracts tabs). The Balance tab is the same in both modes.

A page follows the mode: its developer features show in developer mode only. `modeChanged`
(`{ mode }`) fires when the user changes it.

## Leaves (developer mode)

Leaves are coins of Sequentia assets held in an operator's tree, off the chain. In user mode
every method below refuses, and no leaf event reaches the page; the wallet's leaf wallet
keeps syncing all the same once the wallet has joined an operator, and its value counts in
each asset's figure and the headline; the wallet's own Trade tab trades from it in user mode
without naming it, and no page method reaches that. Native BTC is never a leaf: a tree on Sequentia holds
no BTC.

Every answer and refusal is the leaf wallet library's (it runs in `leaves/worker.js`).
Refusals common to every method:

- `leaves are a developer-mode rail: turn developer mode on in the wallet's Settings`
- `this wallet has not joined a leaf operator: join one in the wallet's Leaves tab`
- `the user rejected the request`, for a method behind the approval dialog
- a refusal of the library, in its words (`refused: …`, `the server refused …`)

| Method | Approval | Answers |
| --- | --- | --- |
| `getLeafBalances()` | silent | `{ leaves: { asset: { total, states } }, onchain: { asset: atoms }, value, schedule }` |
| `getLeafAddress()` | silent | `{ address, script_pubkey }`: the leaf wallet's on-chain address, the same each time |
| `requestLeafReceive({ asset?, amount? })` | the dialog shows the asset and amount, or "any" | the library's `receive`: `{ request, details }` |
| `sendLeaves({ request, asset?, amount? })` | the dialog shows the asset, the amount, the receiver's key and mailbox, the lapse | the library's `send` |
| `boardLeaves({ asset, amount, fee_asset? })` | the dialog shows the amount, the fee and the size, from the library's `board_quote` | the library's `board`, paid on the fee shown only |
| `exitLeaf({ leaf_id, fee_asset? })` | the dialog shows each transaction's size, fee and what pays it, the claim's fee and the exit delay, from the library's `exit_quote` | the library's `exit`, broadcast on the fees shown only |

Amounts are atoms, as strings. A board's fee is in `fee_asset`, or in the asset boarded when
none is named; nothing else is chosen. An exit's fees are paid from what each transaction
carries for them where that pays the node's floor, and otherwise from an on-chain coin of the
leaf wallet's, in `fee_asset` or in the asset the library chooses.

A board or an exit whose fees changed between the dialog and the signature is refused before
anything is registered or broadcast:
`refused: the board's fee changed since it was shown; it is now {…}`,
`refused: the exit's fees changed since they were shown; they are now {…}`.

Events, in developer mode only:

- `leafArrived`: `{ leaf_id, asset, value, kind }` for each coin a read of the mailbox took in,
  and for each coin paid to a code another wallet of the phrase handed out, once the catch-up has
  taken it in (also when one sync both reads the payment and takes it in). Other coins a catch-up
  takes in (those the phrase's other wallets made themselves) are not announced.
- `leafSyncDue`: `{ now, next_sync_at, why }` when the library's schedule falls due.

## Example

```js
const w = window.sequentiaWallet
const { mode } = await w.request({ method: 'getWalletMode' })
document.querySelector('#leafFeatures').hidden = mode !== 'developer'
w.on('modeChanged', ({ mode }) => { document.querySelector('#leafFeatures').hidden = mode !== 'developer' })
if (mode === 'developer') {
  const { address } = await w.request({ method: 'getLeafAddress' })
  const board = await w.request({ method: 'boardLeaves', params: { asset, amount: '1000000' } })
}
```

## Sites of this origin

A site served on the wallet's origin trades through an open wallet page over the
`sequentia-wallet` channel, with the messages of the browser extension's `doc/PAIRING.md` ("Same
origin"): the site posts `{ type: 'hello', from }`, every open wallet page answers
`{ type: 'here', to, wallet, provider: 'sequentia-web-wallet', mode }`, and the site sends
`{ type: 'request', id, from, wallet, page, method, params }` to one of them, which answers
`{ type: 'answer', id, to, wallet, ok, result | error, code? }` (with `code` present only for allowlisted documented error codes).

The methods are the provider protocol's (the extension's `doc/PROVIDER.md`), with its params,
answers and refusals:

| Method | Approval | Answers |
| --- | --- | --- |
| `getCapabilities()` | silent | `{ provider: 'sequentia-web-wallet', methods, events, features }` |
| `getWalletMode()` | silent | `{ mode }` |
| `connect()` | this page's dialog: "Connect <site>?", the site named by the path it is served at: SeqDEX (`/dex/`), Emissio (`/emissio/`), Compages (`/bridge/`), Pignus (`/lending/`), Staking Pools (`/pools/`), otherwise "This site" | `{ network, address }` (the shared `tb1` address) |
| `getAccounts()` | silent | `{ accounts: [account] }`, or `[]` until connected |
| `getBalances()` | silent | `{ assets, btc, leaves, total, arriving, spendable }` (and `by_place` in developer mode): on-chain Sequentia assets, BTC on the chain, what is held as leaves and spendable now, one figure per asset wherever it is held, what of it is arriving, and what a trade can pay from now (the composer's own figure), each in atoms |
| `placeOrder({ type, base, quote, side, amount, price?, post_only?, rest?, min_fill?, take_back_after? })` | this page's dialog | `{ trade, filled, failed, order, order_error, gave, got }`, or `{ trade, filled: 0, under_way: 1, state, … }` for a trade still being sent |
| `getOrders()` | silent | `{ orders, trades }` |
| `cancelOrder({ order })` | this page's dialog | `{ order, txid }` |
| `signMessage({ message })` | this page's dialog: "Sign a message for Emissio?" | `{ address, signature }`: the Sign tab's signature ("Bitcoin Signed Message", base64), by the key of the shared `tb1` address |
| `getNetwork()` | silent | `{ network, genesis }`: the network's name and its genesis block hash |
| `getAddress()` | silent | `{ address, index }`: the shared `tb1` address |
| `getUtxos({ asset? })` | silent | `{ utxos: [{ txid, vout, asset, value, scriptPubkey, address, height, explicit }] }`: the wallet's coins on the chain in the clear, the ones a site's transaction can spend |
| `signPset({ pset, allowSighash? })` | this page's dialog: "Sign a transaction for Pignus?" | `{ pset }`: signed for this wallet's inputs, neither finalized nor broadcast |
| `broadcast({ pset? , hex? })` | silent | `{ txid }`: a signed PSET finalized and sent, or a raw transaction sent, on Sequentia |
| `prepareCoins({ coins: [{ asset, amount }] })` | this page's dialog when anything moves: "Get coins ready for Pignus?" | `{ moved: [{ asset, amount }] }`: what was moved onto the chain, empty when the coins were there |
| `getStakerPublicKey()` | silent | `{ staker_pubkey }`: the wallet's staking key (`m/2/0`), compressed 66-hex public key |
| `getDelegationState()` | silent | `{ stakerPubkey, state, poolSigner, recordAtoms, recordTxid, stakedAtoms, liquidTseqAtoms, canJoin, canMove, canLeave, pendingNotice }`: current delegation state (`none`, `in-pool`, `waiting`, `leaving`, `unknown`), decimal string atom amounts, and action flags; never returns private keys |
| `delegateToPool({ signer })` | this page's dialog: "Join staking pool for <site>?" or "Switch staking pool for <site>?" | `{ txid, action: 'join' \| 'move', poolSigner }`: validates 66-hex compressed `signer` (`INVALID_PARAMS` before any wallet work), refuses self-delegation (`SELF_DELEGATION`), already delegated (`ALREADY_DELEGATED`), pending step (`PENDING_DELEGATION`), unread/unsupported staking (`STAKING_UNAVAILABLE`), concurrent staking request (`STAKING_BUSY`), and non-BIP39 wallets (`UNSUPPORTED_WALLET`); shows site, action, pool name and target pool key, pool-board warnings (undeclared, off-board, no policy, direct/split pot), record atoms, max network fee, pending replacement warnings when applicable, and proportional pot forfeit warning when switching |
| `undelegatePool()` | this page's dialog: "Leave staking pool for <site>?" | `{ txid, action: 'leave' }`: refuses if not currently delegated (`NOT_DELEGATED`), pending step (`PENDING_DELEGATION`), unread/unsupported staking (`STAKING_UNAVAILABLE`), concurrent staking request (`STAKING_BUSY`), or non-BIP39 wallet (`UNSUPPORTED_WALLET`); shows site, current pool key, returned atoms, max network fee, pending replacement warnings when applicable, and proportional pot forfeit warning |

A wallet page with hooks for them also serves the nine methods of "SeqDEX Bitcoin fills and
perpetuals" below. `getCapabilities` lists them only then.

A connection lasts while the wallet page is open, for the site's page (its address without the
query). Until then every method but the first three and `signMessage` refuses with
`this site is not connected; call connect first`; a declined dialog refuses with
`the user rejected the request`. One dialog shows at a time, and the page asks the browser to bring
it forward.

`signMessage` needs no connection: its dialog is the approval, and shows the site, the exact
message and the address that signs it, under "This proves the wallet is yours. It moves no
coins." A message is one line of text of at most 1,000 characters; one with a line break, a
control character or a mark that reorders text is refused with `message must be one line of text
of at most 1000 characters`, so the dialog always shows the whole of what is signed. The
signature is over the "Bitcoin Signed Message" hash of the text, which is no transaction's
signature hash, so it proves control of the address and authorises nothing else. Signing
connects nothing: `getAccounts` still answers `[]` until `connect`. `signMessage` is a method of the provider protocol (the browser extension's `doc/PROVIDER.md`),
and these are its rules in every wallet that serves it.

The last six serve a site that builds its own transactions, such as Pignus, which composes every
loan's transaction from the coins `getUtxos` lists and the terms it checked itself. `getNetwork`
needs no connection; the others do. `signPset` is the provider protocol's (the extension's
`doc/PROVIDER.md`, `signPset`), read and signed by the wallet kit: `Wollet.signingScope` reads the
transaction the signer will sign, witnesses aside, and the wallet's own records (its coins by
outpoint, its scripts), never a field the site wrote beside it, and `Signer.signScoped` signs only the
coins it named, and only while the PSET still gives the reading the dialog showed. Each coin is
signed with the hash type its `PSBT_IN_SIGHASH_TYPE` names: `all` (or none written); `single`,
`all|anyonecanpay` and `single|anyonecanpay` only when the request declares them in
`allowSighash` (one name or a list, as the kit spells them; a resting order declares
`single|anyonecanpay`); `none` in any combination, `single` on an input with no output at its
index, the rangeproof flag and any other value never. The dialog's rows are the extension's
(`pset-scope.js`): for a declared type, **Your signature** (what it covers and what can still
change), **Your coin it spends**, **The one payment it covers** and a **Note** that a resting
order's signature stays valid until the coin is spent, so sending all of that asset to yourself,
which spends that coin too, cancels it;
then **You send**, everything that leaves the wallet, its part of the fee included, and **You
receive**, absolute amounts counting only payments every signature covers; **Network fee**, one row per
asset, every fee output the signatures cover totalled, never who pays it ("for the whole
transaction" only when the signatures cover every output; "not covered by your signature: whoever
completes the transaction sets it" when they cover no fee output; "none: this transaction pays no
network fee" when they cover every output and none is a fee); notes, each only on what the signatures
commit to, for a hidden payment to the wallet (not counted: whoever built the transaction can make
it one the wallet can never read or spend), another coin issuing an asset (its asset and amount, in
its smallest units when the wallet has no name for it), a relative lock on a coin the wallet signs,
and a lock time when a node enforces it (every signature commits to a sequence that is not final); and **Asked by**, then **Approve** or **Reject**. The PSET goes back with no key origin on
it. Before any dialog it refuses a PSET that gives no transaction (`this wallet cannot read that
transaction, so it signs nothing`), one in which none of the inputs is the wallet's (`this wallet
holds none of the inputs in that transaction`), a coin described differently from the coin the
wallet holds or one it does not hold unspent, an issuance or a peg-in on the wallet's coin, a fee output whose amount is not in the clear,
and a hash type it does not sign or that the request did not declare (the reason names the
`allowSighash` it needs). The kit refuses with a code, and `pset-scope.js` `refusalWords` gives the
sentence. A page whose wallet kit lacks `Wollet.signingScope` signs nothing for a
site.
`broadcast` sends Sequentia transactions only; `chain: 'bitcoin'` is refused.

`prepareCoins` asks for coins on the chain in the clear, which a site's transaction can spend.
Default mode holds what it receives in the Ark, so when the wallet holds less than `amount` of an
asset on the chain, its dialog shows each amount it moves (**Moves**), the fee the Ark quotes
for moving it (**Fee for the move**) and the site, and on approval it moves what is missing out of the Ark to its own address, as Stake does, and answers
once the coins have arrived; they stay the wallet's. When the
coins are already there it answers at once, with no dialog. Developer mode moves nothing by
itself: it refuses with the amount it is short.

`placeOrder` settles as the Trade tab does (`site-orders.js`): a market order is one trade of the
user composer's engine, priced and settled from the wallet's leaves or on-chain coins; a limit
order is that trade when its price meets the limit, and otherwise rests whole on the book as an
order placed from the wallet's leaves, which the page lists on the relay once it rests (while it
is open) and takes back by its refund once its time has run out. The dialog's words are default
mode's (`docs/DEFAULT_MODE.md`): what is paid, what is got, the fees, and the site that asked.

A limit order takes four options, each listed in `getCapabilities().features`:

- `post_only: true` (`order-post-only`): the order only rests. One that would trade at once is
  refused before any dialog with "This order would trade at once. Nothing was placed."
- `rest: false` (`order-no-rest`): the order only trades. When the book does not meet the price
  it is refused with "Nothing on the book meets that price right now." It cannot be asked with
  `post_only`.
- `min_fill` (`order-min-fill`): base atoms, the smallest part of the resting order one fill may
  take (at the price, in what a purchase pays). Without it, a tenth of the order.
- `take_back_after` (`order-take-back-after`): whole seconds from now, from 3600 (an hour) to
  604800 (a week), after which what is left can be taken back. Without it, a day. The operator
  takes a resting order only some hours ahead of its refund (its `order_margin_seconds`), so a
  shorter time becomes the earliest it allows; the dialog shows the time it is.

A market order refuses all four.

A trade's step can take minutes behind the wallet's other work (a purchase paid in BTC pays the
maker's invoice from the Bitcoin ark). The site is answered once the step is taken or after 20
seconds, whichever is first. In the second case the answer is the trade under way: `filled: 0`,
`under_way: 1`, its `state` as `getOrders` gives it, and `gave` and `got` of `'0'`. Nothing of it
is a fill; the site follows the trade through `getOrders`.

When what the trade pays must first go through the operator's next settlement (money still
arriving, a coin too many payments deep), the dialog shows the book's price now, the least the
trade goes for after its fees (for a limit order, at least the limit), the settlement's fee when
the operator charges for it, and how long it waits. Pricing it moves nothing: the coins go
through the settlement only once the person approves, and a rejected dialog leaves them where
they were. Once approved, the site is answered at once with the trade under way (`state` `sending`, its
`note` saying how long). The wallet prices it again once the coins are through and sends it by
itself only at that least or better; otherwise it ends `failed` with nothing traded.

`getOrders` lists each trade the site made with a `state` and a `note`. The state is `sending`
while the wallet is still taking its step, `sent` once
the wallet has paid or signed its side, and `received` as soon as what the trade brings is the
wallet's (a swap with a maker is received seconds after it is sent). It is `settled` once the
trade's coins are settled with the network, and `failed` when it did not happen and what was
paid came back. The note says the same in the wallet's own words, with the minutes a trade has
waited, for a site to show beside its state. The wallet keeps how each of the site's trades ended
after it no longer keeps the trade's own record; a trade that ended while the wallet was not
watching, and whose record is gone, is `ended`, with no note.

## SeqDEX Bitcoin fills and perpetuals

Check `getCapabilities()` first. A wallet page serves each of these methods only when it was given
a hook for it, and lists the method and its feature only then. The web wallet as it ships has no
hooks for them: it lists none of the nine methods and none of the five features, and a connected
site that calls one is refused with `SEQDEX_UNAVAILABLE`. They are served over the channel, to a
site of this origin, and not on `window.sequentiaWallet`.

| Feature | Listed when the wallet has hooks for |
| --- | --- |
| `paylock` | `dexFillPayLock`, for interactive and covenant fills |
| `confidential-btc` | `dexSwapConfidentialBtc` |
| `fee-credit` | `getFeeCreditStatus` |
| `perp-vault` | `getPerpAccount`, `openPerpAccount`, `placePerpOrder`, `splicePerpAccount`, `pledgePerpBtc` and `exitPerpAccount`, all six |
| `perp-btc-pairs` | `placePerpOrder`, with atomic BTC cross-pairs |

| Method | Approval | Answers |
| --- | --- | --- |
| `dexFillPayLock({ base, quote, offerId, side, takeBase, paylock \| paylock_covenant })` | this page's dialog: "Fill a Bitcoin order with PayLock for SeqDEX?" | `{ swapId, state }`, `state` `'pending'` or `'settled'` |
| `dexSwapConfidentialBtc({ base, quote, offerId, side, takeBase, paylock })` | this page's dialog: "Swap bitcoin with a confidential Sequentia payment for SeqDEX?" | `{ swapId, state }` |
| `getFeeCreditStatus({ asset })` | silent | `{ asset, creditAsset, availableAtoms, lockedAtoms }` |
| `getPerpAccount()` | silent | `{ settle, realized_pnl_usd, collateral, btc_pledge, positions }` |
| `openPerpAccount({ asset, amount })` | this page's dialog: "Open a perpetuals vault for SeqDEX?" | `{ txid }` |
| `placePerpOrder({ market_id, side, type, size, priced_in, price, price_decimals, rest, reduce_only, leverage })` | this page's dialog: "Sign a perpetuals trade for SeqDEX?" | `{ filled, state_seq }` |
| `splicePerpAccount({ direction, asset, amount })` | this page's dialog: "Change your vault collateral for SeqDEX?" | `{ txid }` |
| `pledgePerpBtc({ sats })` | this page's dialog: "Lock bitcoin as collateral for SeqDEX?" | `{ txid }` |
| `exitPerpAccount()` | this page's dialog: "Start a unilateral vault exit for SeqDEX?" | `{ txid }` |

Every one of them, the two silent reads included, needs `connect` first and an unlocked wallet.
Amounts, sizes and prices are decimal integer strings with no sign, no leading zero and no space;
an amount to move is at least 1. Sequentia asset ids are 64 hex characters, answered in lower case.
`market_id`, `price_decimals` and `leverage` are JSON integers. Only the fields listed are accepted:
a site supplies neither transaction data nor the dialog's words.

Each change has one dialog of its own. The wallet reads the offer or the vault itself and quotes
the terms before the dialog opens, and the page refuses a quote that differs from the request or
does not add up. An asset is named from the wallet's record beside its full id, and by its id alone
when the record has no name or one that could mislead (a control character, a mark that reorders
text, more than 32 characters). The wallet goes ahead only while the same wallet is open and
unlocked, the site is still connected and the terms are the ones shown.

A refusal carries its `code` beside its words:

- `INVALID_PARAMS`: the request is malformed. No wallet work was done and no dialog shown.
- `SEQDEX_UNAVAILABLE`: the wallet has no hook for the method, or cannot serve it now.
- `SEQDEX_MISMATCH`: the quote, the wallet or the dialog differed from the expected terms. Nothing
  was signed.
- `SEQDEX_FAILED`: the wallet could not verify the request, or could not confirm its outcome. In
  the second case check the wallet before asking again.

A declined dialog refuses with `the user rejected the request`, and a site that is not connected or
a locked wallet as for every other method, all without a code.

### `dexFillPayLock` and `dexSwapConfidentialBtc`

A Bitcoin testnet4 order for a Sequentia asset: its id as `base`, `'BTC'` as `quote`, the relay's
`offerId` (1 to 128 letters, digits, hyphens or underscores), `'buy'` or `'sell'` of the base as
`side`, and the net base atoms as `takeBase`, with exactly one set of expected terms:

- `paylock: { priceSat, feeMode }` for an interactive offer. `priceSat` is the whole price in
  satoshis. `PREPAID_CREDIT` burns that many BtcFeeCredit atoms from escrow on claim. `SEQ_DRIP`
  pays stakers from the locked asset.
- `paylock_covenant: { priceSat, feeMode, priceSatNum, priceSatDen, minLot, bond: { asset, atoms } }`
  reserves a resting order and buys its base. `priceSat` is
  `ceil(takeBase * priceSatNum / priceSatDen)`. `minLot` is at least two atoms and costs at least
  546 sats. The claim returns the bond; a refund leaves it with the seller.

`dexSwapConfidentialBtc` takes `paylock` only, with `PREPAID_CREDIT`. The dialog shows both
payments, the network and settlement fees, the bond when there is one, and the Bitcoin heights: the
cancellation lock time is two blocks before the target and the emergency refund opens 288 blocks
after it. For a confidential swap it also says that the Bitcoin payment is public and that the
credit burn reveals the BTC price.

### `getFeeCreditStatus` and `getPerpAccount`

`getFeeCreditStatus` takes a Sequentia asset id for FeeCredit or `'BTC'` for BtcFeeCredit. Its two
balances are credit atoms. `getPerpAccount` gives the site's cross-margin vault in SeqDEX units:

```js
{ settle: { ticker, decimals, balance }, realized_pnl_usd,
  collateral: [{ market_id, balance, init_bps, maint_bps }],
  btc_pledge: { sats, credit_active } | null,
  positions: [{ market_id, size, entry_price, entry_funding }] }
```

Settlement balances use 6 or 8 decimals, USD prices and profit or loss 8. Position sizes are signed
base atoms. Funding is in signed units of 1/2^32 of a USD price atom.

### `placePerpOrder`

Signs one fully quoted state step of the vault. `market_id` is the SeqDEX catalog's (0 to 24),
`leverage` at most that market's maximum, `size` positive base atoms. `price` is the worst price
for `'market'` and the limit for `'limit'`, with `price_decimals` 8 for `priced_in: 'USD'` and 12
for `'BTC'`. Only a limit may ask `rest: true`, and it still fills whole at once or not at all: the
signature gives no authority for a later fill.

For `priced_in: 'BTC'` (any market but BTC itself), one signature covers the underlying's USD leg
and the opposite BTC-USD hedge, in one atomic step. The hedge is rounded to the nearest satoshi,
ties away from zero. The one dialog shows both legs: each one's side, size, price, notional and
maker or taker role, both positions before and after, then the USD and BTC notionals, the leverage,
the margin, and the one fee, charged on the larger taker notional. With `reduce_only` both legs must
reduce their positions; a close of both in full may unwind a hedge that no longer matches the
prices, and the dialog says so. `filled` and `state_seq` are strings: the base atoms and the new
state's number.

### The vault's collateral and the exit

- `openPerpAccount` deposits settlement collateral into a new vault, at funding epoch and state
  zero.
- `splicePerpAccount` takes `direction` `'deposit'` or `'withdraw'`. The dialog shows the next
  funding epoch; the vault as it was stays in force until the splice confirms.
- `pledgePerpBtc` locks at least 50,000 sats on Bitcoin. The dialog shows their value, the height
  their credit expires at, the seizure cutoff and the reclaim height. Losses can consume the
  pledge, and without an early release the wait is 4,320 to 4,608 Bitcoin blocks.
- `exitPerpAccount` starts a unilateral exit with the latest co-signed state. An uncontested exit
  waits 120 Sequentia blocks; a higher state can restart the contest, and the payout depends on
  settlement prices.

### The wallet's hooks

`mountPageApi`'s `site.seqdex` holds them, keyed by method (`seqdex-provider.js`):

- `getFeeCreditStatus` and `getPerpAccount` are functions of `{ origin, method, params }`. What they
  answer is checked, and only the fields above go to the site.
- Each of the other seven is `{ prepare, confirm }`, and is served only with both. `prepare` takes
  the same and answers `{ params, review, commitment }` from the wallet's own reading, without
  signing, reserving coins or changing the vault. `commitment` is 64 hex characters that bind the
  complete operation. `confirm` runs once the person approves, with
  `{ origin, method, params, review, commitment, digest }`: it rebuilds the operation, checks the
  commitment and uses the quote once. `digest` is the SHA-256 of what was asked, quoted and shown,
  a receipt and never something to sign.

`origin` is the site's page without its query, as in its connection. A hook's own error never
reaches the site: `SEQDEX_UNAVAILABLE` and `SEQDEX_MISMATCH` keep their code with fixed words, and
anything else is `SEQDEX_FAILED`.

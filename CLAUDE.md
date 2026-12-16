# sequentia-web-wallet

A non-custodial dual-chain browser wallet for Sequentia testnet and Bitcoin testnet4. One 12-word
phrase, the same `tb1...` address on both chains.

**It is a static page with no build step.** `index.html` loads vanilla ES modules directly. There
is no `package.json`, no bundler, no framework, and no runtime dependency that is not a vendored
single file. Keep it that way — that constraint is deliberate and is what makes the
wallet auditable by reading it.

Node and consensus conventions live in the
[`Sequentia`](https://github.com/ConcatenaLabs/Sequentia) repo.

## Run and test

The one thing that must be built is `pkg/`, the `lwk_wasm` bindings from
[`SWK`](https://github.com/ConcatenaLabs/SWK). It is untracked and symlinked or
copied in:

```sh
git clone -b sequentia https://github.com/ConcatenaLabs/SWK.git
cd SWK/lwk_wasm
./build-web.sh      # wasm-pack build --target web --release, build paths remapped
cd -
ln -s ../SWK/lwk_wasm/pkg ./pkg
```

`index.html` imports a default-exported `init` from `./pkg/lwk_wasm.js`, which only the
`--target web` build produces.

```sh
python3 -m http.server 8080     # then open http://127.0.0.1:8080/
node --test                     # the node:test suites
```

The tests are the `*.test.mjs` files at the root and under `tooling/lsp/`, and `node --test` runs
every one of them. Some are **standalone scripts** with their own `check()` harness: `node --test`
runs each as one test, and each also runs on its own (`node covenant-byteorder.test.mjs`).
GitHub Actions runs `node --test` on Node 22 for every pull request and every push to `main`
(`.github/workflows/unit-tests.yml`), with nothing built: `pkg/` is absent there, so a test that
needs it, the live testnet, a node binary or a browser must skip itself when they are missing,
saying why, rather than fail.

Anything importing `swap.js` from Node needs a `localStorage` shim installed before the import;
`swap.js` reads it at module load. Existing tests show the idiom.

`lightning/pkg/` is a *different* wasm artifact (the SeqLN on-device signer) and **is** tracked.
Do not confuse it with `pkg/`. So is `leaves/pkg/`, the leaf wallet of developer mode: the
operator wallet library (`bark::arca` in `ConcatenaLabs/arca`), built from that repository's
`wallet-wasm/`. **What is committed is always that repository's CI build, copied exactly:** the
`leaf-wallet-pkg` artifact of a commit on its master, fetched by `tooling/fetch-leaf-wallet.sh
<arca commit>` with its `BUILT_FROM` (the commit) and `SHA256SUMS`, so the wasm a release serves
is traced by its sha256 to one arca commit; `leaf-pkg-built-from.test.mjs` checks the files
against those sums. Never commit a local build. `tooling/build-leaf-wallet.sh <arca checkout>`
builds one for trying an unmerged arca change on this machine (every build-machine path remapped
out of the wasm, as CI does). The Ambra browser extension vendors the same files. It runs only
inside `leaves/worker.js`, a dedicated worker, because the library blocks on synchronous
requests and keeps its SQLite store on OPFS. Nothing about a leaf is computed in JavaScript:
`leaves.js` shows what the library answers, refusals in the library's own words, and nothing
in it may decide anything the library decides. The page's copy never names the operator
protocol: developer mode speaks of leaves, rounds and the operator.

`lightning-to-ark.js` is default mode's move of what a wallet's own hosted Lightning channels
hold (a wallet made before default mode held its coins in the Ark): the BTC channel pays an
invoice of the wallet's own Bitcoin ark, each asset channel a `lightning_receive` of its leaf
wallet, only from a channel locked in, within the page's Lightning payment limit, for an asset
the operator's published limit on one payment over Lightning, and for BTC the ark server's largest
coin, never in developer mode or while a person uses the wallet; the
figure holds it under "Moving …" meanwhile, and an emptied channel is closed to the wallet's
address when cheap and safe. It has no DOM
(`lightning-to-ark.test.mjs`); `index.html`'s `initLnToArk` gives it the page, and the extension
copies it into its `vendor/` with its own host: change it here first. Ambra mobile's
`lightning_to_ark.dart` is the same move in the same words.

`asset-lightning.js` is default mode's rule for an asset sent to a receive code of another
operator: over Lightning, out of the tree (`lightning_pay_quote`, then `lightning_pay` with the
quote as `shown`), when the code carries an invoice in the asset for the amount (a receive code
with an amount in an asset carries one, from the leaf library's `lightning_receive`), the payment
is within the limit the operator publishes for one payment out over its node in the asset
(`max_payment` in its `info`, which the operator enforces; `window.SEQ_LN_FALLBACK_USD`, 1,500
USD, when it publishes none; the wallet holds no share of its own) (`window.SEQ_ASSET_LN_MAX_USD` adds a limit in USD, none by default), the
operator's node can carry it and the invoice's final lock fits the operator's window with a hop
to spare; else the code's address, and the review says why. It has no DOM
(`asset-lightning.test.mjs`). Ambra mobile and the browser extension route receive codes in
their own code: give them the same rule.

`btc-ark/pkg/` is tracked too: Bark's wallet for Bitcoin arks, built from arca's `bark-wasm/` by
`tooling/build-btc-ark.sh <arca checkout>` (paths remapped the same way; arca's CI keeps no
artifact of it), with `btc-ark/pkg/BUILT_FROM` naming the commit, run inside
`btc-ark/worker.js`. Before it schedules the server's renewals it asks the library's Bitcoin ark
watchtower plan (`tower_plan`), so a coin a tower holds is never also given a renewal; it deposits
coins with the towers `SEQ_BTC_ARK.towers` names only when `tower_deposits` is true. It holds default mode's BTC on the Bitcoin ark named by `SEQ_BTC_ARK`: native
bitcoin, never pegged, from the page's own phrase under Bark's key path. `btc-ark.js` names the
route (an invoice, an Ark address, a Bitcoin address) and shows the wallet's answers; every fee,
coin and refusal is the wallet's. A board is cosigned by the ark's server before the page signs
its funding: keep that order. Whenever the ark is open the trade engine's `deps.btc` is the ark
(`btcArk.lightning()`), in both modes, so a BTC trade pays and is paid there and a trade resumed
after the mode changed pays with the wallet it was made with; the payment's lock is bounded by
the server's longest (`max_route_delay`), which the trade checks against the coin it receives.

The mode is kept for each wallet (`swk.mode.<walletTag>`, `leaves.js`), user mode by default,
and its words are the same in the extension and Ambra: change them in all three together. User
mode's words and what it never shows are `docs/DEFAULT_MODE.md`, the contract every Concatena
wallet follows; `default-arca.js` holds the strings and is tested against
`USER_MODE_FORBIDDEN_WORDS`. In user mode a wallet joins the page's operator by itself
(`window.SEQ_ARCA`, its key pinned: the server must show it before `create`, the wallet's `info`
after), restores once, and retries every two minutes when it cannot; Receive gives a receive code,
a payment to a receive code of the same operator and chain goes in the tree (`treeRoute`), and
coins new on the chain are boarded in `leaves.js`'s upkeep (`boardArrivals`: never in developer
mode, never ahead of a person, never within a minute of the page's own on-chain payment, since
both spend the same keys' coins). An address the chain's coins can't cover is paid out of the tree
(`offboard_quote`, then `offboard` with the quote as `shown`), and followed to its end by the
library's `offboards` (`followAddressPayments` in `index.html`, `offboardEnds` in `default-arca.js`,
the record in `instant-history.js`): "Sent" only once it is made, and one never made said once on
Balance. A payment the operator refuses as too
many reassignments from a round (`depth_limit`) refreshes that asset's coins in the next round and
is asked again once it is final (`paying`), as a release is. A wallet joined by itself restores
once to the end (`RESTORED_KEY`; a page closed mid-restore restores at its next open) and counts
as open only after it, so the page works on the chain alone meanwhile. The worker answers one
command at a time, so in user mode on the page's operator the wallet's own work never stands in
a person's way: the pass that syncs at open, care, boards and the mailbox read (every ten seconds,
`watchMailbox`; in developer mode at every tick while a request it handed out waits,
`requestWaits`, one with no lapse date for the 27 days every request lasts; a coin the read
refuses as paid to another store's code is kept and synced for once the library's catch-up is open
by its median time, a minute apart at least whatever was thrown, until held, for at most six
catch-ups or a day, `catchUpWait`, the extension's `src/leaf-schedule.js` rules; such a refusal
only brings the next ask forward, and every sync's answer is read once, in `run`, by `synced`) wait for twenty quiet seconds after the page opens or a person asks anything (a
trade's quote asks the library several times); the bond's watch, which holds the worker for most
of a minute, runs at most hourly after two quiet minutes; and the Trade tab follows a trade older
than two minutes every half minute, and never while a price is asked. The one exception is the channel read (`watchChannels`): with a
live channel leaf, the page reads its channels every 300 ms while it is in view and was used,
opened or paid within three minutes (five seconds otherwise: each read runs the library's witness,
which the operator rate-limits), skipping only while another command runs, so a payment into a
wallet in use is in the receiver's figure within a second; a person's command waits at most one
such read, and none while a send review holds them (`holdReads`). `care` runs
with `channels`, which opens a channel leaf by itself in each asset the operator makes them of, and
a receive code names the wallet's payable channels (`codeNamesChannels` makes a kept code again
when they change), so the library's `send` pays over a channel whenever both sides hold one. A wallet that joined an operator keeps its leaf wallet syncing
in either mode; user mode shows nothing of leaves and the page API refuses every leaf method
there, but leaves count in each asset's figure and the headline. Each asset's figure counts
on-chain, leaves, Lightning and, for tSEQ, what is staked (`stakedAtoms` in `index.html`), in
both modes; user mode shows that one figure, what is arriving, and no rail, Move or room to
receive. After a sync, at most every ten minutes, `leaves.js` runs the library's `care` (claims taken up,
a leaf of a round planned once its first step could run within the library's ten-day reach, a
plan whose leaf moved cancelled) in either mode, with `claimScan` from the page (the kit's next
receive index and 20 more); developer mode lists plans with Cancel and Release (`plan_release`). After
each care, and at most every two minutes besides, it reads the library's `claims` (only it gives a
vesting claim's asset and value) and keeps what vests later for the wallet (`vestingLots` in
`default-arca.js`): part of the asset's figure and the headline in both modes, one line per date
under the figure, never in what can be spent, so no Max counts it, and Send, Trade, Stake and Mix
refuse an amount that needs it (`refuseIfVesting` in `index.html`, the engine's `vesting`). Every leaf
command a person or a page starts goes through `paying` in `leaves.js` (the API's `command` and
`pay`, the user composer's commands included): a refusal of kind `planned` releases the leaves
it names, waits for their round, and asks again. Keep that one path. `wallet-api.js` is the page API (`docs/PAGE_API.md`); it
answers as the extension's provider answers, and `leaf-request.js` is copied into the
extension's `src/`: change it here first.

`leaf-rail.js` is developer mode's Leaf choice in the Trade tab and its panel. The same rule
holds there: what a choice settles as is the settlement router's (`settlement-router.mjs`), which
offers a leaf can take is the unified book's (`caps.leaf_take`), and every amount, fee and
refusal is the leaf wallet's. Its seams into `swap.js` are small on purpose (the rail painter
skips the Leaf buttons, `autoRails` never overrides a Leaf choice, `onReview` never runs on a Leaf
leg, `updateRails` repaints it); keep them that way rather than routing a leaf through the
on-chain or Lightning paths, which would settle it as something it is not. The leaf library reads
an order as the relay serves it (byte fields in base64), so the panel hands it the relay's own
JSON, never the copy `normRelayOffer` rewrote to hex.

`ark-rail.js` is developer mode's Ark choice on the BTC side of a pair of BTC and a Sequentia
asset. It settles as user mode's BTC trade does (the user composer's engine, `user-trade.js`, with
the ark as `deps.btc`): a market trade, the asset's side on Leaf (choosing Ark sets it), every
amount and refusal the engine's. Its seams into `swap.js` are the leaf rail's (`paneRail` covers
both), and `leaf-rail.js` offers Leaf in a pair with BTC only while BTC's side is on Ark, leaving
that trade to the Ark panel.

`contracts.js` is developer mode's Contracts tab. The same rule holds: the kit's contract engine
(`ContractTemplate`, `ContractInstance`, `ContractSpend`, `ContractApproval` in `pkg/`) reads,
checks, builds, runs and signs; the module renders the approval it returns and signs the
digest of what it rendered. Never compute an amount, a script or a verdict about a contract in
JavaScript. The browser extension copies this file into its `vendor/`; change it here first.

## The shape of the code

Root is flat: production modules and tests sit side by side.

- `index.html` — the wallet core: boot, balances, send/receive, fees, staking, history, OpenAMP, QR.
- `restricted-trade.js`, `restricted-engine.js`, `restricted-host.js` — restricted (OpenAMP) assets
  in the Trade tab, on the chain only. `restricted-trade.js` is the taker's side, with no DOM and
  no wasm: a maker's quote (offer member 29) is one transaction whose layout and checks
  (`checkTrade`) are the port of seqdex `pkg/restricted` and must stay the same as it; a gated order
  (member 30) is a fill the policy server co-signs and broadcasts. The wallet library signs the
  page's own inputs from a PSET the module writes (`psetOf`), and the trade is refused when it
  signed any input not offered (`checkSigned`). `restricted-engine.js` is the composer's seam: the
  engine asks it first and gets null for any pair without a restricted asset, or when the policy
  server does not answer `/v1/eligibility`. Its words are `RESTRICTED_WORDS`, tested against
  `USER_MODE_FORBIDDEN_WORDS`; none says such an asset cannot be traded.
  `restricted-composed.js` makes bitcoin for a restricted asset one trade: the engine's own
  bitcoin purchase of an asset X; the coin it brought, alone and whole, moved to the wallet's own
  address on the chain (the leaf library's `offboard` with `coins`, priced into the ticket before
  the coin exists by `offboard_quote` with `value` and `expiry`); then the X that landed, and no
  other coin (`only`, which the page's host honours), for the restricted asset at the ticket's terms
  or better and at no higher fee. The composed record (source `composed`) is what the Trade tab
  shows; each step keeps the engine's usual record marked `partOf` it (the trade on the chain one
  record, `secondId`, whatever its tries), History shows the steps, never the composed record, and
  `boundedRecords` never drops a record of an open composed trade. A composed trade moves on under
  `claimOnce` (Web Locks where the browser has them), so two pages of one wallet never move or take
  for it twice.
- `lnaddr.js` and `tooling/lsp/lnaddr.mjs` — the wallet's payment name, `name@SEQ_LNADDR_DOMAIN`, a
  Lightning address (LNURL-pay). The name is held by a BIP340 key of the phrase (`NAME_KEY_PATH`),
  and every message to the service is signed over `signedDigest` (action, domain, name, request),
  so the service only relays what the wallet signed and checks an invoice's amount before a payer
  sees it. While the page is open it keeps one held request (`wait`) with the service, answers
  with an invoice of the Bitcoin ark, and tops up the stock of signed receive codes it leaves
  there (`name-stock.js`: every address inside the window `receive-index.js` keeps, so a restore
  finds every payment). Send resolves a name before routing (`resolveLnAddress`): ours to a signed
  code, refused unless it verifies against the name's key and the key the payer kept from paying the
  name before (`namePins` in `index.html`); another service's to its invoice, BTC only. Default
  mode gives every wallet a name with nothing asked (`ensure`: the name its key holds, else its
  word name; never again by itself after the person removed it, `removed`), shows it as Receive's
  QR code (`nameQrText`) while the service answers (`unreachable`), and keeps it in Settings to
  change or remove. **Get a name** registers the wallet's word name (`word-name.js`, derived from
  the name key: the same after a restore); a word name is shown with capitals (`display`) and is
  lower case everywhere else.
- `receive-watch.js` — what Receive says while it is open about a payment coming in ("Payment
  arriving…", then "Received <amount> <TICKER>."), read from the figures Balance shows. No DOM.
- `instant-history.js` — History's rows for what is paid and received in seconds and for the Trade
  tab's trades: a per-wallet log the page writes as payments happen (`leafArrived`, `payCode`,
  `offboard`), merged with the composer's own trade records, never copied from them.
- `btc-ark-history.js` — History's rows for the Bitcoin ark's payments, from the Bark wallet's own
  record of its movements (`history`), never from a log of the page's: a payment received or sent
  in the ark, over Lightning or to an address, without boards, exits, renewals, or a Lightning
  payment under a hash a trade or the move from the wallet's own channel used. The page keeps the
  last read per wallet (`swk.btcArk.hist.<walletTag>`) so History shows them before the ark opens.
- `stake-records.js` — joining, moving and leaving a staking pool, and unbonding: every
  transaction over a bare script of the staking key, built and signed by SWK for the height of the
  block it enters. It refuses to sign without a chain tip, because the signature a stake record
  spend needs changes at the chain's `pos_records_v2_height`. A join is two transactions (the
  wallet pays its own staking address, the record spends that coin), both signed before either is
  sent, then sent in the same action. It finds and unbonds stakes under both locks a Sequentia wallet bonds with
  (`STAKE_CSVS`: the time lock this page and Ambra bond new stakes with, `TIME_CSV`, and the
  height lock this page used before).
  A record a join or a move creates carries the staking key's statement, which SWK signs over the
  chain's genesis and an expiry height (`STATEMENT_BLOCKS` past the tip); the wallet signs
  only after `/block-height/0` from its own explorer matches the genesis its network signs for.
  A record transaction is therefore valid only up to its expiry, which `statementExpiryIn` reads
  from the transaction itself; once the rule is active, nodes drop a record not mined by then, and
  the coin it spent is free again. Nothing is stored to be signed or sent later: no join is
  resumed, retired or replaced by fee. The chain allows one unspent delegation record per staking
  key, and every step uses the one key, so a wallet can never hold two memberships at once; what a
  wallet can still cause is a stale record (one it signed, never mined, still held somewhere) mined
  after the person has left their pool. Pool steps keep the one rule every Sequentia wallet keeps
  (R1 to R8 below). Before anything is sent, a note of the step is written whole
  and read back, from the signed bytes (`txidOf`, `parseTx`): the record's id (or the leave's), the
  coin it spends, its last block, and for a join its payment's id and every coin the payment spends
  (`NOTES_KEY`, under the staking key: every note in one value, written in one write, so a write
  that fails leaves them as they were); if that fails, or the bytes are not what the kit said,
  nothing is sent (R1). Notes that cannot be read are kept as they are and the reading says it
  could not read where the wallet stands, rather than writing over them. A step rebuilt byte for
  byte (a join again to the same pool, a move or leave again, before the next block) is the same
  step: its note stands, and it is sent again. A note is kept until a block ends it: its
  transaction in a block, its coin spent by another transaction in a block, or, while its payment is
  in no block, a coin of that payment spent in a block; that spender is read and corroborated. Every
  reading reads every note again, so a replaced block makes a note live again; no answer from the
  node, no expiry and no age ends one (R2). Whether the network has a transaction is read from the
  transaction itself (`txState`: `/tx/<id>`, 404 for one it does not know); the explorer answers
  `/tx/<id>/status` with `{"confirmed":false}` for ANY id, so that is read only for the block. An
  answer of "not found" is an answer (a coin whose transaction is known nowhere is not free); only a
  request that fails, or answers that contradict each other, make the reading say it could not read.
  A join again that spends the coin of a payment the family made names that payment and its coins in
  its note, so a block that spends one of them ends it even once the payment is known nowhere.
  Notes whose transactions conflict over a coin are one family; an ended family
  is pruned `RECORD_MAX_EXPIRY_BLOCKS` after the block that ended its last note. While a join
  family is live, a join is made again only from its coins (`planJoin` with `family`, R3): its record
  coin when its payment can be read or it had none, spent by the record alone when that still pays
  for a move after it, else by a new payment together with other coins; and when the payment can be
  read nowhere, a new payment spending every coin the noted one spent. `sendJoin` checks the signed
  bytes against every earlier record of each live join family (`familyAllows`: a coin they all
  spend, directly or through the payment their record spends), so at most one record of a family
  can ever be in a block; a move or a leave always spends the membership, so the same holds for
  them. With two live join families that share no coin (this device's, and another device's payment
  taken by R7), a join again's payment spends a coin of each (`families`); when the wallet cannot
  build that payment, the refusal says so with the way out (`joinFamiliesApart`). A write the
  reading makes for itself that the browser refuses never changes the row: the card says once that
  it could not save (`unsaved`, `notSaved`), and the next reading writes again. Where the wallet stands is R4's ten rows, the first that fits (`stakingState`, `row`):
  could not read; a move or leave in the mempool; one noted and shown nowhere (Move again or Leave
  again, Move, Leave); in a pool; a join's record in the mempool; a live join family past its last
  block where the statements rule binds, its payment in a block, its payment in the mempool, or
  nothing of it shown (Join again, Choose another pool, and the way out); not in a pool. The words
  are in `stake-words.js`, exactly as the rule writes them. A send's answer only chooses one
  sentence (`answerClass`: this network's explorer passes on the last line of the node's error,
  with no code; "conflict" gives `earlierHeld`, R5; a refusal gives `notTaken` with its reason in
  plain words), shown until a reading at a later block (`ANSWER_KEY`, the state's `answer`). A
  family whose coins went to another payment of this wallet says once `joinUsed` (`NOTICE_KEY`),
  withdrawn when that ending is undone (`takeWithdrawn`, `WITHDRAWN_KEY`): whichever reading made
  it, the page's own or one a send made for itself, the page takes both in one place, when it draws
  the card. A payment to the staking address in the mempool that no note names and that spends only
  this wallet's coins (`ctx.spendsOnlyOwn`, the page's `ownUnconfirmed`) is taken for a noted join
  (R7: another device, a reinstall); one with anyone else's coin never is, and a coin at the staking
  address that is not in a block and not a live family's own never funds a record. One the wallet
  has not read yet is read after a scan (`spendsOnlyOwn` answers null meanwhile, and the reading
  says it could not read); one with a confidential amount is passed by. The way out (R6)
  is the button that opens the Send tab's ordinary review of all of the wallet's tSEQ to its own
  address in the clear (`sendAllToSelf`, `sendAllTseqToSelf`): in a block it ends the family; while
  an earlier step is held it may itself be refused, and then says R5's sentence (that send's own
  review only, `isWayOut`). A join again is
  planned from the family's coins as the notes and the explorer give them: for the payment's build
  and its signing alone, the family's own transactions leave the page's replay of its sends, a scan
  reads what the explorer shows, every other send of the replay is applied again on it, and the
  family's are put back at once (`withFamilyFreed`, given the
  family's ids as `free`), so nothing else built meanwhile spends coins a node may still hold a
  spend of; at Confirm those coins are read again from the explorer. The page's
  `planAuthorization` takes the coins a payment must spend (`must`), first and alone before any
  other. History says a transaction a live note names in the Stake tab's words (`liveNoteTxids`):
  a block ends a note, and each reading derives that again from the chain.
  Removing the wallet clears every note and
  notice (`forgetStakeNotes`).
  A join an earlier version stored is dropped at the first start (`dropLegacyJoin`), and said
  once its record is known to be neither mined nor waiting. Outside a live family, a record is
  funded either by the coin its own join's payment has just made, or by a confirmed coin at the
  staking address holding at least a full join (what a join puts in plus the record's fee) and at
  most twice that (`stakingAddressCoins`, `keyCoinFor`), whatever put it there. A
  join's payment moves nothing but the stake's asset: it spends only confirmed, explicit tSEQ
  coins, the fewest that cover it, largest first (`paymentCoins`, the page's `buildPayment`,
  which hands the kit only those, since the kit spends every coin it is handed). When the wallet
  holds the tSEQ on the chain but not yet in such coins, the join says it is still arriving or in
  confidential coins (`joinCoinsShort`), and how to make it spendable (the button that sends all
  of the wallet's tSEQ to itself, `sendAllTseqToSelf`). Whether the payment can be made is the kit's own answer as coins are
  added, with no margin; when it cannot, its "missing" figure gives what the join needs
  (`joinShortError`). History never replaces a
  pool step's own transactions (`recordTxids`: a record's, a leave's, a join's payment while its
  record waits), nor speeds up a record or a payment; a waiting leave may be sped up, by hand or
  by itself, with a child of the coin it returns. A kit whose
  wallet does not hold the staking address's coins is refused for staking
  (`stakingAddressSupported`). The wallet is built with the staking
  key (`new Wollet(network, descriptor, signer.stakerPublicKey())`), so the coins at that address
  are the wallet's own: `balance()` counts them, an ordinary send spends them, and
  `stakingKeyCoins()` lists them (`ctx.keyCoins`). What the kit signs, and any figure beside
  `balance()`, reads `spendableUtxos()` (`spendableCoins()`); a flow that signs a coin itself from
  its derivation (sites, restricted assets, coinjoin, covenant fills) reads `utxos()`, which lists
  only the descriptor's coins. A record must
  always pay for its next step, the node wallet's rule: after any join or move it holds at least
  `RECORD_DUST` plus one move's fee at the rate in force (`minRecordAtoms`), a join puts in that
  plus ten more moves' fees or `RECORD_ATOMS`, whichever is more (`joinRecordAtoms`), and a move
  that would leave less is refused before anything is signed (`MOVE_UNAFFORDABLE`: leave, then
  join the other pool). The rate in force is the page's `policyFeeRate()`, which the payment to the
  staking key pays too. Every step runs exactly as its review showed it, or not at all: its review
  is planned without signing (`planJoin`, `planMove`, `planLeave`, `planUnbond`, `planClaim`; the
  join's payment built unsigned by the page's `planAuthorization`), with each fee at the step's
  `VBYTES` size, the most it is built at. Confirm reads the rates again, then signs (`executeJoin`
  and the others): the coin named is the coin used, a join or a move pays exactly the fee shown so
  what is kept with the pool is what was shown, and a leave, a take-back or a return pays the fee
  for the size built, never more than shown (`feeAtMostShown`). When that can no longer be done
  (the rate moved, the coin or the record is gone), nothing is sent and the page opens the review
  again with `STEP_CHANGED`. Fees and the network's minimum are checked at the size built, as the
  node counts it, with no margin. No step is planned before the page's first fee-rate read of
  the session (`ctx.ratesRead`, `RATES_NOT_READ`), the stake bond's
  Review stake included; a refusal by the network reads in plain words (`refusalWords`). A record
  refused after its payment went out is said at once (`JOIN_HALF`). A leave pays that
  rate when the membership holds enough, otherwise what it holds above the coin that comes back
  (`returnFloorAtoms`: 1,000 atoms or the node's dust for it at tSEQ's price, whichever is more),
  never below the network's minimum (`floorFeeAtoms`: the reference fee rounded up, then the atoms
  at tSEQ's rate rounded up, as the node values them); below even that it is refused in Ambra's words
  (`LEAVE_UNAFFORDABLE`). Before a leave review opens, `waitingRecords` reads the staking key's
  unconfirmed history for a join of this wallet still waiting (throwing on any error or when 50 or
  more unconfirmed transactions saturate the first page); `reviewLeave` runs it on a best-effort
  basis so when found, the review names its pool, and when that check fails, leaving stays available
  and the review discloses that waiting joins from another device could not be checked
  (`leaveWaitingUnchecked`).
  A join, a move
  and a leave are sent (`sendJoin`, `sendMove`, `sendLeave`) only from the state their review was
  built in, read strictly at Confirm. The size of a built transaction is measured by the wallet
  itself (`parseTx`, checked against the node's `vsize`). `VBYTES` holds the sizes measured
  at the testnet's heights (create 370, move 413, leave 235 vB), which every threshold decided
  before a build is priced from; every Sequentia wallet prices them from the same three. `findDelegation` reads
  `/delegation/<controller>` (`ctx.delegation`, derived from the same `ESPLORA` origin as `ctx.esplora`),
  verifies the named signer on-chain at the bare delegation script and follows the membership forward
  (`membershipFrom`, bounded by `MEMBERSHIP_HOPS`, cycle-safe). Only `404`/`405` on `/delegation/<controller>`
  falls back through the remembered record, signer probes, deferred `walletTxs`, and the staking address's
  P2WPKH history (`KEY_HISTORY_PAGES`, with page-anchor and tip-snapshot corroboration across pages). On
  every strict lookup path (`findDelegation`, fallback scans, stale-null / post-leave scans, and
  `waitingRecords`), any other status, network error, malformed payload, or `404`/non-OK on
  `/scripthash/.../txs` propagates as a failure; only the best-effort waiting-join and held-payment scans
  that run after a live confirmed membership is already verified catch `/scripthash/.../txs` errors so an
  unavailable history page never turns a verified membership into "not in a pool" or blocks Move/Leave.
  Before concluding no live record from a `null` signer or a leave confirmed past `tip.height`, the wallet
  corroborates `tip.hash` at `/block-height/<tip.height>` and scans above that height, rejecting if 50 or
  more unconfirmed transactions saturate page 1 without finding a live record; any lookup or consistency
  failure throws rather than claiming the wallet is in no pool.
  `tooling/stake-records-regtest.mjs` runs it against a real
  node.
- `stake-words.js` — the Stake tab's words for its steps and reviews, with Ambra's names for the
  steps (**Take back**, **Return to wallet**) and pools named `Pool <first 8 hex>`, never by their
  full key; `stake-words.test.mjs` checks each against the default screens' word list.
- `idle-stake.js` — a stake of this wallet's key earns only while a pool makes blocks with its
  weight: the wallet bonds with no committee key and makes no blocks. When a stake counts and no
  delegation is live, the page (`askIfIdle`) asks once per stake (`toAsk`, `recordAnswer`), only
  on a complete and fresh reading, whether to join a pool (`poolsToOffer` over the board's answer:
  declared, eligible, rated above 0, under a third of all stake with this key's counting stake
  after the step (`shareWith`, as the node counts weight: a signer counts only at `min_stake` or
  more, so the pool joined, the pool left and the stake itself are each re-counted at the minimum),
  its `policy_in_force`
  paying members on the chain (`split` or `lottery`) at a commission under 100%, with no change
  announced (`policy_pending` empty); in `rankPools`' order, which the Stake page's pool list
  shares: those producing their share (0.9) first, then the smallest, and any pool that would hold
  a third or more last, listed with `poolLarge` (and a join's or a move's review with the same
  line as a row);
  with none, `whyNoPool` says whether pools are making blocks at all) or take back one stake,
  named when there are several. Each answer goes through its step's own review and is kept only once that step is signed,
  or Not now or Take back when it unlocks is pressed. Nothing is ever signed by itself: a stake
  set to be taken back gets a reminder (`withdrawDue`, `offerWithdrawStep`): when its step is due,
  a notice (`showStepNotice`) says so, at most once per opening; only its button builds the step
  and opens that step's review. Keep staked is on the notice and the stake's line, and it is
  dropped silently if the stake is in a pool again. It offers no way to sign with the stake
  itself. `tooling/idle-stake-drive.mjs` drives each answer in the page against a real node.
  Every staking test and drive feeds the pool board's real shape: `tooling/pool-board-fixture.mjs`
  (the board's own `listpools` sample, `tooling/fixtures/pool-board-listpools.json`), never a
  hand-made feed.
- `swap.js` — the Trade tab core and by far the largest file: the symmetric Pay/Receive composer.
  Routing is derived from the chosen assets. It imports the rail modules (`seqob.js`, `btc.js`,
  `covenant*.js`, `ln-rail.js`, `seqln.js`, `submarine.js`, `sbtc.js`, `subswap.js`) and three
  files from `tooling/lsp/`.
- `user-trade.js` and `user-composer.js` — the Trade tab in user mode: three inputs and one
  button, a market trade in one native step from the single-step book
  (`tooling/lsp/single-step-book.mjs`: an in-tree swap with a live leaf maker, a transparent
  covenant order taken in the operator's round, an order resting in the operator's tree
  (`order_fill_resting`), or BTC for an asset in one hash-lock with a
  maker's BTC desk, `user-trade-btc.js`), never a bridge and never a second route. In a BTC trade
  the hash is always the BTC receiver's and BTC is paid only once the coin received under it is
  held for good: a lock straight from the maker (`htlc-2`, `lock_ready`), held out of round at
  once, or a receive through the operator (`htlc-1`, `lightning_receive_ready`), held once its
  round is final; keep that order whatever else changes. On the page
  the wallet's Bitcoin Lightning is `btc-lightning.js` over its own hosted Bitcoin node: a sale's
  hold is under a hash whose preimage the page draws and keeps, and the page gives it to the node
  only to settle a payment held there for the whole amount; never let the node make that
  preimage or learn it first, or the service hosting it could hand it to the maker. The
  engine (`user-trade.js`) has no DOM so the drill runs it in Node; every amount on its ticket is
  the leaf library's answer (`swap_read`, `take_quote` with `spends`, `settle_quote`). Every word
  it shows is in `USER_WORDS`, and none may be in `USER_MODE_FORBIDDEN_WORDS` (rail, round, leaf,
  operator, covenant, expiry, atom and the rest): its test checks both. A pair reaches user mode
  only through `user-mode/pairs.json`, which only a passing drill run
  (`tooling/user-mode-drill.mjs`) may extend. Developer mode's composer is untouched by it. **The Trade tab follows the mode,
  by the repository owner's decision ("Simple composer in default mode, full composer in dev
  mode")**: the user composer when developer mode is off, the full composer when it is on,
  switching with the mode (`applyTradeMode` in `index.html`). A page that sets
  `window.SEQ_USER_TRADE = false` keeps the full composer in both modes. `user-trade-switch.test.mjs`
  holds the rule both ways; change it only when the owner asks for it.
- `xswap.js`, `xrswap.js`, `xcourier.js`, `xmaker.js` — the cross-chain courier path. **These are
  live.** The RFQ client that used to sit alongside them was retired; the `xchain`/`xswap` naming
  survives on code that is very much in use. Do not delete them on the assumption they are dead
  RFQ leftovers.
- `tooling/lsp/` — the hosted-SeqLN LSP backend and its provisioning harnesses. Mostly Node-only,
  **but `settlement-router.mjs`, `unified-book.mjs`, `single-step-book.mjs` and `bridge-driver.mjs`
  are imported into the browser** (by `swap.js` and `user-trade.js`). They contain no `require`, no `node:` imports and no `process.` access by
  construction. Adding any of those to those four files breaks the shipped page.
- `coinjoin.js` — the Mix tab's wallet side: coin selection, ownership proofs, blinded addresses and,
  above all, `verifyRoundOutputs`, the check that decides whether to sign a transaction the
  coordinator built. `blindsig.js` and `coinjoin-protocol.js` beside it are **vendored from the
  [`seqcj`](https://github.com/ConcatenaLabs/seqcj) repo** and must stay byte-identical
  to their originals apart from the header and import path — the point of vendoring rather than
  reimplementing is that the protocol proven by seqcj's end-to-end test is the protocol this wallet
  runs. Signing and unblinding go through `coinjoinSignInputs` / `coinjoinUnblindOutputs` in wasm.
- `btc.js`, `jsqr.js`, `noble-ciphers.js` — vendored libraries, checked in as single files. Do not
  edit them.
- Modules expose an `export const __test__ = { ... }` hook for tests rather than exporting internals.

## Byte order at the covenant boundary

This is the single sharpest trap in the repo, and it has produced live bugs twice.

The wallet, UI, registry and relay-pair domain speak **display** hex asset ids (reversed, like
txids). The covenant leaf, `CovenantTerms`, and on-chain introspection speak **internal** order.
The relay convention is: `pair` is display, `terms` is internal.

- Persisted records store **display** ids in both generations.
- `offer.pair` / `offer_asset` / `want_asset` are **display**.
- `CovenantTerms.asset_a`/`asset_b` and the tapscript fill leaf are **internal**.
- `covenantDerivationIds()` in `swap.js` is the one named conversion boundary on the place side.
  Feeding display ids into the derivation produces an spk that the watcher, settler and consensus
  cannot match.
- The fill host seam flips internal to display for coin selection, mirroring the Go settler.
  Leaf, control-block and witness hexes are consensus bytes and are never touched.
- `revHex` exists twice on purpose (`swap.js` for place/refund, `covenant-fill-host.js` for the
  host seam). One test asserts they agree. Nothing else enforces it.

**Records carry an `idsInternal` marker and legacy records are deliberately not migrated.** A
record without the marker keeps the old display-order derivation, because its refund must
re-derive the same taptree. "Fixing" a legacy record strands its locked coins forever.

Byte-order bugs here are cross-language: the counterpart is Go, in `seqdex`. The golden vectors in
`covenant-byteorder.test.mjs` are pinned against the Go side. Keep them pinned. So is the layout
of a transaction filling several orders (order `k` at input `k`, its credit at `2k`, its rest or gap
at `2k+1`): `covenant-fill-vectors.json` is a copy of seqdex's
`daemon/pkg/covenant/testdata/fill_vectors.json`, and `covenant-fills.test.mjs` holds
`buildFillTx` and `checkFill` to its bytes. When the Go side changes the file, copy it here. The
signed bytes of a covenant offer leave its outpoint out, so the relay can re-point a resting order
at `(txid, 2k+1)` after a fill without its offline maker signing again: `covenant-offer-vectors.json`
(a copy of seqdex's `daemon/internal/seqob/offer/testdata/covenant_offer_vectors.json`) holds Go's
canonical bytes and signature for an offer served at its funding outpoint and again after a move,
and `covenant-offer-move.test.mjs` verifies both through `normRelayOffer` and `verifyOffer`.
The Simplicity order of the template `seqdex/order` (`covenant-sim.js`: its address from the terms
and the pinned commitment root, and a fill's witness from the template's pinned programs, no
compiler) has two versions, each with its own root: version 2, which every new order uses and
which refuses an annex, and version 1, kept for the orders resting under it. An order's
`template_hash` names its version. Version 2 is held to `seqdex-order-2-vectors.json` and
`seqdex-order-2-fills.json`, copies of seqdex's `daemon/pkg/covenant/seqdex_order_2/`
`vectors.json` and `fills.json`, version 1 to `seqdex-order-vectors.json` and
`seqdex-order-fills.json`, copies of `daemon/pkg/covenant/seqdex_order/`'s; its offer member
(`simplicity_covenant`, field 25) to `simplicity-offer-vectors.json`, a copy of seqdex's
`daemon/internal/seqob/offer/testdata/simplicity_offer_vectors.json`, by `covenant-sim.test.mjs`.
When seqdex re-pins a version, copy its files here. An order resting as a leaf in an operator's
tree (`resting_leaf`, field 26) signs its terms, operator and order id and leaves its locator (the
coin it rests at, what that coin holds) out: `resting-offer-vectors.json`, a copy of seqdex's
`daemon/internal/seqob/offer/testdata/resting_leaf_offer_vectors.json`, holds
`resting-offer.test.mjs` to Go's bytes and signature where the order first rests and after a part
fill moved it. An offer's `time_in_force` (field 24) is
signed too, written before the settlement oneof as protobuf-go writes it:
`time-in-force-offer-vectors.json`, a copy of seqdex's
`daemon/internal/seqob/offer/testdata/time_in_force_offer_vectors.json`, holds
`time-in-force-offer.test.mjs` to Go's bytes and signature for each value. The tapscript leaf reads its terms as signed
64-bit numbers, so `buildFillLeaf` refuses a `rate_num`, `rate_den` or `min_lot` of 2^63 or more
(`checkLeafTerms`, as seqdex's Go `CheckTerms`): `covenant-terms-vectors.json`, a copy of seqdex's
`daemon/pkg/covenant/testdata/terms_bound_vectors.json`, holds `covenant-terms.test.mjs` to Go's
leaf bytes below the edge and to the refusal at it.

## Fund-safety idioms that are already established

Match them; do not invent a new pattern.

- **Persist before broadcast.** Every path that broadcasts something reclaimable persists the full
  reclaim material first — refund key, redeem script, secret, locktime, amounts — and only then
  broadcasts, so a crash or tab close in that window leaves recoverable funds rather than stranded
  ones. Where the outpoint is not yet known, the record is written with a null txid (and the
  transaction's own id, known once it is signed) and the resume pass locates it by scriptPubKey.
- **A record of coins is never dropped on one empty answer.** A record is the only copy of what it
  takes to get its coins back. It is put away only when two different reads agree the coins never
  left (the script's index and the transaction by its id, or the wallet's own history), twice, ten
  minutes apart, and then it is archived, never deleted (`covenant-recovery.js`).
- **What a restore needs is on the chain.** A resting order's terms also ride in its funding as a
  note sealed to the phrase's own key (`order-note.js`). A note is never trusted: an order is
  rebuilt only when the note's terms derive the covenant's very script. The note's format and key
  derivation are shared with any other wallet that reads them; change them only with a new version
  number in its flags byte, and keep reading the old one.
- **The explorer is asked by a script's hash through `explorerScriptHash`** (`explorer-script-hash.js`):
  the SHA-256 of the script as computed. Electrum's reversed form is answered with an empty list here,
  which reads as "nothing there".
- **Never serve key material to a client.** The LSP scrubs job objects before every response,
  dropping anything matching `priv|secret|seed|mnemonic` and any underscore-prefixed internal
  handle. This exists because a polling client once received the key to sweep a fronted HTLC's
  refund branch. Error detail is scrubbed separately (credentials stripped from URLs, absolute
  paths rewritten).
- **The anchor check is the claim gate, and it has three verdicts, not two.** Unconfirmed means
  wait; an asset leg anchored at or below the BTC lock height is **terminally** unsafe, because it
  could outlive the BTC in a reorg. Unknown must be represented as `-1`, never `0` — `0` reads as
  the terminal verdict. There is no auto-advance past this gate.
- **Fail closed.** Missing callbacks throw rather than defaulting; an empty asset stays empty
  rather than matching everything.
- **Review before broadcast.** Sends, issuance, staking and order placement all route through a
  structured review dialog. Never blind-sign.
- **One record per trade, not per rail.** This has been fixed four separate times. State keyed by
  rail means one stuck trade wedges the rail for every other trade.

## Known limitations, stated honestly

The mnemonic is stored in plaintext `localStorage` with no passphrase encryption. The LSP bearer
token is a single shared token configured inline in `index.html`, not a per-user credential. Both
are documented in `README.md` and `docs/ARCHITECTURE.md`. Do not build anything that assumes
otherwise, and do not add further secrets to the page.

`docs/ARCHITECTURE.md` covers the module graph and the protocols at a high level and says little
about the leg bridge; `tooling/lsp/HANDOFF.md` is an explicitly dated point-in-time handoff. Verify
both against code.

## Working in this repo

- **Repository is public.** Never commit seeds, private keys, wallet files, RPC credentials, `.env`
  files or new tokens.
- **Commit author:**
  `GracedEternalKingCabbageMan <151803062+GracedEternalKingCabbageMan@users.noreply.github.com>`
- **Always open a pull request, then merge it yourself immediately.** The PR exists so the change
  and its reasoning are recorded, not because anyone is waiting to review it. There is no review
  process. If you are ever told to leave one specific PR open, that applies to that PR only and
  never becomes the default.
- Development happens on `main`, which is the remote default.
- **Deployment is pull-only.** The server pulls this repo from GitHub and builds there. Never edit
  source on the server and never copy source or binaries onto it.
- **`main` is deployed continuously, so a merge must be safe live when it merges.** Drive the change
  in a browser against the live testnet before merging (`tooling/live-proxy.mjs`). Every deploy
  goes through sequentia-testnet-ops `bin/deploy-web-wallet.sh`
  (`ssh seq 'bash -s' < bin/deploy-web-wallet.sh`, `DRY=1` first). It moves the page, restarts
  the LSP when a file the LSP loads changed (the LSP imports the page's own modules: a change to
  `user-trade.js` or `default-arca.js` reaches it), and applies the Caddyfile. Never move the box's
  checkout by hand: the page would run ahead of the LSP behind it. See README "Deploying".
- `git log` and `git blame` before 2026-06-21 are LWK's Rust history, not this wallet's — the repo
  was split out of SWK and kept its history.

<!-- BEGIN SHARED AGENT CONVENTIONS: identical in every Sequentia repo. Change it in all of them together. -->
## Working with git and GitHub here

These rules are the same in every Sequentia repository. They are repeated in each
one because this file is the only thing an agent is guaranteed to read, whatever
machine it is working from.

**Nothing pushed to GitHub credits Claude, Anthropic, or any AI tool.** No
`Co-Authored-By: Claude` trailer, no `Claude-Session:` trailer or `claude.ai`
link, no "Generated with Claude Code" in a commit message or a pull request body,
no `claude/*` branch names or session ids, and no mention in source, comments,
docs or issue text. Agent tooling offers several of these by default; compose the
message without them rather than stripping them afterwards.

**Author every commit as the person the session is working for.** Several people
commit in these repositories and an agent always runs on behalf of one of them,
so derive the author from the authenticated GitHub account rather than from a
list of names that goes stale the moment somebody new arrives:

    git -c user.name="$(gh api user --jq '.name // .login')" \
        -c user.email="$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')" \
        commit ...

That address is the GitHub `noreply` form, which is what links a commit to its
account and keeps private addresses out of a public history. When `gh` is not
authenticated as the person the work belongs to, ask them instead of guessing.

**Never infer the author from `git log`.** The clones carry no `user.name` or
`user.email`, so `git commit` stops with "Author identity unknown" and the
nearest answer to hand is the author of the last commit — which is whoever
pushed last and says nothing about who is working now. Attributing a commit to
someone who did not write it puts their name on code they never reviewed, and
taking it back costs a history rewrite and a force-push over commits other
machines have already pulled.

**Every change lands through a pull request that you merge yourself, at once.**
There is no reviewer on this project; the pull request exists so the reasoning is
recorded beside the diff. Branch, push, open it, merge it, delete the branch, all
in one sitting. Pushing straight to the default branch is the rule most often
broken here, and it is the one that costs the record. A pull request stays open
only when the repository owner asks for that specific one, and that never carries
over to the next.

**Name branches `area/short-description`**: `fix/`, `doc/`, `feature/`, `test/`,
`build/`, or the component being changed. Never a tool name, a session id, or
`worktree-*`.

**Write the subject as `area: what changed`**, one line, 72 characters at the
outside and 50 where you can manage it. Put the reasoning in the body, and
explain why rather than what.

**These repositories are public and world-readable.** Never commit private keys,
seeds, `wallet.dat`, RPC credentials, `.env` files or API tokens. Read the diff
before every commit. Secrets belong on the server and in offline backups.

**A file belongs to the repository whose code it describes.** Decide which repo
owns it before writing it; if it landed in the wrong one, move it rather than
deleting it.

**Documentation is part of the change, not a follow-up.** A change that makes a
README, a doc page, a runbook or a code comment wrong is not finished until that
text is right again, in the same pull request as the code. Before you open the
pull request, search the repository for whatever you renamed, moved or removed —
the old binary name, the old path, the old flag, the old command — and fix every
hit. If the change falsifies another repository's documentation, that repository
gets its own pull request in the same sitting. A stale instruction costs a new
user more than a missing one: they trust it, run it, it fails, and the failure
reads as broken software rather than as an out-of-date sentence.

**Write documentation to be timeless.** Assume the reader is new, arrived today,
and wants to know what the software is and how to use it right now. They do not
care what changed, what it used to be called, or which version added what. So
write in the present tense about current behaviour, and leave the history out:
no changelogs, no "new in", no "recently", no "coming soon", no status or
progress sections, no roadmaps, no dated notes. Quote a version number only where
the reader cannot act without it, and prefer pointing at the file that carries it
over copying the digits. Timeless does not mean thin — what the product is, who
it is for, and how to install, configure and use it all still belong there, in
full. Documentation written this way survives a release without an edit, which is
what keeps it true; the history already has homes in the git log, the tags and
the release notes.

**Push the same day you commit.** The testnet server pulls only from GitHub, so a
branch left on one laptop is invisible to every other machine and to the box.
<!-- END SHARED AGENT CONVENTIONS -->

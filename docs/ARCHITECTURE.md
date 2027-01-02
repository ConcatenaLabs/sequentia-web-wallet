# Architecture

How the modules of the Sequentia web wallet fit together. Read the
[README](../README.md) first; this document is for people modifying the code.

The app is a single page of vanilla-JavaScript ES modules with no build step of its own.
`index.html` owns the DOM, the wallet lifecycle, and the shared state; every other module is
DOM-light or DOM-free and receives what it needs through an `init*(ctx)` call.

## Module graph

```
index.html  (app shell: boot, tabs, balances, send/receive, fees, stake + pools, history, OpenAMP, Sign, QR)
 ├─ stake-records.js       pool join (two transactions) / move / leave, unbond + claim, record discovery
 ├─ leaves.js              the mode setting (per wallet), and developer mode's Leaves tab (rails,
 │   │                     board, receive, send, sync on the schedule, settle now, exit drill, refusals)
 ├─ wallet-api.js          the page API: window.sequentiaWallet and the sequentia-wallet channel
 │   └─ site-orders.js     a site's orders over that channel, as the Trade tab settles a trade
 │   └─ leaf-request.js    reads a receive request for the approval dialog (copied to the extension)
 │   └─ leaves/worker.js   dedicated worker running leaves/pkg/ (the operator wallet library, WASM,
 │                         tracked): blocking HTTP as synchronous XHR, its SQLite store on OPFS
 ├─ btc-ark.js             BTC on the Bitcoin ark: route of a BTC payment, the board of confirmed
 │   │                     BTC from the page's key, the trade engine's deps.btc while it is open
 │   └─ btc-ark/worker.js  dedicated worker running btc-ark/pkg/ (Bark's wallet, WASM, tracked):
 │                         IndexedDB store, gRPC-web to the ark's server, Esplora for testnet4
 ├─ contracts.js           developer mode: the Contracts tab (template, instance, coin, path, the
 │                         approval screen); every check and signature is the kit's contract engine
 ├─ pkg/lwk_wasm.js        SWK WASM: Signer/Wollet/EsploraClient/PSET + HTLC, covenant, delegation,
 │                         CoinJoin and OpenAMP helpers (untracked)
 ├─ btc.js                 vendored @scure/btc-signer + bip32/bip39: the Bitcoin testnet4 leg
 ├─ jsqr.js                vendored jsQR (QR decoding; classic script, not a module)
 ├─ swap.js                Trade tab: composer, routing, Market/Limit, covenant order placement
 │   ├─ seqob.js           order-book protocol: wire codec, offer sigs, Crypter, REST + WS lift
 │   │   └─ noble-ciphers.js  vendored @noble/ciphers (AES-256-GCM for the E2E layer)
 │   ├─ covenant.js / covenant-order.js / covenant-flow.js / covenant-fill-host.js
 │   │                     SeqOB passive-CLOB covenant: leaf + witness builders, place/watch flow,
 │   │                     pure composer glue, raw-FILL seam into wasm
 │   ├─ ln-rail.js         per-asset Lightning-rail gating (a rail is offered only with a real channel)
 │   ├─ submarine.js       mixed-rail (submarine) swap state + persistence
 │   ├─ subswap.js         P2P submarine taker + LSP leg-bridge client
 │   ├─ sbtc.js            SBTC custody-bridge client (address allocation only)
 │   └─ tooling/lsp/{settlement-router,unified-book,single-step-book,bridge-driver}.mjs  shared with the backend (no Node builtins)
 ├─ coinjoin.js            Mix tab: coin selection, ownership proofs, verify-before-sign
 │   ├─ blindsig.js        vendored from seqcj: Chaum RSA blind signatures
 │   └─ coinjoin-protocol.js  vendored from seqcj: the participant half of the round protocol
 ├─ xswap.js               cross-chain taker, forward  (pay BTC  -> receive asset)
 ├─ xrswap.js              cross-chain taker, reverse  (pay asset -> receive BTC)
 │   └─ paylock-view.js    both offer the maker the payment lock first, where the page has it
 │       ├─ paylock.js     the taker's side, buying and selling, resumed from its records
 │       └─ paylock-host.js  explorers, coins, SWK and storage for it
 ├─ xmaker.js              in-browser cross-chain maker (both directions)
 │     (all three ride xcourier.js: sealed courier sessions over the relay
 │      WebSocket, keyed with seqob's Crypter)
 ├─ seqln.js               Lightning: LSP HTTP client + device-signer orchestration
 │   ├─ bolt11.js          invoice reader: network, amount, hash, final CLTV, the asset (`a`)
 │   ├─ seqln-keys.js      m/1017'/... derivation of the two device identities
 │   ├─ ln-history.js      History's Lightning card: the nodes' legs joined by payment hash, one row per swap
 │   └─ lightning/seqln-signer-sdk.js + lightning/pkg/   vendored SeqLN device signer (WASM, tracked)
 └─ tooling/lsp/           the hosted-SeqLN LSP backend + provisioning/harness scripts (Node)
```

`index.html` wires the swap modules together through a context object (`initSwap({...})`)
carrying the WASM classes, `wollet`/`signer`/`client` accessors, DOM helpers, asset metadata
and balance functions, reference-currency helpers, fee rates, and two bridges: `xroute`
(to xswap/xrswap/xmaker) and `ln` (to seqln.js).

Four modules under `tooling/lsp/` (`settlement-router.mjs`, `unified-book.mjs`,
`single-step-book.mjs`, and `bridge-driver.mjs`) are imported directly by the browser (`swap.js`
and `user-trade.js`), so they must not use `require`, `node:` imports, or `process.` access.
`xswap.js`, `xrswap.js`, `xcourier.js`, and `xmaker.js` implement the active cross-chain courier
swap path.

## The two chains

One BIP39 phrase drives everything:

- **Sequentia**: `Signer`/`Wollet` from `pkg/` with `Network.sequentiaTestnet()`, synced by
  `EsploraClient.fullScan()` against `/api`. The descriptor is `wpkhSlip77Descriptor()`.
- **Bitcoin testnet4**: `btc.js` derives BIP84 keys (`m/84'/1'/0'/{0,1}/i`) from the same
  seed and scans `/testnet4/api` directly. Sends are built and signed with
  `@scure/btc-signer`.

Because Sequentia's default addresses are unblinded and use Bitcoin's bech32 form, the same
`tb1...` string is valid on both chains. The receive index is cycled jointly: after each sync
the next index is the max of the next-unused index on either chain, so one shared address
sequence serves both. Confidential (`tsqb1...`) addresses are a per-toggle opt-in on the
Receive tab only. The same tab reveals the shared account key — `keyoriginXpub(Bip.bip84())`
off the wasm `Signer`, falling back to the `btc.js` account node when a `pkg/` build predates
`Bip` — as an extended key or as a checksummed descriptor pair (`descriptor.js`). The pair is
emitted as `/0/*` and `/1/*` rather than one multipath `<0;1>` descriptor, which sequentiad
rejects.

HTLC keys for cross-chain swaps come from dedicated branches: the Sequentia side from
`signer.htlcKeypair()` (`m/3/0`; it was also the original OpenAMP identity, now kept read-only
as a legacy AID), the Bitcoin side from `m/84'/1'/0'/2/{0,1}` (claim/refund). The current
OpenAMP identity and enclave-signing key is `m/5/0` inside the wasm `Signer`.

## Backend surface (all same-origin relative paths)

| Path | Used by | Purpose |
|---|---|---|
| `/api` | index.html, xswap/xrswap/xmaker | Sequentia Esplora REST (scan, broadcast, outspends) |
| `/testnet4/api` | index.html (btc leg), xmaker | Bitcoin testnet4 Esplora REST |
| `/prices` | index.html | per-asset USD prices for reference-currency display |
| `/feerates` | index.html | the node's fee-asset acceptance set (`getfeeexchangerates`): `{"bitcoin"\|ticker\|hex: rate}`, tSEQ keyed `"bitcoin"` |
| `/faucet` | index.html | POST, testnet funds to the wallet's receive code (user mode, with the leaf wallet open) or its current address |
| `/faucet/claimed` | index.html (`faucet-wallet.js`) | GET, the assets this wallet (`?wallet=<id>`) has already received from the faucet, which pays each asset once per wallet |
| `/registry/index.minimal.json` | index.html | asset-metadata index (override: `window.SEQ_REGISTRY_URL`) |
| `/seqob` + `/seqob/v1/ws` | seqob.js, xcourier.js | order-book relay REST + the swap courier WebSocket |
| `/anchor/<blockhash>`, `/anchorstatus` | xmaker.js | anchor height / certification for the maker's reveal gate |
| `/openamp` | index.html | OpenAMP REST (`/v1/users`, `/v1/assets`, `/v1/transfers`, balances, deposit addresses) |
| `/lsp`, `/lsp-ws-asset`, `/lsp-ws-btc` | seqln.js | hosted-SeqLN LSP HTTP API + per-node signer WebSockets |
| `/coinjoin` | coinjoin.js | seqcj CoinJoin coordinator (override: `window.SEQ_COINJOIN_URL`); the Mix tab reports it missing |
| `/sbtc` | sbtc.js | SBTC custody bridge: peg-in / peg-out address allocation for offline-resting BTC limit orders |
| the operator's server, the node's JSON-RPC | leaves/worker.js | the URLs the user enters when joining an operator in developer mode, then whenever this wallet's leaf wallet syncs, in either mode. Each is fetched with a synchronous XHR from the worker, so a server on another origin must answer CORS |
| `/pools/pools.json` | index.html | the staking pool board's feed (pools to delegate to) |
| `/delegation/<controller>` | index.html (`stake-records.js`) | GET (derived from the `ESPLORA` origin), the pool signer holding `controller`'s confirmed delegation record at the chain tip (`{controller, signer, tip: {height, hash}, age_s}`), verified on-chain at the bare delegation script with `tip.hash` corroborated via `/block-height/<tip.height>` before any `null`/post-leave scan; `404`/`405` falls back to Esplora lookups (page-anchor and tip-hash corroborated across pages, rejecting on 50+ unconfirmed txs when no live record is found), while any other error status or network failure propagates; `reviewLeave` checks `waitingRecords` best-effort and discloses when waiting joins could not be checked |
| `/arca` | leaves.js (its worker) | the operator's server, which user mode joins by itself (`window.SEQ_ARCA`) |
| `/node-rpc` | leaves.js (its worker) | a node's JSON-RPC, read calls and broadcasts only, through which the leaf wallet follows the chain |
| `/node-rpc/hold` | leaves/worker.js, leaves/hold.js | the node route's hold (`window.SEQ_PAUSE_URL`): the worker's wait for each of the library's pauses between two tries, a synchronous request held open for the pause (25 s at most a request; a longer pause is asked in parts), so a pause costs no processor; a site without it (a 404), or whose hold answers 204 in under half the time asked, is waited on the clock from then on |
| `/leafmaker` | user-trade.js, user-trade-btc.js | a live leaf maker (`tooling/lsp/leaf-maker.mjs`): its quotes, firm in-tree swap offers and, from its BTC desk, BTC trades in one hash-lock, for user mode's Trade tab (override: `window.SEQ_LEAF_MAKERS`, a list of base URLs) |
| `/leafmaker-btc` | user-trade.js, user-trade-btc.js | the live BTC maker: the same program with its BTC desk on a Bitcoin Lightning node of its own |
| `user-mode/pairs.json` | index.html | the pairs, and their sources, user mode offers per chain (override: `window.SEQ_USER_MODE_PAIRS`) |

Every backend beyond the two Esplora APIs is optional at runtime: fetch failures degrade the
corresponding feature instead of breaking the wallet.

## Configuration globals

Set on `window` before the module script runs (index.html sets the LSP block for the live
deployment; everything else defaults to same-origin paths):

| Global | Default | Meaning |
|---|---|---|
| `SEQ_SEQOB_URL` | `origin + '/seqob'` | order-book relay base |
| `SEQ_DEX_BASE` | `origin + '/dex'` | not requested; read only as `SEQ_XDEX_BASE`'s fallback |
| `SEQ_XDEX_BASE` | falls back to `SEQ_DEX_BASE` | not requested; `xrswap.js` derives the order-book relay base from it when no `SEQOB` base is given |
| `SEQ_COINJOIN_URL` | `origin + '/coinjoin'` | seqcj coordinator base |
| `SEQ_REGISTRY_URL` | `/registry/index.minimal.json` | asset registry index |
| `SEQ_LSP_URL` | `origin + '/lsp'` | LSP HTTP API |
| `SEQ_LSP_TOKEN` | unset | LSP bearer token (interim shared demo token on the live page) |
| `SEQ_LSP_WS_ASSET` / `SEQ_LSP_HOST_PUBKEY_ASSET` | unset | asset-node signer WebSocket + pinned Noise responder key |
| `SEQ_LSP_WS_BTC` / `SEQ_LSP_HOST_PUBKEY_BTC` | unset | btc-node signer WebSocket + pinned key |
| `SEQ_LSP_SDK` | `./lightning/seqln-signer-sdk.js` | signer SDK path (dynamic import) |
| `SEQ_LSP_POLICY` | `enforce` | device-signer policy (`permissive` is the kill-switch that signs without the custody checks) |
| `SEQ_LN_PAYMENT_LIMITS` | none: the wallet lifts the device signer's own default (`{reference: null}`) | device payment limits: `{default, period, assets: {<asset id>\|'btc': atoms}}`: `default` the same atoms of every asset, `assets` an asset's own limit in its atoms, `null` for none |
| `SEQ_LN_FALLBACK_USD` | `1500` | fallback USD cap for cross-operator asset Lightning payments when the operator publishes no `max_payment` |
| `SEQ_ASSET_LN_MAX_USD` | `null` | optional additional USD cap for cross-operator asset Lightning payments (`null` for none) |
| `SEQ_BTC_ARK` | `{ server, esplora, towers, tower_deposits }` | Bitcoin ark server, testnet4 Esplora URL, and optional watchtowers (`tower_deposits: true` enables deposits); `null` disables the Bitcoin ark |
| `SEQ_PAYLOCK` | `{ services: [{ url, token }] }` | The completion services (`paylock serve`, SWK's `lwk_paylock`) that BTC trades on the chain go through with the payment lock, best run by different operators; `token` only for one that asks for it. `null` (the default): those trades settle with hash locks only |
| `SEQ_LSP_FRONT_CAP` | `0.0005` BTC | LSP instant-front cap for mixed swaps |
| `SEQ_ALLOW_MIXED_RAILS` | `false` | offer one side on-chain and the other over Lightning (refused by default: not safe against a Bitcoin reorg) |
| `SEQ_ONCHAIN_CONF` | `{n:1, t:'10 minutes'}` | Bitcoin on-chain confirmation estimate for the timing banner |
| `SEQ_LEAVES_CARE_MS` | `600000` | how often, at most, the leaf wallet runs the library's `care` (claims taken up, refresh plans kept) after a sync or a tick |
| `SEQ_USER_TRADE` | unset | unset or `true`: the Trade tab is the user composer (three inputs, one button, for the pairs `user-mode/pairs.json` admits on the page's chain) in default mode and the full composer in developer mode; `false`: the full composer in both modes |
| `SEQ_ARCA` | `{ server: origin + '/arca', node_url: origin + '/node-rpc', operator: <the testnet operator's key>, watchtowers: [<other operators' watchtowers for its users>] }` | the operator user mode keeps its coins with, its key pinned (`default-arca.js`); `null` joins none by itself. `watchtowers` (`defaultWatchtowers`) are those other operators run for this operator's users: the wallet deposits each coin with them, sealed, beside the ones the operator names, so its coins do not rest on the operator alone to name who watches them; the library passes over one that watches for another operator |
| `SEQ_PAUSE_URL` | `origin + '/node-rpc/hold'` | where the leaf wallet's worker waits out the library's pauses (`GET ?ms=N`, answered after N ms); `null` waits on the clock, a processor core busy for the pause |
| `SEQ_LEAF_MAKERS` | `[origin + '/leafmaker', origin + '/leafmaker-btc']` | the live leaf makers user mode's Trade tab asks for in-tree swaps and BTC trades |
| `SEQ_USER_MODE_PAIRS` | `user-mode/pairs.json` | the list of pairs user mode offers (a URL) |
| `SEQ_LEAVES_TICK_MS` | `60000` | how often the page reads the leaf wallet's schedule (it syncs when the schedule is due, when the time the schedule gave after the last sync arrives, whatever it reads later, and every 30 s at most while something is in flight) |
| `SEQ_LSP_DEV_KEY_ASSET/_BTC`, `SEQ_LSP_DEV_SEED_ASSET/_BTC` | unset | dev overrides pinning device keys against a fixed harness |
| `SEQ_DEV_CHAIN` | unset | a private regtest chain for the drives in `tooling/`: `{policyAsset, genesis, recordsV2Height, unbondDepth}` makes the wallet's network `Network.regtestWithGenesis(policyAsset, genesis)`, signs stake records for that chain and waits that chain's Bitcoin depth (`unbondDepth`, default 2016) before claiming an unbonded stake; the explorer is still `origin + '/api'`, which `tooling/leaves-dev-server.mjs --esplora` points at `tooling/esplora-shim.mjs` |

A Lightning leg is **enabled** only when both its WS URL and host pubkey are set; with neither
node enabled the module never loads the WASM and the UI shows no Lightning surface at all.

## Trading protocols

### Same-chain (swap.js + seqob.js)

Offers are protobuf messages (`seqob.v1.Offer`), deterministically encoded and ECDSA-signed by
the maker; `fetchBook()` verifies every row and drops forgeries, so the relay is untrusted for
integrity. Taking an offer (`seqob.lift`) opens the relay WebSocket, exchanges
`start_lift`/`lift_accepted`, then runs the swap handshake as AES-256-GCM-sealed frames keyed
by ECDH between an ephemeral taker session key and the maker pubkey **from the signed offer**
(a relay substituting keys aborts the session). Settlement is one PSET: the taker builds a
`SwapRequest` via `wollet.seqdexSwapRequest(...)`, the maker co-signs, and the taker checks the
co-signed transaction against its own request (`wollet.seqdexVerifyAccept`, `checkMakerAnswer`
in `swap.js`) before it signs: its inputs unchanged and signed over the whole transaction, no
other coin of the wallet spent, every output of its half paying the same script, asset and
amount in the form it asked for. Only then does it finalize, sign and broadcast.

Placing a same-chain order does not rest a signed intent that needs the maker back: it funds
a SeqOB passive-CLOB **covenant** (`covenant.js` derives the tapscript leaf and scriptPubKey,
`covenant-order.js` the place/watch-for-fill flow, `covenant-flow.js` the composer glue). The
covenant enforces the price from transaction introspection, so anyone who crosses it fills it
with one transaction, even while the wallet is closed. Filling from the browser goes through
`covenant-fill-host.js`, which hands the byte-verified recipe to wasm `buildCovenantFillTx`
(a taproot script-path input with no signature next to the taker's own key-path inputs);
cancelling spends the covenant back with `buildCovenantRefundTx`. Asset ids cross a byte-order
boundary here (display order in the wallet and relay pair, internal order in the leaf and
`CovenantTerms`); see [Covenant byte order and cross-language vectors](#covenant-byte-order-and-cross-language-vectors).

The maker/session identity is a per-browser secp256k1 key in `localStorage['seqobMakerKey']`.
It signs resting offers and derives courier session keys; it never controls funds.

### Payment lock (paylock.js, paylock-host.js, paylock-view.js over xcourier.js)

Where `SEQ_PAYLOCK` names a completion service that answers, a BTC trade on the chain is first
offered to the maker with the payment lock (the node's `doc/sequentia/bitcoin-payment-proof.md`,
section 8); a maker without it trades the hash-locked way below. The seller locks the asset; the
buyer pays the seller an ordinary Bitcoin payment and takes the asset with proof of it; if nobody
pays by the Bitcoin height `D`, the asset goes home 60 Sequentia blocks later. Either size of an
offer can be taken, and several trades run at once.

- **Buying.** No signed payment leaves the page before the lock passes every check: each service's
  (`POST /check-lock`: the certified child, the live chain, the lock's ancestry) and the page's own
  (the lock's script, asset and amount rebuilt from the terms, its anchor on the page's Bitcoin
  explorer). Then the page signs the claim, the payment and the payment's cancel, writes them down,
  and hands them to the services, which complete the claim. While open the page also completes it by
  itself, from the explorer's data. If the payment has not confirmed two blocks before `D`, the page
  or a service sends the cancel, so the bitcoin comes back with the page closed too. The cancel's lock
  time is that height: Bitcoin takes it from nobody before, so a service whose operator also sells
  cannot use it when the price moves.
- **Selling.** The page locks the asset with coins a buyer accepts (`POST /check-funding`), moves
  each payment to an ordinary address of its own once it confirms (the receiving script takes a
  sequence of 1, so ordinary sends cannot spend it), and sends the refund when it is due.
- **What is trusted.** The services hold no key and cannot redirect either side, but the page takes
  their word for the checks that take a node, and a buyer whose page stays closed needs one of them
  to act before the refund opens. So name services of more than one operator.
- **A sale survives this browser** (`paylock-recover.js`). Before it sends a lock, the page hands every
  service the signed refund (`POST /refunds`) and a note of the terms sealed to a key of the phrase
  (`m/1017'/10'/0'`); without one service that takes them nothing is locked. An unpaid asset then comes
  home by itself. A wallet opened from its phrase reads its own history after the first sync, and every
  ten minutes: a lock the buyer claimed gives its terms back from the claim, so the bitcoin is found with
  no service at all; one not spent yet is read from the note. Nothing is written on the chain for this. A
  lock's key index is the second it was agreed in, which is how the claim's keys are found again.
  What rests on the services: an unpaid lock, until its refund is sent. If every service that took it is
  gone for good, and so is this browser, that asset cannot be taken back.
- **Records** are in `localStorage['swk.sequentia.paylock']`, tagged with the wallet, written before
  each step they name. One tab drives a swap (Web Locks). They are not derived from the phrase: a
  seller who loses the browser's data before the payment or the refund loses what refunds the lock,
  as with the hash-locked trades below.

`tooling/paylock_webwallet.py` runs both directions against SeqDEX's maker, five committee nodes,
Bitcoin Core and the completion service: a page closed before and after it pays, a service that
dies, a payment that does not confirm, a buyer that disappears, a maker without the payment lock.
`tooling/paylock_browser.py` serves the page itself over the same network, to be tried by hand, with
commands to mine, to stop a maker or a service, to hold a payment back and to replace Bitcoin blocks.

### Cross-chain HTLC (xswap.js, xrswap.js, xmaker.js over xcourier.js)

Both directions are whole-offer (no partial fills), one lift at a time per maker, and speak
JSON messages sealed with the same Crypter through `xcourier.js` sessions. Redeem scripts are
built by the WASM helper `buildSeqHtlcRedeemScript` (byte-identical on both chains; P2SH on
Bitcoin). Locktime invariant: the secret-holder's chain lock expires first (`T_seq < T_btc`;
maker defaults `T_btc = btc tip + 100`, `T_seq = seq tip + 240`).

- **Forward** (taker pays BTC for an asset): taker generates the secret, funds the Bitcoin
  P2SH leg, and reveals the preimage only by claiming the Sequentia leg, after verifying the
  asset/amount on-chain and the **anchor gate**: the Sequentia leg's block must anchor at or
  above the Bitcoin leg's height. The maker learns the preimage from the taker's on-chain
  claim and collects the BTC leg.
- **Reverse** (taker pays an asset for BTC): the maker holds the secret and funds the Bitcoin
  leg first; the taker verifies it, waits for its confirmation, then funds the Sequentia leg.
  The maker claims the asset (revealing the secret) only after its own self-derived anchor
  gate (anchor height, `/anchorstatus`, and quorum certification when the explorer exposes
  it) plus a no-reveal margin before `T_seq`; the taker reads the preimage from the chain and
  claims the BTC leg. Secrets are trusted from chain data, not from courier messages
  (a couriered `secret_revealed` is accepted only if it hashes to H).

Refund paths are ordinary timelocked spends on the respective chain and never reveal the
secret. Sequentia-side claim/refund fees are paid **in the asset being moved**, converted at
the node's published rate (any-asset fees, no tSEQ needed to rescue a swap).

In-flight state (secret, keys, legs, timeouts) is persisted to `localStorage` the moment real
funds are committed, and resumed on load: takers re-enter the stepper (`hasInFlight()`),
`resumeCrossMakers()` relaunches maker settlement watchers for at-risk records (claim with an
on-chain-revealed secret, or the safe refund path), and terminal records are cleaned up.

### Lightning (seqln.js + lightning/ + tooling/lsp/)

Two keyless hosted SeqLN nodes (asset + btc legs) are each co-signed by an on-device signer:
the vendored WASM (`lightning/pkg/`) implements the CLN hsmd protocol behind a BOLT-8
Noise_XK transport (the browser is the initiator; the host's static key is pinned). Device
identities derive from the wallet phrase in `seqln-keys.js`:

| Path | Purpose |
|---|---|
| `m/1017'/0'/0'` | asset-node Noise transport key |
| `m/1017'/0'/1'` | btc-node Noise transport key |
| `m/1017'/1'/0'` | asset-node signing seed (determines that node's LN identity) |
| `m/1017'/1'/1'` | btc-node signing seed |

The same private range holds two keys of other uses: the payment name's key (`lnaddr.js`,
`m/1017'/16'/0'`) and the key of a resting order's note (`order-note.js`): HKDF-SHA256 of the
private key at `m/1017'/9'/0'`, empty salt, info `sequentia/resting-order-note/v1`, 32 bytes, used
for AES-256-CTR. A wallet that writes or reads these notes derives it the same way;
`order-note.test.mjs` holds a vector.

The trade rail calls the LSP HTTP API (`GET /status`, `POST /swap`); the LSP drives its
`seqob-cli` against the order book while the device signs each commitment update. Pure-LN
swaps settle both legs on one preimage and are the only settlement labelled final; mixed
rails are submarine swaps gated by the anchor rules like any on-chain leg. The backend
service, a browser-model device harness, a WS-to-TCP relay, and the key-provisioning tool
live in [`tooling/lsp/`](../tooling/lsp/README.md).

The History's Lightning card reads what each of the wallet's hosted nodes settled
(`GET /node/history`: invoices paid to it, holds it settled, payments it made, each with its
asset, amount, time and payment hash) and joins the legs of one payment hash into one row, so a
swap reads "Swapped 10 USDX for 9.2 EURX over Lightning" (`ln-history.js`). When a swap settles,
the wallet stores on its own node what both legs moved, the on-chain one included
(`POST /node/swap-note`), so the row is the same on any device that opens the wallet; the
browser's trade log only names a row the nodes give, or shows a trade no node has settled yet.

### CoinJoin (coinjoin.js + the seqcj coordinator)

The Mix tab runs a seqcj round: `coinjoin-protocol.js` and `blindsig.js` are vendored from the
seqcj repo and kept byte-identical, so the protocol the wallet runs is the one seqcj's own
end-to-end test proves. `coinjoin.js` does the parts only a wallet can: choose the coins, prove
ownership, hand out fresh blinded output addresses and, before signing, `verifyRoundOutputs`
(unblinding with the wallet's blinding key through wasm `coinjoinUnblindOutputs`) to check
the coordinator's transaction pays what was promised. Signing the wallet's own inputs is wasm
`coinjoinSignInputs`; the coordinator merges the witnesses. Mix history lives under
`swk.cj.*`.

## Covenant byte order and cross-language vectors

The wallet, UI, Asset Registry, persisted records, and relay pair identifiers (`offer.pair`,
`offer_asset`, `want_asset`) use **display** hex asset ids (reversed byte order, like txids). The
covenant leaf, `CovenantTerms.asset_a`/`asset_b`, and on-chain introspection use **internal** byte
order. On the relay, `pair` is display and `terms` is internal.

- `covenantDerivationIds()` in `covenant-flow.js` (re-exported by `swap.js`) is the named
  conversion boundary on the place and refund side. Feeding display ids into taptree derivation
  produces a `scriptPubKey` that the watcher, settler, and consensus cannot match.
- `covenant-fill-host.js` (`revHexStr`) flips internal asset ids back to display order for coin
  selection, mirroring the Go settler. Consensus bytes (leaf, control block, witness hexes) are
  never reversed. `covenant-byteorder.test.mjs` asserts that `revHex` (`covenant-flow.js`) and
  `revHexStr` (`covenant-fill-host.js`) agree.
- **Legacy records are not migrated:** persisted covenant order records carry an `idsInternal`
  marker. A record without it keeps the older display-order derivation so its refund re-derives the
  original funded taptree; rewriting a legacy record strands its locked coins.

Cross-language golden vectors are copied from `seqdex` and pinned by Node tests so wire bytes,
witnesses, and boundary refusals stay identical to Go:

- `covenant-byteorder.test.mjs`: asset-id byte order and derivation invariants.
- `covenant-fill-vectors.json` (`covenant-fills.test.mjs`, from `seqdex`
  `daemon/pkg/covenant/testdata/fill_vectors.json`): multi-order fill layout (order `k` at input
  `k`, credit at `2k`, rest or gap at `2k+1`).
- `covenant-offer-vectors.json` (`covenant-offer-move.test.mjs`, from
  `daemon/internal/seqob/offer/testdata/covenant_offer_vectors.json`): canonical signed offer bytes
  excluding the outpoint so the relay can re-point a resting order after a partial fill without
  re-signing.
- `seqdex-order-2-vectors.json` / `seqdex-order-2-fills.json` (version 2, annex-refusing, used for
  all new orders), `seqdex-order-vectors.json` / `seqdex-order-fills.json` (version 1, kept for
  existing resting orders), and `simplicity-offer-vectors.json` (`covenant-sim.test.mjs`, from
  `daemon/pkg/covenant/seqdex_order_2/`, `seqdex_order/`, and
  `daemon/internal/seqob/offer/testdata/simplicity_offer_vectors.json`): Simplicity `seqdex/order`
  addresses, fill witnesses, and `simplicity_covenant` (field 25) offer signatures, selected by
  `template_hash`.
- `resting-offer-vectors.json` (`resting-offer.test.mjs`, from
  `daemon/internal/seqob/offer/testdata/resting_leaf_offer_vectors.json`): `resting_leaf` (field 26)
  signed bytes and signatures before and after a partial fill moves the coin.
- `time-in-force-offer-vectors.json` (`time-in-force-offer.test.mjs`, from
  `daemon/internal/seqob/offer/testdata/time_in_force_offer_vectors.json`): `time_in_force`
  (field 24) canonical encoding before the settlement oneof.
- `covenant-terms-vectors.json` (`covenant-terms.test.mjs`, from
  `daemon/pkg/covenant/testdata/terms_bound_vectors.json`): signed 64-bit tapscript bounds
  (`buildFillLeaf` / `checkLeafTerms` refuse `rate_num`, `rate_den`, or `min_lot` of `2^63` or
  more).

## Worker, rail, and library boundaries

- **Leaf worker (`leaves/worker.js` + `leaves.js`):** nothing about a leaf is computed in
  JavaScript; the page displays the library's answers and refusals verbatim. The worker processes
  one command at a time, so background upkeep (open sync, `care`, `boardArrivals`, `watchMailbox`,
  and `catchUpWait`) waits 20 quiet seconds after page load or user action, `watch_bond` runs at
  most hourly after two quiet minutes, and Trade-tab polling skips while a price is being quoted.
  `boardArrivals` never runs in developer mode, never ahead of user input, and never within a
  minute of an on-chain send (both spend the same keys' coins). `watchChannels` polls every 300 ms
  while a live channel leaf is in active use (every 5 s otherwise), skipping while another command
  runs and pausing during send review (`holdReads`). Auto-joined wallets record completion under
  `RESTORED_KEY` and operate on-chain until restore finishes. Every user- or page-initiated leaf
  command routes through `paying` in `leaves.js` so a `planned` refusal releases the named leaves,
  waits for their round, and retries.
- **Leaf and Ark rail seams (`leaf-rail.js`, `ark-rail.js`):** both stay decoupled from `swap.js`'s
  on-chain and Lightning execution through `paneRail` (the rail painter skips them, `autoRails`
  never overrides them, `onReview` does not run on them, and `updateRails` repaints them). Because
  the leaf library expects relay orders with base64 byte fields, `leaf-rail.js` passes the relay's
  raw JSON rather than `normRelayOffer`'s hex-rewritten copy.
- **Bitcoin ark (`btc-ark.js` + `btc-ark/worker.js`):** checks the watchtower plan (`tower_plan`)
  before scheduling server renewals so tower-watched coins are not also scheduled for renewal
  (depositing with `SEQ_BTC_ARK.towers` only when `tower_deposits` is true). A board is always
  cosigned by the ark server before the page signs its funding transaction. Whenever the ark is
  open, `btcArk.lightning()` serves as the trade engine's `deps.btc` in both modes, with payment
  locks bounded by the server's `max_route_delay`.
- **Contracts (`contracts.js`):** delegates all template parsing, address derivation, transaction
  building, simulation, and signing to `pkg/`'s contract engine (`ContractTemplate`,
  `ContractInstance`, `ContractSpend`, `ContractApproval`) and signs the digest of the approval
  rendered to the user. Amounts, scripts, and verdicts are never computed in JavaScript.
- **Restricted assets (`restricted-trade.js`, `restricted-engine.js`, `restricted-composed.js`):**
  `checkTrade` mirrors `seqdex`'s `pkg/restricted` layout and verification rules, `checkSigned`
  refuses if any input not offered was signed, `boundedRecords` never evicts records belonging to
  an open composed trade, and `claimOnce` uses Web Locks (where available) so multiple tabs of the
  same wallet never advance a composed trade twice.

## Fund-safety invariants

- **Persist before broadcast:** every path that broadcasts reclaimable funds writes full reclaim
  material (refund key, redeem script, secret, locktime, amounts) first. When the outpoint is not
  yet known, the record stores a null txid plus the signed transaction's id so resume locates it by
  `scriptPubKey`.
- **Never drop a coin record on one empty read:** a record is archived (never deleted) only after
  two distinct reads (script index and transaction lookup, or wallet history) agree the coins never
  left, twice, ten minutes apart (`covenant-recovery.js`).
- **On-chain restore notes are untrusted until verified:** `order-note.js` rebuilds a resting order
  only when the decrypted terms re-derive the covenant's exact `scriptPubKey`. Changing the note
  format or key derivation requires a new flags version while continuing to read older versions.
- **Unreversed explorer script hashes:** script queries to Esplora go through `explorerScriptHash`
  (`explorer-script-hash.js`, SHA-256 of the script as computed). Electrum's reversed byte order
  returns an empty list on this explorer.
- **Never serve key material from the LSP:** `scrubJobSecrets` in `tooling/lsp/lsp-server.mjs`
  strips any key matching `priv|secret|seed|mnemonic` and any `_`-prefixed internal field before
  every HTTP response; error details strip URL credentials and rewrite absolute paths.
- **Three-state anchor claim gate:** unknown or unconfirmed anchor height must be `-1` (wait),
  never `0`, because `0` reads as anchored below the Bitcoin lock height (the terminal unsafe
  verdict); there is no auto-advance past this gate. Sequentia swap locks are sent final
  (`sequence = 0xffffffff`, `locktime = 0`). Because a Sequentia block follows its Bitcoin anchor,
  a Bitcoin reorg drops the anchored Sequentia block while valid transactions return to the mempool
  and can be mined again.
- **BTC user-trade hash ordering:** in `user-trade-btc.js`, the payment hash always belongs to the
  BTC receiver, and BTC is paid only once the received asset coin is held (`htlc-2` `lock_ready`, or
  `htlc-1` `lightning_receive_ready` once its round is final). On a sale over the hosted Bitcoin
  node (`btc-lightning.js`), the page generates and keeps the preimage and reveals it to the node
  only to settle a hold covering the full amount.
- **Fail closed:** missing callbacks throw instead of defaulting; an empty asset filter stays empty
  rather than matching everything.
- **Review before broadcast:** sends, issuance, staking, contract spends, and order placement all
  route through a structured review dialog; never blind-sign.
- **One record per trade, not per rail:** keying in-flight state by rail allows one stuck trade to
  wedge every other trade on that rail.

## localStorage keys

| Key | Contents |
|---|---|
| `swk.sequentia.vault` | password-encrypted recovery phrase and seed kind (`vault.js`: AES-256-GCM, PBKDF2-SHA256 310k iterations) |
| `swk.sequentia.mnemonic` | legacy/unencrypted plaintext recovery phrase; removed once encrypted into `swk.sequentia.vault` (see README security notes) |
| `swk.sequentia.seedKind` | seed type (`electrum-segwit` when imported from an Electrum seed; absent for BIP39), restored from the authenticated vault payload on unlock |
| `swk.sequentia.assets` | user asset labels `{assetHex: {name,ticker,precision}}`; a reissuance token's label also names its asset, `token_of` |
| `swk.sequentia.stakes` | tracked stake outputs (re-verified against the chain each sync, unbond and claim read from it) |
| `swk.sequentia.stakeNotes.<staking key>` | the notes of the pool steps this wallet sent, newest first, in one value: each step's id, the coin it spends, its last block, a join's payment and every coin that payment spends. Kept until a block ends them, pruned 10,080 blocks after; nothing in them can be signed or sent. Removed with the wallet |
| `swk.sequentia.stakeNotice.<staking key>` (and `.given`), `swk.sequentia.stakeWithdrawn.<staking key>`, `swk.sequentia.stakeAnswer.<staking key>` | what the pool card says once (a join whose coins went to another payment, a join an earlier version kept), which of those a reading withdrew, and the sentence a send's answer adds until the next block. Removed with the wallet |
| `seqRefCcy` | chosen reference currency |
| `seqobMakerKey` | per-browser maker/session secp256k1 key (not a fund key) |
| `swk.sequentia.xswap` / `swk.sequentia.xrswap` | in-flight cross-chain taker state |
| `swk.sequentia.xmaker` | in-flight cross-chain maker sessions |
| `swk.sequentia.submarine`, `swk.sequentia.subswap(s)`, `swk.subasset.*` | in-flight mixed-rail and sub-asset swap state |
| `swk.sequentia.pegpending` / `swk.sequentia.pegoutpending`, `swk.sequentia.bridge` | pending SBTC peg-ins / peg-outs and leg-bridge jobs |
| `seqobCovenantOrders.v1`, `seqobCovenantOrders.archived.v1` | resting covenant orders: the records (persisted before the funding is broadcast) and the ones put away, never deleted |
| `seqobCovenantScan.v1`, `seqobCovenantNoteScan.v1` | the wallet's own transactions already read for an order without a record, and for a note |
| `swk.sequentia.walk` | an in-flight Market fill that walks several resting offers |
| `swk.sequentia.oampTransfers`, `swk.sequentia.signerHints` | OpenAMP transfer log; pool signer keys this browser has delegated to |
| `swk.dex.*`, `swk.cj.*`, `swk.rescue.*`, `swk.seqln.chstore.*` | DEX order records, CoinJoin history, rescue records, channel store |
| `swk.ln.predating`, `swk.ln.predating.dismissed` | per hosted node, the channels its device found in an older device's store, which it does not carry over; and the notes about them, and about coins on the node outside a channel, that the user dismissed |
| `swk.ln.credit` | per hosted node and channel, the latest credit note its provider signed while the device was away (the note, the provider's signature, the payment's preimage), kept from the device's reports (`lncredit.js`) |
| `swk.ln.funding.v1` | a Lightning channel's funding transaction, signed and stored just before it is broadcast; sent again on the next open if the network does not know it, and cleared once it does |
| `swk.ln.closeTo.v1` | per hosted node, the scripts of this wallet's own addresses its device may close a channel to; named to the device again whenever its signer starts, together with the scripts of the wallet's first receive addresses (to 100 past the next unused one), derived from the phrase, so a close another device of the same wallet asked for is signed here too |
| `swk.ln.inboundBuy.v1` | a purchase of room to receive over Lightning whose fee is paid (or about to be), on its own or inside the funding transaction of a Move to Lightning: finished on the next open |
| `swk.ln.pendingMove.v1` | a Move to Lightning past its on-chain transaction but not yet open, to finish on the next open |
| `swk.mode.<tag>` | per wallet (the tag is a 32-bit FNV-1a of its descriptor), `developer` or `user`; absent is user mode. A `swk.devMode` of `1` left from before is taken as the first wallet's that reads it |
| `swk.usertrade.<tag>` | user mode's trades, each written before anything is signed: its ticket, the step it took (an in-tree swap's offer and acceptance, a take's id, a BTC trade's hash and invoices), the coins it brought and the round that settles them; resumed on every open until Settled or Returned. An unfinished trade also keeps the ids of every coin the wallet held before it, to tell the coin it brings; an ended one keeps none. Every unfinished trade is kept; ended ones are kept up to the newest 200 and 1 MB, oldest out first, which bounds History's trade rows the same way; a browser with no room for a new trade's record refuses the trade before anything is signed |
| `swk.leaves.joined.<tag>` | `1` once this wallet has joined a leaf operator: its leaf wallet then opens and syncs in either mode |
| `swk.siteorders.<tag>` | the trades and orders a site of this origin made through this wallet: each trade's site, market and amounts (its record is the engine's), each order placed from leaves with its terms and whether it is listed |
| `swk.leaves.window.<tag>` | how many on-chain keys default mode has handed the leaf wallet (`address`) so its window of on-chain coins covers every key the page handed out; it boards only what it reads there |
| `swk.leaves.address.<tag>` | the leaf wallet's on-chain address handed to the page API, the same each time it is asked |
| `swk.contracts.trusted` | contract templates added to this wallet's list by hand in developer mode: each descriptor and its sources, by template hash |
| `swk.leaves.nodePassword` | the node RPC password the leaf wallet was joined with, handed to it on each open (the library stores none) |
| `swk.txSeen:<descriptor>` | per wallet, the block height and time the explorer gave for this wallet's own transactions before a sync recorded them; shown in History at once, and each one starts a sync. Safe to clear |
| `swk.snapshot:<descriptor>` | what the last completed sync found, per wallet: balances on both chains, the history rows of both chains and when. Shown, dated, until the session's first sync completes and whenever a sync fails; never used to build or sign. Safe to clear |
| `swk.lnKept:<descriptor>` | the wallet's own Lightning channels as the service's last `/status` gave them (state, asset, balance), per wallet. The balance counts them only until the service answers again, so a reload opens on the last known Lightning part; what can be sent or received always waits for the service. Safe to clear |
| `swk.feeRatesCache`, `swk.pricesCache`, `swk.registryCache` | display caches, safe to clear |

The fund-bearing keys are the mnemonic, a channel funding not yet broadcast, and the in-flight swap, walk, peg, bridge and user-mode trade records;
the rest can be cleared without loss. The leaf wallet's store is not in `localStorage`: it is a SQLite file in the
origin's private file system (OPFS), one per mnemonic, and it holds what the mnemonic cannot rebuild (which leaves
were spent off-chain, forfeits signed, the operator's record heads). Clearing the site's data loses it.

## Known limitations

- The receive QR encodes a `liquidnetwork:<address>` URI (inherited from upstream LWK's
  `qr.rs`); the visible and copied address is correct, but external scanners get the wrong
  scheme. The fix belongs in SWK (emit the bare address) plus a WASM rebuild.
- Cross-chain makers serve offers only while the tab is open; reloads recover funds but do not
  resume serving automatically (offers must be re-posted).
- The LSP API uses a single shared bearer token on the live deployment; per-wallet
  authentication (a rune or signed challenge bound to the device pubkey) is a known TODO.
- The mnemonic is stored unencrypted; there is no lock screen or passphrase.
- One asset pair (a GOLD and a BTC channel) backs the demo Lightning rail; channel management
  from the wallet UI does not exist.

## Testing

`node --test` (Node 22+) runs every `*.test.mjs` file at the root and under `tooling/`: most hold
`node:test` suites, and the rest (including `seqln.test.mjs`, `xcourier.test.mjs`, and
`xmaker.test.mjs`) are standalone scripts with their own `check()` harness that `node --test` runs
as one test each and that also run directly with `node <file>`. Any Node test importing `swap.js`
must install a `localStorage` shim beforehand because `swap.js` reads `localStorage` at module
load. Modules expose `export const __test__ = { ... }` hooks for unit tests and headless driving,
and the real
WASM-signer-over-Noise path is proven by `tooling/lsp/device-harness.mjs` against a live
backend. `tooling/stake-records-regtest.mjs` runs the staking flows against a real node.
`tooling/interactive-maker-drive.mjs` drives developer mode's Swap tab against a live SeqDEX
maker on a private regtest chain, honest and hostile (see the README).
`tooling/contracts-regtest.mjs` and `tooling/contracts-vault-regtest.mjs` drive developer mode's
Contracts tab against a private regtest chain (see the README). `tooling/leaves-drive.mjs` drives developer mode's Leaves tab in a headless Chromium against a
local regtest operator (see the README).

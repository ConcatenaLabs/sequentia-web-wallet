// The hosted-SeqLN LSP HTTP service (Tier-2, "we run SeqLN for the user").
//
// The backend the wallet's Lightning module (seqln.js) commands. It holds none of
// the user's keys: the wallet's on-device wasm signer co-signs the hosted node's
// commitment updates over a wss Noise link, so the hosted node has no hsm_secret.
// The device signs only commitments it has validated and approves each payment
// only within its payment limit for the asset (every sendpay here asks it first:
// preapprovePayment). That does not protect a user from an operator who runs both
// the hosted node and its channel peer (the preempt slot; seqln.js). It tells the
// hosted node to take a pure-LN order-book offer via `seqob-cli xpln`.
//
//   POST /swap  {side:'buy'|'sell', asset, amount, payRail?, recvRail?}
//        payRail/recvRail each 'ln' | 'chain' (default ln/ln):
//          • ln  + ln    -> `seqob-cli xpln` (pure-LN, both legs Lightning). The two
//            LN legs settle on one preimage while the device signs each commitment
//            update; returns {preimage, amounts, finality:'final'}. UNCHANGED.
//          • MIXED (one leg 'ln', one 'chain') -> a SUBMARINE swap: the asset leg is
//            an anchored on-chain HTLC, the BTC leg is Lightning, bound by one
//            preimage. Dispatched to `seqob-cli xsubbuy` (buy the asset with BTC-LN,
//            receive it on-chain) or `xsublift` (sell the asset on-chain, receive
//            BTC-LN). Anchor-gated: it returns finality:'confirming' (anchor-bound to
//            Bitcoin), NOT the pure-LN instant-'final'. Only the asset-on-chain <->
//            BTC-Lightning combos map to the deployed binaries.
//          • chain + chain -> handled by the wallet's own on-chain rail (the SeqOB
//            order book), NOT the LSP: the browser runs that path directly.
//   GET  /status  -> both hosted nodes' ids + per-asset channel balances.
//   GET  /health  (no auth) -> {ok:true}
//   --- "Move to Lightning" non-custodial channel funding ---
//   GET  /channel/deposit?chain=btc|seq -> the hosted node's on-chain deposit
//        address. The wallet sends the chosen amount there (signed by the user's OWN
//        wallet); the LSP never holds the on-chain keys.
//   POST /channel/open {chain, asset?, amount} -> watches for that deposit to confirm
//        then `fundchannel` to the routing peer. Non-custodial: the hosted node is
//        keyless, so the funding tx's SIGN_WITHDRAWAL is served by the DEVICE — the LSP
//        can command fundchannel but cannot sign it. Returns 202 {job_id, poll}.
//   GET  /channel/open/<id> -> pending_deposit | opening | awaiting_lockin | active | failed.
//   POST /channel/start {chain, asset?, amount, node} -> `fundchannel_start`: the channel's
//        funding address. The wallet funds it in ONE transaction of its own, no deposit to the node:
//   POST /channel/complete {job_id, psbt} -> checks the wallet's blinded, unsigned transaction
//        pays the channel exactly, in its asset, in the clear (external-funding.mjs), then
//        `fundchannel_complete`; the wallet signs and broadcasts only after it answers.
//   POST /channel/cancel {job_id} -> `fundchannel_cancel`, refused once the chain knows the
//        funding transaction. A started job is polled at GET /channel/open/<id> too.
//   --- per-asset node provisioning (SeqLN is single-asset, so any asset needs its own node) ---
//   POST /node/provision {asset, device_transport_pubkey} -> boots (or re-attaches) a
//        keyless hosted SeqLN node for that asset, keyed to the device (the node pins the
//        device pubkey). Returns {node_id, host_pubkey, ws_port, public_ws_path}. The
//        wallet then attaches its on-device signer over the ws front and funds a channel.
//   GET  /node/list -> every provisioned node, for the operator alone (LSP_ADMIN_TOKEN): no
//        wallet's token and no device's signature opens it.
//
// Topology: the real cross-chain shape uses TWO hosted nodes — an asset node
// (holds the GOLD channel, Sequentia) and a BTC node (holds the BTC channel,
// testnet4 real BTC-LN). The two legs settle atomically on one preimage. A
// one-node stand-in (HOSTED_RPC alone) is still supported for backward compat.
//
// Auth, in two parts (device-auth.mjs, ../../lsp-auth.js):
//   * The bearer token (LSP_TOKEN) is in every copy of the wallet: it keeps strangers' scripts
//     off the service and identifies nobody.
//   * A hosted node answers only to its own device. Every request that names a node (all of
//     /node/*, and /swap, /channel/*, /status?nodes=, /nodes/list when they name one) is signed
//     with that node's device transport key, the key the node was provisioned for: over the
//     method, the path and query, the body's hash, a timestamp and a nonce taken once. A request
//     signed by another device, or by none, is refused, and a node is reached only by its key.
//   LSP_ALLOW_LEGACY_BEARER=1 lets the bearer token alone through, as before, while wallets that
//   do not sign yet are still in use. It is off unless set, and says so in the log while it is on.
//
// Deploy config (env; machine-specific paths are REQUIRED, no laptop defaults):
//   LSP_PORT, LSP_TOKEN
//   LSP_ADMIN_TOKEN    the operator's own token for GET /node/list (at least 24 characters, not
//                      LSP_TOKEN); unset => that endpoint answers 404
//   LSP_ALLOW_LEGACY_BEARER  1 => requests naming a node pass on LSP_TOKEN alone (see Auth)
//   LNCLI              path to lightning-cli
//   HOSTED_ASSET_RPC   the asset (GOLD/Sequentia) hosted node's lightning-rpc
//   HOSTED_BTC_RPC     the BTC (testnet4) hosted node's lightning-rpc
//   HOSTED_RPC         fallback for BOTH of the above (one-node stand-in mode)
//   SEQOB_CLI          path to seqob-cli
//   RELAY              seqobd relay base URL (default http://127.0.0.1:9955)
//   GOLD               the tradeable asset id
//   BTCX               the BTC-leg asset id; UNSET/empty => real BTC-LN (-btc-asset "")
//   --- "Move to Lightning" channel funding ---
//   CHANNEL_PEER_BTC   routing peer the BTC hosted node opens its channel to (id@host:port)
//   CHANNEL_PEER_ASSET routing peer the asset hosted node opens its channel to (id@host:port)
//   INBOUND_BTC_LP_RPC lightning-rpc of the testnet4 node that sells room to receive BTC: it opens
//                      the channel to the user's BTC node and takes the fee. Its id is the one in
//                      CHANNEL_PEER_BTC_PROVISIONED. Unset => room to receive BTC is not sold.
//   CHANNEL_WATCH_MS   how long POST /channel/open waits for the deposit + lock-in (default 1h)
//   --- MIXED (submarine) rail only ---
//   SEQ_RPC            Sequentia node RPC http://user:pass@host:port WITH -txindex,
//                      for the on-chain asset leg (fund/claim + BlockHashOfTx). REQUIRED
//                      for the mixed rail; if unset, mixed swaps return "not configured".
//   SEQ_WALLET         the hosted Sequentia node wallet for the on-chain leg (receives
//                      the asset on a buy; funds/holds it on a sell).
//   MIXED_BTC_RPC      the BTC-LN lightning-rpc for the submarine's Lightning leg
//                      (default: HOSTED_BTC_RPC, i.e. the device-cosigned hosted node).
//   MIN_ANCHOR_DEPTH   Bitcoin-anchor depth the taker requires before it pays (default 2, the
//                      least seqdex accepts for a Lightning payment against an on-chain leg).
//                      Advertised in /status as min_anchor_depth: the wallet states the wait from it.
//   MIXED_MAX_0CONF    0-conf LP-fronting cap (asset atoms). A mixed swap whose asset
//                      leg is <= this settles INSTANTLY (the submarine binary skips the
//                      anchor-bury wait; the LP fronts the small-amount reorg risk) and
//                      POST /swap answers SYNCHRONOUSLY with the preimage. Above it (or
//                      when body.amount is unknown) POST /swap returns HTTP 202 with a
//                      {job_id,status:'confirming'} handle and runs the anchor-gated swap
//                      in the background; poll GET /swap/<job_id>. 0 = always anchor-gated.
//   LSP_MIXED_TIMEOUT_MS  max wall-clock for a mixed swap incl. the anchor gate
//                      (default 2_700_000 = 45 min; the gate is several Bitcoin blocks).
//
// The full laptop bring-up (keyless hosted node + WS relay + seqobd + LP maker +
// channels + a Node end-to-end proof through the wallet SDK) lives in the harness
// referenced by README.md.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { makeProvisioner } from './provision.mjs';
import { acceptUpgrade, bridgeWsToTcp } from './ws-bridge.mjs';
import { settlementPlanForSide, planExecutionName, planSettlement } from './settlement-router.mjs';
import { buildUnifiedBook } from './unified-book.mjs';
import { runBridgedSwap, matchFromTake, describeBridge, classifyLegs, takeRailsCrossed, bridgeAssetHandoffAdmissible, bridgeAssetRelayLocktimeVerdict, bridgeFrontConfirmed, isPureLnTake, crossingShapeSupported, describeCrossingSupport, fundedBtcSatsForResume } from './bridge-driver.mjs';
import { checkBridgeLocktimeOrdering, requiredTakerHold, frontHtlcMintTarget, verifyFrontRouteExpiry, checkPayerFundGate, runPayerFundOnce, runPayerRefundOnce, runPayerRefundBumpOnce, sizeRefundFee, decideAssetFront, checkAssetFrontGate, frontModeFields, decideReplenish, frontedLegHandoff } from './leg-bridge.mjs';
import { runReverseBridgeTerms, openReverseBridgeSession, newBridgeClaimKeypair, relayTakerAssetLeg, runForwardBridgeTerms, sendForwardBtcLegFunded, openForwardBridgeSession, checkMakerAssetLegObserved, buildHtlcRedeem } from './bridge-maker.mjs';
import {
  hashPreimageOk, subasSellStateFileForNonce, subasSellGuardVerdict, assembleSubasSellSettled,
  resolveSubasMinBtcConf, resolveSubasSellMinConf, buildSubasSellArgs,
} from './subas-sell-recovery.mjs';
import { takeAssetMsatArgs, partialFields } from './pureln-partial.mjs';
import { fundFromNode } from './consolidate.mjs';
import { adoptableChannel } from './channel-adopt.mjs';
import { fundingProblem, btcFundingProblem, fundingTxidOf } from './external-funding.mjs';
import { rateOf, assetInboundLimits, feeReuseProblem, inboundFundAtoms, inboundRoomFundable, lpFreeAtoms, paidWaitingFee, feePaidAtoms, heldFeeDue, feeDueAccepted, roomAlreadyThere } from './inbound-limits.mjs';
import { MONTHS_ALLOWED, annualBpsFor, parseMonths, quoteRoom, expiresAt } from './inbound-price.mjs';
import { payAssetVerdict, hostedInvoiceArgs, payFailureReason, inboundRequestAsset } from './invoice-asset.mjs';
import { payStatusOf, wentOut } from './pay-final.mjs';
import { withPaymentHash } from './hold-bolt11.mjs';
import { buildInboundStats } from './inbound-stats.mjs';
import { fileURLToPath } from 'node:url';
import { zeroconfConfigLines, zeroconfRunning, roomFeeLabel, roomFeePaid } from './zeroconf.mjs';
import { readNodeHistory, cleanNote, NOTE_STORE } from './node-history.mjs';
import { makeLnaddr, parseLnaddrEnv } from './lnaddr.mjs';
import { makeDeviceAuth, makeAdminAuth } from './device-auth.mjs';

function reqEnv(name) {
  const v = process.env[name];
  if (!v) { console.error(`[lsp] missing required env ${name}`); process.exit(2); }
  return v;
}

const hostedRpcFallback = process.env.HOSTED_RPC || '';
const CFG = {
  port: Number(process.env.LSP_PORT || 9981),
  token: process.env.LSP_TOKEN || 'devtoken-lsp',
  // The operator's own token (GET /node/list) and the switch that lets a request naming a node
  // through on LSP_TOKEN alone (device-auth.mjs). Only the exact value 1 turns the switch on.
  adminToken: process.env.LSP_ADMIN_TOKEN || '',
  allowLegacyBearer: process.env.LSP_ALLOW_LEGACY_BEARER === '1',
  lncli: reqEnv('LNCLI'),
  // Real cross-chain: two hosted nodes. HOSTED_RPC is a one-node fallback for both.
  hostedAssetRpc: process.env.HOSTED_ASSET_RPC || hostedRpcFallback,
  hostedBtcRpc: process.env.HOSTED_BTC_RPC || hostedRpcFallback,
  seqobCli: reqEnv('SEQOB_CLI'),
  relay: process.env.RELAY || 'http://127.0.0.1:9955',
  // The on-chain cross-chain order-book relay (seqobd) for the unified book. Distinct from RELAY,
  // which the box points at the pure-LN maker relay (:9965). Defaults to seqobd :9955.
  crossRelay: process.env.SEQOB_RELAY_URL || 'http://127.0.0.1:9955',
  gold: reqEnv('GOLD'),
  btcx: process.env.BTCX || '', // empty => real BTC-LN (seqob-cli -btc-asset "")
  // Must EXCEED the xpln CLI's own wait budget (terms-wait 60s + hold-wait 90s = 150s) plus a
  // settle+print margin: at exactly 150s the execFile killed a swap that had just settled and the
  // LSP reported "failed" for a completed swap. 180s = 150s CLI budget + 30s margin.
  swapTimeoutMs: Number(process.env.LSP_SWAP_TIMEOUT_MS || 180000),
  // Mixed (submarine) rail: the on-chain asset leg needs a txindex Sequentia node.
  seqRpc: process.env.SEQ_RPC || '',
  seqWallet: process.env.SEQ_WALLET || '',
  // BRIDGED-RAIL ASSET FRONTING (see the block above fundFrontedSeqLeg). The wallet
  // holding the LSP's own asset inventory; empty disables fronting entirely, and the
  // bridge falls back to waiting for the maker's anchor-gated leg. FRONT_MAX_ATOMS
  // caps a single fronted leg, so an inventory read that is wrong (or a price that is)
  // can only ever expose one bounded trade. 0 = no cap.
  frontSeqWallet: process.env.FRONT_SEQ_WALLET || '',
  frontMaxAtoms: Number(process.env.FRONT_MAX_ATOMS || 0),
  // INVENTORY REPLENISHMENT for a fronted leg: after the LSP sells its own asset to the taker, it
  // re-takes the SAME maker offer as principal (seqob-cli xlift — the LSP's OWN fresh hash, a
  // standard atomic cross-chain swap) so the fronted inventory is restocked on the LSP's own
  // schedule, invisible to the taker. Deliberately NOT on the taker's H (see decideReplenish).
  // LSP_FRONT_REPLENISH=0 disables; the concurrency cap bounds the BTC the LSP locks as principal.
  frontReplenish: process.env.LSP_FRONT_REPLENISH !== '0',
  frontReplenishMax: Number(process.env.LSP_FRONT_REPLENISH_MAX || 3),
  // xlift spans a real parent-chain confirmation (its -btc-conf-wait defaults to 90m), so the child
  // gets a generous hard timeout; on any failure its -state-file keeps the BTC leg recoverable via
  // `seqob-cli xrefund` (the failure log prints the exact command).
  frontReplenishTimeoutMs: Number(process.env.LSP_FRONT_REPLENISH_TIMEOUT_MS || 3 * 3600 * 1000),
  // The submarine's Lightning leg. Default: the device-cosigned hosted BTC node (so a
  // mixed swap stays non-custodial like pure-LN); overridable to an autonomous node.
  mixedBtcRpc: process.env.MIXED_BTC_RPC || process.env.HOSTED_BTC_RPC || hostedRpcFallback,
  minAnchorDepth: Number(process.env.MIN_ANCHOR_DEPTH || 2),
  mixedTimeoutMs: Number(process.env.LSP_MIXED_TIMEOUT_MS || 2_700_000),
  // 0-conf LP-fronting cap (asset atoms). A mixed swap whose asset leg is <= this
  // settles INSTANTLY (the submarine binary skips the anchor-bury wait; the LP fronts
  // the Bitcoin-reorg risk) so /swap can answer SYNCHRONOUSLY with the preimage. Above
  // it (or when the amount is unknown) /swap returns a pollable 'confirming' job so the
  // browser never hangs through the multi-block anchor gate. 0 = always anchor-gated.
  mixedMax0conf: Number(process.env.MIXED_MAX_0CONF || 0),
  // --- Shared terminal constants (P5.4a): the ONE source of truth for values the wallet
  // otherwise hard-codes as its own literals (market-order slippage bound, covenant partial-fill
  // min-lot floor, on-chain dust). Advertised in /status.constants so the composer's slippage /
  // instant-range copy tracks THIS box instead of drifting from a wallet-side constant. The wallet
  // falls back to matching defaults when /status is unreachable, so an old LSP never breaks it.
  // NOTE min_lot_bps is DISPLAY-ONLY on the wallet: the covenant leaf bakes its min-lot at placement
  // and re-derives it at fill, so the settlement divisor is consensus-frozen and never tracks this.
  marketSlip: Number(process.env.MARKET_SLIP || 0.15),          // market-order walk stops this far below best
  minLotBps: Number(process.env.MIN_LOT_BPS || 10),            // covenant partial-fill floor, basis points (~0.1%)
  dustSats: Number(process.env.DUST_SATS || 546),             // on-chain dust floor (sats)
  // --- Sub-asset rail: the MIRROR submarine (asset over Lightning + BTC ON-CHAIN HTLC). ---
  // A buy where the taker pays BTC on-chain and receives the asset over Lightning
  // (seqob-cli xsubas). It needs a bitcoind (funds + refunds the BTC HTLC), an asset LN
  // socket (receives the asset), and a relay carrying a sub-asset (ln_direction=4) maker.
  // Unset SUBAS_BTC_RPC/SUBAS_ASSET_LN => the rail is disabled (POST /swap fails closed).
  subasRelay: process.env.SUBAS_RELAY || process.env.RELAY || 'http://127.0.0.1:9955',
  subasBtcRpc: process.env.SUBAS_BTC_RPC || '',            // bitcoind RPC http://user:pass@host:port
  subasBtcWallet: process.env.SUBAS_BTC_WALLET || '',      // bitcoind wallet funding the BTC HTLC
  // The LSP's OWN bitcoind wallet that RECEIVES a bridged-leg recoup (claiming the maker's BTC HTLC). Kept
  // distinct from subasBtcWallet so the recoup lands in the LSP's wallet, not the maker's funding wallet —
  // making the LSP's net (paid LN, recouped on-chain) unambiguous. Falls back to subasBtcWallet if unset.
  bridgeRecoupWallet: process.env.BRIDGE_RECOUP_WALLET || '',
  subasBtcChain: process.env.SUBAS_BTC_CHAIN || 'testnet4',
  // --- payer-bridge REFUND FEE ADEQUACY (Fix 2) ---
  // The LSP's T_btc refund of its own funded BTC HTLC must confirm INSIDE the taker hold's remaining life
  // (holdBuffer blocks). A flat fee stalls under congestion, the hold fails back to the taker, and a maker
  // claim then takes the LSP's BTC HTLC (full front loss). So the fee is sized from estimatesmartfee and the
  // refund is RBF-bumped while it sits 0-conf. Tunables:
  refundFeeVsize: Number(process.env.REFUND_FEE_VSIZE || 250),        // estimated refund-tx vsize (1-in 1-out P2SH HTLC refund; conservative over-estimate)
  refundFeeTargetBlocks: Number(process.env.REFUND_FEE_TARGET_BLOCKS || 3), // estimatesmartfee conf-target: confirm WELL inside the hold (holdBuffer blocks), not at its edge
  refundFeeFloorSats: Number(process.env.REFUND_FEE_FLOOR || 600),    // never below this (min-relay + a margin)
  refundFeeCeilSats: Number(process.env.REFUND_FEE_CEIL || 50000),    // never above this (and always below the HTLC value less dust)
  refundFeeFallbackSatPerVb: Number(process.env.REFUND_FEE_FALLBACK_SATVB || 20), // when estimatesmartfee has no data (fresh testnet), assume this sat/vB
  refundBumpFactor: Number(process.env.REFUND_BUMP_FACTOR || 1.5),    // each RBF bump raises the fee by at least this factor (guarantees the min-increment)
  subasAssetLn: process.env.SUBAS_ASSET_LN || process.env.HOSTED_ASSET_RPC || hostedRpcFallback,
  // Confirmation requirement for sub-asset swaps. On xsubas (buy), the maker enforces its own
  // confirmation policy before paying Lightning, and -min-btc-conf only delays the buyer's own
  // announcement, so xsubas buy defaults to 0 (honoring explicit SUBAS_MIN_BTC_CONF if set).
  // On xsubas-sell (sell), the user's asset is paid over Lightning once the maker's on-chain lock
  // passes -min-btc-conf, so the user — not the LP — carries replacement and reorg risk;
  // subasSellMinBtcConf enforces a hard floor of at least 2 confirmations even if
  // SUBAS_SELL_MIN_BTC_CONF or SUBAS_MIN_BTC_CONF is unset or set below 2.
  subasMinBtcConf: resolveSubasMinBtcConf(process.env.SUBAS_MIN_BTC_CONF),
  subasSellMinBtcConf: resolveSubasSellMinConf(process.env.SUBAS_SELL_MIN_BTC_CONF ?? process.env.SUBAS_MIN_BTC_CONF),
  // Sub-asset INBOUND provisioning (JIT / pay-to-open). For a PER-USER receive the
  // user's own hosted asset node must have INBOUND liquidity (Move-to-Lightning only
  // gives outbound). SUBAS_LP_RPC is the lightning-rpc of the LP that opens an inbound
  // asset channel TOWARD the user (e.g. ln-asset = the sub-asset maker's own node, so
  // the maker can then pay over it). Unset => POST /channel/inbound + the per-user
  // sub-asset receive fail closed. The LP peer id/addr is CHANNEL_PEER_ASSET.
  subasLpRpc: process.env.SUBAS_LP_RPC || '',
  // The same sale in BTC: the testnet4 LP that opens room to receive BTC toward the user's BTC
  // node and takes its fee on its own wallet (INBOUND_BTC_LP_RPC above).
  inboundBtcLpRpc: process.env.INBOUND_BTC_LP_RPC || '',
  // The plugin that lets a hosted BTC node take a zero-confirmation channel from that LP, and from
  // no other peer (zeroconf.mjs): room bought during a trade is then usable at once instead of after
  // a testnet4 block. Set ZEROCONF_PLUGIN= (empty) to keep every BTC channel waiting for its block.
  zeroconfPlugin: process.env.ZEROCONF_PLUGIN ?? fileURLToPath(new URL('./zeroconf-from-lp.py', import.meta.url)),
  subasInboundReserve: Number(process.env.SUBAS_INBOUND_RESERVE || 5000), // flat extra asset sat funded above the receive amount
  // PROPORTIONAL headroom on top of that flat reserve. CLN holds back a 1% channel reserve plus the
  // commitment fee, which together cost ~9% of capacity at these sizes -- so a flat 5000 sat covered
  // a 50k channel and silently under-funded a 200k one. Percentage, because the holdback scales.
  subasInboundHeadroomBps: Number(process.env.SUBAS_INBOUND_HEADROOM_BPS || 1500), // 15%
  // ── SELLING INBOUND LIQUIDITY ───────────────────────────────────────────────
  // Inbound is real capital the LP locks up on the user's behalf for as long as the channel lives,
  // so it is priced rather than given away. The shape follows Phoenix (ACINQ), which sells inbound
  // from its LSP at 1% of the requested amount plus the mining fee, with a floor and a bounded range.
  //
  // Sequentia difference: this is NOT BTC-only. Inbound is sold in whatever asset it is denominated
  // in -- native BTC and every LSP-supported asset alike -- and the fee is charged in THAT asset, so
  // no asset is privileged and nobody has to hold a particular one to buy capacity.
  // The yearly rate of room to receive, in basis points (inbound-price.mjs): INBOUND_FEE_BPS for any
  // asset INBOUND_ANNUAL_BPS does not name. INBOUND_ANNUAL_BPS is JSON keyed by asset id or label,
  // "BTC" for bitcoin: {"USDX":500,"EURX":500,"BTC":100}. Sold for INBOUND_MONTHS (months, comma
  // separated); a client that names none gets INBOUND_DEFAULT_MONTHS, so one that predates the
  // duration pays what it always did (1% for a year).
  inboundFeeBps: Number(process.env.INBOUND_FEE_BPS || 100),               // 1% a year
  inboundAnnualBps: (() => { try { return JSON.parse(process.env.INBOUND_ANNUAL_BPS || '{}'); } catch { return {}; } })(),
  inboundMonths: String(process.env.INBOUND_MONTHS || MONTHS_ALLOWED.join(',')).split(',').map(Number).filter(n => Number.isInteger(n) && n > 0),
  inboundDefaultMonths: Number(process.env.INBOUND_DEFAULT_MONTHS || 12),
  inboundFeeMinSat: Number(process.env.INBOUND_FEE_MIN_SAT || 3000),       // BTC floor (Phoenix: 3000 sat)
  inboundFeeMinAtoms: Number(process.env.INBOUND_FEE_MIN_ATOMS || 1000),   // per-asset floor, in that asset's atoms
  inboundMinSat: Number(process.env.INBOUND_MIN_SAT || 100000),            // Phoenix sells 100k..10M
  inboundMaxSat: Number(process.env.INBOUND_MAX_SAT || 10000000),
  // An asset's inbound limits and fee floor, in reference atoms of the node's fee exchange rates
  // (1e8 to a reference unit; inbound-limits.mjs). Used for every asset the node prices; an asset
  // it does not price keeps the atom limits above.
  inboundRefMin: Number(process.env.INBOUND_REF_MIN || 10e8),            // 10 reference units
  inboundRefMax: Number(process.env.INBOUND_REF_MAX || 10_000e8),        // 10,000 reference units
  inboundRefFeeFloor: Number(process.env.INBOUND_REF_FEE_FLOOR || 1e8),  // 1 reference unit
  // How the fee is collected when the caller does not say: 'prepaid' (pay on-chain first) or
  // 'deferred' (open now, owe it). Deferred is the friendlier default; the cap is what stops it
  // from becoming unlimited free liquidity for a caller that simply never settles.
  inboundCollectMode: (process.env.INBOUND_COLLECT_MODE || 'deferred').toLowerCase(),
  inboundDebtCap: Number(process.env.INBOUND_DEBT_CAP || 50000),
  // A prepaid fee is good at the price quoted to the node before it paid, for this long (heldFeeDue),
  // and within this share of today's price when no quote is held (a payment older than the hold).
  inboundQuoteHoldMs: Number(process.env.INBOUND_QUOTE_HOLD_H || 168) * 3600_000,
  inboundFeeToleranceBps: Number(process.env.INBOUND_FEE_TOLERANCE_BPS ?? 1000),
  subasInboundFeeBps: Number(process.env.SUBAS_INBOUND_FEE_BPS || 0),     // legacy JIT-inbound fee (recorded only)
  // SUB-ASSET SELL: pay the asset OVER LIGHTNING, receive BTC ON-CHAIN (mirror of the buy).
  // A sub-asset-SELL maker (ln_direction=5) on SUBAS_SELL_RELAY locks BTC on-chain + holds
  // an asset invoice on H; the LSP commands the USER's node to pay the held asset, learns P,
  // and RETURNS P + the BTC HTLC terms for the WALLET to claim on-chain (LSP never claims).
  subasSellRelay: process.env.SUBAS_SELL_RELAY || '',
  // The PURE-LN maker relay (both legs Lightning, ln_direction 2/3). It rests real
  // liquidity for the same markets as the others, so it belongs in the unified book;
  // see classifyRelayOffer. Defaults to the box's :9965.
  plnRelay: process.env.PLN_RELAY || 'http://127.0.0.1:9965',
  // --- "Move to Lightning" channel funding (GET /channel/deposit, POST /channel/open) ---
  // The routing peer each hosted node opens its channel TO (id@host:port). The channel
  // is funded from the hosted node's OWN on-chain wallet, whose only signer is the user's
  // device (keyless node + hsmd proxy), so the funding tx is device-co-signed: the LSP
  // orchestrates fundchannel but cannot sign it. Blank => that chain can't open.
  channelPeerBtc: process.env.CHANNEL_PEER_BTC || '',
  channelPeerAsset: process.env.CHANNEL_PEER_ASSET || '',
  // How long POST /channel/open watches for the on-chain deposit to confirm + the
  // channel to reach CHANNELD_NORMAL before it gives up (deposit never arrived, etc.).
  channelWatchMs: Number(process.env.CHANNEL_WATCH_MS || 3_600_000),
  // The routing peer a NEWLY-PROVISIONED per-asset node opens its channel to. SeqLN
  // nodes are single-asset, so this LP node is the counterparty for provisioned assets.
  channelPeerProvisioned: process.env.CHANNEL_PEER_PROVISIONED || '',
  // --- per-asset node provisioning (POST /node/provision) ---
  provDir: process.env.PROV_DIR || '',
  lightningd: process.env.LIGHTNINGD || '',
  hsmdProxy: process.env.HSMD_PROXY || '',
  wsRelay: process.env.WS_RELAY || '',
  nodeBin: process.env.NODE_BIN || process.execPath,
  elementsCli: process.env.ELEMENTS_CLI || '',
  seqRpcPort: Number(process.env.SEQ_RPC_PORT || 0),
  seqRpcUser: process.env.SEQ_RPC_USER || '',
  seqRpcPass: process.env.SEQ_RPC_PASS || '',
  // --- per-USER BTC (testnet4) node provisioning (POST /node/provision {chain:'btc'}) ---
  // A real wallet gets its OWN keyless testnet4 node — non-custodial, device-signed —
  // NOT the shared demo-btc node. These point the provisioner's 'btc' chain at the
  // testnet4 bitcoind + bitcoin-cli. Unset => BTC provisioning disabled (seq only).
  btcRpcPort: Number(process.env.BTC_RPC_PORT || 0),
  btcRpcUser: process.env.BTC_RPC_USER || process.env.SEQ_RPC_USER || '',
  btcRpcPass: process.env.BTC_RPC_PASS || process.env.SEQ_RPC_PASS || '',
  btcCli: process.env.BTC_CLI || '',
  btcNetwork: process.env.BTC_NETWORK || 'testnet4',
  btcFeerate: Number(process.env.BTC_FEERATE || 1000),
  // The routing peer a provisioned per-user BTC node opens its channel to.
  channelPeerBtcProvisioned: process.env.CHANNEL_PEER_BTC_PROVISIONED || process.env.CHANNEL_PEER_BTC || '',
  // Optional port-base overrides so a second LSP never collides on 9760/9800/18800.
  provAddrBase: Number(process.env.PROV_ADDR_BASE || 0) || undefined,
  provSignerBase: Number(process.env.PROV_SIGNER_BASE || 0) || undefined,
  provWsBase: Number(process.env.PROV_WS_BASE || 0) || undefined,
};

// The relay that actually holds an offer.
//
// The unified book merges four relays (cross, sub-asset, sub-asset-sell, pure-LN) and
// stamps each entry with its source, but every LIFT went to CFG.crossRelay. So a take on
// anything resting elsewhere — every submarine, sub-asset and pure-LN offer — answered
// "offer not found or not open", and the taker walked the whole book collecting that
// same error from offers that were perfectly fine.
//
// The client's hint is matched against OUR OWN configured set and never used as a URL in
// its own right: a caller must not be able to point the LSP's courier at an arbitrary
// host. An unrecognised hint falls back to the cross relay, which is exactly the old
// behaviour.
function relayForOffer(hint) {
  const known = [CFG.crossRelay, CFG.subasRelay, CFG.subasSellRelay, CFG.plnRelay].filter(Boolean);
  const want = String(hint || '').trim().replace(/\/+$/, '');
  if (!want) return CFG.crossRelay;
  for (const k of known) {
    if (String(k).replace(/\/+$/, '') === want) return k;
  }
  // Also accept a bare host:port or port, since the wallet reaches relays through a
  // proxy mount and may not know the LSP's own base URLs.
  for (const k of known) {
    try {
      const ku = new URL(k);
      if (want === ku.port || want.endsWith(':' + ku.port) || want.includes('/' + ku.port)) return k;
    } catch {}
  }
  console.warn('[bridge] unrecognised relay hint', want, '- falling back to the cross relay');
  return CFG.crossRelay;
}


// The per-asset node provisioner (enabled when the boot binaries + dir are configured).
// SeqLN nodes are single-asset, so "move ANY asset into Lightning" needs a hosted node
// per asset spun up on demand, keyed to the connecting device. This is that mechanism.
let PROV = null;
// The /node/pay calls running in this process and when the last one ended, by `node_key:hash`: a
// payment is final only once none runs (pay-final.mjs).
const PAY_RUNS = new Map();
function payRunStart(key) { const r = PAY_RUNS.get(key) || { active: 0, endedAt: null }; r.active += 1; PAY_RUNS.set(key, r); }
function payRunEnd(key) {
  const now = Date.now() / 1000;
  const r = PAY_RUNS.get(key) || { active: 1, endedAt: null }; r.active = Math.max(0, r.active - 1); r.endedAt = now; PAY_RUNS.set(key, r);
  // An hour on, a payment's parts are all PAY_SETTLE_S old: what ended then is no longer needed.
  for (const [k, v] of PAY_RUNS) if (!v.active && v.endedAt != null && now - v.endedAt > 3600) PAY_RUNS.delete(k);
}
if (CFG.provDir && CFG.lightningd && CFG.hsmdProxy && CFG.wsRelay && CFG.elementsCli && CFG.seqRpcPort) {
  // Per-chain backends. 'seq' (elements) is always configured; 'btc' (testnet4) is
  // added only when BTC_RPC_PORT + BTC_CLI are set, enabling per-user BTC nodes.
  const chains = {};
  if (CFG.btcRpcPort && CFG.btcCli) {
    chains.btc = {
      network: CFG.btcNetwork, rpcConnect: '127.0.0.1',
      rpcPort: CFG.btcRpcPort, rpcUser: CFG.btcRpcUser, rpcPass: CFG.btcRpcPass,
      cli: CFG.btcCli, feerate: CFG.btcFeerate,
      extra: ['min-emergency-msat=1000sat', ...zeroconfConfigLines(CFG.zeroconfPlugin, (CFG.channelPeerBtcProvisioned || '').split('@')[0])],
      // Written into the config at every boot, so a node provisioned before the plugin existed
      // takes the LP's zero-conf room after its next restart too.
      bootLines: zeroconfConfigLines(CFG.zeroconfPlugin, (CFG.channelPeerBtcProvisioned || '').split('@')[0]),
    };
  }
  PROV = makeProvisioner({
    dir: CFG.provDir, lightningd: CFG.lightningd, hsmdProxy: CFG.hsmdProxy, wsRelay: CFG.wsRelay,
    node: CFG.nodeBin, lncli: CFG.lncli, elementsCli: CFG.elementsCli,
    rpcPort: CFG.seqRpcPort, rpcUser: CFG.seqRpcUser, rpcPass: CFG.seqRpcPass,
    chains,
    addrBase: CFG.provAddrBase, signerBase: CFG.provSignerBase, wsBase: CFG.provWsBase,
  });
  console.error(`[lsp] per-asset node provisioning ENABLED (dir ${CFG.provDir}; chains: seq${chains.btc ? ',btc' : ''})`);
}
if (!CFG.hostedAssetRpc || !CFG.hostedBtcRpc) {
  console.error('[lsp] missing hosted RPC: set HOSTED_ASSET_RPC + HOSTED_BTC_RPC (or HOSTED_RPC as a fallback for both)');
  process.exit(2);
}

// In-memory async job store for over-cap mixed swaps (anchor-gated, minutes-long).
// Job store. A restart kills the in-process driver of every in-flight job, so the job
// state is persisted to disk and reloaded on boot — but the DRIVER cannot be resurrected,
// so on boot a still-running ('pending'/'held'/'accepted') job is marked 'interrupted'
// rather than left looking live. That is the honest signal the wallet's client-side
// reconcile needs: a poll returns 'interrupted' (re-drive / recover) instead of a bare 404
// (which the client cannot distinguish from "never existed") OR a stale 'pending' that would
// poll forever against a driver that is gone. The underlying swap stays crash-safe via its
// own state file (the taker persists P after paying); this only fixes the STATUS surface.
const JOB_TTL_MS = 6 * 60 * 60 * 1000; // reap finished jobs after 6h
// Persist to the same durable dir as the hosted-fund registry (provDir). If provisioning is
// disabled (no provDir) jobs stay in-memory only — exactly today's behavior, so no regression.
const JOBS_FILE = CFG.provDir ? path.join(CFG.provDir, 'jobs.json') : '';
const NON_TERMINAL = new Set(['pending', 'held', 'accepted', 'pending_deposit', 'confirming']);

function loadJobs() {
  const m = new Map();
  if (!JOBS_FILE) return m;
  let raw;
  try { raw = fs.readFileSync(JOBS_FILE, 'utf8'); }
  catch (e) { if (e && e.code === 'ENOENT') return m; console.error('[lsp] jobs.json unreadable, starting empty:', e && e.message); return m; }
  let obj;
  try { obj = JSON.parse(raw); } catch { console.error('[lsp] jobs.json corrupt, starting empty'); return m; }
  const now = Date.now();
  for (const [id, j] of Object.entries(obj && obj.jobs ? obj.jobs : {})) {
    if (!j || typeof j !== 'object') continue;
    if (j.done_ms && now - j.done_ms > JOB_TTL_MS) continue;   // don't resurrect long-finished jobs
    if (NON_TERMINAL.has(j.status)) {
      // The driver that would have advanced this job died with the old process.
      j.status = 'interrupted';
      j.interrupted = true;
      j.error = j.error || 'the LSP restarted while this swap was in flight; its status could not be confirmed — recover via the wallet';
      j.done_ms = j.done_ms || now;
    }
    m.set(id, j);
  }
  return m;
}
const jobs = loadJobs();
if (JOBS_FILE) {
  const n = jobs.size, intr = [...jobs.values()].filter((j) => j.interrupted).length;
  if (n) console.error(`[lsp] loaded ${n} persisted job(s) from ${JOBS_FILE}${intr ? ` (${intr} marked interrupted after restart)` : ''}`);
}

function persistJobs() {
  if (!JOBS_FILE) return;
  // Synchronous atomic write (temp + rename). Jobs are low-frequency (a few per swap), the file is a
  // few KB, and this is a durability feature — so we flush inline rather than debounce, leaving no
  // window where a hard restart loses a just-created job (which is exactly what we must NOT lose).
  try {
    const tmp = JOBS_FILE + '.tmp';
    // Drop transient `_`-prefixed fields (e.g. job._bridgeSession, a live courier WebSocket): they are not
    // serialisable and are re-established, not restored. Everything durable is a plain field.
    fs.writeFileSync(tmp, JSON.stringify({ jobs: Object.fromEntries(jobs) }, (k, v) => (k.startsWith('_') ? undefined : v)));
    fs.renameSync(tmp, JOBS_FILE);
  } catch (e) { console.error('[lsp] failed to persist jobs.json:', e && e.message); }
}
// Every mutation of `jobs` must go through these so the on-disk copy stays current.
function setJob(id, job) { jobs.set(id, job); persistJobs(); return job; }

// Nonce-keyed idempotency for the SYNCHRONOUS (0-conf) mixed path (the async path dedupes via `jobs`).
// In-memory only: a completed 0-conf swap resolves in seconds, so surviving a restart is not needed
// (an in-flight one would already have funded; a retry after a restart falls through to a fresh run,
// which is the pre-existing behaviour for that narrow window).
const mixedResult = new Map();   // nonce -> { ...result, ts }
const mixedInflight = new Map(); // nonce -> Promise<result>

function reapJobs() {
  const now = Date.now();
  let changed = false;
  for (const [id, j] of jobs) {
    if (j.done_ms && now - j.done_ms > JOB_TTL_MS) { jobs.delete(id); changed = true; }
  }
  for (const [nonce, r] of mixedResult) {
    if (r.ts && now - r.ts > JOB_TTL_MS) mixedResult.delete(nonce);
  }
  if (changed) persistJobs();
}

// ---------------------------------------------------------------------------
// SUB-ASSET SELL idempotency store: swap_nonce -> the SETTLED swap result.
//
// A sub-asset SELL pays the asset over Lightning INSIDE the /swap call and answers
// SYNCHRONOUSLY with {settled, preimage, btc_htlc, hash_h}. If that response is lost
// AFTER the asset was already paid, the wallet re-calls /swap with the SAME client-
// supplied swap_nonce; we then return the ALREADY-settled result instead of re-running
// the swap, so the asset is NEVER paid twice and the wallet recovers everything it needs
// to claim the BTC. Persisted the SAME atomic/synchronous way as jobs.json (temp+rename),
// so an LSP restart between settling and the store-write is the only (tiny, unavoidable)
// remaining window. Bounded by age AND a most-recent cap so it can't grow without limit.
// FUND-SAFETY: EXACT-match keying ONLY — a missing/blank nonce means "no idempotency"
// (run fresh), never a wildcard, so one swap's result can never be served for another
// nonce; and only a genuine settle is ever recorded (a failed swap stores nothing).
const SUBAS_SELL_NONCES_FILE = CFG.provDir ? path.join(CFG.provDir, 'subas-sell-nonces.json') : '';
const SUBAS_SELL_NONCE_TTL_MS = 24 * 60 * 60 * 1000;   // a recovered result stays claimable for 24h
const SUBAS_SELL_NONCE_CAP = 500;                       // hard cap on retained results (most-recent wins)
function loadSubasSellNonces() {
  const m = new Map();
  if (!SUBAS_SELL_NONCES_FILE) return m;
  let raw;
  try { raw = fs.readFileSync(SUBAS_SELL_NONCES_FILE, 'utf8'); }
  catch (e) { if (e && e.code === 'ENOENT') return m; console.error('[lsp] subas-sell-nonces unreadable, starting empty:', e && e.message); return m; }
  let obj;
  try { obj = JSON.parse(raw); } catch { console.error('[lsp] subas-sell-nonces corrupt, starting empty'); return m; }
  const now = Date.now();
  for (const [nonce, r] of Object.entries(obj && obj.nonces ? obj.nonces : {})) {
    if (!r || typeof r !== 'object' || r.settled !== true) continue;   // only genuine settles are ever valid
    if (r.ts && now - r.ts > SUBAS_SELL_NONCE_TTL_MS) continue;        // drop expired
    m.set(nonce, r);
  }
  return m;
}
const subasSellNonces = loadSubasSellNonces();
if (SUBAS_SELL_NONCES_FILE && subasSellNonces.size) {
  console.error(`[lsp] loaded ${subasSellNonces.size} sub-asset SELL idempotency record(s) from ${SUBAS_SELL_NONCES_FILE}`);
}
function persistSubasSellNonces() {
  if (!SUBAS_SELL_NONCES_FILE) return;   // provDir disabled: in-memory only (same posture as jobs.json)
  try {
    const tmp = SUBAS_SELL_NONCES_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ nonces: Object.fromEntries(subasSellNonces) }));
    fs.renameSync(tmp, SUBAS_SELL_NONCES_FILE);
  } catch (e) { console.error('[lsp] failed to persist subas-sell-nonces.json:', e && e.message); }
}
// EXACT-match lookup of a stored settled result (never a wildcard); expires lazily.
function getSubasSellResult(nonce) {
  if (!nonce || typeof nonce !== 'string') return null;
  const r = subasSellNonces.get(nonce);
  if (!r) return null;
  if (r.ts && Date.now() - r.ts > SUBAS_SELL_NONCE_TTL_MS) { subasSellNonces.delete(nonce); persistSubasSellNonces(); return null; }
  return r;
}
// Record a SETTLED result under the nonce, SYNCHRONOUSLY (temp+rename) BEFORE the caller returns —
// so a hard restart between the swap settling and this write is the only remaining loss window.
// Never records a non-settled swap. Prunes expired entries, then caps to the most-recent N.
function putSubasSellResult(nonce, result) {
  if (!nonce || typeof nonce !== 'string') return;
  if (!result || result.settled !== true) return;   // FUND-SAFETY: only a genuine settle is ever recorded
  const now = Date.now();
  for (const [k, v] of subasSellNonces) { if (v && v.ts && now - v.ts > SUBAS_SELL_NONCE_TTL_MS) subasSellNonces.delete(k); }
  subasSellNonces.delete(nonce);                     // re-insert last so this nonce is the most-recent (insertion-ordered)
  subasSellNonces.set(nonce, { ...result, ts: now });
  while (subasSellNonces.size > SUBAS_SELL_NONCE_CAP) { const oldest = subasSellNonces.keys().next().value; subasSellNonces.delete(oldest); }
  persistSubasSellNonces();
}
// In-memory coalescing of CONCURRENT same-nonce runs: a retry that races the ORIGINAL /swap while
// it is STILL executing server-side (Node keeps the handler running after the client disconnects, so
// a reload + resumeSell re-call can arrive before the first run finishes). The second caller awaits
// the first run's promise instead of launching a SECOND xsubas-sell — which would double-pay. Not
// persisted: after a restart there are no in-flight runs, and the on-disk store gives cross-restart
// idempotency.
const subasSellInflight = new Map();   // swap_nonce -> Promise<runMixed result>

const ASSET_ALIAS = { GOLD: CFG.gold, gold: CFG.gold, BTC: CFG.btcx };
function resolveAsset(a) {
  if (!a) return null;
  if (ASSET_ALIAS[a]) return ASSET_ALIAS[a];
  if (/^[0-9a-fA-F]{64}$/.test(a)) return a.toLowerCase();
  return null;
}
function assetLabel(id) {
  if (id === CFG.gold) return 'GOLD';
  if (id === CFG.btcx) return 'BTC';
  return id.slice(0, 8) + '…';
}

// lnrpcKw: like lnrpc but passes keyword args (lightning-cli -k method k=v ...), for
// commands (e.g. `invoice`) whose optional params are cleaner set by name than by position.
function lnrpcKw(method, kv = [], rpc, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    if (!rpc) return reject(new Error(`internal: no rpc path for lnrpcKw '${method}'`));
    // -N none: lightning-cli forwards pay/plugin NOTIFICATIONS into stdout,
    // which breaks JSON.parse ("bad json") — seen live losing a completed pay's
    // preimage, which cost a maker its settle. Suppress them at the source.
    execFile(CFG.lncli, [`--rpc-file=${rpc}`, '-N', 'none', '-k', method, ...kv],
      { maxBuffer: 8 << 20, timeout: timeoutMs || undefined }, (err, stdout, stderr) => {
        if (err) {
          let detail = (stderr || '').trim(), code;
          try { const j = JSON.parse(stdout); if (j && j.message) detail = j.message; if (j && j.code != null) code = j.code; } catch { /* not json */ }
          const e = new Error(`${method}: ${detail || scrubDetail(err.message)}`);
          if (code != null) e.rpcCode = Number(code);   // e.g. 213/214: the signer declined the payment
          return reject(e);
        }
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`${method}: bad json`)); }
      });
  });
}
function lnrpc(method, args = [], rpc, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    // Fail LOUD on a missing rpc path: never silently default to the demo node (that would
    // target the wrong node) or to a bare `lightning-rpc` in cwd. A falsy rpc here is a
    // programming/registry bug, so surface it clearly instead of hitting the wrong socket.
    if (!rpc) return reject(new Error(`internal: no rpc path for lnrpc '${method}' (node record is missing its rpc)`));
    execFile(CFG.lncli, [`--rpc-file=${rpc}`, '-N', 'none', method, ...args],
      { maxBuffer: 8 << 20, timeout: timeoutMs || undefined }, (err, stdout, stderr) => {
        if (err && err.killed) return reject(new Error(`${method}: timed out after ${Math.round(timeoutMs/1000)}s (is the device signer connected?)`));
        // lightning-cli prints the JSON-RPC error (with a human "message") to stdout
        // even on a non-zero exit, so surface that instead of the bare "Command failed".
        if (err) {
          let detail = (stderr || '').trim(), code;
          try { const j = JSON.parse(stdout); if (j && j.message) detail = j.message; if (j && j.code != null) code = j.code; } catch { /* not json */ }
          const e = new Error(`${method}: ${detail || scrubDetail(err.message)}`);
          if (code != null) e.rpcCode = Number(code);   // e.g. 213/214: the signer declined the payment
          return reject(e);
        }
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`${method}: bad json`)); }
      });
  });
}

// Bound EVERY per-node RPC used to build /status. Without it a down/unresponsive hosted node's
// socket hangs the whole /status forever, so ONE dead provisioned node poisoned ALL Lightning
// status in the wallet (L.status never resolves -> no channels -> false "No Lightning channel" +
// a flapping badge). A timed-out node rejects here and its caller skips it via .catch(()=>null).
const STATUS_RPC_TIMEOUT_MS = 5000;
// Bound RPCs that round-trip to the DEVICE signer (invoice/hold-invoice minting) or are otherwise
// heavier than a plain read. Same rationale as STATUS_RPC_TIMEOUT_MS: lnrpc defaults timeoutMs=0 (no
// timeout), so an offline signer or a wedged node would hang the request handler forever otherwise.
const SIGNER_RPC_TIMEOUT_MS = 20000;
// How long a clean sub-asset-buy CLI exit may wait for the hold to actually appear on the user's node
// before the job is called failed. The CLI legitimately returns at HELD a moment before a 2s watcher
// poll observes it, so a short grace avoids a false failure; anything longer just delays the truth.
const HELD_CONFIRM_GRACE_MS = 12000;
// Bound the FORWARD (payer bridge) maker's XcSeqLegLocked reply after the LSP funds + sends XcBtcLegFunded.
// A live maker locks the asset within seconds; cap the per-fund wait so a slow/absent maker cannot block the
// driver tick for the full bolt-default (15m). On timeout fundOnchain throws -> the leg stalls no-loss (our
// BTC HTLC refunds at T_btc; the taker's hold expires) rather than hanging.
const FORWARD_RELAY_RECV_MS = Number(process.env.LSP_FORWARD_RELAY_RECV_MS) || 120000;
// Hole 6 — SELF-TRADE / EXPOSURE CAP for the PAYER bridge (the only shape where the LSP fronts real BTC
// on-chain for a counterparty). A self-trading attacker taking repeatedly against its OWN resting offer could
// otherwise pin the LSP's on-chain liquidity + fees at will. These bound (a) live jobs per offer, (b) live jobs
// total, and (c) total concurrent fronted-BTC exposure — a service-side rate/exposure limit, NOT a trade fee.
const PAYER_BRIDGE_LIMITS = Object.freeze({
  maxConcurrentPerOffer: Number(process.env.LSP_PAYER_MAX_PER_OFFER) || 2,
  maxConcurrentTotal:    Number(process.env.LSP_PAYER_MAX_CONCURRENT) || 20,
  maxExposureSatTotal:   Number(process.env.LSP_PAYER_MAX_EXPOSURE_SAT) || 50_000_000,   // 0.5 BTC of concurrent fronted BTC across all live payer legs
});
// The live (non-terminal) payer-bridge jobs = jobs where the LSP has, or is about to have, real BTC exposure.
function livePayerBridgeJobs() {
  const live = [];
  for (const [, j] of jobs) {
    if (!j || j.rail !== 'bridged') continue;
    if (j.status === 'settled' || j.status === 'failed') continue;   // terminal -> exposure resolved
    // A FRONTED job has NO BTC exposure and holds NO maker lift: fronting replaces the
    // BTC funding outright and releases the lift immediately (see frontAssetLeg). What
    // it ties up is asset INVENTORY, which bounds itself — a locked leg's UTXO is spent,
    // so frontableSeqAtoms already refuses the next front once inventory runs out, and
    // FRONT_MAX_ATOMS bounds each one.
    //
    // Counting it here charged the wrong budget twice over: it consumed the BTC exposure
    // cap while holding no BTC, and it pinned the PER-OFFER cap ("a self-trading
    // counterparty cannot lock LSP liquidity at will") against a maker whose offer we
    // released and never took. Two fronted jobs against one offer were enough to refuse
    // every further take on it, for as long as they sat un-terminal.
    if (j.bridge_front && j.bridge_front.armed) continue;
    const sb = j.legState && j.legState.btc;
    const bl = j.settlement_plan && j.settlement_plan.btc_leg;   // { rail, bridge, lnSide, jitInbound }
    // legState.btc.lnSide is set once prepareBridgeLegs runs; settlement_plan.btc_leg carries it from the
    // instant the job is created (a concurrent burst still counts a just-created payer job before its handshake).
    const isPayer = (sb && sb.lnSide === 'payer') || (bl && bl.bridge && bl.lnSide === 'payer');
    if (isPayer) live.push(j);
  }
  return live;
}
function payerBridgeExposureSat(j) {
  return Number((j.legState && j.legState.btc && j.legState.btc.amountSat) || j.requested_btc_sats || 0) || 0;
}
// Admission verdict for a NEW payer-direction bridged take. Pure over the live job set + the requested bound.
function payerBridgeAdmission({ offerId, btcSats } = {}) {
  const live = livePayerBridgeJobs();
  if (live.length >= PAYER_BRIDGE_LIMITS.maxConcurrentTotal)
    return { ok: false, reason: `${live.length} concurrent payer-bridge job(s) already live (cap ${PAYER_BRIDGE_LIMITS.maxConcurrentTotal}) — the LSP bounds its concurrent on-chain exposure; retry once some settle` };
  const exposure = live.reduce((a, j) => a + payerBridgeExposureSat(j), 0);
  if (exposure + Number(btcSats || 0) > PAYER_BRIDGE_LIMITS.maxExposureSatTotal)
    return { ok: false, reason: `${exposure} + ${Number(btcSats || 0)} sat would exceed the ${PAYER_BRIDGE_LIMITS.maxExposureSatTotal}-sat concurrent fronted-BTC cap — retry once some payer-bridge jobs settle` };
  if (offerId) {
    const perOffer = live.filter((j) => j.offer_id === offerId).length;
    if (perOffer >= PAYER_BRIDGE_LIMITS.maxConcurrentPerOffer)
      return { ok: false, reason: `${perOffer} live payer-bridge job(s) already fronting against offer ${offerId} (per-offer cap ${PAYER_BRIDGE_LIMITS.maxConcurrentPerOffer}) — a self-trading counterparty cannot lock LSP liquidity at will; retry later` };
  }
  return { ok: true, reason: 'within the payer-bridge rate + exposure caps' };
}
// Redact secrets/internal paths from CLI output before returning it to a client: SEQ_RPC is a
// http://user:pass@host:port URL and seqob-cli/lightning-cli errors can echo it (or internal
// --rpc-file=/root/... paths). Keep the last 6 non-empty lines but strip credentials + fs paths.
const scrubDetail = (out) => String(out || '').split('\n').filter(Boolean).slice(-6).join(' | ')
  .replace(/(https?:\/\/)[^@\s/]+@/gi, '$1<redacted>@')
  .replace(/\/root\/[^\s'"|]+/g, '<path>')
  // execFile error messages echo the FULL argv, and the recoup/refund CLIs take raw key
  // material as flags — a failed claim used to print the preimage AND the claim privkey
  // into the journal (seen live on every recoup retry while the recoup wallet was
  // unloaded). Mask the value after any secret-bearing flag.
  .replace(/(-(?:preimage|claim-priv|refund-priv|maker-priv|secret|priv)[= ])[0-9a-fA-F]{8,}/g, '$1<redacted>')
  // xpln's key generator announces "generated key: priv=<hex> pub=<hex>" on stdout, and a
  // failed swap's error tail carried that line to the WALLET (seen live in the extension's
  // failure toast). The session key is ephemeral, but private keys never belong in errors.
  .replace(/\bpriv=[0-9a-fA-F]{8,}/g, 'priv=<redacted>');
// In-flight front pays, keyed by hash (see frontLn's TOCTOU guard).
const _frontInFlight = new Map();
// A job served to a CLIENT must carry no LSP key material. legState is the driver's internal
// per-leg state and holds the LSP's OWN private keys (lspRefundPriv / frontRefundPriv — the keys
// that refund its fronted HTLCs); serving a job verbatim handed every polling client the key to
// steal the LSP's refund branch after CLTV. Drop the live session + legState whole, then
// deep-redact any secret-shaped field anywhere on the job as a class-level backstop.
function scrubJobSecrets(job){
  const { _bridgeSession, legState, ...pub } = job || {};
  const redact = (v) => {
    if (Array.isArray(v)) return v.map(redact);
    if (v && typeof v === 'object'){
      const out = {};
      for (const [k, x] of Object.entries(v)){
        if (/priv|secret|seed|mnemonic/i.test(k)) continue;
        if (k.startsWith('_')) continue;   // internal driver handles are never client data
        out[k] = redact(x);
      }
      return out;
    }
    return v;
  };
  return redact(pub);
}
async function nodeStatus(rpc, leg) {
  const info = await lnrpc('getinfo', [], rpc, STATUS_RPC_TIMEOUT_MS);
  let channels = [];
  try {
    const pc = await lnrpc('listpeerchannels', [], rpc, STATUS_RPC_TIMEOUT_MS);
    channels = (pc.channels || [])
      .filter((c) => String(c.state).startsWith('CHANNELD'))
      .map((c) => {
        const asset = c.channel_asset || c.asset || 'policy';
        const spendable = Math.round((c.spendable_msat ?? c.to_us_msat ?? 0) / 1000);
        // What is this side's in the channel, the reserve included: the balance. spendable is what
        // can be sent now, which the reserve and the commitment fee keep below it.
        const balance = Math.round((c.to_us_msat ?? c.spendable_msat ?? 0) / 1000);
        const receivable = Math.round((c.receivable_msat
          ?? ((c.total_msat ?? 0) - (c.to_us_msat ?? 0))) / 1000);
        return {
          leg,
          peer_id: (c.peer_id || '').slice(0, 16),
          short_channel_id: c.short_channel_id || null,
          state: c.state, asset, asset_label: assetLabel(asset),
          spendable_units: spendable, receivable_units: receivable, balance_units: balance,
          // A CHANNEL WITH NO OWNING DAEMON CANNOT MOVE AN HTLC, WHATEVER ITS STATE SAYS.
          //
          // CLN reports CHANNELD_NORMAL and a full spendable balance for a channel whose channeld has
          // died (it crashed at init here, against a keyless node whose signer had no record of it).
          // Nothing can be sent over it: sendpay refuses with "First peer not ready". The wallet was
          // counting it as usable capacity and so never opened a working channel — it just kept paying
          // into a corpse. Surface the owner so the rail check can tell a live channel from a listed one.
          owner: c.owner ?? null,
        };
      });
  } catch { /* pre-channel */ }
  return { id: info.id, alias: info.alias, network: info.network,
    blockheight: info.blockheight, channels };
}

// What the LSP can JIT-FRONT for a wallet that holds NO channel of its own, per leg. The wallet's
// rail readiness (ln-rail.js) reads this so a leg with no own channel is still Lightning-ready when
// the LSP can front it — and HONESTLY unavailable when it cannot (no own channel AND no LP inventory),
// instead of promising an instant fronted leg that would then fail at settlement. Asset legs front
// from the LP node's (ln-asset) on-chain inventory of that asset (provisionInbound opens a JIT channel
// funded from it — needs CONFIRMED asset UTXOs, since fundchannel uses mindepth=0 but not minconf=0).
// The BTC leg fronts over the BTC-LN node's (btc-taker) OWN channels: spendable = the LSP can DELIVER
// BTC-LN (user receives), receivable = the LSP can RECEIVE it (user pays). Fully best-effort: a down LP
// or BTC node simply advertises no fronting for its leg (the wallet then offers on-chain, honestly).
// The POLICY asset (tSEQ) rides listfunds outputs UNTAGGED, and keying those under the
// literal string 'policy' hid the LP's real tSEQ inventory from every wallet lookup
// (ln-rail asks frontable.assets[<hex>]) — making the policy asset the ONE asset the
// LSP would not front, which violates equal standing. Resolve the real hex once from
// the chain's own labels and key untagged outputs under it ('policy' kept as an alias).
let _policyAssetHex = process.env.POLICY_ASSET_HEX || '';
async function policyAssetHex() {
  if (_policyAssetHex) return _policyAssetHex;
  if (!(CFG.elementsCli && CFG.seqRpcPort)) return '';
  try {
    const labels = await new Promise((resolve, reject) => {
      execFile(CFG.elementsCli, [`-rpcport=${CFG.seqRpcPort}`, `-rpcuser=${CFG.seqRpcUser}`,
        `-rpcpassword=${CFG.seqRpcPass}`, 'dumpassetlabels'],
        { timeout: 8000, maxBuffer: 1 << 20 },
        (err, stdout) => err ? reject(err) : resolve(JSON.parse(stdout)));
    });
    const hex = labels && labels.bitcoin;
    if (/^[0-9a-f]{64}$/i.test(hex || '')) _policyAssetHex = String(hex).toLowerCase();
  } catch { /* node unreadable now; retried on the next status read */ }
  return _policyAssetHex;
}
async function frontableInventory() {
  const assets = {}; const btc = { out_sat: 0, in_sat: 0 };
  if (CFG.subasLpRpc) {
    try {
      const policyHex = await policyAssetHex();
      const lf = await lnrpc('listfunds', [], CFG.subasLpRpc, STATUS_RPC_TIMEOUT_MS);
      for (const o of (lf.outputs || [])) {
        if (o.status !== 'confirmed' || o.reserved) continue;                 // confirmed + unreserved only
        const raw = (o.asset || '').toLowerCase();
        const a = raw || policyHex || 'policy';
        const sat = Math.round(Number(o.amount_msat ?? 0) / 1000);
        if (sat > 0) {
          assets[a] = (assets[a] || 0) + sat;
          if (!raw && policyHex) assets.policy = (assets.policy || 0) + sat;   // legacy alias
        }
      }
    } catch { /* LP down -> no asset-leg fronting advertised */ }
  }
  if (CFG.mixedBtcRpc) {
    try {
      const pc = await lnrpc('listpeerchannels', [], CFG.mixedBtcRpc, STATUS_RPC_TIMEOUT_MS);
      for (const c of (pc.channels || [])) {
        if (!String(c.state || '').startsWith('CHANNELD_NORMAL')) continue;   // only live channels can route now
        btc.out_sat += Math.round((c.spendable_msat ?? c.to_us_msat ?? 0) / 1000);
        btc.in_sat  += Math.round((c.receivable_msat ?? ((c.total_msat ?? 0) - (c.to_us_msat ?? 0))) / 1000);
      }
    } catch { /* BTC-LN node down -> no BTC-leg fronting advertised */ }
  }
  return { assets, btc };
}

async function status(deviceKeys = []) {
  // Aggregate BOTH hosted nodes: the asset (GOLD) node and the BTC node.
  // In one-node fallback mode both sockets are identical and return the same data.
  // Per-node catch: a down/hung demo node must NOT fail the whole /status (which would blank the
  // wallet's LN badge + balance for everyone). It drops to null; the response omits its channels.
  const [assetNode, btcNode, frontable] = await Promise.all([
    nodeStatus(CFG.hostedAssetRpc, 'asset').catch(() => null),
    nodeStatus(CFG.hostedBtcRpc, 'btc').catch(() => null),
    frontableInventory().catch(() => ({ assets: {}, btc: { out_sat: 0, in_sat: 0 } })),
  ]);
  // Include the REQUESTING DEVICE's OWN provisioned-node channels, so the wallet reads back its
  // LN balance right after a "Move to Lightning" (else a just-created channel on the user's own
  // per-asset node is invisible and the balance card shows "No Lightning channel yet"). Gated by
  // the device's PROVISION KEYS: `deviceKeys` are the `seq:<assetId>:<devicepub>` / `btc:<pub>`
  // registry keys the wallet derived from ITS OWN mnemonic — only that device can name them, so
  // this discloses a node's channels solely to the device that owns it. Channels are leg-tagged
  // with the node key + the node's asset id (the wallet matches by asset id).
  const provChannels = [];
  const provNodes = [];
  if (PROV) {
    // Query the device's nodes CONCURRENTLY and bound each: a dead node must neither hang /status
    // (see STATUS_RPC_TIMEOUT_MS) nor add its timeout to every other node's latency (a serial loop
    // over N stale nodes made /status take N*STATUS_RPC_TIMEOUT_MS). Each node's whole report is also
    // raced against a hard cap, so a hang in ANY of its RPCs (getinfo/listpeerchannels/listfunds)
    // drops just that node instead of poisoning the entire response.
    const recs = deviceKeys.map((key) => PROV.getByKey(key)).filter(Boolean);
    const results = await Promise.all(recs.map((rec) => Promise.race([
      (async () => {
        const ns = await nodeStatus(rec.rpc, rec.chain === 'btc' ? 'btc' : 'prov').catch(() => null);
        if (!ns) return null;
        const on = await onchainForReport(rec.rpc, rec.chain === 'btc' ? 'btc' : 'seq', rec.chain === 'btc' ? null : rec.asset_id).catch(() => ({ onchain_msat: 0 }));
        return { rec, ns, on };
      })(),
      new Promise((res) => setTimeout(() => res(null), STATUS_RPC_TIMEOUT_MS + 1500)),
    ])));
    for (const r of results) {
      if (!r) continue;
      const { rec, ns, on } = r;
      provNodes.push({ key: rec.key, asset_id: rec.asset_id, node_id: ns.id, channels: ns.channels.length,
        onchain_msat: on.onchain_msat, stranded: on.onchain_msat > 0 && ns.channels.length === 0 });
      for (const c of ns.channels) provChannels.push({ ...c, node_key: rec.key });
    }
  }
  return {
    ok: true,
    asset_node: assetNode,
    btc_node: btcNode,
    provisioned_nodes: provNodes,                                       // the device's own nodes it named
    channels: [...(assetNode?.channels || []), ...(btcNode?.channels || []), ...provChannels], // merged, leg-tagged; a down node contributes none
    frontable,   // what the LSP can JIT-front for a channel-less wallet (ln-rail.js: a leg is LN-ready if own channel OR frontable covers it)
    // Which chains/assets "Move to Lightning" can fund on THIS LSP. SeqLN nodes are
    // single-asset, so each Sequentia asset needs its OWN hosted node; `assets` lists
    // the demo GOLD node PLUS every asset the provisioner has booted a node for, and
    // grows as the wallet provisions more. `provisioning` tells the wallet it can spin
    // up a node for any other asset on demand (POST /node/provision).
    funding: {
      btc: !!(CFG.channelPeerBtc && CFG.hostedBtcRpc),
      assets: fundableAssets(),
      provisioning: !!PROV,
      // Room to receive BTC is for sale (POST /channel/inbound with asset 'BTC').
      btc_room: !!(CFG.inboundBtcLpRpc && CFG.channelPeerBtcProvisioned),
    },
    // P3.5 — the 0-conf LP-fronting ceiling on the BTC leg, in SATS, as the SINGLE SOURCE OF TRUTH the
    // wallet reads (frontCapAtoms) instead of hard-coding a default that can drift from the box config.
    // The BTC leg's atoms ARE sats (BTC has 8 decimals), so CFG.mixedMax0conf — the deployed MIXED_MAX_0CONF
    // — is already the sats ceiling. 0 means "no 0-conf fronting configured" (every mixed trade waits for a
    // confirmation), which the wallet surfaces honestly.
    mixed_max_0conf_sats: CFG.mixedMax0conf || 0,
    // The anchor burial a mixed trade above that ceiling waits for, so the wallet's timing line states
    // this box's figure: a Sequentia block, then one Bitcoin block per level past the first.
    min_anchor_depth: CFG.minAnchorDepth,
    // P5.4a — the shared terminal constants block: the SINGLE source of truth the wallet reads into its
    // config so the market-slippage bound, the covenant min-lot copy, the front cap, and the dust floor
    // are one number, not independent literals that silently drift between the box and the composer.
    // front_cap_sats mirrors mixed_max_0conf_sats (same value, grouped here for discoverability).
    constants: {
      market_slip: CFG.marketSlip,
      min_lot_bps: CFG.minLotBps,
      front_cap_sats: CFG.mixedMax0conf || 0,
      dust_sats: CFG.dustSats,
    },
    // P3.2 — which rail-crossing shapes the LSP's bridge actually SETTLES, so a client checks BEFORE it
    // promises a bridge in Review (never a promise-then-fail post-confirm). Derived from the same pure
    // predicate the /swap admission uses (bridge-driver.crossingShapeSupported).
    bridge: describeCrossingSupport(),
  };
}

// ---------------------------------------------------------------------------
// "Move to Lightning" — non-custodial channel funding.
//
// The user moves BTC (testnet4) or a Sequentia asset from on-chain into a
// Lightning channel on THEIR hosted node. The flow is:
//   1. GET  /channel/deposit?chain=btc|seq -> the hosted node's on-chain address.
//   2. The WALLET sends the chosen amount on-chain to that address, signed by the
//      user's OWN wallet (index.html's BTC / asset send path). The LSP never sees
//      or holds the user's on-chain keys.
//   3. POST /channel/open watches for that deposit to confirm in the hosted node's
//      on-chain wallet, then calls `fundchannel` to the routing peer. Because the
//      hosted node is KEYLESS (subdaemon=hsmd proxy -> the device's wasm signer),
//      the funding transaction's SIGN_WITHDRAWAL is served by the DEVICE. The LSP
//      can command fundchannel but cannot produce the funding signature.
//      Fail-closed: no device signer -> no funding signature -> no channel.
//   4. GET /channel/open/<id> reports pending_deposit -> opening -> awaiting_lockin
//      -> active (CHANNELD_NORMAL), at which point /status shows spendable_msat.
// ---------------------------------------------------------------------------
const CHAINS = { btc: 'btc', seq: 'seq', sequentia: 'seq', asset: 'seq' };

// Resolve the hosted node RPC + routing peer for a (chain, assetId). BTC -> the demo BTC
// node. seq GOLD -> the demo asset node (the one in active use). seq OTHER asset -> the
// per-asset node the provisioner booted for it (single-asset SeqLN reality). Returns
// { rpc, peer, provisioned } or { rpc:null } if there is no hosted node for that asset.
function targetFor(chain, assetId, nodeKey) {
  // An explicit provisioned-node key (e.g. `btc:<devicepub>`) wins: it routes to the
  // user's OWN provisioned node (non-custodial), not a shared demo node. This is how a
  // per-user BTC channel is funded — the request names the device's provisioned node.
  if (PROV && nodeKey) {
    const rec = PROV.getByKey(nodeKey);
    if (rec) return { rpc: rec.rpc, peer: rec.lp_peer || (rec.chain === 'btc' ? CFG.channelPeerBtcProvisioned : CFG.channelPeerProvisioned), provisioned: true, rec };
  }
  if (chain === 'btc') return { rpc: CFG.hostedBtcRpc, peer: CFG.channelPeerBtc, provisioned: false };
  // seq: the demo GOLD node stays the canonical GOLD node (in active use).
  if (assetId && assetId === CFG.gold) return { rpc: CFG.hostedAssetRpc, peer: CFG.channelPeerAsset, provisioned: false };
  // A provisioned node is pinned to its device and is reached only by its key, which the request
  // gate checks against the device that signed (device-auth.mjs). Finding one by its asset alone
  // would hand some device's node to a request that named none, so that happens only while
  // LSP_ALLOW_LEGACY_BEARER keeps the service as it was.
  if (PROV && assetId && CFG.allowLegacyBearer) {
    const rec = PROV.get(assetId);
    if (rec) return { rpc: rec.rpc, peer: rec.lp_peer || CFG.channelPeerProvisioned, provisioned: true, rec };
  }
  return { rpc: null, peer: '', provisioned: false };
}
// The assets Move-to-Lightning can fund right now: the demo GOLD node + every asset the
// provisioner has a node for. Dynamic — grows as the wallet provisions more assets.
function fundableAssets() {
  const out = [];
  const seen = new Set();
  if (CFG.channelPeerAsset) { out.push({ id: CFG.gold, label: assetLabel(CFG.gold), provisioned: false }); seen.add(CFG.gold); }
  // Nodes are per-DEVICE now (several nodes can share one asset), so advertise ONE row per
  // asset — the wallet provisions its own device-scoped node for that asset on the click.
  if (PROV) for (const rec of PROV.list()) {
    if ((rec.chain || 'seq') === 'btc') continue;          // a btc node isn't a Sequentia asset
    if (seen.has(rec.asset_id)) continue;
    seen.add(rec.asset_id);
    out.push({ id: rec.asset_id, label: rec.label, provisioned: true, node_id: rec.node_id, status: rec.status });
  }
  return out;
}

// The hosted node's confirmed on-chain balance (base units: BTC sats / asset atoms)
// available to fund a channel. For an asset channel only outputs of `assetId` count;
// for BTC every confirmed output counts. Returns { units, outpoints } (outpoints of
// the matching confirmed outputs, so fundchannel can pin exactly the user's deposit).
async function confirmedOnchain(rpc, chain, assetId) {
  const lf = await lnrpc('listfunds', [], rpc);
  let units = 0; const outpoints = [];
  for (const o of (lf.outputs || [])) {
    // Count the user's own deposit as soon as the node SEES it, confirmed or not: it is the
    // user funding their OWN single-asset channel, so there is no counterparty risk in funding
    // at 0-conf (fundchannel uses minconf=0; the channel still won't lock in until the funding
    // tx — and thus its parent deposit — confirms). This removes a full block of latency.
    if (o.status !== 'confirmed' && o.status !== 'unconfirmed') continue;
    if (chain === 'seq' && assetId && (o.asset || '').toLowerCase() !== assetId.toLowerCase()) continue;
    const sats = Math.round(Number(o.amount_msat ?? 0) / 1000);
    if (!sats) continue;
    units += sats;
    outpoints.push(`${o.txid}:${o.output}`);
  }
  return { units, outpoints };
}

// Find the channel opened to `peerId` (optionally matching funding_txid) on this node.
async function findChannel(rpc, peerId, fundingTxid) {
  const pc = await lnrpc('listpeerchannels', [], rpc).catch(() => ({ channels: [] }));
  const cands = (pc.channels || []).filter((c) =>
    (c.peer_id || '').toLowerCase() === peerId.toLowerCase() &&
    (!fundingTxid || (c.funding_txid || '').toLowerCase() === fundingTxid.toLowerCase()));
  // Prefer a NORMAL channel, else the most-recent opening one.
  return cands.find((c) => c.state === 'CHANNELD_NORMAL')
    || cands.find((c) => String(c.state).startsWith('CHANNELD')) || cands[0] || null;
}

// Reliably connect the hosted node to the routing peer BEFORE funding a channel. A peerless
// fundchannel is exactly what stranded a user's deposit once (the node had 0 peers), so we retry
// `connect` and VERIFY via listpeers that the link is actually up — and if it never comes up we
// throw a CLEAR error instead of proceeding to a fundchannel that would hang/strand the deposit.
// The connect crypto handshake (Noise ECDH) is DEVICE-SIGNED over the hsmd proxy, so a device that
// isn't serving signing makes this fail loud ("keep your wallet open") rather than hang forever.
async function ensurePeer(rpc, peerId, peerAddr, job) {
  const CONNECT_TIMEOUT_MS = 25000;   // per attempt; bounds the device-signed ECDH so it can't hang
  const ATTEMPTS = 4;
  const alreadyUp = async () => {
    const lp = await lnrpc('listpeers', [`id=${peerId}`], rpc).catch(() => ({ peers: [] }));
    return (lp.peers || []).some((p) => (p.id || '').toLowerCase() === peerId.toLowerCase() && p.connected);
  };
  if (await alreadyUp()) { if (job) job.connect_note = 'already connected'; return; }
  let lastErr = '';
  for (let i = 0; i < ATTEMPTS; i++) {
    try { await lnrpc('connect', [peerAddr ? `${peerId}@${peerAddr}` : peerId], rpc, CONNECT_TIMEOUT_MS); }
    catch (e) { lastErr = e.message; if (job) job.connect_note = lastErr; }
    if (await alreadyUp()) { if (job) job.connect_note = 'connected'; return; }
    await sleep(2000);
  }
  throw new Error(`could not connect your Lightning node to the routing peer after ${ATTEMPTS} tries` +
    (lastErr ? ` (${lastErr})` : '') +
    ` — the device signer may not be serving the connection handshake; keep your wallet open and retry.` +
    ` Your deposit is safe on-chain and no channel was opened.`);
}

// A hosted node's on-chain balance that is NOT yet in a channel (listfunds.outputs are, by
// definition, wallet UTXOs not committed to any channel). Used by the stranded-deposit report so a
// wallet can auto-detect "deposit landed on my node but no channel" and (re)call /channel/open.
// msat convention matches CLN: for an asset output amount_msat = atoms * 1000 (5 USDX -> 500000000000).
async function onchainForReport(rpc, chain, assetId) {
  const lf = await lnrpc('listfunds', [], rpc, STATUS_RPC_TIMEOUT_MS).catch(() => ({ outputs: [] }));
  let msat = 0; const outputs = [];
  for (const o of (lf.outputs || [])) {
    if (o.status !== 'confirmed' && o.status !== 'unconfirmed') continue;   // count 0-conf too
    if (chain === 'seq' && assetId && (o.asset || '').toLowerCase() !== assetId.toLowerCase()) continue;
    const m = Number(o.amount_msat ?? 0);
    if (!m) continue;
    msat += m;
    outputs.push({ txid: o.txid, output: o.output, amount_msat: m, status: o.status, asset: o.asset || null });
  }
  return { onchain_msat: msat, outputs };
}

const channelJobs = new Map();
function reapChannelJobs() {
  const now = Date.now();
  for (const [id, j] of channelJobs) if (j.done_ms && now - j.done_ms > JOB_TTL_MS) channelJobs.delete(id);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GET /channel/deposit?chain=btc|seq[&asset=<id>] -> the hosted node's deposit address.
// Poll getinfo until the node's rpc answers (a freshly-provisioned node boots + rescans, so
// its lightning-rpc SOCKET does not exist for the first seconds — lightning-cli then reports
// `Connecting to 'lightning-rpc': No such file or directory`, i.e. NOT ready, not an empty
// rpc). Returns getinfo once the node responds; throws a clean "still preparing" past the
// bound. The wallet polls /node/getinfo for progress, so this is a short safety net.
async function waitGetinfo(rpc, timeoutMs = 45000) {
  if (!rpc) throw new Error('internal: no rpc path for node (cannot wait for readiness)');
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return await lnrpc('getinfo', [], rpc, STATUS_RPC_TIMEOUT_MS); }
    catch (e) {
      if (Date.now() > deadline) throw new Error(`your Lightning node is still preparing (booting + syncing) — try again in a moment (${e.message})`);
      await sleep(1500);
    }
  }
}

// Wait until the node is FULLY SYNCED to the chain tip before we drive a channel open. A
// keyless node boots + rescans for MINUTES; issuing `fundchannel` before it finishes syncing
// parks the funding on "Waiting to sync with bitcoind" AND (worse) fires a funding-path signer
// op mid-rescan, which is exactly what wedged a device signer once (proxy blocked on a device
// read the browser never answered, freezing the whole node loop). So gate on getinfo reporting
// no sync warnings. getinfo answering at all already means the loop is live (a wedged loop hangs
// getinfo), so this also catches a soft-wedge as a timeout rather than a silent hang.
async function waitSynced(rpc, deadline) {
  for (;;) {
    const info = await lnrpc('getinfo', [], rpc, STATUS_RPC_TIMEOUT_MS).catch(() => null);
    if (info && info.warning_lightningd_sync == null && info.warning_bitcoind_sync == null) return info;
    if (Date.now() > deadline) throw new Error('your Lightning node did not finish syncing to the chain tip in time (still rescanning) — its funds are safe on-chain; retry once it is caught up');
    await sleep(3000);
  }
}

async function channelDeposit(chain, assetId, nodeKey) {
  const { rpc } = targetFor(chain, chain === 'seq' ? (assetId || CFG.gold) : null, nodeKey);
  if (!rpc) throw new Error('no hosted node for that asset (provision it first)');
  const info = await waitGetinfo(rpc);            // tolerate a just-booted node's missing socket
  const na = await lnrpc('newaddr', ['bech32'], rpc, STATUS_RPC_TIMEOUT_MS);
  return { ok: true, chain, node_id: info.id, network: info.network,
    address: na.bech32 || na.address || na.p2tr };
}

// The background worker: watch for the deposit, then fundchannel (device-co-signed).
async function runChannelOpen(job) {
  const { rpc, peer } = targetFor(job.chain, job.asset_id, job.node_key);
  if (!rpc) throw new Error('no hosted node for that asset');
  if (!peer) throw new Error('no routing peer configured for that asset');
  const [peerId, peerAddr] = peer.split('@');
  const deadline = Date.now() + CFG.channelWatchMs;
  const need = Number(job.requested_amount);

  // 0. Wait for the node's rpc to answer (a fresh node's socket may not exist yet), THEN wait
  //    until it is fully synced to the chain tip. Funding an un-synced (still-rescanning) node
  //    parks the funding tx and fires a signer op mid-rescan that can wedge the device signer.
  await waitGetinfo(rpc);
  job.status = 'syncing';
  await waitSynced(rpc, deadline);

  // A10 IDEMPOTENCY GUARD (prevents a double-fund). A retry of a move whose funding already went
  // out (the wallet's resume, a plain retry, this service restarting mid-open) finds no deposit on
  // the node and adopts the channel that funding is opening, rather than funding a second one. A
  // channel already open is never adopted, nor any while the node holds a deposit of the amount
  // asked: that is a new deposit, and it funds a new channel (channel-adopt.mjs). listpeerchannels
  // and listfunds are db-backed, so this needs no peer connection and never signs.
  let existingCh = null;
  {
    const pc = await lnrpc('listpeerchannels', [`id=${peerId}`], rpc)
      .catch(() => ({ channels: [] }));
    const held = await confirmedOnchain(rpc, job.chain, job.asset_id).catch(() => null);
    existingCh = adoptableChannel(pc.channels, { depositWaiting: !!held && held.units >= need });
  }
  if (existingCh) {
    job.funding_txid = existingCh.funding_txid
      || (existingCh.funding && existingCh.funding.txid) || null;
    job.channel_id = existingCh.channel_id || null;
    job.reused_existing = true;
    job.status = 'awaiting_lockin';
  }

  if (!existingCh) {
  // 1. Wait for confirmed on-chain funds >= the requested channel amount. (Funds the
  //    user just deposited; if the node already holds enough, this passes at once.)
  for (;;) {
    if (Date.now() > deadline) throw new Error('deposit did not confirm before timeout');
    const { units, outpoints } = await confirmedOnchain(rpc, job.chain, job.asset_id);
    job.confirmed_units = units;
    if (units >= need) { job.deposit_outpoints = outpoints; break; }
    job.status = 'pending_deposit';
    await sleep(3000);   // poll briskly: the deposit is the user's own tx, seen within seconds
  }

  // 1b-2. Fund the channel from the node's coins (fundFromNode): with `consolidate`, every coin of
  //    the asset first moves to a new address of the node's own, and the funding spends that coin
  //    (unconfirmed, minconf=0); then connect to the routing peer and fundchannel. Every signature is
  //    the DEVICE's over the hsmd proxy; a refusal or a missing device fails the job, funds intact.
  //
  // fundchannel with the seqln fork's `asset` parameter, so the channel AND its on-chain
  // funding fee are denominated in the DEPOSITED asset — NOT the policy asset (tSEQ). This
  // is the crux: stock fundchannel funds in the policy asset, so on a single-asset node it
  // either fails "Could not afford ... 0 available UTXOs" (it counts zero policy UTXOs) or,
  // with a `utxos` pin, builds a policy-denominated tx that cannot balance against the
  // asset-only inputs -> `bad-txns-in-ne-out`. With `asset=<id>` the fork coin-selects that
  // asset's UTXOs and pays the (few-atom, fee-rated) fee IN the asset — one all-asset funding
  // tx (asset channel + asset change + asset fee), matching the demo GOLD channel. We fund an
  // explicit amount = the confirmed deposit minus a reserve for that fee; the leftover stays on
  // the node's wallet (recoverable). With `consolidate` the consolidation has already paid a fee
  // of its own out of those coins, so fundFromNode caps the amount at the consolidated coin minus
  // the same reserve. A BTC node is policy-denominated (BTC IS the
  // testnet4 policy asset), so it passes no `asset` and funds plainly.
  //
  // The fork sizes the asset fee from the node's OWN fee rate table (its Elements backend's
  // getfeeexchangerates), so the LSP can only fund an asset its backend whitelists — acceptable by
  // design (today that is every live asset: GOLD, USDX, EURX, SILVR, OILX). The wallet gates the
  // Move-to-Lightning list on /feerates, which IS that acceptance set, so it only ever asks for
  // assets the node can fund — consistent by construction.
  const FEE_RESERVE = 20000; // base units held back for the funding transaction's own fee
  const fundAmount = Math.max(1, (job.confirmed_units || need) - FEE_RESERVE);
  const funded = await fundFromNode({
    consolidate: job.consolidate,
    call: (m, a, r) => lnrpcKw(m, a, r, SIGNER_RPC_TIMEOUT_MS * 3),
    fund: (args) => lnrpc('fundchannel', args, rpc),
    // Reliable connect w/ retry + verify. NEVER proceed to fundchannel peerless (that stranded a
    // user's 5 USDX once): ensurePeer throws a clear error and the job fails cleanly, funds intact.
    connect: () => ensurePeer(rpc, peerId, peerAddr, job),
    rpc, chain: job.chain, assetId: job.chain === 'seq' ? job.asset_id : null, peerId, amount: fundAmount,
    feeReserve: FEE_RESERVE,
    onStatus: (st) => { job.status = st; },
  });
  if (funded.consolidate_txid) job.consolidate_txid = funded.consolidate_txid;
  job.funded_amount = funded.amount;
  job.funding_txid = funded.funding_txid;
  job.channel_id = funded.channel_id;
  } // end if(!existingCh): skip connect+fundchannel when a channel already exists (A10)

  // 3. Watch the channel to CHANNELD_NORMAL.
  job.status = 'awaiting_lockin';
  for (;;) {
    if (Date.now() > deadline) throw new Error('channel did not reach CHANNELD_NORMAL before timeout');
    const ch = await findChannel(rpc, peerId, job.funding_txid);
    if (ch) {
      job.state = ch.state;
      job.short_channel_id = ch.short_channel_id || null;
      job.spendable_msat = ch.spendable_msat ?? ch.to_us_msat ?? null;
      job.channel_asset = ch.channel_asset || ch.asset || 'policy';
      if (ch.state === 'CHANNELD_NORMAL') { job.status = 'active'; break; }
    }
    await sleep(15000);
  }
  job.done_ms = Date.now();
  return job;
}

// POST /channel/open {chain, asset?, amount}. Validates + starts the background job.
function startChannelOpen(body) {
  const chain = CHAINS[String(body.chain || '').toLowerCase()];
  if (!chain) return { ok: false, error: "chain must be 'btc' or 'seq'" };
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'amount must be a positive number (base units: BTC sats / asset atoms)' };
  // Resolve the asset so the deposit watch counts only that asset + we route to the correct
  // single-asset node. NO privileged default asset: a seq channel REQUIRES an explicit asset id
  // (there is no "the GOLD node" fallback). The LSP funds whatever asset the wallet asks — it does
  // not whitelist; producers decide movability by mining or not.
  let assetId = null;
  if (chain === 'seq') {
    assetId = body.asset ? resolveAsset(body.asset) : null;
    if (!assetId) return { ok: false, error: 'a Sequentia asset id is required for a seq channel (no default asset)' };
    if (assetId === CFG.btcx) return { ok: false, error: 'that id is the BTC leg; use chain=btc' };
  }
  // A provisioned-node key (e.g. `btc:<devicepub>`) routes to the user's OWN node.
  const nodeKey = body.node || null;
  const { rpc, peer } = targetFor(chain, assetId, nodeKey);
  if (!rpc) {
    return { ok: false, error: `this LSP has no hosted Lightning node for ${assetLabel(assetId)} yet. `
      + 'SeqLN nodes are single-asset, so provision one first: POST /node/provision {asset}.' };
  }
  if (!peer) return { ok: false, error: `no routing peer configured for ${chain === 'btc' ? 'BTC' : assetLabel(assetId)}` };
  reapChannelJobs();
  const jobId = crypto.randomUUID();
  const job = { ok: true, job_id: jobId, chain, asset_id: assetId, node_key: nodeKey,
    asset_label: assetId ? assetLabel(assetId) : (chain === 'btc' ? 'BTC' : null),
    requested_amount: amount, peer_id: peer.split('@')[0], status: 'pending_deposit',
    // Funding from coins already on the node (an interrupted deposit, or what a channel's close
    // paid it): move them to a new address of the node's own first, then fund from that coin
    // (fundFromNode in consolidate.mjs).
    consolidate: body.consolidate === true,
    state: null, funding_txid: null, short_channel_id: null, started_ms: Date.now() };
  channelJobs.set(jobId, job);
  runChannelOpen(job)
    .then(() => { /* job mutated in place */ })
    .catch((e) => { job.status = 'failed'; job.error = String((e && e.message) || e); job.done_ms = Date.now(); });
  return { ...job, poll: `/channel/open/${jobId}` };
}

// ---------------------------------------------------------------------------
// One-transaction channel funding: the wallet's own transaction funds the channel, the node never
// holds the coins (external-funding.mjs has the flow and why each check is there).
//   POST /channel/start    {chain:'seq'|'btc', asset?, amount, node} -> {job_id, funding_address, script, poll}
//   POST /channel/complete {job_id, psbt}  the wallet's blinded, UNSIGNED transaction -> {funding_txid}
//   POST /channel/cancel   {job_id}        before the wallet broadcasts -> {cancelled}
// The job is then polled at GET /channel/open/<id>, like a deposit-funded open.
// ---------------------------------------------------------------------------
function elementsCall(method, args = [], timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (!(CFG.elementsCli && CFG.seqRpcPort)) {
      return reject(new Error('this LSP cannot read Sequentia transactions (ELEMENTS_CLI and SEQ_RPC_PORT are not set)'));
    }
    execFile(CFG.elementsCli, [`-rpcport=${CFG.seqRpcPort}`, `-rpcuser=${CFG.seqRpcUser}`,
      `-rpcpassword=${CFG.seqRpcPass}`, method, ...args],
      { timeout: timeoutMs, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`${method}: ${scrubDetail(String(stderr || err.message).trim())}`));
        const out = String(stdout).trim();
        if (!out) return resolve(null);          // gettxout prints nothing for an unknown output
        try { resolve(JSON.parse(out)); } catch { resolve(out); }
      });
  });
}

function btcCall(method, args = [], timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (!(CFG.btcCli && CFG.btcRpcPort)) {
      return reject(new Error('this LSP cannot read Bitcoin transactions (BTC_CLI and BTC_RPC_PORT are not set)'));
    }
    execFile(CFG.btcCli, [`-rpcport=${CFG.btcRpcPort}`, `-rpcuser=${CFG.btcRpcUser}`,
      `-rpcpassword=${CFG.btcRpcPass}`, method, ...args],
      { timeout: timeoutMs, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`${method}: ${scrubDetail(String(stderr || err.message).trim())}`));
        const out = String(stdout).trim();
        if (!out) return resolve(null);
        try { resolve(JSON.parse(out)); } catch { resolve(out); }
      });
  });
}
const chainCall = (chain, method, args) => (chain === 'btc' ? btcCall : elementsCall)(method, args);

async function startExternalFunding(body) {
  const chain = CHAINS[String(body.chain || '').toLowerCase()];
  if (!chain) return { ok: false, error: "chain must be 'btc' or 'seq'" };
  const amount = Number(body.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, error: 'amount must be a whole number of atoms' };
  let assetId = null;
  if (chain === 'seq') {
    assetId = body.asset ? resolveAsset(body.asset) : null;
    if (!assetId) return { ok: false, error: 'a Sequentia asset id is required (no default asset)' };
  }
  const label = chain === 'btc' ? 'BTC' : assetLabel(assetId);
  const nodeKey = body.node || null;
  const { rpc, peer } = targetFor(chain, assetId, nodeKey);
  if (!rpc) return { ok: false, error: `this LSP has no hosted Lightning node for ${label}; provision one first (POST /node/provision)` };
  if (!peer) return { ok: false, error: `no routing peer configured for ${label}` };
  if (chain === 'seq' && !(CFG.elementsCli && CFG.seqRpcPort)) return { ok: false, error: 'this LSP cannot check a funding transaction (ELEMENTS_CLI and SEQ_RPC_PORT are not set)' };
  if (chain === 'btc' && !(CFG.btcCli && CFG.btcRpcPort)) return { ok: false, error: 'this LSP cannot check a funding transaction (BTC_CLI and BTC_RPC_PORT are not set)' };
  const [peerId, peerAddr] = peer.split('@');
  reapChannelJobs();
  const jobId = crypto.randomUUID();
  const job = { ok: true, job_id: jobId, chain, asset_id: assetId, node_key: nodeKey,
    asset_label: label, requested_amount: amount, peer_id: peerId, external: true,
    status: 'starting', state: null, funding_txid: null, short_channel_id: null, started_ms: Date.now() };
  channelJobs.set(jobId, job);
  try {
    await waitGetinfo(rpc);
    job.status = 'syncing';
    await waitSynced(rpc, Date.now() + 120_000);
    job.status = 'connecting';
    await ensurePeer(rpc, peerId, peerAddr, job);
    const st = await lnrpcKw('fundchannel_start', [`id=${peerId}`, `amount=${amount}`,
      ...(assetId ? [`asset=${assetId}`] : []), 'announce=true'], rpc, SIGNER_RPC_TIMEOUT_MS * 3);
    if (!st.funding_address || !st.scriptpubkey) throw new Error('fundchannel_start returned no funding address');
    job.funding_address = st.funding_address;
    job.script = st.scriptpubkey;
    job.status = 'started';
  } catch (e) {
    job.status = 'failed'; job.error = String((e && e.message) || e); job.done_ms = Date.now();
    return { ok: false, error: job.error };
  }
  return { ...job, poll: `/channel/open/${jobId}` };
}

async function completeExternalFunding(body) {
  const job = channelJobs.get(String(body.job_id || ''));
  if (!job || !job.external) return { ok: false, code: 404, error: 'unknown channel job id' };
  if (job.status !== 'started') return { ok: false, code: 409, error: `the channel is ${job.status}, not waiting for its funding` };
  const psbt = String(body.psbt || '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(psbt)) return { ok: false, error: 'psbt must be base64' };
  const { rpc } = targetFor(job.chain, job.asset_id, job.node_key);
  // The node's own reading of the transaction, not the wallet's word for it.
  let decoded;
  try { decoded = await chainCall(job.chain, 'decodepsbt', [psbt]); }
  catch (e) { return { ok: false, error: `the funding transaction could not be read: ${e.message}` }; }
  const problem = job.chain === 'btc'
    ? btcFundingProblem(decoded, { script: job.script, sats: job.requested_amount })
    : fundingProblem(decoded, { script: job.script, atoms: job.requested_amount, asset: job.asset_id });
  if (problem) return { ok: false, error: `not funding the channel: ${problem}` };
  job.status = 'completing';
  let done;
  try {
    done = await lnrpcKw('fundchannel_complete', [`id=${job.peer_id}`, `psbt=${psbt}`], rpc, SIGNER_RPC_TIMEOUT_MS * 3);
  } catch (e) {
    job.status = 'started';     // nothing was committed: the wallet may cancel or retry
    return { ok: false, error: String((e && e.message) || e) };
  }
  if (!done.commitments_secured) { job.status = 'started'; return { ok: false, error: 'the peer did not sign the first commitment' }; }
  const pc = await lnrpc('listpeerchannels', [`id=${job.peer_id}`], rpc).catch(() => ({ channels: [] }));
  job.channel_id = done.channel_id || null;
  job.funding_txid = fundingTxidOf(pc.channels, done.channel_id);
  const ch = (pc.channels || []).find((c) => c.channel_id === done.channel_id);
  job.funding_outnum = ch && Number.isInteger(ch.funding_outnum) ? ch.funding_outnum : null;
  job.status = 'awaiting_broadcast';
  watchExternalLockin(job, rpc)
    .catch((e) => { job.status = 'failed'; job.error = String((e && e.message) || e); job.done_ms = Date.now(); });
  return { ok: true, job_id: job.job_id, channel_id: job.channel_id, funding_txid: job.funding_txid };
}

// From the wallet's broadcast to CHANNELD_NORMAL.
async function watchExternalLockin(job, rpc) {
  const deadline = Date.now() + CFG.channelWatchMs;
  for (;;) {
    if (job.status === 'cancelled') return;
    if (Date.now() > deadline) throw new Error('channel did not reach CHANNELD_NORMAL before timeout');
    const ch = await findChannel(rpc, job.peer_id, job.funding_txid);
    if (ch) {
      job.state = ch.state;
      job.short_channel_id = ch.short_channel_id || null;
      job.spendable_msat = ch.spendable_msat ?? ch.to_us_msat ?? null;
      job.channel_asset = ch.channel_asset || ch.asset || job.asset_id;
      if (ch.state === 'CHANNELD_NORMAL') { job.status = 'active'; job.done_ms = Date.now(); return; }
    }
    if (job.status === 'awaiting_broadcast' && await fundingSeen(job)) job.status = 'awaiting_lockin';
    await sleep(10000);
  }
}

// Whether the chain knows the funding transaction: its output in a block or the mempool
// (gettxout needs no -txindex), or the transaction itself in the mempool.
async function fundingSeen(job) {
  if (!job.funding_txid) return false;
  if (job.funding_outnum != null
      && await chainCall(job.chain, 'gettxout', [job.funding_txid, String(job.funding_outnum), 'true']).catch(() => null)) return true;
  return !!(await chainCall(job.chain, 'getrawtransaction', [job.funding_txid]).catch(() => null));
}

// Cancelling is safe only while the funding transaction exists nowhere but in the wallet: once it
// is broadcast, its coins are in a 2-of-2 that only this channel's commitments spend. So the node
// refuses as soon as the chain knows the transaction, whatever the wallet says.
async function cancelExternalFunding(body) {
  const job = channelJobs.get(String(body.job_id || ''));
  if (!job || !job.external) return { ok: false, code: 404, error: 'unknown channel job id' };
  if (['awaiting_lockin', 'active'].includes(job.status)) {
    return { ok: false, code: 409, error: 'the funding transaction is already on the network; the channel will open' };
  }
  if (!['starting', 'syncing', 'connecting', 'started', 'awaiting_broadcast'].includes(job.status)) {
    return { ok: false, code: 409, error: `the channel is ${job.status}; it can no longer be cancelled` };
  }
  if (await fundingSeen(job)) {
    job.status = 'awaiting_lockin';
    return { ok: false, code: 409, error: 'the funding transaction is already on the network; the channel will open' };
  }
  const { rpc } = targetFor(job.chain, job.asset_id, job.node_key);
  try { await lnrpcKw('fundchannel_cancel', [`id=${job.peer_id}`], rpc, SIGNER_RPC_TIMEOUT_MS); }
  catch (e) { if (job.status === 'awaiting_broadcast') return { ok: false, error: String((e && e.message) || e) }; }
  job.status = 'cancelled'; job.done_ms = Date.now();
  return { ok: true, job_id: job.job_id, cancelled: true };
}

// ---------------------------------------------------------------------------
// Sub-asset external-BTC HODL BUY (async, pollable) — the EXACT mirror of the proven
// sub-asset SELL, roles flipped. The taker pays BTC ON-CHAIN and receives the asset OVER
// LIGHTNING; the taker's OWN hosted node holds the asset payment by H (holdinvoice-seq, NO
// bolt11 — the maker pays H by BARE HASH) and the DEVICE settles with P out-of-band. Always
// ASYNC (the maker must PayHash + the device must settle). INVARIANT: the LSP only READS
// holdinvoicelookup — it NEVER calls settle, so it stays blind to P (the whole point of
// HODL). Wired from POST /swap {side:'buy',hodl:true}; polled via GET /swap/<job_id>.
async function runSubasBuyHodl(job, body) {
  // (a) resolve the user's hosted asset node (the payee of the held asset payment).
  const rec = PROV && PROV.getByKey(job.node_key);
  const userRpc = rec && rec.rpc;
  if (!userRpc) throw new Error('user node not provisioned for this asset (POST /node/provision first)');
  // (b) JIT inbound so the user node can RECEIVE the asset over LN (idempotent, fail-closed).
  try {
    job.inbound = await provisionInbound({ nodeKey: job.node_key, assetId: job.asset, amount: job.asset_amount });
  } catch (e) {
    throw new Error(`inbound provisioning failed: ${(e && e.message) || e}`);
  }
  // (c) the external-BTC xsubas vector (the DEVICE funded the BTC HTLC, so NO -btc-wallet)
  //     MINUS -asset-bolt11, PLUS the HODL signal: announce THIS node id + H, the maker pays
  //     H by BARE HASH, and the device settles out-of-band. body.btc_htlc carries the full
  //     redeem_script + taker_refund_pub the driver relays (job.btc_htlc keeps only a subset).
  const bh = body.btc_htlc;
  // Resolve the user node's LN id — the HODL trigger is `-taker-ln-node-id <id>` (the maker pays the
  // hold by BARE HASH to it). `-asset-hodl` is NOT a real xsubas flag; passing it breaks flag parsing
  // (every later flag is dropped) so hodl mode never engages and the flow silently mis-settles.
  let userNodeId = (rec && rec.node_id) || '';
  if (!userNodeId) { try { const gi = await lnrpc('getinfo', [], userRpc); userNodeId = gi.id || ''; } catch {} }
  if (!userNodeId) throw new Error('could not resolve the user node LN id for the HODL buy');
  const args = ['xsubas', '-asset', job.asset, '-relay', CFG.subasRelay,
    // Mixed same-chain: the device funded a QUOTE-asset HTLC on the Sequentia chain — the driver
    // verifies/relays it via the Sequentia node; the classic shape keeps bitcoind.
    ...(job.quote_asset
      ? ['-quote-asset', job.quote_asset, '-xseq-rpc', CFG.seqRpc,
         ...(CFG.seqWallet ? ['-xseq-wallet', CFG.seqWallet] : [])]
      : ['-btc-rpc', CFG.subasBtcRpc, '-btc-chain', CFG.subasBtcChain]),
    '-btc-htlc-txid', String(bh.txid), '-btc-htlc-vout', String(bh.vout),
    '-btc-htlc-amount', String(bh.amount), '-btc-htlc-script', String(bh.redeem_script),
    '-btc-locktime', String(bh.cltv), '-btc-refund-pub', String(bh.taker_refund_pub),
    '-asset-ln-socket', userRpc, '-taker-ln-node-id', String(userNodeId),
    '-payment-hash', job.payment_hash, '-state-file', `/tmp/xsubas-${job.job_id}.json`,
    '-min-btc-conf', String(CFG.subasMinBtcConf)];
  // RESIZE-ON-REVIVE. A revival (no offer_id: the quoted offer expired; the maker is pinned by
  // the funded HTLC's claim key) re-matches the maker's CURRENT offer — whose price may have
  // moved since the wallet funded. The funded sats are FIXED on-chain and the maker demands the
  // exact proportional amount for the take, so re-asking for the original asset amount fails
  // forever ("btc leg X != required Y") and strands the HTLC until its CLTV refund. Instead,
  // size the take to what the funded sats buy at the current price: the largest take whose
  // exact proportional price equals the funded amount. Only ever shrinks; if no exact-fit take
  // exists (rounding), the original behavior — an honest failure — remains.
  if (!job.offer_id && job.maker_pubkey && bh && bh.amount > 0 && job.asset_amount) {
    try {
      const q = job.quote_asset || 'BTC';
      const r = await fetch(`${CFG.subasRelay}/v1/market/${job.asset}/${q}/orderbook`);
      const book = r.ok ? await r.json() : null;
      const cur = ((book && book.offers) || []).find((o) =>
        o.maker_pubkey === job.maker_pubkey && o.trade_dir === 'TRADE_DIR_SELL' &&
        o.lightning && (o.lightning.ln_direction === 4 || o.lightning.ln_direction === 5));
      if (cur) {
        const base = BigInt(cur.base_amount || cur.offer_amount || 0), want = BigInt(cur.want_amount || 0);
        const funded = BigInt(bh.amount);
        if (base > 0n && want > 0n) {
          const ceilDiv = (n, d) => (n + d - 1n) / d;
          let take = (funded * base) / want;                     // floor: the most the funded sats can buy
          if (take > BigInt(job.asset_amount)) take = BigInt(job.asset_amount);
          // Walk down to the largest take whose EXACT proportional price is the funded amount
          // (the maker compares with equality, so overpaying is refused too).
          let fit = 0n;
          for (let i = 0n; i < 64n && take - i > 0n; i++) {
            if (ceilDiv(want * (take - i), base) === funded) { fit = take - i; break; }
          }
          if (fit > 0n && fit !== BigInt(job.asset_amount)) {
            console.log(`[subas-buy ${job.job_id}] resize-on-revive: ${job.asset_amount} -> ${fit} atoms (funded ${funded} sats @ current offer ${cur.offer_id})`);
            job.asset_amount = Number(fit);
            job.resized = true;
          }
        }
      }
    } catch { /* best-effort: the original honest failure remains the fallback */ }
  }
  // T8 partial fill: take exactly the asset amount the wallet asked for (<= the offer). xsubas
  // locks the proportional BTC and the maker re-rests the remainder; 0/absent = the whole offer.
  if (job.asset_amount) args.push('-amount', String(job.asset_amount));
  if (job.offer_id) args.push('-offer-id', String(job.offer_id));
  if (job.maker_pubkey) args.push('-maker-pubkey', String(job.maker_pubkey));
  // (d) READ-ONLY held/settled watcher — the SAME holdinvoicelookup /node/invoice-status uses.
  //     The LSP NEVER settles (the DEVICE does), so this only surfaces state on the job.
  let watching = true;
  (async () => {
    while (watching) {
      try {
        const l = await lnrpc('holdinvoicelookup', [job.payment_hash], userRpc, SIGNER_RPC_TIMEOUT_MS);
        if (l.state === 'accepted' && !job.held) {
          job.held = true; job.held_ms = Date.now();
          if (job.status === 'pending') job.status = 'held';
        }
        if (l.state === 'settled') job.settled = true;
      } catch { /* transient; keep polling */ }
      await sleep(2000);
    }
  })();
  // (e) drive the maker's pay-by-hash to completion (bounded by the mixed timeout).
  const { err, out } = await new Promise((resolve) =>
    execFile(CFG.seqobCli, args, { timeout: CFG.mixedTimeoutMs, maxBuffer: 8 << 20 },
      (e2, so, se) => resolve({ err: e2, out: (so || '') + (se || '') })));
  // (f) The HODL taker CLI RETURNS AT HELD (prints "HELD", exits 0); the on-chain SETTLED happens
  //     LATER, after the DEVICE settles (/node/settle) and the maker claims the BTC HTLC. So a clean
  //     CLI exit is success-IN-PROGRESS, not terminal — only a pre-held error is a real failure.
  const heldBanner = /HELD on H|HODL BUY[^\n]*HELD/i.test(out);
  if (err && !job.held && !heldBanner) {
    watching = false;
    job.status = 'failed';
    job.error = `sub-asset buy failed before held: ${scrubDetail(err.message)}`;
    job.detail = scrubDetail(out);
    job.note = 'the BTC HTLC is refundable after T_btc via btcLeg.refund (the device holds the refund key).';
    job.done_ms = Date.now();
    return job;
  }
  // DO NOT INFER 'held' FROM AN EXIT CODE. This used to declare the job held on any clean CLI exit,
  // overriding the watcher's own holdinvoicelookup observation. So a CLI that exited 0 without the
  // maker ever paying produced a job reporting status:'held' while the user's node reported the
  // invoice still 'waiting' — and every waiter believed the job.
  //
  // Caught live: a GOLD buy sat with job status 'held', node invoice 'waiting', and NO matching
  // sendpay on any maker node. The wallet's reconciler correctly reads 'held' as alive, so it waited
  // on a hold that did not exist, and would have done so until T_btc.
  //
  // The invoice is the only authority on whether it holds. Give the watcher a short grace window
  // (the CLI legitimately exits at HELD a moment before a 2s poll observes it), then believe it.
  if (!job.held) {
    const graceUntil = Date.now() + HELD_CONFIRM_GRACE_MS;
    while (!job.held && Date.now() < graceUntil) {
      try {
        const l = await lnrpc('holdinvoicelookup', [job.payment_hash], userRpc, SIGNER_RPC_TIMEOUT_MS);
        if (l.state === 'accepted') { job.held = true; job.held_ms = job.held_ms || Date.now(); break; }
        if (l.state === 'settled') { job.held = true; job.settled = true; break; }
      } catch { /* transient; the watcher is polling too */ }
      await sleep(1000);
    }
  }
  if (!job.held) {
    // The CLI finished but nothing is holding on the user's node: the maker never paid. Say so, with
    // the CLI's own output, instead of a status that reads like success.
    watching = false;
    job.status = 'failed';
    job.error = 'sub-asset buy finished without the asset payment being held on your node (the maker never paid)';
    job.detail = scrubDetail(out);
    job.note = 'the BTC HTLC is refundable after T_btc via btcLeg.refund (the device holds the refund key).';
    job.done_ms = Date.now();
    return job;
  }
  if (job.status === 'pending') { job.held_ms = job.held_ms || Date.now(); job.status = 'held'; }
  // Keep the read-only holdinvoicelookup watcher ALIVE past the CLI exit: the wallet drives
  // /node/settle (the device reveals P), the maker claims the BTC, and holdinvoicelookup flips to
  // 'settled' -> the watcher sets job.settled. The LSP never sees P.
  const settleDeadline = Date.now() + CFG.mixedTimeoutMs;
  while (!job.settled && Date.now() < settleDeadline) { await sleep(2000); }
  watching = false;
  job.done_ms = Date.now();
  job.settled_ms = Date.now() - job.started_ms;
  if (job.settled) {
    job.status = 'settled';
    job.note = 'received the asset over Lightning; the maker claimed your BTC HTLC with the device-revealed preimage.';
  } else {
    job.status = 'held';
    job.note = 'the asset payment is HELD on your node; settle it from your wallet (the device reveals the preimage) to complete.';
  }
  return job;
}

// POST /swap {side:'buy',hodl:true,...}: validate the HODL-buy contract, create the pollable
// job in the shared `jobs` Map, launch the worker, and hand back a 202 job shell (or
// {ok:false,code}). Mirrors startChannelOpen. GET /swap/<job_id> then surfaces the job verbatim.
function startSubasBuyHodl(body) {
  const assetId = resolveAsset(body.asset);
  if (!assetId || assetId === CFG.btcx) return { ok: false, error: 'a Sequentia asset id is required for a sub-asset buy (not BTC)' };
  const nodeKey = String((body && body.node_key) || '').toLowerCase();
  if (!nodeKey) return { ok: false, error: 'node_key (your hosted asset node that receives the asset over LN) is required' };
  const H = String((body && body.payment_hash) || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(H)) return { ok: false, error: 'payment_hash must be a 32-byte hex H = SHA256(P)' };
  const assetAmount = Number(body.asset_amount);
  if (!Number.isFinite(assetAmount) || assetAmount <= 0) return { ok: false, error: 'asset_amount must be a positive number (asset atoms)' };
  const bh = body.btc_htlc;
  const need = ['txid', 'vout', 'amount', 'redeem_script', 'cltv', 'maker_claim_pub', 'taker_refund_pub'];
  if (!bh || need.some((k) => bh[k] === undefined || bh[k] === null || bh[k] === '')) {
    return { ok: false, error: 'btc_htlc must carry {txid,vout,amount,redeem_script,cltv,maker_claim_pub,taker_refund_pub} (the device-funded on-chain HTLC on H)' };
  }
  // Mixed same-chain (rails 7/8): the on-chain leg is the QUOTE asset on the Sequentia chain.
  const quoteAsset = body.quote_asset && String(body.quote_asset).toUpperCase() !== 'BTC'
    ? resolveAsset(body.quote_asset) : null;
  // Backend gates (fail closed).
  if (quoteAsset) {
    if (!CFG.seqRpc || !CFG.subasRelay) {
      return { ok: false, code: 503, error: 'the mixed same-chain rail is not configured on this LSP (set SEQ_RPC + SUBAS_RELAY + a mixed maker on SUBAS_RELAY)' };
    }
  } else if (!CFG.subasBtcRpc || !CFG.subasRelay) {
    return { ok: false, code: 503, error: 'the sub-asset BUY rail is not configured on this LSP (set SUBAS_BTC_RPC + SUBAS_RELAY + a sub-asset maker on SUBAS_RELAY)' };
  }
  if (!PROV) return { ok: false, code: 501, error: 'per-asset node provisioning is not enabled on this LSP' };
  const rec = PROV.getByKey(nodeKey);
  if (!rec || !rec.rpc) return { ok: false, code: 404, error: 'unknown/unprovisioned node_key (POST /node/provision first)' };

  const jobId = crypto.randomUUID();
  const job = {
    job_id: jobId, side: 'buy', hodl: true, rail: 'subasset',
    pay_rail: 'chain', recv_rail: 'ln', asset: assetId, asset_label: assetLabel(assetId),
    node_key: nodeKey, payment_hash: H, asset_amount: assetAmount,
    quote_asset: quoteAsset,   // mixed same-chain: the on-chain leg's REAL asset (null = BTC)
    btc_htlc: { txid: String(bh.txid), vout: bh.vout, amount: bh.amount, cltv: bh.cltv },
    offer_id: body.offer_id || null, maker_pubkey: body.maker_pubkey || null,
    // Which relay this offer rests on, resolved against OUR configured set (never the
    // client's raw string), so a RESUME reconnects to the same relay the take opened on.
    relay_url: relayForOffer(body.relay_url),
    status: 'pending', held: false, settled: false,
    finality: 'confirming', anchor_bound: true, inbound: null, started_ms: Date.now() };
  setJob(jobId, job);   // persist on creation so a restart sees it (as 'interrupted'), not a 404
  runSubasBuyHodl(job, body)
    .catch((e) => { job.status = 'failed'; job.error = String((e && e.message) || e); job.done_ms = Date.now(); })
    .finally(() => persistJobs());   // capture the terminal state (settled/failed) on disk
  return { ...scrubJobSecrets(job), ok: true, held: false, poll: `/swap/${jobId}`,
    note: 'Sub-asset HODL buy: poll GET /swap/<job_id>; when held:true, settle via /node/settle to release P and let the maker claim your BTC.' };
}

// POST /channel/close {chain, asset?, node?, scid?, destination?}: close a channel on the user's OWN
// hosted node cooperatively, paying this side's balance to the node's own wallet (or to
// `destination` when one is named). Device-signed and fail-closed: the keyless node's closing tx is
// signed by the DEVICE, which signs a cooperative close only when it pays this side's balance to the
// device's own scripts or to a script the wallet named to it (approveCloseDestination), so the LSP
// can command the close but cannot redirect the funds; and if no device signer is connected, the
// close times out rather than moving anything. `unilateraltimeout` gives the cooperative path a
// window before a (still device-signed) unilateral close, which is what happens when the peer does
// not answer, and when the device refuses the `destination`: the node then keeps its commitment as
// the transaction to broadcast (seqln test_keyless_node_refused_close_falls_back_to_unilateral), and
// the funds reach the node's own address after the channel's delay. So the wallet names its address
// to the device before asking for a close to it.
async function closeChannel(body) {
  const chain = CHAINS[String(body.chain || '').toLowerCase()];
  if (!chain) return { ok: false, error: "chain must be 'btc' or 'seq'" };
  let assetId = null;
  if (chain === 'seq') {
    assetId = body.asset ? resolveAsset(body.asset) : null;
    if (!assetId) return { ok: false, error: 'a Sequentia asset id is required for a seq channel' };
  }
  const nodeKey = body.node || null;
  const { rpc } = targetFor(chain, assetId, nodeKey);
  if (!rpc) return { ok: false, error: `no hosted Lightning node for ${chain === 'btc' ? 'BTC' : assetLabel(assetId)}` };
  // Where the close pays this side: the node's own wallet unless a destination is named, which the
  // device must have been given (see above).
  const dest = String(body.destination || '').trim();
  // Pick the channel to close: the named scid, else the node's single open channel.
  const pc = await lnrpc('listpeerchannels', [], rpc).catch(() => ({ channels: [] }));
  const open = (pc.channels || []).filter((c) => String(c.state || '').startsWith('CHANNELD'));
  const ch = body.scid ? open.find((c) => c.short_channel_id === body.scid) : (open.length === 1 ? open[0] : null);
  if (!ch) return { ok: false, error: open.length ? 'multiple channels on this node — specify scid' : 'no open channel to close on this node' };
  const id = ch.short_channel_id || ch.channel_id;
  // close <id> <unilateraltimeout> <destination>: cooperative first (funds -> destination), then a
  // device-signed unilateral close if the peer does not answer. Bounded by an execFile timeout so a
  // missing device fails fast.
  const uni = Number.isFinite(Number(body.unilateraltimeout)) ? Math.max(1, Number(body.unilateraltimeout)) : 60;
  const r = await lnrpc('close', dest ? [id, String(uni), dest] : [id, String(uni)], rpc, (uni + 30) * 1000);
  return { ok: true, closing_txid: r.txid || (r.txids && r.txids[0]) || null, type: r.type || null,
    scid: ch.short_channel_id || null, destination: dest || null, asset_label: assetId ? assetLabel(assetId) : 'BTC' };
}

function runSwap({ side, asset, amount, take_atoms, offer_id, maker_pubkey, quote_asset, node_key, counter_node_key }) {
  return new Promise((resolve) => {
    // A leaf node cannot re-dial its hub after an idle/ws-router drop: the hub
    // dialed IN when it opened the JIT channel, so the leaf holds no address
    // ("no address known for peer") and sendpay dies with "First peer not
    // ready" (seen live killing swaps in ~100ms). Pre-connect each leg's node
    // to its hub with the explicit address (fire-and-forget with its own
    // timeout; a no-op when already connected — the ~50ms head start lands
    // well before xpln's first payment).
    const preconnect = (sock, peer) => { if (sock && peer) lnrpcKw('connect', ['id=' + peer], sock, 5000).catch(() => {}); };
    const assetId = resolveAsset(asset);
    if (side !== 'buy' && side !== 'sell') return resolve({ ok: false, error: "side must be 'buy' or 'sell'" });
    if (!assetId) return resolve({ ok: false, error: 'unknown asset (want GOLD or a 32-byte hex id)' });
    // Counter (quote) leg. asset<->asset (e.g. EURX/OILX): a real Sequentia asset id, so BOTH legs are
    // asset-LN — resolve EACH asset's hosted socket (targetFor) so the base + quote legs route over nodes
    // that actually hold those assets. Empty/BTC quote = the classic asset<->BTC (counter leg = BTC-LN).
    const quoteId = quote_asset && String(quote_asset).toUpperCase() !== 'BTC' ? resolveAsset(quote_asset) : null;
    const assetAsset = !!quoteId;
    // PHOENIX-STYLE SELF-CUSTODY: each leg runs on the USER's OWN provisioned node (nodes are keyed
    // per-asset, so `node_key` = the user's <asset> node and `counter_node_key` = the user's <quote_asset>
    // node for asset<->asset, or the user's BTC node for asset<->BTC). The device co-signs every
    // commitment over the wss link during the swap — the user's keys never leave the device. targetFor
    // routes an explicit provisioned key to the user's own node (line 601); it falls back to the shared
    // hosted node ONLY when the user has none (e.g. the GOLD demo), never silently for a real user asset.
    // Passing null (a wallet that omits the keys) reverts to the shared node — so the wallet MUST send them.
    const baseSock = targetFor('seq', assetId, node_key || null).rpc;
    const quoteSock = assetAsset
      ? targetFor('seq', quoteId, counter_node_key || null).rpc
      : targetFor('btc', null, counter_node_key || null).rpc;
    if (!baseSock || !quoteSock) return resolve({ ok: false, error: `no hosted Lightning node for ${assetAsset ? assetLabel(assetId) + '/' + assetLabel(quoteId) : assetLabel(assetId) + '/BTC'}` });
    preconnect(baseSock, CFG.channelPeerAsset);
    preconnect(quoteSock, assetAsset ? CFG.channelPeerAsset : CFG.channelPeerBtc);
    const args = [
      'xpln', '-side', side, '-relay', CFG.relay,
      '-asset', assetId,
      ...(assetAsset ? ['-quote-asset', quoteId] : ['-btc-asset', CFG.btcx]),
      '-asset-ln-socket', baseSock, '-ln-socket', quoteSock,
      '-terms-wait', '60s', '-hold-wait', '90s',
    ];
    // Lift the SPECIFIC offer the taker priced, not just the first match: xpln supports
    // -offer-id/-maker-pubkey. Without them the composer showed a price for one offer while
    // xpln filled a relay-arbitrary one (a worse-price surprise). Pass them through when given.
    if (offer_id) args.push('-offer-id', String(offer_id));
    if (maker_pubkey) args.push('-maker-pubkey', String(maker_pubkey));
    // PARTIAL FILL: `take_atoms` is the wallet's asset-side slice (the asset's own
    // atoms). xpln derives the BTC side from the SIGNED offer's ratio and requires
    // it exactly (the maker cannot re-price the slice), and the maker re-rests the
    // remainder. 0/absent = the whole offer — the argv stays byte-identical.
    const ta = takeAssetMsatArgs(take_atoms);
    if (!ta.ok) return resolve({ ok: false, error: ta.error });
    args.push(...ta.args);
    const t0 = Date.now();
    execFile(CFG.seqobCli, args, { timeout: CFG.swapTimeoutMs, maxBuffer: 8 << 20 }, async (err, stdout, stderr) => {
      const out = (stdout || '') + (stderr || '');
      const m = out.match(/PURE-LN SWAP SETTLED:\s+(bought|sold)\s+(\d+)\s+([0-9a-f]+)\s+for\s+(\d+)\s+BTC sats[^;]*;\s+preimage\s+([0-9a-f]+)/i);
      // Trace EVERY outcome (the STAGE stopwatch lines especially): latency work
      // on this path needs attributable time, not one opaque duration.
      console.error('[xpln-trace]', String(out || '').split('\n').filter(Boolean).map((l) => scrubDetail(l)).join('\n'));
      if (m) return resolve({
        ok: true, side, direction: m[1], asset: m[3], asset_label: assetLabel(m[3]),
        base_amount: Number(m[2]), quote_amount: Number(m[4]),
        quote_asset: assetAsset ? quoteId : (CFG.btcx || 'BTC'),
        quote_asset_label: assetAsset ? assetLabel(quoteId) : 'BTC',   // the "BTC sats" in the CLI line is a cosmetic label; the amount is the quote asset's atoms
        preimage: m[5], finality: 'final', settled_ms: Date.now() - t0, requested_amount: amount ?? null,
        // Partial settle: xpln's PARTIAL line -> {partial:true, remaining_atoms}
        // (the remainder re-rested on the book). Whole fill -> no extra fields.
        ...partialFields(out),
      });
      // Any non-settled run logs its FULL (scrubbed) trace: the response carries only the
      // last lines, and every truncated tail so far has cost a live debugging round-trip.
      console.error('[xpln-fail]', String(out || '').split('\n').filter(Boolean).map((l) => scrubDetail(l)).join('\n'));
      // RECONCILE before declaring nothing was spent. If xpln got as far as committing funds it
      // printed `paying maker hold on H=<hash>` (the taker pays the maker's hold: BTC for a buy, the
      // asset for a sell). A kill during that pay (e.g. the exec timeout firing mid-settle) leaves the
      // HTLC in flight while err is set — reporting a flat failure invites a double-pay. Ask the paying
      // node `listsendpays H`: a pending/complete payment means funds ARE committed, so return an
      // "uncertain, do not retry" instead of "did not settle". H is unique, so this never collides with
      // another user's payment on the shared node.
      const hm = out.match(/paying maker hold on H=([0-9a-f]{64})/i);
      if (hm) {
        const H = hm[1];
        const payRpc = side === 'buy' ? quoteSock : baseSock;   // buy pays the quote leg, sell pays the asset leg
        try {
          const ls = await lnrpcKw('listsendpays', ['payment_hash=' + H], payRpc, 6000);
          const live = ((ls && ls.payments) || []).find((x) => x.status === 'pending' || x.status === 'complete');
          if (live) return resolve({ ok: false, uncertain: true, payment_status: live.status,
            error: 'The Lightning swap was interrupted while your payment was in flight. Do NOT retry — check your balance shortly; it may still complete on its own.',
            detail: scrubDetail(out), settled_ms: Date.now() - t0 });
        } catch { /* reconciliation is best-effort; fall through to the plain failure below */ }
      }
      resolve({ ok: false, error: err ? `swap failed: ${scrubDetail(err.message)}` : 'swap did not settle',
        detail: scrubDetail(out), settled_ms: Date.now() - t0 });
    });
  });
}

// runMixed drives a SUBMARINE swap: the asset leg is an anchored on-chain HTLC and
// the BTC leg is Lightning, bound by one preimage. Only the two combos where the
// ASSET leg is on-chain and the BTC leg is Lightning map to the deployed binaries:
//   • side buy,  pay ln,  recv chain -> xsubbuy  (pay BTC over LN, claim the asset on-chain)
//   • side sell, pay chain, recv ln  -> xsublift (fund the asset HTLC on-chain, receive BTC-LN)
// The mirror combos (asset over LN + BTC on-chain) would need a BTC-on-chain HTLC
// submarine, which is not deployed; they fail closed with a clear message.
//
// Under the 0-conf cap (MIXED_MAX_0CONF) the submarine binary skips the anchor-bury
// wait, so this resolves in seconds and POST /swap awaits it directly (returning the
// preimage, zero_conf:true). Over the cap the taker WAITS for the asset HTLC to bury
// under Bitcoin to MIN_ANCHOR_DEPTH before paying/settling the Lightning leg — minutes
// long — so the POST /swap handler runs runMixed in the BACKGROUND as a job and returns
// immediately; this function is the same either way. Honest finality: 'confirming'
// (anchor-bound), NOT the pure-LN instant-'final'.
// ── COLLECTING THE INBOUND FEE ──────────────────────────────────────────────
// Two ways to pay, because they suit different moments and both are real:
//
//   'prepaid'  — the user sends the fee on-chain in the asset being bought BEFORE the channel is
//                opened, and passes the txid. Phoenix's manual liquidity purchase. Auditable, and
//                nothing is owed afterwards.
//   'deferred' — the channel opens immediately and the fee is RECORDED AS OWED against that node,
//                then charged on the user's next purchase or settled at channel close. This is the
//                pay-to-open shape: capacity now, pay later.
//
// A word on what 'deferred' deliberately does NOT do. Phoenix's pay-to-open shaves its fee off the
// incoming payment itself, so the receiver gets less than the sender sent. That cannot be done
// safely here: on these rails an incoming amount is bound to a swap hash, and a counterparty that
// receives less than the offer states correctly refuses the leg. Silently shaving an in-flight HTLC
// would break settlement, so the debt is carried instead of taken mid-payment. The user still pays;
// they just pay at a moment that cannot corrupt a swap.
//
// The ledger is persisted next to the jobs file: an unpaid debt must survive a restart, or the
// restart is a way to get free liquidity.
const DEBTS_FILE = CFG.provDir ? path.join(CFG.provDir, 'inbound-debts.json') : '';
function loadDebts() {
  if (!DEBTS_FILE) return new Map();
  try { return new Map(Object.entries(JSON.parse(fs.readFileSync(DEBTS_FILE, 'utf8')) || {})); }
  catch (e) {
    if (!e || e.code !== 'ENOENT') console.error('[lsp] inbound-debts.json unreadable, starting empty:', e && e.message);
    return new Map();
  }
}
const inboundDebts = loadDebts();
// Which purchase each prepaid fee transaction paid for, so one payment buys one channel
// (feeReuseProblem). Persisted beside the debts: a restart must not make a paid fee spendable again.
const FEES_FILE = CFG.provDir ? path.join(CFG.provDir, 'inbound-fees.json') : '';
const inboundFees = (() => {
  if (!FEES_FILE) return new Map();
  try { return new Map(Object.entries(JSON.parse(fs.readFileSync(FEES_FILE, 'utf8')) || {})); }
  catch (e) {
    if (!e || e.code !== 'ENOENT') console.error('[lsp] inbound-fees.json unreadable, starting empty:', e && e.message);
    return new Map();
  }
})();
function recordFeeUse(txid, use) {
  inboundFees.set(String(txid).toLowerCase(), { at: Date.now(), ...use });
  if (!FEES_FILE) return;
  try { fs.writeFileSync(FEES_FILE, JSON.stringify(Object.fromEntries(inboundFees)), 'utf8'); }
  catch (e) { console.error('[lsp] could not persist inbound fees:', e && e.message); }
}
// The prices quoted to each node before it paid (heldFeeDue), kept for the hold and persisted, so a
// restart between the quote and the payment's confirmation does not reprice a fee already paid.
const QUOTES_FILE = CFG.provDir ? path.join(CFG.provDir, 'inbound-quotes.json') : '';
let heldQuotes = (() => {
  if (!QUOTES_FILE) return [];
  try { const a = JSON.parse(fs.readFileSync(QUOTES_FILE, 'utf8')); return Array.isArray(a) ? a : []; }
  catch { return []; }
})();
function holdQuote(q) {
  const now = Date.now();
  heldQuotes = heldQuotes.filter(h => now - Number(h.at) <= CFG.inboundQuoteHoldMs).slice(-499);
  heldQuotes.push({ ...q, at: now });
  if (!QUOTES_FILE) return;
  try { fs.writeFileSync(QUOTES_FILE, JSON.stringify(heldQuotes), 'utf8'); }
  catch (e) { console.error('[lsp] could not persist inbound quotes:', e && e.message); }
}
// THE SERVICE'S BOOKS, for GET /stats/inbound (inbound-stats.mjs): one line per channel actually
// sold, one per purchase or priced quote refused for lack of stock, and an hourly snapshot of what the
// LP holds and has locked. Append-only JSONL beside the other ledgers; a line is small and the files
// grow by a few KB a day. Read whole: the stats endpoint is cached a minute.
const SALES_FILE = CFG.provDir ? path.join(CFG.provDir, 'inbound-sales.jsonl') : '';
const REFUSED_FILE = CFG.provDir ? path.join(CFG.provDir, 'inbound-refused.jsonl') : '';
const STOCK_FILE = CFG.provDir ? path.join(CFG.provDir, 'inbound-stock.jsonl') : '';
function appendLine(file, obj) {
  if (!file) return;
  try { fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8'); }
  catch (e) { console.error('[lsp] could not append to', path.basename(file) + ':', e && e.message); }
}
function readLines(file) {
  if (!file) return [];
  let txt = ''; try { txt = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of txt.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out;
}
async function feeRateNow(assetId) {
  await refreshNodeLabels().catch(() => {});
  const rates = await elementsCall('getfeeexchangerates').catch(() => null);
  return rateOf(rates, assetId, pricedLabel(assetId));
}
// A refusal for lack of stock is demand turned away: the signal for where to restock. One line per
// node, asset and room in ten minutes, so a person retyping an amount is not counted ten times.
const _refusedSeen = new Map();
async function logRefused(assetId, room, nodeKey, where) {
  const k = [nodeKey || '', assetId, room].join('|'), now = Date.now();
  if (now - (_refusedSeen.get(k) || 0) < 10 * 60_000) return;
  _refusedSeen.set(k, now);
  appendLine(REFUSED_FILE, { at: now, asset: assetId, room, where, rate: await feeRateNow(assetId).catch(() => null) });
}

// The channel a prepaid fee paid for is open: that fee has bought its room and buys nothing more.
function markFeeOpened(txid, opened) {
  const k = String(txid || '').toLowerCase(), u = inboundFees.get(k);
  if (!u || u.opened_at) return;
  recordFeeUse(k, { ...u, ...opened, opened_at: Date.now(), at: u.at });
}
function persistDebts() {
  if (!DEBTS_FILE) return;
  try { fs.writeFileSync(DEBTS_FILE, JSON.stringify(Object.fromEntries(inboundDebts)), 'utf8'); }
  catch (e) { console.error('[lsp] could not persist inbound debts:', e && e.message); }
}
const debtKey = (nodeKey, assetId) => `${nodeKey || ''}|${assetId || 'BTC'}`;
function debtOwed(nodeKey, assetId) { return Number(inboundDebts.get(debtKey(nodeKey, assetId)) || 0); }
function debtAdd(nodeKey, assetId, amount) {
  const k = debtKey(nodeKey, assetId);
  const next = Number(inboundDebts.get(k) || 0) + Math.max(0, Math.floor(Number(amount) || 0));
  if (next > 0) inboundDebts.set(k, next); else inboundDebts.delete(k);
  persistDebts();
  return next;
}
function debtClear(nodeKey, assetId, amount) {
  const k = debtKey(nodeKey, assetId);
  const cur = Number(inboundDebts.get(k) || 0);
  const next = amount == null ? 0 : Math.max(0, cur - Math.floor(Number(amount) || 0));
  if (next > 0) inboundDebts.set(k, next); else inboundDebts.delete(k);
  persistDebts();
  return next;
}

// The node's own names for assets (dumpassetlabels). getfeeexchangerates and INBOUND_ANNUAL_BPS key
// an asset by that name ("USDX"), and assetLabel only knows GOLD, so without this table every other
// asset found no rate: atom limits instead of value limits, and the default yearly rate. Read again
// at most every ten minutes; a failed read keeps the last table.
const nodeLabels = { byId: new Map(), at: 0 };
async function refreshNodeLabels() {
  if (Date.now() - nodeLabels.at < 10 * 60_000) return;
  const t = await elementsCall('dumpassetlabels').catch(() => null);
  if (!t || typeof t !== 'object') return;
  nodeLabels.byId = new Map(Object.entries(t).map(([label, id]) => [String(id).toLowerCase(), label]));
  nodeLabels.at = Date.now();
}
function pricedLabel(id) {
  return nodeLabels.byId.get(String(id || '').toLowerCase()) || assetLabel(id);
}

// PRICE FOR SELLING INBOUND LIQUIDITY: max(floor, amount × the asset's yearly rate × months / 12),
// quoted before anything is opened (inbound-price.mjs). Denominated in the asset being bought and
// charged in its own units, so buying room never requires holding some other asset first; `isBtc`
// only selects which floor applies, since a satoshi and an asset atom are not comparable. Never
// throws: an out-of-range request comes back ok:false with a reason, which the quote endpoint
// returns to the UI as it is.
function quoteInboundFee(amount, { isBtc = false, assetId = '', months, minSat, minAtoms, minAmount, maxAmount } = {}) {
  const floor = isBtc
    ? (minSat == null ? CFG.inboundFeeMinSat : Number(minSat))
    : (minAtoms == null ? CFG.inboundFeeMinAtoms : Number(minAtoms));
  const annualBps = annualBpsFor(CFG.inboundAnnualBps, isBtc ? 'BTC' : assetId, isBtc ? 'BTC' : pricedLabel(assetId), CFG.inboundFeeBps);
  return quoteRoom(amount, { months: months == null ? CFG.inboundDefaultMonths : months, annualBps, floor,
    minAmount: minAmount == null ? CFG.inboundMinSat : minAmount, maxAmount: maxAmount == null ? CFG.inboundMaxSat : maxAmount });
}

// The limits quoteInboundFee applies to an asset: by value through the node's exchange rate
// (inbound-limits.mjs), or {} to keep the atom limits when the node prices nothing for it.
async function inboundLimitsFor(assetId) {
  if (!assetId) return {};
  await refreshNodeLabels();
  const rates = await elementsCall('getfeeexchangerates').catch(() => null);
  const lim = assetInboundLimits(rateOf(rates, assetId, pricedLabel(assetId)),
    { refMin: CFG.inboundRefMin, refMax: CFG.inboundRefMax, refFeeFloor: CFG.inboundRefFeeFloor });
  return lim || {};
}

// The LP that sells room to receive in `assetId`, where 'BTC' is bitcoin on testnet4: its RPC, its
// node id as the user's node sees it, and how its on-chain outputs name the coin. A testnet4 output
// carries no asset, so bitcoin is the untagged coin there (lpFreeAtoms, feePaidAtoms with '' and '').
// One table for the sale in both, so the quote, the fee check and the open cannot disagree on which
// node is meant.
async function inboundLp(assetId) {
  if (assetId === 'BTC') {
    if (!CFG.inboundBtcLpRpc) throw new Error('room to receive BTC is not sold on this LSP (set INBOUND_BTC_LP_RPC)');
    return { isBtc: true, rpc: CFG.inboundBtcLpRpc, lpId: (CFG.channelPeerBtcProvisioned || '').split('@')[0],
      coin: '', policy: '', chain: 'btc' };
  }
  if (!CFG.subasLpRpc) throw new Error('inbound provisioning is not configured on this LSP (set SUBAS_LP_RPC)');
  return { isBtc: false, rpc: CFG.subasLpRpc, lpId: (CFG.channelPeerAsset || '').split('@')[0],
    coin: assetId, policy: await policyAssetHex(), chain: 'seq' };
}

// Where a prepaid fee is sent: an address on the LP's OWN on-chain wallet, which is also the node
// that funds the channel — so the party bearing the cost is the party paid, with no separate
// treasury to reconcile.
async function inboundFeeAddress(assetId) {
  const lp = await inboundLp(assetId).catch(() => null);
  if (!lp) throw new Error(assetId === 'BTC' ? 'room to receive BTC is not sold on this LSP (set INBOUND_BTC_LP_RPC)'
    : 'inbound fee collection is not configured on this LSP (set SUBAS_LP_RPC)');
  const a = await lnrpc('newaddr', ['bech32'], lp.rpc, STATUS_RPC_TIMEOUT_MS);
  const addr = a && (a.bech32 || a.address || a.p2tr);
  if (!addr) throw new Error('could not allocate a fee address on the LP');
  return addr;
}

// Room to receive the LP cannot fund is not for sale. The quote used to price any amount in range
// whatever the LP held, so a wallet paid the fee and then met fundchannel's "Could not afford" (seen
// 20/10/2026: 500 USDX of room bought, twice, from an LP holding 2 USDX). Returns null when the LP
// can fund `amount`, else { lp_short: true, fundable, reason }; null too when the LP cannot be read,
// so a quote still renders and provisionInbound stays the last word.
async function inboundFundingProblem(assetId, amount) {
  if (!assetId || !(amount > 0)) return null;
  const lp = await inboundLp(assetId).catch(() => null);
  if (!lp) return null;
  const lf = await lnrpc('listfunds', [], lp.rpc, STATUS_RPC_TIMEOUT_MS).catch(() => null);
  if (!lf) return null;
  const k = { headroomBps: CFG.subasInboundHeadroomBps, reserve: CFG.subasInboundReserve };
  const have = lpFreeAtoms(lf, lp.coin, lp.policy);
  if (have >= inboundFundAtoms(amount, k)) return null;
  const fundable = inboundRoomFundable(have, k);
  return { lp_short: true, fundable,
    reason: `the service can open at most ${fundable} of room in this asset right now, not ${amount}` };
}

// Verify a prepaid fee actually landed. Reads the LP's OWN funds, spent outputs included, for outputs
// from that txid in the right asset worth at least `least`.
//
// It fails CLOSED: a fee that cannot be seen is not a fee that was paid, and opening a channel on an
// unverified claim is how you give liquidity away to anyone willing to type a plausible txid. The
// error carries what was seen (`paid`), so the caller can tell a fee not confirmed yet (0) from one
// that pays too little, which waiting does not mend.
async function verifyInboundFeePaid({ txid, assetId, least }) {
  if (!txid || !/^[0-9a-fA-F]{64}$/.test(String(txid))) throw new Error('fee_txid must be a 32-byte hex txid');
  const lp = await inboundLp(assetId);
  const lf = await lnrpc('listfunds', ['spent=true'], lp.rpc, STATUS_RPC_TIMEOUT_MS)
    .catch(() => lnrpc('listfunds', [], lp.rpc, STATUS_RPC_TIMEOUT_MS)).catch(() => null);
  if (!lf) throw new Error('could not read the LP wallet to verify the fee payment');
  const paid = feePaidAtoms(lf, txid, lp.coin, lp.policy);
  if (!(paid > 0)) throw Object.assign(new Error(`the service does not see the fee payment ${txid} yet`), { paid: 0 });
  if (paid < least) throw Object.assign(new Error(`the fee payment ${txid} pays ${paid}, which is less than the ${least} due`), { paid });
  return { ok: true, paid };
}

// The room a user's node already has from the LP for `amount` (asset sats), as roomAlreadyThere
// says, or null. Null too when the node or the LP is unknown here: the purchase then says why.
async function inboundRoomThere(nodeKey, assetId, amount) {
  const lp = await inboundLp(assetId).catch(() => null);
  const lpId = lp && lp.lpId;
  if (!lpId || !(amount > 0)) return null;
  let userRpc, rec;
  try { ({ rpc: userRpc, rec } = targetFor(lp.chain, lp.isBtc ? null : assetId, nodeKey)); } catch { return null; }
  if (!userRpc || !rec || (rec.chain && rec.chain !== lp.chain)) return null;
  const pc = await lnrpc('listpeerchannels', [], userRpc).catch(() => ({ channels: [] }));
  return roomAlreadyThere(pc.channels, lpId, amount * 1000);
}
// provisionInbound gives the user's OWN hosted node INBOUND liquidity so it can RECEIVE
// (Move-to-Lightning only funds outbound). The LP (inboundLp: SUBAS_LP_RPC, e.g. ln-asset,
// for an asset; INBOUND_BTC_LP_RPC for 'BTC') connects to the user node and opens a channel
// TOWARD it, funded from the LP's own coins — the exact JIT/pay-to-open step proven at the
// CLI. Idempotent: a no-op (already_had_inbound) if the user already has >= amount
// receivable from the LP. Fails closed (throws) if unconfigured, the node is not
// provisioned, or the LP lacks the coins. amount is in the asset's atoms, or sat for BTC.
// Load zeroconf-from-lp.py on a running hosted BTC node, for the LP `lpId`, when it is not running
// there. Best effort: a node that cannot load it still gets its room, after a block.
async function ensureZeroconf(userRpc, lpId) {
  if (!zeroconfConfigLines(CFG.zeroconfPlugin, lpId).length) return false;
  try {
    const pl = await lnrpcKw('plugin', ['subcommand=list'], userRpc, STATUS_RPC_TIMEOUT_MS);
    if (zeroconfRunning(pl, CFG.zeroconfPlugin)) return true;
    await lnrpcKw('plugin', ['subcommand=start', `plugin=${CFG.zeroconfPlugin}`, `zeroconf-peer=${lpId}`], userRpc, SIGNER_RPC_TIMEOUT_MS);
    return true;
  } catch (e) {
    console.error('[lsp] zero-conf plugin not loaded; this room waits for a block:', e && e.message);
    return false;
  }
}
async function provisionInbound({ nodeKey, assetId, amount }) {
  const lp = await inboundLp(assetId);
  const lpId = lp.lpId;
  if (!lpId) throw new Error(lp.isBtc ? 'inbound: no BTC LP peer configured (CHANNEL_PEER_BTC_PROVISIONED)' : 'inbound: no LP peer configured (CHANNEL_PEER_ASSET)');
  if (!(amount > 0)) throw new Error('inbound: amount (asset sats) must be > 0');
  const { rpc: userRpc, rec } = targetFor(lp.chain, lp.isBtc ? null : assetId, nodeKey);
  if (!userRpc || !rec) throw new Error('user node not provisioned for this asset (POST /node/provision first)');
  if (rec.chain && rec.chain !== lp.chain) throw new Error(`that node is a ${rec.chain} node, not one for ${lp.isBtc ? 'BTC' : 'this asset'}`);
  const need = amount * 1000; // msat
  // Idempotent: reuse an existing NORMAL channel from the LP with enough receivable.
  const pc = await lnrpc('listpeerchannels', [], userRpc).catch(() => ({ channels: [] }));
  const there = roomAlreadyThere(pc.channels, lpId, need);
  const already = there && !there.pending ? there.channel : null;
  if (already) return { ok: true, already_had_inbound: true, channel_id: already.channel_id || null, receivable_msat: already.receivable_msat ?? null, fee_msat: 0 };
  // A channel that is ALREADY OPENING for this amount counts. Without this, a request whose channel
  // was still confirming opened ANOTHER one -- the wait below gives up after a bounded time, and the
  // caller's natural response is to retry, so every retry bought more capacity that was already on
  // its way. That is how a wallet accumulated fourteen GOLD channels while never having one large
  // enough. Report it as pending so the caller waits rather than buys again.
  // AWAITING_UNILATERAL is a channel DYING, not opening — counting it here made
  // a force-closing channel masquerade as "inbound already confirming" and the
  // JIT open silently no-op'd (seen live: a buy proceeded with no deliverable
  // channel and unwound at the maker). AWAITING_LOCKIN stays a legit opening state.
  const opening = there && there.pending ? there.channel : null;
  if (opening) {
    return { ok: true, already_had_inbound: true, pending: true, state: opening.state,
      channel_id: opening.channel_id || null, receivable_msat: opening.receivable_msat ?? null, fee_msat: 0,
      note: 'an inbound channel of this size is already confirming; it becomes usable without buying another' };
  }
  // An LP short of the asset fails here, said in atoms, before it dials the user node; a prepaid fee
  // stays good for this same purchase once the LP holds enough (feeReuseProblem).
  const short = await inboundFundingProblem(assetId, amount);
  if (short) throw Object.assign(new Error(short.reason), short);
  // The user node's listen address, so the LP can dial it.
  const uinfo = await lnrpc('getinfo', [], userRpc, STATUS_RPC_TIMEOUT_MS);
  const userId = uinfo.id;
  const bind = (uinfo.binding || []).find(b => b.port) || {};
  if (!bind.port) throw new Error('user node has no listen binding for the LP to connect to');
  const host = bind.address || '127.0.0.1';
  // A BTC node takes the LP's room at once only with the zero-conf plugin loaded; a node booted
  // before it existed is given it now. Without it the room still opens, usable after a block.
  if (lp.isBtc) await ensureZeroconf(userRpc, lpId);
  await lnrpc('connect', [`id=${userId}`, `host=${host}`, `port=${bind.port}`], lp.rpc, SIGNER_RPC_TIMEOUT_MS)
    .catch(e => { throw new Error(`LP could not connect to the user node: ${e.message}`); });
  // LP funds a 0-conf asset channel TOWARD the user (all liquidity on the LP side =
  // the user's inbound). Fails closed if the LP lacks the asset on-chain.
  // SIZE FOR THE RECEIVABLE WE PROMISED, NOT THE FACE AMOUNT. A channel's usable inbound is its
  // capacity minus CLN's 1% channel reserve and the commitment-fee holdback -- about 9% in practice
  // here. Funding `amount + 5000` therefore produced a channel that could never receive `amount`:
  // asking for 200,000 yielded 185,640 receivable, the idempotency check above rightly refused to
  // count it, and the NEXT attempt opened another undersized channel. That is how one wallet ended up
  // with thirteen GOLD channels, not one of which could carry the trade it was opened for.
  const fundAmt = inboundFundAtoms(amount, { headroomBps: CFG.subasInboundHeadroomBps, reserve: CFG.subasInboundReserve });
  const fc = await lnrpc('fundchannel', [`id=${userId}`, `amount=${fundAmt}sat`, ...(lp.isBtc ? [] : [`asset=${assetId}`]), 'mindepth=0', 'announce=false'], lp.rpc);
  // Wait for CHANNELD_NORMAL on the user side (0-conf -> seconds).
  const deadline = Date.now() + 90000;
  let chan;
  for (;;) {
    const pc2 = await lnrpc('listpeerchannels', [], userRpc).catch(() => ({ channels: [] }));
    chan = (pc2.channels || []).find(c => c.peer_id === lpId && (c.funding_txid === fc.txid || c.channel_id === fc.channel_id));
    if (chan && chan.state === 'CHANNELD_NORMAL') break;
    if (Date.now() > deadline) {
      // A BTC channel the user's node may take only once testnet4 confirms its funding: a block,
      // often ten minutes or more, not the seconds a Sequentia one takes. It exists and is the room
      // sold, so it is reported as opening, as one found opening above is, not as a failure.
      if (lp.isBtc && chan && /AWAITING_LOCKIN/.test(String(chan.state || ''))) {
        return { ok: true, already_had_inbound: false, pending: true, state: chan.state, channel_id: fc.channel_id || null,
          funding_txid: fc.txid || null, receivable_msat: chan.receivable_msat ?? null, fee_msat: 0,
          note: 'the channel is opening; it is usable once a Bitcoin block confirms it' };
      }
      throw new Error('inbound channel did not reach CHANNELD_NORMAL in time');
    }
    await sleep(3000);
  }
  // VERIFY WHAT WE OPENED. This returned ok:true without ever checking the channel it had just
  // funded, so an undersized one reported success and the caller went on to a take that could not
  // settle -- the failure surfacing much later, at the maker, as "no direct channel with >= N msat
  // spendable". A channel that cannot carry the amount it was opened for is a failure here, said
  // with both numbers, not a success to be discovered downstream.
  const got = Number(chan.receivable_msat || 0);
  if (got < need) {
    throw new Error(`inbound channel opened but can only receive ${Math.floor(got / 1000)} of the ${amount} asset sats requested `
      + `(funded ${fundAmt}); raise SUBAS_INBOUND_HEADROOM_BPS`);
  }
  const feeMsat = Math.floor(need * CFG.subasInboundFeeBps / 10000);
  return { ok: true, already_had_inbound: false, channel_id: fc.channel_id || null, funding_txid: fc.txid || null,
    receivable_msat: chan.receivable_msat ?? null, fee_msat: feeMsat };
}

// --- sub-asset SELL crash recovery ------------------------------------------
// FUND-SAFETY: the xsubas-sell CLI pays the asset over LN INSIDE the /swap call and only then
// prints the settled JSON. If that subprocess crashes AFTER paying (+ the maker settling) but
// BEFORE we capture its stdout, the preimage P would be lost — the wallet could never claim the
// BTC. The CLI now persists a -state-file (H + the full BTC HTLC terms after verifying, then P
// after paying), so on a CLI failure we reconstruct the settled result — straight from the file
// (P already written) or by asking the taker's OWN node whether its outgoing asset payment on H
// genuinely COMPLETED (revealing P). We NEVER report settled without a real preimage in hand.
const RECOVER_POLL_TRIES = 5;    // ~ (5-1)*2s = 8s max wait for a momentarily-pending pay to settle
const RECOVER_POLL_MS = 2000;

// paymentStatusForHash asks a hosted node about its OUTGOING payment on payment_hash H, returning
// { preimage, pending }. The asset is paid with a bare-hash `sendpay`, so `listsendpays` (which
// carries `payment_preimage` on each COMPLETE part and 'pending' on an in-flight part) is
// authoritative; `listpays` (the xpay plugin's view, field `preimage`) is a best-effort fallback.
// FUND-SAFETY: it THROWS if listsendpays itself is unreadable, so callers treat that as UNCERTAIN
// (never "no pay"). `pending:true` means an attempt for H is still in flight (do not re-pay).
async function paymentStatusForHash(rpc, hashH) {
  let preimage = null, pending = false;
  const r = await lnrpcKw('listsendpays', [`payment_hash=${hashH}`], rpc, SIGNER_RPC_TIMEOUT_MS);
  for (const p of (r && r.payments) || []) {
    if (!p) continue;
    if (p.status === 'complete' && p.payment_preimage) preimage = String(p.payment_preimage).toLowerCase();
    else if (p.status === 'pending') pending = true;
  }
  if (!preimage) {
    try {
      const rp = await lnrpcKw('listpays', [`payment_hash=${hashH}`], rpc, SIGNER_RPC_TIMEOUT_MS);
      for (const p of (rp && rp.pays) || []) {
        if (!p) continue;
        if (p.status === 'complete' && p.preimage) preimage = String(p.preimage).toLowerCase();
        else if (p.status === 'pending') pending = true;
      }
    } catch (e) { console.error('[lsp] listpays fallback failed:', e && e.message); }
  }
  return { preimage, pending };
}

// PROTOBUF `bytes` REACH US BASE64-ENCODED, NOT HEX.
//
// The relay marshals its offer protobuf to JSON, where a string field (maker_pubkey)
// stays hex but a BYTES field (lightning.maker_claim_pub / maker_refund_pub) becomes
// base64. Passing that straight through handed the wallet 'ArML4p01OwZC...' where it
// expected a 33-byte hex pubkey, and the sub-asset BUY died inside the HTLC builder with
// "invalid claim_pub hex: invalid hex character 114" — character 'r', the second byte of
// the base64. Every consumer downstream assumes hex, so this is the boundary to fix it at.
//
// Tolerant on purpose: already-hex passes through unchanged, so it is correct whichever
// encoding the relay sends and stays correct if that ever changes.
function pubkeyHex(v) {
  const s = String(v || '');
  if (!s) return null;
  if (/^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0) return s.toLowerCase();
  try {
    const hex = Buffer.from(s, 'base64').toString('hex');
    return hex.length ? hex : null;
  } catch { return null; }
}

// ══ THE DEVICE APPROVES EVERY PAYMENT BEFORE ITS HTLC EXISTS ═════════════════
//
// A keyless hosted node's device signs a commitment that adds an HTLC we offer only
// for a payment hash it approved, and it approves a payment only within its payment
// limit for the asset (atoms per period, set on the device). `pay` and `keysend` ask
// for that approval themselves (preapproveinvoice / preapprovekeysend). A bare
// `sendpay` does not, so every sendpay here asks first: without it the device refuses
// the commitment, the payee is never paid, and the channel has no owning daemon until
// the peer reconnects. A decline comes before any HTLC exists, so nothing is sent and
// the channel is untouched; it reaches the user as PaymentDeclined, which names the
// amount and asset. A node with its own hsm_secret approves every payment.
//
// The approval request names no asset (the hsmd message has no field for one); the
// device checks the amount against the smallest allowance left among its channels'
// assets and charges the HTLC to its channel's asset when it signs the commitment.
// The asset is pinned by the route, which every caller builds in the payment's asset.
class PaymentDeclined extends Error {
  constructor(message) { super(message); this.name = 'PaymentDeclined'; this.declined = true; }
}
function isDeclined(e) {
  return !!e && (e.rpcCode === 213 || e.rpcCode === 214 || /\bwas declined\b/.test(String(e.message || '')));
}
function declinedMessage({ amountMsat, assetId }) {
  const atoms = Math.ceil(Number(amountMsat) / 1000);
  const what = assetId ? `${atoms} atoms of ${assetLabel(assetId)}` : `${atoms} sats`;
  return `Your device declined this payment of ${what}: it is more than your device's payment limit `
    + `for ${assetId ? assetLabel(assetId) : 'Bitcoin'} still allows in this period. Nothing was sent and your channel is unchanged.`;
}
// preapprovePayment asks the paying node's signer to approve one payment: by its
// invoice when there is one, else by destination, hash and amount. Throws
// PaymentDeclined on a decline; any other failure is rethrown as it came.
async function preapprovePayment(rpc, { bolt11, destination, paymentHash, amountMsat, assetId }) {
  try {
    if (bolt11) await lnrpcKw('preapproveinvoice', [`bolt11=${bolt11}`], rpc, SIGNER_RPC_TIMEOUT_MS);
    else await lnrpcKw('preapprovekeysend', [`destination=${destination}`, `payment_hash=${paymentHash}`,
      `amount_msat=${Math.floor(Number(amountMsat))}`], rpc, SIGNER_RPC_TIMEOUT_MS);
  } catch (e) {
    if (isDeclined(e)) throw new PaymentDeclined(declinedMessage({ amountMsat, assetId }));
    throw e;
  }
}

// ══ DELIVER AN ASSET OVER LIGHTNING, PAID BY BARE HASH ═══════════════════════
//
// The bridge could front the BTC leg over Lightning and the asset leg ON-CHAIN, but
// never the asset leg over LIGHTNING — so a taker paying BTC on-chain and wanting the
// asset on LN had no settlement at all, and the composer could only refuse it.
//
// This is the missing primitive, and it is the same recipe the Go maker already uses
// (xchain clnLNLeg.PayHash): route to the destination IN THIS ASSET, sendpay keyed on
// the bare hash H, then waitsendpay — which blocks until the payee settles the hold and
// hands back P. Being a hold, the payment stays in flight until then, so this is a true
// front rather than a fire-and-forget: the LSP learns P at exactly the moment the taker
// takes the asset, and P is what it recoups the on-chain BTC leg with.
//
// Asset-aware getroute reads only the GOSSIP graph, so it misses an unannounced private
// channel — which is precisely how a JIT-provisioned taker is connected. Fall back to a
// single direct hop over that channel, mirroring the Go path; without it every freshly
// provisioned taker would be unreachable.
async function payAssetHoldByHash({ rpc, assetId, destNodeId, amountMsat, hashH, finalCltv }) {
  if (!rpc) throw new Error('asset-over-LN delivery is not configured on this LSP (no asset node RPC)');
  if (!/^[0-9a-f]{64}$/i.test(String(hashH || ''))) throw new Error('asset-over-LN delivery: hashH must be 32-byte hex');
  if (!destNodeId) throw new Error('asset-over-LN delivery: no destination node id');
  if (!(Number(amountMsat) > 0)) throw new Error('asset-over-LN delivery: amount must be positive');

  let route = null;
  const rparams = [`id=${destNodeId}`, `amount_msat=${Math.floor(Number(amountMsat))}`, 'riskfactor=10'];
  if (Number.isFinite(Number(finalCltv)) && Number(finalCltv) > 0) rparams.push(`cltv=${Math.floor(Number(finalCltv))}`);
  if (assetId) rparams.push(`asset=${assetId}`);
  try {
    const r = await lnrpcKw('getroute', rparams, rpc, SIGNER_RPC_TIMEOUT_MS);
    if (r && Array.isArray(r.route) && r.route.length) route = r.route;
  } catch { /* fall through to the direct-channel path */ }

  if (!route) {
    // Unannounced/private channel: build the one-hop route ourselves from listpeerchannels.
    let chans = [];
    try {
      const pc = await lnrpcKw('listpeerchannels', [`id=${destNodeId}`], rpc, SIGNER_RPC_TIMEOUT_MS);
      chans = (pc && pc.channels) || [];
    } catch (e) { throw new Error(`asset-over-LN delivery: no route to ${destNodeId} and listpeerchannels failed: ${scrubDetail(String((e && e.message) || e))}`); }
    // listpeerchannels names a channel's asset in `channel_asset`, and only when it is
    // not the Sequence token; a channel that names another asset is never this one.
    const live = chans.find((c) => String(c.state || '').startsWith('CHANNELD_NORMAL') && c.short_channel_id
      && !(assetId && c.channel_asset && String(c.channel_asset).toLowerCase() !== String(assetId).toLowerCase()));
    if (!live) throw new Error(`asset-over-LN delivery: no usable channel to ${destNodeId} for asset ${assetId || '(btc)'} — cannot deliver`);
    route = [{ id: destNodeId, channel: live.short_channel_id, direction: Number(live.direction || 0),
      amount_msat: Math.floor(Number(amountMsat)), delay: Math.max(1, Math.floor(Number(finalCltv) || 18)), style: 'tlv' }];
  }

  await preapprovePayment(rpc, { destination: destNodeId, paymentHash: hashH, amountMsat, assetId });
  await lnrpcKw('sendpay', [`route=${JSON.stringify(route)}`, `payment_hash=${hashH}`], rpc, SIGNER_RPC_TIMEOUT_MS);
  const w = await lnrpc('waitsendpay', [String(hashH)], rpc, CFG.mixedTimeoutMs);
  const P = w && (w.payment_preimage || w.preimage);
  if (!/^[0-9a-f]{64}$/i.test(String(P || ''))) throw new Error('asset-over-LN delivery: settled without a usable preimage');
  return String(P).toLowerCase();
}

// settledPreimageForHash is the tolerant variant used by the within-call poll: a genuinely-COMPLETE
// preimage or null (swallowing an unreadable node, since the poll just retries).
async function settledPreimageForHash(rpc, hashH) {
  try { return (await paymentStatusForHash(rpc, hashH)).preimage; }
  catch (e) { console.error('[lsp] recovery payment status failed:', e && e.message); return null; }
}

// recoverSubasSell reconstructs a SETTLED sub-asset SELL result after THIS run's CLI failed, or
// returns null (=> the caller returns the original failure; the maker refunds its BTC HTLC at
// T_btc, so nothing is lost). It NEVER fabricates a settle: a settled result is returned ONLY with
// a real preimage — persisted to the state file (Phase "paid") or read back from a genuinely-
// COMPLETE outgoing payment on the taker's own node. (The cross-call retry case is handled earlier
// by preSpawnGuardSubasSell; this is the same-call fast path.)
async function recoverSubasSell({ stateFile, userRpc, assetId, nodeKey, dt, requestedAmount }) {
  let st;
  try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
  catch { return null; }                                          // missing/unreadable => no recovery
  const bh = st && st.btc_htlc;
  const hashH = st && typeof st.hash_h === 'string' ? st.hash_h.toLowerCase() : '';
  if (!bh || !bh.txid || !/^[0-9a-f]{64}$/i.test(hashH)) return null;   // nothing to rebuild from
  const mk = (preimageHex) => assembleSubasSellSettled({
    assetId, assetLabelStr: assetLabel(assetId), nodeKey, hashH, preimageHex,
    makerLnNodeId: st.maker_ln_node_id, btcHtlc: bh, dt, requestedAmount,
    note: 'Sub-asset SELL RECOVERED after a CLI crash: the asset was paid over Lightning. '
        + 'Claim the BTC on-chain with your device key using the returned preimage + btc_htlc.',
  });
  // (1) The preimage was persisted (Phase "paid") -> reconstruct directly.
  if (st.preimage && hashPreimageOk(hashH, st.preimage)) {
    return mk(String(st.preimage).toLowerCase());
  }
  // (2) Verified but P not yet persisted -> the crash landed during/just-after the pay. Ask the
  //     taker's OWN node whether the outgoing asset payment on H COMPLETED. Poll a few seconds:
  //     the maker settles the hold moments after it is held (it already holds P), so a payment
  //     that is momentarily 'pending' when the CLI died usually resolves right after. If it never
  //     completes, the asset was not paid -> null (the caller returns the original failure).
  for (let i = 0; i < RECOVER_POLL_TRIES; i++) {
    const p = await settledPreimageForHash(userRpc, hashH);
    if (p && hashPreimageOk(hashH, p)) return mk(p);
    if (i < RECOVER_POLL_TRIES - 1) await sleep(RECOVER_POLL_MS);
  }
  return null;                                                    // asset NOT paid -> return the failure
}

// preSpawnGuardSubasSell runs BEFORE (re)spawning xsubas-sell for a nonce-carrying request. If a
// prior attempt for this EXACT nonce left a state file, it decides — via the pure subasSellGuard-
// Verdict — whether the asset may already have been paid, so a same-nonce retry NEVER re-pays.
// Returns one of:
//   { action: 'rerun' }           -> provably no prior pay: caller spawns (runMixed pre-cleans).
//   { action: 'recover', result } -> a settled result to store + return (the asset was paid).
//   { action: 'hold', result }    -> a retryable {ok:false,pending:true,retry:true} body: a pay is
//                                    in-flight or unprovable. Caller returns it; the wallet re-polls
//                                    with the SAME nonce instead of treating the swap as failed.
async function preSpawnGuardSubasSell(body) {
  const stateFile = subasSellStateFileForNonce(os.tmpdir(), body && body.swap_nonce);
  if (!stateFile) return { action: 'rerun' };                     // unusable nonce -> no cross-call file
  let st;
  try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
  catch { return { action: 'rerun' }; }                           // no readable prior state -> fresh (re)attempt
  const bh = st && st.btc_htlc;
  const hashH = st && typeof st.hash_h === 'string' ? st.hash_h.toLowerCase() : '';
  const assetId = resolveAsset(body && body.asset);
  const nodeKey = String((body && body.node_key) || '').toLowerCase();
  // Consult the node ONLY for a usable "verified" state (no persisted preimage). A persisted
  // preimage / unusable state is decided by the verdict without a query. A verified state we
  // cannot read from the node stays uncertain (nodeStatus=null -> the verdict holds, never reruns).
  const usable = !!(bh && bh.txid && /^[0-9a-f]{64}$/i.test(hashH));
  const hasPersistedP = usable && typeof st.preimage === 'string' && hashPreimageOk(hashH, st.preimage);
  let nodeStatus = null;
  if (usable && !hasPersistedP) {
    const { rpc: userRpc } = assetId ? targetFor('seq', assetId, nodeKey) : { rpc: null };
    if (userRpc) {
      try { nodeStatus = await paymentStatusForHash(userRpc, hashH); }
      catch (e) { console.error('[lsp] pre-spawn payment status failed:', e && e.message); nodeStatus = null; }
    }
  }
  const verdict = subasSellGuardVerdict(st, nodeStatus);
  if (verdict.kind === 'recover') {
    const result = assembleSubasSellSettled({
      assetId, assetLabelStr: assetLabel(assetId), nodeKey, hashH, preimageHex: verdict.preimage,
      makerLnNodeId: st.maker_ln_node_id, btcHtlc: bh, requestedAmount: body.amount,
      note: 'Sub-asset SELL RECOVERED on retry: a prior attempt for this swap already paid the asset '
          + 'over Lightning. Claim the BTC on-chain with your device key using the returned preimage + btc_htlc.',
    });
    try { fs.unlinkSync(stateFile); } catch { /* best-effort; nonce store now holds it */ }
    console.error(`[lsp] sub-asset SELL pre-spawn RECOVERED a prior settled attempt (hash_h=${hashH})`);
    return { action: 'recover', result };
  }
  if (verdict.kind === 'hold') {
    console.error(`[lsp] sub-asset SELL pre-spawn HOLD (${verdict.reason}); not re-running to avoid a double pay`);
    return { action: 'hold', result: { ok: false, settled: false, pending: true, retry: true,
      reason: verdict.reason,
      error: 'asset payment for this swap may be in progress; retry shortly with the same swap_nonce' } };
  }
  return { action: 'rerun' };                                     // provably no prior pay
}

function runMixed({ side, asset, amount, payRail, recvRail, node_key, asset_bolt11, payment_hash, asset_amount, btc_claim_pub, offer_id, maker_pubkey, btc_htlc, swap_nonce, quote_asset }) {
  return new Promise(async (resolve) => {
    const assetId = resolveAsset(asset);
    if (side !== 'buy' && side !== 'sell') return resolve({ ok: false, error: "side must be 'buy' or 'sell'" });
    if (!assetId || assetId === CFG.btcx) return resolve({ ok: false, error: 'mixed swap needs a Sequentia asset id (not BTC)' });
    // Stage 1b: the settlement router is now the dispatch AUTHORITY. It maps (side, payRail,
    // recvRail) to the deployed binary; the branches below are guarded on execName, NOT raw rails
    // (the equivalence test proves these agree). A null execName is a rail crossing / unsupported
    // shape — the current binaries can't execute it (that needs the Stage-2 bridge), so fail closed
    // uniformly here with the router's plan attached.
    let plan = null, execName = null;
    try {
      plan = settlementPlanForSide(side, payRail, recvRail);
      execName = planExecutionName(side, plan);
    } catch (e) { console.error('[router] plan failed', e && e.message); }
    console.error(`[router] side=${side} pay=${payRail} recv=${recvRail} btcLeg=${plan ? plan.btcLeg.rail : '?'} assetLeg=${plan ? plan.assetLeg.rail : '?'} -> ${execName || 'NO-BINARY(bridge/unsupported)'}`);
    if (!execName) {
      return resolve({ ok: false, finality: 'unsupported',
        error: `pay=${payRail}/recv=${recvRail} for a ${side} needs the settlement bridge (a rail crossing the deployed binaries can't execute yet). `
             + 'Use both-Lightning, both-on-chain, or a supported mixed shape.',
        settlement_plan: plan ? { btcLeg: plan.btcLeg.rail, assetLeg: plan.assetLeg.rail, bridged: !plan.happyCoincidence } : null });
    }
    // Map (side, payRail, recvRail) -> the submarine CLI. The three deployed shapes:
    //   asset-on-chain <-> BTC-LN (xsubbuy/xsublift, via -seq-rpc/-seq-wallet), and
    //   the MIRROR asset-over-LN + BTC-on-chain (xsubas, via -btc-rpc/-asset-ln-socket).
    // The SEQ_RPC/SEQ_WALLET config is required ONLY by the on-chain-asset submarine
    // branches; the sub-asset branch has no on-chain asset leg, so it is checked there.
    const stateFile = path.join(os.tmpdir(), `lsp-mixed-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    let args;
    let inbound = null;          // set for a per-user sub-asset receive (JIT inbound record)
    const perUser = !!(node_key && asset_bolt11 && payment_hash);
    // SUB-ASSET SELL: pay the asset OVER LIGHTNING, receive BTC ON-CHAIN (mirror of the buy).
    // The maker (ln_direction=5) locks BTC on-chain + holds an asset invoice on H; the LSP
    // commands the USER's hosted asset node (node_key) to pay the held asset by bare hash
    // (device co-signs), learns P, and RETURNS P + the BTC HTLC terms for the WALLET to claim
    // on-chain with its device key. The LSP never claims the BTC HTLC -> non-custodial.
    if (execName === 'xsubas-sell') {
      if (!CFG.subasBtcRpc || !CFG.subasSellRelay) {
        return resolve({ ok: false, finality: 'unsupported',
          error: 'the sub-asset SELL rail is not configured on this LSP (set SUBAS_BTC_RPC + SUBAS_SELL_RELAY + a sub-asset-sell maker).' });
      }
      if (!node_key || !btc_claim_pub) {
        return resolve({ ok: false, error: 'sub-asset sell requires node_key (the hosted asset node that pays over LN) + btc_claim_pub (the wallet device claim pubkey that claims the BTC on-chain)' });
      }
      const { rpc: userRpc, rec } = targetFor('seq', assetId, node_key);
      if (!userRpc || !rec) {
        return resolve({ ok: false, error: 'user node not provisioned for this asset (POST /node/provision first)' });
      }
      // Crash-recovery state file: the CLI writes H + the full BTC HTLC terms after verifying, and
      // P after paying. Deterministic per swap via the SHARED derivation (so the pre-spawn guard and
      // this spawn agree on the path); falls back to a random id when there's no usable nonce. On a
      // CLI crash after paying we read this back (or query the node) to reconstruct the settled
      // result instead of losing P.
      const swapStateFile = subasSellStateFileForNonce(os.tmpdir(), swap_nonce)
        || path.join(os.tmpdir(), `xsubas-sell-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
      // Pre-clean any stale file at this path. This is only REACHED on a genuine first attempt or
      // after the pre-spawn guard PROVED no prior pay for this nonce, so clearing a leftover
      // "verified"-but-unpaid file here can never drop a recoverable pay (the guard already held on
      // any paid/pending/uncertain state). The file then reflects ONLY this run.
      try { fs.unlinkSync(swapStateFile); } catch { /* no stale file: fine */ }
      const sellArgs = buildSubasSellArgs({
        assetId,
        relay: CFG.subasSellRelay,
        quoteAsset: quote_asset,
        seqRpc: CFG.seqRpc,
        seqWallet: CFG.seqWallet,
        btcRpc: CFG.subasBtcRpc,
        btcChain: CFG.subasBtcChain,
        assetLnSocket: userRpc,
        btcClaimPub: btc_claim_pub,
        // Hard floor >= 2 enforced both here and inside buildSubasSellArgs so xsubas-sell
        // never accepts an unconfirmed or 1-conf maker lock (Bitcoin or quote-asset).
        minBtcConf: CFG.subasSellMinBtcConf,
        stateFile: swapStateFile,
        offerId: offer_id,
        makerPubkey: maker_pubkey,
        // PARTIAL FILL (review == execution): the wallet's reviewed asset amount IS the trade.
        assetAmount: asset_amount,
      });
      const t0s = Date.now();
      return execFile(CFG.seqobCli, sellArgs, { timeout: CFG.mixedTimeoutMs, maxBuffer: 8 << 20 }, async (err, stdout, stderr) => {
        const out = (stdout || '') + (stderr || '');
        let j = null;
        for (const line of (stdout || '').trim().split('\n').reverse()) {
          const s = line.trim();
          if (s.startsWith('{') && s.endsWith('}')) { try { j = JSON.parse(s); break; } catch { /* keep scanning */ } }
        }
        const dt = Date.now() - t0s;
        if (j && j.settled) {
          try { fs.unlinkSync(swapStateFile); } catch { /* best-effort */ }
          return resolve({
            ok: true, side: 'sell', asset: assetId, asset_label: assetLabel(assetId),
            rail: 'mixed', pay_rail: 'ln', recv_rail: 'chain',
            settled: true, per_user: true, node_key,
            hash_h: j.hash_h, preimage: j.preimage,
            maker_ln_node_id: j.maker_ln_node_id, btc_htlc: j.btc_htlc,
            finality: 'confirming', anchor_bound: true, eta_seconds: Math.round(dt / 1000),
            note: 'Sub-asset SELL: you paid the asset over Lightning. Claim the BTC on-chain with your device key using the returned preimage + btc_htlc (the LSP does not hold your claim key).',
            settled_ms: dt, requested_amount: amount ?? null,
          });
        }
        // FUND-SAFETY: the CLI errored/crashed. It may have crashed AFTER paying the asset + the
        // maker settling but before printing the settled JSON -> P would be lost. Try to recover a
        // settled result from the crash-recovery state file (P persisted there) or by asking the
        // taker's own node whether the asset payment on H genuinely COMPLETED. recoverSubasSell
        // returns a settled result ONLY with a real preimage in hand.
        const recovered = await recoverSubasSell({
          stateFile: swapStateFile, userRpc, assetId, nodeKey: node_key,
          dt, requestedAmount: amount });
        if (recovered) {
          console.error(`[lsp] sub-asset SELL RECOVERED a settled result after a CLI failure (hash_h=${recovered.hash_h})`);
          try { fs.unlinkSync(swapStateFile); } catch { /* best-effort */ }
          return resolve(recovered);
        }
        // No real preimage -> the asset was NOT paid. Return the original failure unchanged; the
        // maker refunds its BTC HTLC at T_btc and nothing is lost. The state file is left in place
        // (harmless temp; pre-cleaned on the next same-nonce run).
        return resolve({ ok: false,
          error: (j && j.error) ? `sub-asset sell failed: ${scrubDetail(j.error)}` : (err ? `sub-asset sell failed: ${scrubDetail(err.message)}` : 'sub-asset sell did not settle'),
          detail: scrubDetail(out), settled_ms: dt });
      });
    }
    if (execName === 'xsubas') {
      // SUB-ASSET: pay BTC ON-CHAIN, receive the asset OVER LIGHTNING. The LSP funds the
      // BTC HTLC from its bitcoind wallet; a sub-asset (ln_direction=4) maker on
      // SUBAS_RELAY pays the asset invoice. Two receive targets:
      //   PER-USER (node_key + asset_bolt11 + payment_hash): the invoice was made by the
      //     DEVICE on its OWN hosted node with the device's OWN preimage (non-custodial).
      //     The LSP JIT-provisions inbound to that node, then drives xsubas in
      //     external-invoice mode (never minting/settling P). This is the real feature.
      //   SHARED (no node_key): the legacy path — invoice minted on CFG.subasAssetLn (the
      //     LSP's own node). Kept for smoke tests; NOT a per-user receive.
      if (!CFG.subasBtcRpc) {
        return resolve({ ok: false, finality: 'unsupported',
          error: 'the sub-asset rail is not configured on this LSP (set SUBAS_BTC_RPC + a sub-asset maker on SUBAS_RELAY).' });
      }
      let assetLnSock, extraArgs;
      if (perUser) {
        const { rpc: userRpc, rec } = targetFor('seq', assetId, node_key);
        if (!userRpc || !rec) {
          return resolve({ ok: false, error: 'user node not provisioned for this asset (POST /node/provision first)' });
        }
        // (a) ensure the user's node has inbound for the asset (idempotent).
        try {
          inbound = await provisionInbound({ nodeKey: node_key, assetId, amount: Number(asset_amount) || 0 });
        } catch (e) {
          return resolve({ ok: false, error: `inbound provisioning failed: ${e.message}` });
        }
        // (b) the invoice lives on the USER's node; the device holds P.
        assetLnSock = userRpc;
        extraArgs = ['-asset-bolt11', asset_bolt11, '-payment-hash', payment_hash];
      } else {
        if (!CFG.subasAssetLn) {
          return resolve({ ok: false, finality: 'unsupported',
            error: 'the shared sub-asset rail is not configured (set SUBAS_ASSET_LN), or pass node_key + asset_bolt11 + payment_hash for a per-user receive.' });
        }
        assetLnSock = CFG.subasAssetLn;
        extraArgs = ['-asset-invoice', 'plain'];
      }
      // EXTERNAL BTC (non-custodial): when the wallet supplies btc_htlc, the DEVICE
      // funded+signed the BTC HTLC from the USER's own BTC. Drop -btc-wallet (the LSP
      // fronts nothing) and RELAY the HTLC; the maker verifies it on-chain, pays the
      // device's asset invoice (the device's node auto-settles, revealing P to the maker),
      // then claims the HTLC with P. Requires the per-user path (device invoice on its own
      // node). Absent btc_htlc = the legacy LSP-fronted path (-btc-wallet).
      const bh = btc_htlc && btc_htlc.txid ? btc_htlc : null;
      if (bh && !perUser) {
        return resolve({ ok: false, error: 'external-BTC buy requires node_key + asset_bolt11 + payment_hash (the device invoice on its own node) alongside btc_htlc (the device-funded HTLC)' });
      }
      if (bh) {
        args = ['xsubas', '-asset', assetId, '-relay', CFG.subasRelay,
          '-btc-rpc', CFG.subasBtcRpc, '-btc-chain', CFG.subasBtcChain,      // no -btc-wallet: the DEVICE funded the HTLC
          '-btc-htlc-txid', String(bh.txid), '-btc-htlc-vout', String(bh.vout),
          '-btc-htlc-amount', String(bh.amount), '-btc-htlc-script', String(bh.redeem_script),
          '-btc-locktime', String(bh.cltv), '-btc-refund-pub', String(bh.taker_refund_pub),
          '-asset-ln-socket', assetLnSock, '-min-btc-conf', String(CFG.subasMinBtcConf),
          ...extraArgs, '-state-file', stateFile];
        if (offer_id) args.push('-offer-id', String(offer_id));
        if (maker_pubkey) args.push('-maker-pubkey', String(maker_pubkey));
      } else {
        args = ['xsubas', '-asset', assetId, '-relay', CFG.subasRelay,
          '-btc-rpc', CFG.subasBtcRpc, '-btc-wallet', CFG.subasBtcWallet, '-btc-chain', CFG.subasBtcChain,
          '-asset-ln-socket', assetLnSock, '-min-btc-conf', String(CFG.subasMinBtcConf),
          ...extraArgs, '-state-file', stateFile];
      }
    } else {
      if (!CFG.seqRpc || !CFG.seqWallet) {
        return resolve({ ok: false, error: 'the mixed (submarine) rail is not configured on this LSP (set SEQ_RPC + SEQ_WALLET)' });
      }
      let cmd, extra;
      if (execName === 'xsubbuy') {
        cmd = 'xsubbuy';                                       // BTC-LN in, asset on-chain out
        extra = ['-ln-socket', CFG.mixedBtcRpc, '-min-anchor-depth', String(CFG.minAnchorDepth)];
        if (CFG.mixedMax0conf > 0) extra.push('-max-0conf', String(CFG.mixedMax0conf));
      } else if (execName === 'xsublift') {
        cmd = 'xsublift';                                      // asset on-chain in, BTC-LN out
        extra = ['-ln-socket', CFG.mixedBtcRpc];
      } else {
        // Unreachable: the top-level null guard already fails closed. Defensive belt-and-suspenders.
        return resolve({ ok: false, finality: 'unsupported',
          error: `mixed pay=${payRail}/recv=${recvRail} for a ${side} is not a deployed submarine.` });
      }
      args = [cmd, '-asset', assetId, '-relay', CFG.relay,
        '-seq-rpc', CFG.seqRpc, '-seq-wallet', CFG.seqWallet, '-state-file', stateFile, ...extra];
    }
    const t0 = Date.now();
    execFile(CFG.seqobCli, args, { timeout: CFG.mixedTimeoutMs, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      const out = (stdout || '') + (stderr || '');
      // xsubbuy/xsublift log "SUBMARINE SWAP SETTLED"; xsubas logs "SUB-ASSET SWAP SETTLED".
      const settled = /SUB(?:MARINE|-ASSET) SWAP SETTLED/i.test(out);
      // The preimage + on-chain outpoint are persisted to the session file. The on-chain
      // leg is the ASSET (seq_leg_txid) for xsubbuy/xsublift, or the BTC HTLC (btc_leg_txid)
      // for xsubas.
      let preimage = null, htlcTxid = null, hasFundedLeg = false;
      try {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        preimage = st.preimage_hex || st.secret_hex || st.seq_preimage_hex || null;
        htlcTxid = st.seq_leg_txid || st.btc_leg_txid || null;
        // A funded on-chain leg whose swap did NOT settle still needs the state file's
        // private keys to reclaim after the timeout (seqob-cli xrefund -state-file …).
        hasFundedLeg = !!(st.btc_leg_txid || st.seq_leg_txid || st.btc_funding_txid);
      } catch { /* file may be absent on early failure */ }
      const cm = out.match(/claimed the asset in ([0-9a-f]{64})/i);
      // FUND-SAFETY: delete the state file ONLY on settlement, or when it holds no funded
      // leg (nothing to reclaim). Deleting it on a FAILURE with a funded HTLC destroyed the
      // ONLY copy of the refund keys — permanent loss. Keep it + log the recovery handle.
      if (settled || !hasFundedLeg) {
        try { fs.unlinkSync(stateFile); } catch { /* best-effort */ }
      } else {
        console.error(`[router] KEEPING ${stateFile}: funded leg ${htlcTxid} did not settle; reclaim after timeout with: ${CFG.seqobCli} xrefund -state-file ${stateFile}`);
      }
      const dt = Date.now() - t0;
      // PER-USER (device-preimage): the preimage is DEVICE-HELD and NEVER returned;
      // the settlement signal is `settled:true` (the device's node auto-settled its
      // invoice = the asset was received). The wallet observes the receive on its own
      // node. SHARED (smoke-test) path may surface the LSP-minted preimage.
      if (settled) return resolve({
        ok: true, side, asset: assetId, asset_label: assetLabel(assetId),
        rail: 'mixed', pay_rail: payRail, recv_rail: recvRail,
        settled: true,
        ...(perUser ? { per_user: true, node_key, inbound } : { preimage }),
        htlc_txid: htlcTxid, claim_txid: cm ? cm[1] : null,
        // HONEST: the BTC leg is an on-chain HTLC — final to its Bitcoin depth.
        finality: 'confirming', anchor_bound: true, eta_seconds: Math.round(dt / 1000),
        note: perUser
          ? 'Sub-asset receive on your own hosted node (preimage device-held, not returned).'
          : 'Mixed submarine swap: one leg on Lightning, one anchored on-chain. Anchor-bound to Bitcoin.',
        settled_ms: dt, requested_amount: amount ?? null,
      });
      const fdetail = scrubDetail(out);
      console.error(`[router] ${execName || 'mixed'} FAILED after ${dt}ms: ${err ? err.message : 'did not settle'}; tail: ${String(fdetail).trim().split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 500)}`);
      resolve({ ok: false, error: err ? `mixed swap failed: ${scrubDetail(err.message)}` : 'mixed swap did not settle',
        detail: fdetail, settled_ms: dt });
    });
  });
}

// ===========================================================================
// RAIL-BLIND BRIDGED TAKE — the LSP side of a genuine rail crossing.
//
// When the wallet takes an offer whose rails DIFFER from the taker's (a cross that the deployed xsub*
// binaries cannot execute — planExecutionName returns null), the LSP bridges the mismatched leg(s). The
// fund-safety of each crossed leg is the PURE core leg-bridge.nextBridgeStep; the whole-swap coordination
// (JIT first, the atomicity gate on one H, recoup-before-CLTV) is the PURE bridge-driver.runBridgedSwap.
// This file only supplies the live `io`: it OBSERVES real LN + on-chain state and EXECUTES exactly the
// action the driver (hence nextBridgeStep) returns — never fronting on its own judgement.
//
// The bridged-take POST /swap contract (fields ADDED to the normal swap body):
//   { side, asset, bridge:true,
//     payRail, recvRail,                 taker's chosen rails ('ln'|'chain')
//     maker_btc_rail, maker_asset_rail,  the resting offer's per-leg rails (unified-book derived)
//     btc_sats, asset_atoms,             the two legs' amounts (bound every LSP front)
//     offer_id, maker_pubkey,            the resting offer to settle against
//     node_key, btc_node_key,            the taker's hosted asset / BTC nodes (LN legs + JIT)
//     taker_asset_inbound, taker_btc_inbound,  skip JIT when the taker already holds inbound
//     swap_nonce }                       idempotency (persist-before-broadcast)
// Response: 202 { ok, job_id, poll:'/swap/<id>', rail:'bridged', bridged:true, settlement_plan,
//                 bridge_legs, jit_legs, swap_nonce }; poll GET /swap/<id> for { status, ok, legs }.
// ===========================================================================

const bridgeResult = new Map();     // swap_nonce -> { ...result, ts }  (idempotent replay)
const bridgeInflight = new Map();   // swap_nonce -> Promise<result>    (join an in-flight run)

// execFile seqob-cli xhtlc-observe and parse its JSON. READ-ONLY: never moves value. Returns
// { tip, funded, amount, confirmations, spent, spender_txid?, preimage? } or throws.
function xhtlcObserve({ rpc, wallet, txid, vout, hashH, redeem }) {
  return new Promise((resolve, reject) => {
    if (!rpc || !txid) return reject(new Error('xhtlc-observe needs rpc + txid'));
    const args = ['xhtlc-observe', '-rpc', rpc, '-txid', String(txid), '-vout', String(vout ?? 0)];
    if (wallet) args.push('-wallet', wallet);
    if (hashH) args.push('-hash', String(hashH));
    if (redeem) args.push('-redeem', String(redeem));   // -> script_bound: is the funded output P2SH(redeem)?
    execFile(CFG.seqobCli, args, { timeout: STATUS_RPC_TIMEOUT_MS + 8000, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return reject(new Error(`xhtlc-observe: ${scrubDetail(err.message)}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('xhtlc-observe: bad JSON')); }
    });
  });
}

// execFile seqob-cli xsubas-htlc-spend-status and parse its JSON. READ-ONLY: never moves value. This is the
// AUTHORITATIVE chain-truth oracle for the payer leg-bridge's recoup/refund decision — it REPLACES the racy
// persisted s.refunded intent flag with the on-chain fate of the LSP's OWN funded BTC HTLC. It returns the
// normalized classification the pure driver (stepPayerLn) keys on:
//   { status:'unspent'|'spent_claim'|'spent_refund'|'uncertain', preimage? }
// The seqdex CLI FAILS CLOSED on an unresolvable read (exits NON-ZERO), so an exec error REJECTS here; callers
// treat a rejection as 'uncertain' (fail closed) — observe surfaces spendStatus:'uncertain' (=> stepPayerLn
// waits, neither recoup nor refund), and runPayerRefundOnce lets the throw propagate (no broadcast on
// uncertainty). H is read from the redeem script by the CLI (HashFromHTLCRedeemScript), so no -hash is passed.
function xhtlcSpendStatus({ rpc, wallet, chain, txid, vout, redeem }) {
  return new Promise((resolve, reject) => {
    if (!rpc || !txid || !redeem) return reject(new Error('xsubas-htlc-spend-status needs btc-rpc + txid + redeem-script'));
    const args = ['xsubas-htlc-spend-status', '-btc-rpc', rpc, '-txid', String(txid), '-vout', String(vout ?? 0),
      '-redeem-script', String(redeem), '-btc-chain', String(chain || CFG.subasBtcChain)];
    if (wallet) args.push('-btc-wallet', String(wallet));
    execFile(CFG.seqobCli, args, { timeout: STATUS_RPC_TIMEOUT_MS + 8000, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return reject(new Error(`xsubas-htlc-spend-status: ${scrubDetail(err.message)}`));   // fail closed -> caller treats as uncertain
      let o; try { o = JSON.parse(stdout); } catch { return reject(new Error('xsubas-htlc-spend-status: bad JSON')); }
      // Normalize the seqdex label (UNSPENT|SPENT_VIA_CLAIM|SPENT_VIA_REFUND) to the driver's chain-fact token.
      const map = { UNSPENT: 'unspent', SPENT_VIA_CLAIM: 'spent_claim', SPENT_VIA_REFUND: 'spent_refund' };
      const status = map[String(o && o.status)] || 'uncertain';
      const preimage = (o && o.preimage && /^[0-9a-f]{64}$/i.test(o.preimage)) ? String(o.preimage).toLowerCase() : null;
      // BURIAL DEPTH of the spender (0 when unspent / mempool / uncertain, or the spender's confirmation count
      // when spent). stepPayerLn keys the reorg-aware "a refund is terminal only once BURIED" decision on this:
      // a shallow (0-conf) refund can be replaced by a conflicting maker claim, so the hold stays alive until it
      // buries. Fail-safe to 0 on an absent/non-finite/negative field (SHALLOW => keep watching, never release).
      const rawConfs = Number(o && o.spender_confirmations);
      const spendConfs = (Number.isFinite(rawConfs) && rawConfs > 0) ? rawConfs : 0;
      resolve({ status, preimage, spendConfs, raw: o });
    });
  });
}

// Build the planSettlement match from a bridged-take body (ONE source of truth with the wallet:
// bridge-driver.matchFromTake). Throws on a malformed body so the dispatch fails closed.
function buildBridgeMatchFromBody(body) {
  return matchFromTake({
    asset: resolveAsset(body.asset), side: body.side,
    payRail: body.payRail, recvRail: body.recvRail,
    makerBtcRail: body.maker_btc_rail, makerAssetRail: body.maker_asset_rail,
    takerAssetInbound: !!body.taker_asset_inbound, takerBtcInbound: !!body.taker_btc_inbound,
  });
}

// The per-leg amount (the bound on every LSP front) from the body: btc leg = sats, asset leg = atoms.
function bridgeLegAmount(body, leg) {
  return leg.unit === 'btc' ? Number(body.btc_sats || 0) : Number(body.asset_atoms || 0);
}

// The ACTUAL committed facts of the taker's incoming hold on H, read from the LSP's OWN BTC-LN node
// (VERIFY-NOT-TRUST — never a requested/advertised value): the live BTC tip, the earliest-lapsing
// incoming HTLC's absolute CLTV, and the SUMMED held sats across the incoming HTLCs on H (holdinvoice
// marks HELD on the FIRST HTLC regardless of amount, so the sum — not the hold state — is what a front
// or fund may be sized against). Shared by the asset-front hold gate (F0/F1) and the BTC-branch payer
// fund gate (B0/B2/B3). Any unreadable value comes back NaN, and BOTH callers fail closed on NaN.
async function readPayerHoldFacts(lspRpc, hashH) {
  let btcTip = NaN, incomingHtlcExpiry = NaN, heldSat = NaN;
  try {
    const gi = await lnrpc('getinfo', [], lspRpc, SIGNER_RPC_TIMEOUT_MS);
    btcTip = Number(gi && gi.blockheight);
    const lh = await lnrpc('listhtlcs', [], lspRpc, SIGNER_RPC_TIMEOUT_MS);
    const mine = ((lh && lh.htlcs) || []).filter((x) => String(x.payment_hash || '').toLowerCase() === String(hashH).toLowerCase()
      && x.direction === 'in' && Number.isFinite(Number(x.expiry)));
    if (mine.length) {
      incomingHtlcExpiry = Math.min(...mine.map((x) => Number(x.expiry)));   // the earliest-lapsing incoming HTLC governs settleability
      // SUM the taker's incoming HTLCs on H. CLN's amount lives on amount_msat (msat, number or
      // "..msat" string) or msatoshi -> convert to sats.
      heldSat = mine.reduce((acc, x) => acc + Math.floor(Number(String(x.amount_msat ?? x.msatoshi ?? 0).toString().replace(/msat$/i, '')) / 1000), 0);
    }
  } catch { /* unreadable -> NaN -> the caller fails closed / re-drives */ }
  return { btcTip, incomingHtlcExpiry, heldSat };
}

// Build the LIVE io the pure driver runs against. observe + provisionInbound + legAmountSat are FULLY
// wired to existing primitives. The value-moving actions compose the EXISTING audited primitives
// (lnrpc pay/settle + the xsubas-* HTLC CLIs) and read the per-leg handshake data (H, the counterparty
// invoice/HTLC terms, the LSP keys) from `job.legState`, which prepareBridgeLegs populates. Every value
// move FAILS CLOSED when its handshake data is absent, so an incomplete setup can only STALL, never
// mis-front — the same discipline nextBridgeStep enforces. The maker-side lift that fills the maker end
// of legState is the E2E-completion boundary (a LIVE maker, which this environment does not run).
function makeBridgeIo({ match, body, job }) {
  const st = (unit) => (job.legState && job.legState[unit]) || null;
  // The LSP's OWN BTC-LN node — it pays the taker's hold on H from here. Prefer the configured bridge/mixed
  // node (MIXED_BTC_RPC = the LSP's btc-taker) over a body-named node, and never a bare 'lightning-rpc'.
  const lspRpc = CFG.mixedBtcRpc || (targetFor('btc', null, body.btc_node_key || null).rpc);
  return {
    sleep, log: (...a) => console.error('[bridge]', ...a),
    legAmountSat: (leg) => bridgeLegAmount(body, leg),
    // FRONTED: this job delivered the asset from LSP inventory instead of funding a BTC
    // HTLC, so stepPayerLn must recoup by settling the hold once the taker claims rather
    // than by reading a BTC HTLC that does not exist. assetRefundHeight is that leg's
    // T_seq, so an unclaimed front can be reclaimed on its refund branch.
    // READ THE LIVE JOB, NOT THIS CLOSURE'S COPY.
    //
    // setJob replaces a job with a SPREAD CLONE ({...jobs.get(id), ...}), so a hook
    // that closes over the object captured at io-construction can diverge from the one
    // the rest of the system updates. That is not theoretical: the driver reported
    // `fronted=false` and kept re-entering fund-onchain while the persisted job plainly
    // read `bridge_front.armed: true`, with the fronted leg already claimed. The front
    // was never recouped because the core was asked about a stale object.
    //
    // Look the job up by id each time and fall back to the captured reference only if
    // it has been removed from the store.
    isFronted: () => { const j = (job.job_id && jobs.get(job.job_id)) || job; return !!(j.bridge_front && j.bridge_front.armed); },
    assetRefundHeight: () => { const j = (job.job_id && jobs.get(job.job_id)) || job; return Number((j.bridge_front && j.bridge_front.t_seq) || 0); },
    // W2(a): the driver flips this synchronously at its start / stop; /bridge/asset gates the taker's asset
    // hand-off on it (bridgeAssetHandoffAdmissible) rather than the lagging job.status.
    setDriverLive: (v) => { job._driverLive = !!v; },

    // JIT inbound BEFORE any lock: an LN receiver with no inbound cannot receive. Fully wired to the
    // existing non-custodial provisionInbound (asset leg). A BTC-LN receive JIT would use the BTC
    // channel path; not exercised here (the common cross is asset-LN receive).
    provisionInbound: async (leg) => {
      if (leg.unit !== 'asset') return;   // only an asset LN receiver is JIT-provisioned via SUBAS_LP today
      await provisionInbound({ nodeKey: body.node_key, assetId: resolveAsset(body.asset), amount: Number(body.asset_atoms) || 0 });
    },

    // NATIVE leg (LSP not in its value path): observe its lock so the crossed leg's front can gate on it.
    // The native leg settles taker<->maker on the existing path; here we only watch its on-chain/LN lock.
    startNative: async () => { /* the existing native path (offer lift) drives it; nothing to kick from here */ },
    observeNativeLocked: async (leg) => {
      const s = st(leg.unit);
      if (!s) return false;
      if (s.onchain && s.onchain.txid) {   // native on-chain HTLC funded == locked
        // FUND-SAFETY (review Finding 4): the whole-swap atomicity gate opens on THIS leg being locked, so
        // BIND it — don't front on merely "some funded UTXO exists" at the taker-supplied txid:vout. Verify
        // the funded output carries the AGREED asset id and pays AT LEAST the AGREED amount (from the offer
        // terms the maker signed, NOT the taker's self-reported leg). A mismatch — or an unreadable observe —
        // reports NOT locked, so the LSP never fronts against a bogus / underfunded / wrong-asset leg. When
        // the expected asset/amount are absent (an unwired shape) it degrades to the funded check, so it can
        // never falsely stall a correct front.
        try {
          const o = await xhtlcObserve({ rpc: s.onchainRpc, wallet: s.onchainWallet, txid: s.onchain.txid, vout: s.onchain.vout });
          if (!o.funded) return false;
          if (s.seqAmount != null && Number(s.seqAmount) > 0 && Number(o.amount || 0) < Number(s.seqAmount)) return false;
          if (s.seqAsset && o.asset_id && String(o.asset_id).toLowerCase() !== String(s.seqAsset).toLowerCase()) return false;
          return true;
        } catch { return false; }
      }
      if (s.lnRpc && s.hashH) {              // native LN payment held == locked
        try { const l = await lnrpc('holdinvoicelookup', [s.hashH], s.lnRpc, SIGNER_RPC_TIMEOUT_MS); return l.state === 'accepted' || l.state === 'settled'; }
        catch { return false; }
      }
      return false;
    },

    // CROSSED leg: OBSERVE the two ends for nextBridgeStep. Read-only, composes holdinvoicelookup
    // (the LN end) + xhtlc-observe (the on-chain end) + the HTLC terms the LSP itself set/verified.
    observe: async (leg) => {
      const s = st(leg.unit) || {};
      let ln = { registered: false, held: false, settled: false, preimage: null, expiryBlocks: s.lnExpiryBlocks };
      let recvReady, crossFund = false, relayPending = false;
      if (leg.lnSide === 'receiver') {
        // RECEIVER leg: the LSP PAYS the taker's hold on H out of its OWN node. The LN state is that
        // outgoing pay, captured by frontLn (a successful pay to a hold invoice returns P once the taker
        // settles). There is no hold at the LSP to look up, and the taker's node is self-custody.
        ln = { registered: !!s.frontAttempted, held: false, settled: !!s.frontPreimage,
          preimage: s.frontPreimage || null, expiryBlocks: s.lnExpiryBlocks };
        // W2 FRONT-BEFORE-FUND — the front is gated on the taker being HOLD-READY: it has registered its
        // BTC-LN hold on H and handed its recv_node_id (via POST /bridge/front), recorded as s.recvNodeId.
        // Until then recvReady:false withholds the front in nextBridgeStep (no-loss; nothing paid into a
        // void hold). frontLn itself also fails closed without recvNodeId — this just avoids the spin.
        recvReady = !!s.recvNodeId;
      } else if (leg.lnSide === 'payer' && s.hashH) {
        // PAYER leg (buy-btcln-assetchain): the LSP ISSUED a BTC-LN hold on the taker's H at its OWN node
        // (POST /bridge/hold) and the taker PAID it, so it lands HELD at the LSP node — NOT the taker's. Point
        // s.lnRpc at the LSP's own node so holdinvoicelookup (and the whole-swap lock oracle) read the ACTUAL
        // held state. Also surface the hold's remaining life in BTC blocks (from the ACTUAL committed incoming
        // HTLC via listhtlcs) as ln.expiryBlocks, so stepPayerLn's holdBuffer check has a real bound.
        // B — FUND-BEFORE-LOCK: this is the taker-holds-P payer bridge, so mark the leg crossFund so
        // nextBridgeStep funds the maker BTC HTLC the instant the hold is HELD (the asset leg locks only AFTER
        // that fund + the XcBtcLegFunded relay) rather than deadlocking on the swapLocked whole-swap gate.
        crossFund = true;
        // B — RESUMABLE RELAY: the BTC HTLC is FUNDED (s.htlc) but the maker's asset-leg lock/relay is not yet
        // complete (!s.forwardRelayDone). Surface relayPending so nextBridgeStep re-drives the (idempotent)
        // fund-onchain action to complete the relay, instead of 'wait'-ing forever after a one-shot maker-reply
        // timeout / an LSP restart — a funded payer leg must never be stranded.
        relayPending = !!(s.htlc && !s.forwardRelayDone);
        s.lnRpc = lspRpc;
        try {
          const l = await lnrpc('holdinvoicelookup', [s.hashH], lspRpc, SIGNER_RPC_TIMEOUT_MS);
          let expiryBlocks = s.lnExpiryBlocks;
          try {
            const gi = await lnrpc('getinfo', [], lspRpc, SIGNER_RPC_TIMEOUT_MS);
            const lh = await lnrpc('listhtlcs', [], lspRpc, SIGNER_RPC_TIMEOUT_MS);
            const mine = ((lh && lh.htlcs) || []).filter((x) => String(x.payment_hash || '').toLowerCase() === String(s.hashH).toLowerCase()
              && x.direction === 'in' && Number.isFinite(Number(x.expiry)));
            if (mine.length && Number.isFinite(Number(gi && gi.blockheight)))
              expiryBlocks = Math.min(...mine.map((x) => Number(x.expiry))) - Number(gi.blockheight);
          } catch { /* leave expiryBlocks as the recorded default (Infinity if unset) -> holdBuffer skipped, checkPayerFundGate is authoritative */ }
          ln = { registered: !!l.state, held: l.state === 'accepted', settled: l.state === 'settled',
            preimage: (l.payment_preimage || l.preimage || null), expiryBlocks };
        } catch { /* node momentarily unreadable -> treat as not-yet; the driver just re-observes */ }
      }
      let tip = s.tip || 0, onchain = null;
      if (s.htlc && s.htlc.txid) {
        try {
          const o = await xhtlcObserve({ rpc: s.onchainRpc, wallet: s.onchainWallet, txid: s.htlc.txid, vout: s.htlc.vout, hashH: s.hashH, redeem: s.htlc.script });
          tip = (typeof o.tip === 'number') ? o.tip : tip;
          // FUND-SAFETY: lockedToLsp is TRUE only when the handshake PARSED claim==LSP on H (verifiedClaimLsp)
          // AND xhtlc-observe confirms the funded output pays P2SH(this redeemScript) (script_bound). Either
          // missing -> false -> leg-bridge fails closed and the LSP never fronts. (A maker HTLC we funded
          // ourselves — payer leg — is trusted via lockedTo:'receiver' as before.)
          const lspBound = s.htlc.lockedTo === 'lsp' && !!s.verifiedClaimLsp && o.script_bound === true;
          onchain = { funded: !!o.funded, amountSat: Number(o.amount || 0), cltv: s.htlc.cltv,
            confs: Number(o.confirmations || 0),   // fed to leg-bridge's minRecoupConf gate (no fronting a 0-conf, RBF-able recoup target)
            lockedToLsp: lspBound, lockedToReceiver: s.htlc.lockedTo === 'receiver',
            spent: !!o.spent };
          // payer leg: P is read from the receiver's on-chain claim witness -> feed it to the core.
          if (o.preimage && !ln.preimage) ln.preimage = o.preimage;
        } catch { /* observe hiccup -> re-observe next tick */ }
      } else if (s.tipRpc) {
        try { const o = await xhtlcObserve({ rpc: s.tipRpc, txid: s.tipProbeTxid || '0'.repeat(64), vout: 0 }); if (typeof o.tip === 'number') tip = o.tip; } catch {}
      }
      // FRONTED JOB: there is no BTC HTLC, so P has only one source — the taker's claim of
      // the asset leg WE funded. Read it, and the Sequentia tip alongside, so stepPayerLn
      // can settle our hold on the claim and reclaim the leg after T_seq if it never comes.
      // Without this the observation carries no P at all and the front is never recouped.
      let assetTip = 0;
      if (job.bridge_front && job.bridge_front.armed) {
        const fsa = (job.legState && job.legState.asset) || {};
        if (fsa.onchain && fsa.onchain.txid) {
          try {
            const ao = await xhtlcObserve({ rpc: CFG.seqRpc, txid: fsa.onchain.txid, vout: fsa.onchain.vout || 0,
              hashH: s.hashH, redeem: fsa.onchain.redeem });
            if (typeof ao.tip === 'number') assetTip = ao.tip;
            if (ao && ao.preimage && /^[0-9a-f]{64}$/i.test(ao.preimage) && !ln.preimage) {
              ln.preimage = String(ao.preimage).toLowerCase();
              console.error('[bridge] fronted asset leg CLAIMED by the taker — P read on-chain; settling our held invoice');
            } else if (ao && ao.spent && !ao.preimage) {
              console.error('[bridge] fronted asset leg is spent but no P could be read from the spend — cannot settle the hold yet');
            }
          } catch (e) { console.error('[bridge] fronted asset-leg observe failed (no P this tick):', scrubDetail(String((e && e.message) || e))); }
        }
      }
      // CHAIN-TRUTH SPEND CLASSIFICATION (payer leg): fetch the AUTHORITATIVE on-chain fate of the LSP's OWN
      // funded BTC HTLC via the seqdex classifier and surface it as obs.onchain.spendStatus. stepPayerLn keys
      // the recoup-vs-refund-vs-release decision ENTIRELY on this chain fact — NEVER on the racy persisted
      // s.refunded intent. A 'spent_claim' ALSO yields P (the maker's claim witness) — merge it as a P source.
      // Any classifier failure (exec non-zero on an UNCERTAIN fate, or an unreadable node) => 'uncertain', so
      // stepPayerLn fails closed (neither recoup nor refund until the read is definitive). Read against the
      // LSP's OWN BTC node/wallet — the same node it funds + refunds the HTLC on (CFG.subasBtc*).
      if (leg.lnSide === 'payer' && onchain && s.htlc && s.htlc.txid) {
        try {
          const ss = await xhtlcSpendStatus({ rpc: CFG.subasBtcRpc, wallet: CFG.subasBtcWallet, chain: CFG.subasBtcChain, txid: s.htlc.txid, vout: s.htlc.vout, redeem: s.htlc.script });
          onchain.spendStatus = ss.status;   // 'unspent'|'spent_claim'|'spent_refund'|'uncertain'
          onchain.spendConfs = ss.spendConfs; // spender BURIAL DEPTH — makes the REFUND-terminal decision reorg-aware (a shallow refund is NOT terminal; a conflicting claim can still swap in)
          if (ss.preimage && !ln.preimage) ln.preimage = ss.preimage;   // spent_claim reveals P (the maker's claim witness)
        } catch { onchain.spendStatus = 'uncertain'; onchain.spendConfs = 0; }   // fail closed: unreadable classifier => neither recoup nor release (confs immaterial when uncertain)
      }
      // B — PAYER-bridge PRIMARY P source. The TAKER claims the maker's asset HTLC (locked to the taker on H)
      // with P, revealing it on Sequentia — normally BEFORE the maker claims our BTC HTLC. Read that claim's
      // witness so the driver can recoup-settle the held LN as soon as P is public, not only off the maker's
      // BTC-HTLC spend (the backstop above). The maker's asset leg is recorded on the ASSET leg state
      // (sa.onchain) by fundOnchain after the XcBtcLegFunded relay. Best-effort: an unreadable claim just
      // leaves the backstop in force. Only for a crossFund payer leg with no P yet learned.
      if (crossFund && !ln.preimage) {
        const saP = st('asset') || {};
        if (saP.onchain && saP.onchain.txid) {
          try {
            const ao = await xhtlcObserve({ rpc: CFG.seqRpc, txid: saP.onchain.txid, vout: saP.onchain.vout || 0, hashH: s.hashH, redeem: saP.onchain.redeem });
            if (ao && ao.preimage && /^[0-9a-f]{64}$/i.test(ao.preimage)) ln.preimage = String(ao.preimage).toLowerCase();
          } catch { /* asset-leg observe hiccup -> rely on the BTC HTLC spend backstop this tick */ }
        }
      }
      // W1 (front-time) — attach the cross-leg LOCKTIME inputs so nextBridgeStep re-checks the wall-clock
      // ordering against the LIVE tip AT FRONT TIME (and on every resume tick), not only at handshake. Only
      // the reverse-cross BTC receiver leg has a taker asset-HTLC to relate to: its refund height T_seq is
      // on the ASSET leg state (or bridge_terms), and the maker BTC-HTLC refund height T_btc is oc.cltv on
      // THIS leg with the live BTC tip above. Read the LIVE seq tip here so a job whose BTC tip has drifted
      // since handshake is refused when the driver next tries to front. FAIL CLOSED: if the asset refund
      // height or the live seq tip is unreadable, feed the gate NaN so it refuses (never front on an
      // unverifiable ordering). Absent for every other shape -> the front path is byte-identical to before.
      let crossLock, publicP;
      if (leg.lnSide === 'receiver' && leg.unit === 'btc' && onchain) {
        const sa = st('asset') || {};
        const seqRefundHeight = Number(sa.seqLocktime ?? (job.bridge_terms && job.bridge_terms.seq_locktime));
        let seqTip = NaN;
        try { const so = await xhtlcObserve({ rpc: CFG.seqRpc, txid: '0'.repeat(64), vout: 0 }); seqTip = Number(so && so.tip); }
        catch { /* seq node momentarily unreadable -> seqTip stays NaN -> the gate fails closed (no front) */ }
        // FRONT-TIME re-check (against the live BTC + seq tips) — the gate derives the taker's required front-HTLC
        // survival from T_seq itself (requiredTakerHold), so a BTC tip that drifted toward a short/self-traded
        // T_btc now fails closed at front time too (not just handshake). Just the two cross-leg heights are needed.
        crossLock = { seqTip, seqRefundHeight };
        // W2(b) — surface a top-level PUBLIC preimage P so the front-time locktime gate can ALLOW a front that
        // is IMMEDIATELY recoupable (P known, recoup HTLC still unspent -> front + claim, zero exposure) rather
        // than STRAND a taker whose asset was already relayed + claimed. P is public once the maker has claimed
        // the taker's RELAYED asset leg; the authoritative source is that on-chain claim's witness (a
        // non-cooperative maker may skip the courtesy XcSecretRevealed). Prefer any P already learned (the front
        // itself, or the relay courtesy), else read the asset leg's spend. Best-effort: an unreadable P just
        // leaves the gate's fail-closed path in force (no front) — never a false "P public".
        const learned = (ln && ln.preimage) || (typeof job.relay_preimage === 'string' && /^[0-9a-f]{64}$/i.test(job.relay_preimage) ? job.relay_preimage : null);
        if (learned && /^[0-9a-f]{64}$/i.test(learned)) publicP = String(learned).toLowerCase();
        else if (sa.onchain && sa.onchain.txid) {
          try {
            const ao = await xhtlcObserve({ rpc: CFG.seqRpc, txid: sa.onchain.txid, vout: sa.onchain.vout || 0, hashH: s.hashH, redeem: sa.onchain.redeem });
            if (ao && ao.preimage && /^[0-9a-f]{64}$/i.test(ao.preimage)) publicP = String(ao.preimage).toLowerCase();
          } catch { /* asset-leg observe hiccup -> no public P this tick -> gate stays fail-closed */ }
        }
        // W2 taker-liveness: surface the PUBLIC preimage (the maker's on-chain asset claim, or its courtesy
        // reveal) on the job so GET /swap/<id> hands P to the TAKER. P is on-chain-public once the maker
        // claims, so this leaks nothing — it just lets the taker settle its already-fronted hold even when a
        // non-cooperative maker skips the courtesy reveal. Persist once; the taker verifies sha256(P)==H itself.
        if (publicP && job.public_preimage !== publicP) { job.public_preimage = publicP; persistJobs(); }
      }
      const base = (recvReady !== undefined) ? { tip, onchain, ln, recvReady } : { tip, onchain, ln };
      if (assetTip) base.assetTip = assetTip;   // fronted job: T_seq is a SEQUENTIA height, so it is compared against the Sequentia tip
      if (crossFund) base.crossFund = true;   // B: fund-before-lock — nextBridgeStep funds once the hold is HELD, skipping the swapLocked deadlock
      if (relayPending) base.relayPending = true;   // B: fund-before-lock — re-drive the idempotent relay until the maker's asset leg is locked + relayed (resumable)
      // C — persisted on-chain FACT for the payer leg's transient-outage / reorg-eviction guard, so a momentary
      // null on-chain read (bitcoind hiccup) or a reorg-evicted funding over a KNOWN-funded HTLC WAITS instead of
      // fail-closing / re-funding. (The terminal-after-refund + no-double-dip decision is NO LONGER driven by a
      // surfaced s.refunded intent — it is derived from obs.onchain.spendStatus, chain truth. s.refunded survives
      // on the leg state purely as runPayerRefundOnce's broadcast-dedup hint and is intentionally NOT surfaced.)
      if (s.htlc && s.htlc.txid) base.onchainKnownFunded = true;   // this leg's BTC HTLC is funded per persisted state
      return crossLock ? { ...base, crossLock, ...(publicP ? { preimage: publicP } : {}) } : base;
    },

    // --- value-moving actions: compose the EXISTING primitives; FAIL CLOSED on missing handshake data ---
    // receiver leg: pay the receiver's hold invoice on H (this reveals P once they settle).
    frontLn: (leg) => {
      // ONE front per hash at a time (TOCTOU guard). Two concurrent entries — a scheduler
      // tick racing a re-observe — could both pass the adopt-prior check below before
      // either's sendpay is indexed, and double-pay the taker's hold. The second caller
      // awaits the first's promise instead of issuing its own pay.
      const _fk = String(((st(leg.unit) || {}).hashH) || ('unit:' + (leg && leg.unit)));
      if (_frontInFlight.has(_fk)) return _frontInFlight.get(_fk);
      const _run = (async () => {
      const s = st(leg.unit);
      if (!s || !s.recvNodeId || !s.hashH || !(s.amountSat > 0)) throw new Error('front-ln blocked: taker node id / H / amount not established yet — fail closed (no LN fronted)');
      s.frontAttempted = true; persistJobs();

      // AN ASSET LEG IS FRONTED OVER THE ASSET NODE, IN THAT ASSET.
      //
      // Everything below this branch routes on the BTC node in bitcoin, which is right for
      // the BTC leg and meaningless for an asset one. This is the shape where the taker
      // pays BTC on-chain and wants the asset over Lightning: we deliver the asset by
      // paying a bare-hash hold on H from our own asset node, and waitsendpay hands back P
      // the instant the taker takes it — which is exactly what recoup-claim then spends the
      // taker's on-chain BTC HTLC with. Same front-then-recoup shape as the BTC receiver
      // bridge, one leg over.
      //
      // The amount is ASSET ATOMS here, not sats: legState carries the leg's own unit, and
      // CLN counts an asset payment in that asset's smallest unit as msat.
      if (leg.unit !== 'btc') {
        const assetId = s.assetId || job.asset || (job.legState && job.legState.asset && job.legState.asset.seqAsset);
        if (!assetId) throw new Error('front-ln blocked (asset leg): no asset id on the leg — fail closed, nothing fronted');
        if (s.frontPreimage) return;                    // already delivered; idempotent across a re-drive
        const P = await payAssetHoldByHash({
          rpc: CFG.subasLpRpc || CFG.hostedAssetRpc, assetId,
          destNodeId: s.recvNodeId, amountMsat: s.amountSat * 1000,
          hashH: s.hashH, finalCltv: Number(s.lnExpiryBlocks) || undefined,
        });
        s.frontPreimage = P;
        if (s.frontHeld !== true) { s.frontHeld = true; if (job.status === 'confirming') job.status = 'fronted'; }
        persistJobs();
        return;
      }
      const amtMsat = s.amountSat * 1000;
      const adoptP = (p) => { if (p && /^[0-9a-f]{64}$/i.test(String(p))) { s.frontPreimage = String(p).toLowerCase(); persistJobs(); return true; } return false; };
      // W2 FRONT-BEFORE-FUND — mark the front CONFIRMED (committed toward the taker's hold on H) so the
      // taker can learn it (GET /swap/<id> status 'fronted') and ONLY THEN fund + relay its asset. This is
      // the gate /bridge/asset checks (bridgeFrontConfirmed): the taker never exposes its asset before the
      // LSP has actually paid. Set on any live/settled pay on H — a committed sendpay, an adopted prior
      // pending pay, or an already-complete one. Idempotent; persisted before waitsendpay blocks.
      const markFronted = () => { if (s.frontHeld !== true) { s.frontHeld = true; if (job.status === 'confirming') job.status = 'fronted'; persistJobs(); } };
      // FUND-SAFETY (idempotent front across a resume — review Finding 5): observe reports ln.held:false for
      // this receiver leg, so the state machine relies on the in-process waitsendpay below. On a restart
      // mid-front (frontAttempted persisted, frontPreimage not yet), re-entering here must NOT issue a
      // duplicate sendpay CLN may reject — that would leave us paid but unable to re-learn P and recoup.
      // So ADOPT any prior attempt on H first: a COMPLETE pay already carries P; a PENDING pay is in flight,
      // so waitsendpay blocks for the taker to settle it. Only a genuine no-pay funds a fresh sendpay.
      // paymentStatusForHash THROWS if the node is unreadable, so we never re-pay on an uncertain "no pay".
      const prior = await paymentStatusForHash(lspRpc, s.hashH);
      if (prior.preimage) { markFronted(); adoptP(prior.preimage); return; }
      if (prior.pending) { markFronted(); const w = await lnrpc('waitsendpay', [String(s.hashH)], lspRpc, CFG.mixedTimeoutMs); adoptP(w && (w.payment_preimage || w.preimage)); return; }
      // W1-MINT — COUPLE the front HTLC's minted expiry to an ABSOLUTE Bitcoin height at PAY time, NOT the stale
      // handshake delta. getroute's final-cltv is a DELTA from the PAY-time tip, so minting with the
      // handshake-sized s.frontMinFinalCltv would land the incoming HTLC's absolute expiry at payTip + staleDelta,
      // which FLOATS UP as the BTC tip advances between handshake and pay: it could OVERSHOOT T_btc - claimMargin
      // (the maker refunds its BTC before the LSP recoups with P = full-front loss) or, if stale-short, die before
      // T_seq (the maker waits it out, then reveals P = taker's dead hold, asset gone). So re-read the LIVE BTC +
      // SEQ tips HERE and compute the mint target fresh: frontHtlcMintTarget pins the absolute expiry to
      // H = T_btc - claimMargin (LSP always recoups) and returns the getroute DELTA = H - payTip so the minted
      // expiry == H EXACTLY, independent of later drift. It re-runs the SAME locktime gate at the live tip
      // (gated == minted by construction) and FAILS CLOSED if T_btc has drifted so the window is empty (H no
      // longer covers T_seq under conservative-fast BTC). Fail closed = no front; in FRONT-BEFORE-FUND the taker
      // has exposed nothing, so it is a no-loss terminal (falls back to native). s.frontMinFinalCltv stays an
      // EARLY handshake reject only — it is NEVER the minted value now. The taker independently re-verifies the
      // ACTUAL minted incoming-HTLC expiry against T_seq (swap.js step-4.5 via listhtlcs), backstopping this.
      const seqLegForMint = st('asset') || {};
      const tSeqForMint = Number(seqLegForMint.seqLocktime ?? (job.bridge_terms && job.bridge_terms.seq_locktime));
      const tBtcForMint = Number(s.htlc && s.htlc.cltv);
      let payBtcTip = NaN, paySeqTip = NaN;
      try { const bo = await xhtlcObserve({ rpc: CFG.subasBtcRpc, wallet: CFG.subasBtcWallet, txid: s.htlc.txid, vout: s.htlc.vout }); payBtcTip = Number(bo && bo.tip); } catch { /* unreadable BTC tip -> NaN -> mint target fails closed (no front) */ }
      try { const so = await xhtlcObserve({ rpc: CFG.seqRpc, txid: '0'.repeat(64), vout: 0 }); paySeqTip = Number(so && so.tip); } catch { /* unreadable SEQ tip -> NaN -> mint target fails closed (no front) */ }
      const mint = frontHtlcMintTarget({ btcTip: payBtcTip, btcRefundHeight: tBtcForMint, seqTip: paySeqTip, seqRefundHeight: tSeqForMint });
      if (!mint.ok) throw new Error(`front-ln blocked (fail closed, no LN fronted): ${mint.reason}`);
      // VERIFY-NOT-TRUST the ACTUAL committed final-hop CLTV — never the intended delta. frontHtlcMintTarget
      // pins the INTENDED absolute expiry to H = T_btc - claimMargin, but it computed its delta against
      // BITCOIND's tip (payBtcTip). getroute/sendpay run on the CLN node and commit the final-hop HTLC's
      // absolute expiry as (the CLN node's OWN blockheight) + (the route's final-hop delay). Two ways the
      // ACTUAL minted expiry drifts off H even after a clean mint: (i) CHAIN-VIEW SKEW — if CLN's height leads
      // bitcoind's by δ, a delta off payBtcTip lands the real expiry at H + δ, which for δ>0 overshoots
      // T_btc - claimMargin so the LSP can't recoup (a maker/self-trader waits past T_btc, refunds its BTC,
      // THEN settles the still-live front with P = full-front loss); (ii) ROUTE PADDING — getroute may pad the
      // final delay (shadow-routing / recipient min_final_cltv) above what we asked, independently overshooting.
      // FIX: (1) base the getroute DELTA on CLN's OWN blockheight (the value it adds the final delay to), so a
      // clean route lands the ACTUAL expiry at H in CLN's view irrespective of δ; (2) AFTER getroute, BEFORE
      // sendpay, re-derive the ACTUAL absolute expiry from CLN's OWN tip + the route's OWN final-hop delay and
      // require it inside [T_seq cover, T_btc - claimMargin] (verifyFrontRouteExpiry) — fail closed on any
      // overshoot. Front-before-fund => a fail-closed here exposes nothing (native fallback). The taker
      // independently verifies the ACTUAL LOWER bound via listhtlcs (swap.js step-4.5); this is the LSP-side
      // ACTUAL UPPER bound, so the minted HTLC is verified on BOTH bounds off ACTUAL values by the party each protects.
      let clnBlockheight = NaN;
      try { const gi = await lnrpc('getinfo', [], lspRpc, SIGNER_RPC_TIMEOUT_MS); clnBlockheight = Number(gi && gi.blockheight); } catch { /* unreadable CLN tip -> NaN -> fails closed just below */ }
      if (!Number.isFinite(clnBlockheight)) throw new Error('front-ln blocked (fail closed, no LN fronted): the CLN node blockheight is unreadable — cannot verify the actual committed front-HTLC expiry');
      // The getroute DELTA that lands the ACTUAL absolute expiry at H in the CLN node's OWN view (the base
      // getroute adds the final delay to), NOT bitcoind's — so chain-view skew δ cannot float the real expiry.
      const finalCltv = mint.absoluteExpiryHeight - clnBlockheight;
      if (!Number.isFinite(finalCltv) || finalCltv <= 0) throw new Error(`front-ln blocked (fail closed, no LN fronted): degenerate final-CLTV delta ${finalCltv} (H ${mint.absoluteExpiryHeight} <= CLN tip ${clnBlockheight})`);
      // The seqln holdinvoice has NO bolt11 — pay it by BARE HASH: route to the taker's node, sendpay keyed
      // on H, and waitsendpay BLOCKS until the taker settles the hold with P and returns it. That returned P
      // is exactly how the LSP learns the preimage to recoup — and, being a hold, the payment stays in-flight
      // (the taker paid nothing until it settles), so this is a true front, not a fire-and-forget.
      const route = await lnrpc('getroute', [String(s.recvNodeId), String(amtMsat), '10', String(finalCltv)], lspRpc, SIGNER_RPC_TIMEOUT_MS);
      if (!route || !Array.isArray(route.route) || !route.route.length) throw new Error('front-ln: no route to the taker node — fail closed');
      // Re-read the ACTUAL final-hop CLTV the route WILL commit (its own last-hop delay) and verify it against
      // reality on BOTH bounds BEFORE any value moves. This — not the intended delta — is what actually bounds
      // the LSP's recoup and the taker's hold; a skew/padding overshoot fails closed here, no LN fronted.
      const actualDelay = Number(route.route[route.route.length - 1] && route.route[route.route.length - 1].delay);
      const routeCheck = verifyFrontRouteExpiry({ clnBlockheight, actualDelay, tSeqCoverHeight: mint.tSeqCoverHeight, absoluteExpiryHeight: mint.absoluteExpiryHeight });
      if (!routeCheck.ok) throw new Error(`front-ln blocked (fail closed, no LN fronted): ${routeCheck.reason}`);
      await preapprovePayment(lspRpc, { destination: String(s.recvNodeId), paymentHash: String(s.hashH), amountMsat: amtMsat });
      await lnrpc('sendpay', [JSON.stringify(route.route), String(s.hashH)], lspRpc, SIGNER_RPC_TIMEOUT_MS);
      // sendpay has committed the HTLC toward the taker's hold (it now shows as pending) — the front is live.
      // Mark it CONFIRMED before waitsendpay blocks, so the taker sees 'fronted' and may safely fund its asset.
      markFronted();
      const w = await lnrpc('waitsendpay', [String(s.hashH)], lspRpc, CFG.mixedTimeoutMs);
      adoptP(w && (w.payment_preimage || w.preimage));
      })();
      _frontInFlight.set(_fk, _run);
      _run.finally(() => _frontInFlight.delete(_fk)).catch(() => {});
      return _run;
    },
    // payer leg (PAYER BRIDGE, fund-before-lock): (1) fund the maker's on-chain BTC HTLC (claim=maker w/ P,
    // refund=LSP), then (2) DRIVE the FORWARD maker — send XcBtcLegFunded, receive+VERIFY its XcSeqLegLocked
    // asset leg (claim=the REAL taker on H) and record it so the taker self-claims. Both halves are idempotent
    // (fund once on s.htlc; relay once on s.forwardRelayDone), so a re-entry never double-funds or double-relays.
    // Every half FAILS CLOSED on the safe side: a failed gate/relay leaves nothing exposed (our BTC refunds at
    // T_btc; the taker's hold expires — double no-loss). Reuses the audited xsubas-fund-btc + bridge-maker.
    fundOnchain: async (leg) => {
      const s = st(leg.unit);
      if (!s || !s.receiverClaimPub || !s.hashH || !(s.amountSat > 0) || !s.cltv) throw new Error('fund-onchain blocked: receiver claim pub / H / amount / cltv not established — fail closed (nothing funded)');
      job.legState = job.legState || {};
      const sa = job.legState.asset = job.legState.asset || {};   // the REAL persisted asset leg (observe reads sa.onchain for P)

      // (0) ASSET FRONTING — deliver the asset from the LSP's OWN inventory NOW, so a
      // taker paying over Lightning is not made to wait for the maker's anchor gate.
      //
      // The decision is taken here, BEFORE any BTC is funded, and is STICKY once taken
      // (job.bridge_front.armed) so a re-drive can never take the other branch and end
      // up on both. The two branches are mutually exclusive by construction:
      //   - already funded BTC (s.htlc) => NEVER front (P would be public while the
      //     maker still holds its asset; it could sweep our HTLC and never lock);
      //   - armed to front            => NEVER fund BTC (the front IS the settlement).
      if (!s.htlc && !job.bridge_front) {
        const wantAtoms = Number(sa.seqAmount ?? (job.bridge_terms && job.bridge_terms.seq_amount) ?? 0);
        const claimPub = sa.takerSeqClaimPub || (job.bridge_terms && job.bridge_terms.taker_seq_claim_pub) || '';
        const tSeq = Number(sa.seqLocktime ?? (job.bridge_terms && job.bridge_terms.seq_locktime));
        // Read inventory only when the cheap checks already pass, so a declined front
        // costs no RPC. decideAssetFront holds the whole rule (including the hard
        // never-front-over-a-funded-BTC-HTLC refusal) and is unit-tested without a node.
        const cheap = decideAssetFront({ btcHtlcFunded: !!s.htlc, frontWallet: CFG.frontSeqWallet,
          wantAtoms, inventoryAtoms: Number.MAX_SAFE_INTEGER, maxAtoms: CFG.frontMaxAtoms, claimPub, tSeq });
        let verdict = cheap.armed
          ? decideAssetFront({ btcHtlcFunded: !!s.htlc, frontWallet: CFG.frontSeqWallet, wantAtoms,
              inventoryAtoms: await frontableSeqAtoms(sa.seqAsset), maxAtoms: CFG.frontMaxAtoms, claimPub, tSeq })
          : cheap;
        // HOLD GATE (F0/F1) — the front's ONLY recompense is settling the taker's held BTC-LN with the
        // P its claim reveals, so before ARMING verify from the LSP node's ACTUAL committed incoming
        // HTLCs that the hold (a) sums to at least the ordered BTC price (holdinvoice marks HELD on
        // the FIRST HTLC regardless of amount — a 1-sat pay must not draw the full asset leg) and
        // (b) outlives the fronted leg's whole claim horizon (T_seq + reorg/settle margins) — else a
        // late claim reveals P into a dead hold: asset delivered, nothing recouped. TRANSIENT
        // unreadable facts (NaN) THROW so the driver just re-drives — the decision is NOT taken and a
        // momentary node hiccup cannot stick an eligible taker to the slower maker-first path. A
        // DEFINITIVE gate failure declines sticky (honest maker-first fallback; nothing at stake).
        if (verdict.armed) {
          const facts = await readPayerHoldFacts(lspRpc, s.hashH);
          let frontSeqTip = NaN;
          try { const so = await xhtlcObserve({ rpc: CFG.seqRpc, txid: '0'.repeat(64), vout: 0 }); frontSeqTip = Number(so && so.tip); } catch { /* NaN -> transient, throw below */ }
          for (const [k, v] of Object.entries({ btcTip: facts.btcTip, incomingHtlcExpiry: facts.incomingHtlcExpiry, heldSat: facts.heldSat, seqTip: frontSeqTip })) {
            if (!Number.isFinite(v)) throw new Error(`front decision blocked (transient): ${k} unreadable this tick — re-drive; the front/fund choice is not yet taken (nothing at stake)`);
          }
          const hg = checkAssetFrontGate({ btcTip: facts.btcTip, incomingHtlcExpiry: facts.incomingHtlcExpiry,
            seqTip: frontSeqTip, seqRefundHeight: tSeq, heldAmountSat: facts.heldSat, orderedAmountSat: Number(s.amountSat) });
          if (!hg.ok) verdict = { armed: false, reason: hg.reason };
        }
        job.bridge_front = verdict.armed
          ? { armed: true, atoms: wantAtoms, asset: sa.seqAsset, t_seq: tSeq }
          : { armed: false, reason: verdict.reason };
        // HONEST wallet-facing fields: which path this job is on and what (if anything) the user is
        // actually waiting for. One tested vocabulary (frontModeFields), served as-is by GET /swap.
        const fm = frontModeFields({ armed: job.bridge_front.armed, reason: job.bridge_front.armed ? '' : verdict.reason });
        job.front_mode = fm.front_mode; job.expected_wait = fm.expected_wait; job.front_reason = fm.front_reason;
        persistJobs();
        console.error(job.bridge_front.armed
          ? `[bridge] FRONTING the asset leg from LSP inventory (${wantAtoms} atoms of ${sa.seqAsset}) — the taker is not made to wait for the maker's anchor gate; no BTC HTLC will be funded for this job`
          : `[bridge] not fronting (${job.bridge_front.reason}); falling back to the maker's anchor-gated asset leg`);
      }
      // A resumed pre-upgrade job (or one that funded before these fields existed) still deserves the
      // honest answer: it is on the maker-first path and waits on Bitcoin confirmations until the
      // maker's leg is handed over.
      if (!job.front_mode && !(job.bridge_front && job.bridge_front.armed)) {
        const fm = frontModeFields({ armed: false, reason: (job.bridge_front && job.bridge_front.reason) || 'maker-first pipeline' });
        job.front_mode = fm.front_mode; job.expected_wait = fm.expected_wait; job.front_reason = fm.front_reason;
        persistJobs();
      }
      if (job.bridge_front && job.bridge_front.armed) {
        if (s.htlc) throw new Error('INVARIANT VIOLATED: a fronted job has a funded BTC HTLC on H — refusing to proceed (fronting publishes P while the maker holds nothing, so that BTC could be swept for free)');
        await frontAssetLeg({ job, s, sa });
        return;
      }

      // (1) FUND (idempotent) — skip if we already funded the BTC HTLC for this leg. The fund-once sequencing —
      // (i) NEVER broadcast on a locate uncertainty, (ii) ADOPT-BEFORE-GATE, (iii) PERSIST-INTENT-BEFORE-BROADCAST
      // + DEFINITIVE scan-before-broadcast — lives in the PURE runPayerFundOnce orchestrator (leg-bridge.mjs) so
      // the fund-safety discipline is exhaustively unit-tested without a node. All the I/O is injected below as
      // thin closures; the dry-locate REJECTS on ANY uncertainty (the seqdex `-locate-only` CLI exits non-zero
      // when a wallet-aware lookup fails), so an unreadable read can never reach the gate or cause a
      // (double-)broadcast — it throws out of here and the driver re-drives next tick.
      if (!s.htlc) {
        // DEFINITIVE wallet-aware dry-locate for our deterministic P2SH (broadcast nothing). Reads s.lspRefundPub
        // fresh each call — set by persistIntent on the first-fund path, already durable on a re-entry.
        const dryLocate = () => fundBridgeHtlcBtc({ claimPub: s.receiverClaimPub, hashH: s.hashH,
          amountSat: s.amountSat, cltv: s.cltv, refundPub: s.lspRefundPub, locateOnly: true });
        const { funded } = await runPayerFundOnce({
          // A persisted intent (refund key + intended redeemScript, written by persistIntent BEFORE any broadcast)
          // means a broadcast to the deterministic P2SH MAY already be on-chain -> locate + adopt BEFORE the gate.
          hasIntent: !!(s.intendedRedeem && s.lspRefundPub),
          dryLocate,
          runGate: async () => {
            // B — PAYER FUND-TIME GATE (only reached when the leg is DEFINITIVELY not funded; it ASSUMES
            // not-yet-funded). VERIFY-NOT-TRUST from the LSP's OWN node's ACTUAL committed incoming HTLCs
            // (listhtlcs): (B0) the SUMMED held amount on H covers the ordered BTC price, (B1) T_btc's wall-clock
            // is strictly later than T_seq's + a maker-claim runway, (B2) the committed incoming-hold CLTV covers
            // T_seq, (B3) T_btc matures inside the hold's life. The taker's BTC is merely HELD, so a refusal is
            // no-loss. Any unreadable value arrives at the gate as NaN and it fails closed (throws).
            const tSeqForGate = Number(sa.seqLocktime ?? (job.bridge_terms && job.bridge_terms.seq_locktime));
            // B0's summed-held-amount + the committed incoming-HTLC CLTV + the live BTC tip come from the
            // shared ACTUAL-facts reader (also the asset-front hold gate's source); NaN on unreadable.
            const gateFacts = await readPayerHoldFacts(lspRpc, s.hashH);
            let gateSeqTip = NaN;
            try { const so = await xhtlcObserve({ rpc: CFG.seqRpc, txid: '0'.repeat(64), vout: 0 }); gateSeqTip = Number(so && so.tip); } catch { /* unreadable -> NaN -> gate fails closed */ }
            const fundGate = checkPayerFundGate({ btcTip: gateFacts.btcTip, incomingHtlcExpiry: gateFacts.incomingHtlcExpiry,
              btcRefundHeight: Number(s.cltv),
              seqTip: gateSeqTip, seqRefundHeight: tSeqForGate, heldAmountSat: gateFacts.heldSat, orderedAmountSat: Number(s.amountSat) });
            if (!fundGate.ok) throw new Error(`fund-onchain blocked (fail closed, nothing funded): ${fundGate.reason}`);
          },
          persistIntent: async () => {
            // B — REFUND KEY PERSIST-BEFORE-BROADCAST (fund-loss). Mint the LSP's OWN refund keypair LSP-side and
            // PERSIST it + the intended Design-A redeemScript BEFORE the irreversible funding broadcast. A crash/
            // restart between the broadcast and the post-broadcast persist can then NEVER lose the refund key (the
            // funded BTC would else be unspendable forever — only this key reclaims the refund branch) — AND the
            // persisted intent arms adopt-before-gate on the next re-entry. Idempotent across a re-drive (reuse the
            // persisted key so re-funding stays the SAME deterministic HTLC). Only the PUBKEY crosses the process
            // boundary (-refund-pub), so xsubas-fund-btc builds the HTLC with OUR key and never mints/returns one.
            if (!s.lspRefundPriv || !s.lspRefundPub) {
              const rk = newBridgeClaimKeypair();
              s.lspRefundPriv = rk.privHex;   // LSP-held; bounds our recoup/refund to exactly this HTLC
              s.lspRefundPub = rk.pubHex;     // the refund pubkey the forward BtcLegFunded relays as taker_btc_refund_pub
            }
            s.intendedRedeem = buildHtlcRedeem({ hashHex: s.hashH, claimPubHex: s.receiverClaimPub,
              refundPubHex: s.lspRefundPub, locktime: Number(s.cltv) });
            persistJobs();   // <-- key + intended script durable BEFORE any broadcast (and arms adopt-before-gate on re-entry)
          },
          // The irreversible funding broadcast. runPayerFundOnce calls this AT MOST ONCE, and only after a
          // DEFINITIVE scan-before-broadcast certified funded:false — never on an uncertain read.
          broadcast: () => fundBridgeHtlcBtc({ claimPub: s.receiverClaimPub, hashH: s.hashH,
            amountSat: s.amountSat, cltv: s.cltv, refundPub: s.lspRefundPub }),
        });
        // VERIFY-NOT-TRUST: the funded (or adopted) HTLC must be EXACTLY the redeemScript we intended (our refund
        // key on H at T_btc). A mismatch => fail closed (never record an HTLC we cannot refund with s.lspRefundPriv).
        if (String(funded.btc_htlc_script || '').toLowerCase() !== String(s.intendedRedeem).toLowerCase())
          throw new Error('fund-onchain blocked (fail closed): funded HTLC script does not match the intended redeemScript (our refund key on H at T_btc) — refuse to record an un-refundable HTLC');
        s.htlc = { txid: funded.btc_htlc_txid, vout: funded.btc_htlc_vout, amount: funded.btc_htlc_amount,
          script: funded.btc_htlc_script, cltv: funded.btc_locktime, lockedTo: 'receiver' };
        persistJobs();
      }
      // (2) RELAY (idempotent, RESUMABLE) — DRIVE the FORWARD maker so it locks the asset TO THE TAKER on H, then
      // VERIFY that asset leg ON-CHAIN before handing it to the taker. Split into (2a) receive+persist the maker's
      // SeqLegLocked ONCE and (2b) on-chain value-verify + hand-off, so a re-drive (a one-shot maker-reply timeout,
      // or an LSP restart) NEVER re-sends XcBtcLegFunded and waits for a second SeqLegLocked that never comes — it
      // resumes at whichever half is unfinished. Every failure FAILS CLOSED on the safe side: nothing is exposed
      // to the taker, our BTC refunds at T_btc, the taker's hold expires — double no-loss.
      if (!s.forwardRelayDone) {
        // (2a) Receive the maker's XcSeqLegLocked exactly once (marker: sa.makerSeqLeg persisted). sendForward
        // BtcLegFunded PARSE-verifies claim==the real taker on H + refund==maker + CLTV==T_seq (verifyMakerAssetLeg)
        // before returning. PERSIST the outpoint the INSTANT it is received+parsed, BEFORE the on-chain observe in
        // (2b), so an LSP crash during that observe never loses the PRIMARY on-Sequentia P source (observe reads P
        // from sa.onchain). Idempotent across a re-drive: if we already have the leg, skip straight to (2b).
        if (!sa.makerSeqLeg) {
          let session = job._bridgeSession;
          if (!session) {
            // RESUMABLE RELAY: the forward session is transient (dropped on a restart, or after a prior one-shot
            // reply timeout). Reconnect it from the PERSISTED offer so the relay is resumable across restarts —
            // the BTC is already funded (s.htlc), so we MUST drive the lock/relay or refund at T_btc. If we cannot
            // reconnect (no persisted offer), fail closed: our BTC refunds at T_btc (double no-loss). (A maker
            // without resume support simply never replies -> the per-attempt recv times out -> re-drive -> refund.)
            if (!job.offer_id || !job.maker_pubkey) throw new Error('fund-onchain relay blocked: no forward maker session and no persisted offer to reconnect — cannot deliver XcBtcLegFunded (our BTC refunds at T_btc; double no-loss). fail closed');
            session = await openForwardBridgeSession({ offer: { offer_id: job.offer_id, maker_pubkey: job.maker_pubkey },
              // The relay this job's offer actually rests on — persisted at take time, so a
              // RESUME reconnects to the same one rather than the cross relay by default.
              relayBase: relayForOffer(job.relay_url), takeAtoms: BigInt(Number(sa.seqAmount ?? (job.bridge_terms && job.bridge_terms.seq_amount) ?? 0)) });
            job._bridgeSession = session;
          }
          const takerSeqClaimPub = sa.takerSeqClaimPub || (job.bridge_terms && job.bridge_terms.taker_seq_claim_pub);
          const makerSeqRefundPub = sa.makerSeqRefundPub || (job.bridge_terms && job.bridge_terms.maker_seq_refund_pub);
          const seqLocktime = Number(sa.seqLocktime ?? (job.bridge_terms && job.bridge_terms.seq_locktime));
          const takeSeqAtoms = Number(sa.seqAmount ?? (job.bridge_terms && job.bridge_terms.seq_amount) ?? 0);
          const relay = await sendForwardBtcLegFunded({
            session, hashHex: s.hashH, takerSeqClaimPubHex: takerSeqClaimPub, lspBtcRefundPubHex: s.lspRefundPub,
            btcLeg: { txid: s.htlc.txid, vout: s.htlc.vout, amount: s.htlc.amount, redeem_script: s.htlc.script },
            takeSeqAtoms, makerSeqRefundPubHex: makerSeqRefundPub, seqLocktime,
            cfg: { secretWaitMs: FORWARD_RELAY_RECV_MS },
          });
          const ml = relay.makerSeqLeg;
          // PERSIST the outpoint BEFORE the on-chain verify (crash-safety for the P source). NOT yet handed to
          // the taker (job.maker_seq_leg + forwardRelayDone are set only after (2b) passes).
          sa.onchain = { txid: ml.txid, vout: ml.vout, redeem: ml.redeem_script };
          sa.makerSeqLeg = ml;
          persistJobs();
        }
        // (2b) ON-CHAIN VALUE VERIFY (mirror observeNativeLocked) then HAND OFF to the taker. Parse-verify (2a)
        // proved what the maker CLAIMS; this proves the maker actually FUNDED the asset leg, for the AGREED asset
        // + at least the AGREED atoms, bound to the SAME redeemScript — BEFORE the taker is told to claim it.
        // Retryable: a not-yet-funded outpoint (the maker broadcast lag) throws and is re-driven via relayPending,
        // WITHOUT re-sending XcBtcLegFunded. A genuine mismatch also throws (fail closed) -> our BTC refunds at
        // T_btc, the taker is never handed a bogus/underfunded/wrong-asset leg.
        const ml = sa.makerSeqLeg;
        let observed = null;
        try { observed = await xhtlcObserve({ rpc: CFG.seqRpc, txid: ml.txid, vout: ml.vout, hashH: s.hashH, redeem: ml.redeem_script }); }
        catch (e) { throw new Error(`fund-onchain relay blocked (maker asset-leg observe failed — re-drive): ${scrubDetail(String((e && e.message) || e))}`); }
        const expectAtoms = Number(sa.seqAmount ?? (job.bridge_terms && job.bridge_terms.seq_amount) ?? 0);
        const assetV = checkMakerAssetLegObserved({ observed, expectAssetId: sa.seqAsset, expectAtoms });
        if (!assetV.ok) throw new Error(`fund-onchain relay blocked (fail closed, NOT handed to the taker): ${assetV.reason}`);
        // Verified on-chain: hand the leg to the taker (job.maker_seq_leg, via GET /swap/<id>: the outpoint +
        // redeem it re-verifies sha256(P)==H + claim==its own key, then claims self-custody with P) and mark the
        // relay DONE. sa.onchain already lets observe read P from the taker's claim (the PRIMARY P source).
        s.forwardRelayDone = true;
        job.maker_seq_leg = ml;
        if (job.bridge_terms) job.bridge_terms.maker_seq_leg = ml;
        job.expected_wait = null;   // honest field: the maker's leg is handed over — nothing left to wait for
        persistJobs();
        // The forward session's work is done (asset locked, verified, relayed). Free it; observe reads P on-chain now.
        try { const sess = job._bridgeSession; if (sess) sess.close(); } catch {}
        job._bridgeSession = null;
      }
    },
    // receiver leg: claim the payer's on-chain HTLC (locked to the LSP) with the revealed P. Reuses
    // xsubas-claim-btc; the LSP's claim key is bounded to exactly what it fronted.
    recoupClaim: async (leg, step, obs) => {
      const s = st(leg.unit);
      const P = obs && obs.ln && obs.ln.preimage;
      // A FRONTED job funded no BTC HTLC, so there is nothing on-chain to recoup: the
      // LSP is made whole by settling the taker's held invoice (recoup-settle), which
      // the revealed P already enables. Inert rather than fail-closed, so an observer
      // that asks for a claim on a fronted job cannot wedge the settle behind it.
      if (job.bridge_front && job.bridge_front.armed) return;
      if (!s || !s.htlc || !s.lspClaimPriv || !P) throw new Error('recoup-claim blocked: HTLC/claim-key/preimage missing — fail closed (recoup deferred, never lost)');
      await claimBridgeHtlcBtc({ htlc: s.htlc, preimage: P, claimPriv: s.lspClaimPriv });
    },
    // payer leg: settle the payer's held LN with the P read from the receiver's on-chain claim.
    recoupSettle: async (leg, step, obs) => {
      const s = st(leg.unit);
      const P = obs && obs.ln && obs.ln.preimage;
      if (!s || !s.hashH || !P) throw new Error('recoup-settle blocked: held-invoice/preimage missing — fail closed');
      await lnrpc('holdinvoicesettle', [s.hashH, P], lspRpc, SIGNER_RPC_TIMEOUT_MS);
    },
    // payer leg: no claim by the on-chain CLTV -> refund the LSP-funded HTLC (the payer's LN hold returns
    // to them on its own). Reuses the xsubas BTC refund path.
    refundOnchain: async (leg, step, obs) => {
      const s = st(leg.unit);
      // A FRONTED job has no BTC HTLC at all — the front replaced it. What is at risk
      // there is the LSP's OWN asset, locked to a taker that never claimed it; reclaim
      // that on its refund branch after T_seq instead. The taker's hold expires by
      // itself, so this is the same double-no-loss shape as the BTC path.
      if (job.bridge_front && job.bridge_front.armed) {
        const sa = (job.legState && job.legState.asset) || {};
        if (!sa.frontedLeg || !s || !s.frontRefundPriv)
          throw new Error('refund-onchain blocked: fronted asset leg / refund key missing — fail closed (nothing reclaimed, still refundable)');
        if (sa.frontRefunded) return;   // idempotent across a re-drive
        const txid = await refundFrontedSeqLeg({ leg: sa.frontedLeg, refundPriv: s.frontRefundPriv,
          asset: sa.seqAsset, tSeq: Number(sa.frontedLeg.t_seq) });
        sa.frontRefunded = true;
        persistJobs();
        console.error(`[bridge] fronted asset leg reclaimed after T_seq (the taker never claimed): ${scrubDetail(String(txid))}`);
        return;
      }
      if (!s || !s.htlc || !s.lspRefundPriv) throw new Error('refund-onchain blocked: HTLC/refund-key missing — fail closed');
      // Fix 2 — REFUND FEE ADEQUACY: size the refund fee from estimatesmartfee (targeting confirmation within the
      // hold's remaining life, holdBuffer blocks) with a floor/ceiling, so the refund confirms INSIDE the hold —
      // a flat fee can stall 0-conf past the hold and let a maker claim take our BTC HTLC (full front loss). The
      // fee is recorded (s.refundFee) so refundBump can RBF-escalate from it; s.lastBumpTip anchors the per-block
      // throttle. Fee sizing is best-effort (estimatesmartfee falls back to a sane sat/vB on a data-less chain).
      const tip = Number(obs && obs.tip) || 0;
      const estSatPerVb = await estimateBtcFeeSatPerVb(CFG.refundFeeTargetBlocks);
      const feeSats = sizeRefundFee({ estSatPerVb, vsize: CFG.refundFeeVsize, amountSat: Number(s.htlc.amount),
        floorSats: CFG.refundFeeFloorSats, ceilSats: CFG.refundFeeCeilSats, dustSats: CFG.dustSats });
      // CHAIN-TRUTH idempotency (round-7 structural fix): runPayerRefundOnce consults the seqdex classifier
      // (xsubas-htlc-spend-status) IMMEDIATELY before broadcasting and NEVER broadcasts unless the BTC HTLC is
      // DEFINITIVELY unspent. A 'spent_claim' (the maker already claimed) => skip the refund (the next observe
      // drives a recoup-settle); a 'spent_refund' (already reclaimed) => done (idempotent); an uncertain /
      // unreadable classifier => THROW (fail closed, re-drive) — never a refund on an unresolved chain read.
      // s.refunded is still persisted before the broadcast, but ONLY as a dedup hint; it no longer gates recoup
      // (the on-chain 'spent_refund' fact does), so the round-6 persist/broadcast race can no longer lose funds.
      await runPayerRefundOnce({
        classifySpend: () => xhtlcSpendStatus({ rpc: CFG.subasBtcRpc, wallet: CFG.subasBtcWallet, chain: CFG.subasBtcChain, txid: s.htlc.txid, vout: s.htlc.vout, redeem: s.htlc.script }),
        persistRefundIntent: async () => { s.refunded = true; s.refundFee = feeSats; s.lastBumpTip = tip; persistJobs(); },
        broadcastRefund: () => refundBridgeHtlcBtc({ htlc: s.htlc, refundPriv: s.lspRefundPriv, feeSats }),
        clearRefundIntent: async () => { s.refunded = false; persistJobs(); },
      });
    },
    // payer leg: the refund is broadcast but sits 0-conf and the hold is approaching expiry -> RBF fee-BUMP it so
    // it confirms INSIDE the hold (Fix 2). runPayerRefundBumpOnce re-classifies (only bumps a STILL-0-conf
    // spent_refund), throttles to one bump per new BTC block (s.lastBumpTip), and only re-broadcasts a
    // strictly-higher fee (escalated from s.refundFee by refundBumpFactor, re-clamped to a fresh estimate + the
    // floor/ceiling). A flip to spent_claim / a buried refund makes the next observe drive recoup/done instead.
    refundBump: async (leg, step, obs) => {
      const s = st(leg.unit);
      // Nothing to RBF on a fronted job: the fee-bump race exists because a stalled
      // 0-conf BTC refund can be beaten by a maker claim, and a fronted job funded no
      // BTC HTLC for a maker to claim. Its asset refund is a plain post-T_seq spend.
      if (job.bridge_front && job.bridge_front.armed) return;
      if (!s || !s.htlc || !s.lspRefundPriv) throw new Error('refund-bump blocked: HTLC/refund-key missing — fail closed');
      const tip = Number(obs && obs.tip) || 0;
      await runPayerRefundBumpOnce({
        classifySpend: () => xhtlcSpendStatus({ rpc: CFG.subasBtcRpc, wallet: CFG.subasBtcWallet, chain: CFG.subasBtcChain, txid: s.htlc.txid, vout: s.htlc.vout, redeem: s.htlc.script }),
        tipAdvanced: () => tip > (Number(s.lastBumpTip) || 0),
        computeFee: async () => {
          const estSatPerVb = await estimateBtcFeeSatPerVb(CFG.refundFeeTargetBlocks);
          const lastFee = Number(s.refundFee) || CFG.refundFeeFloorSats;
          const fee = sizeRefundFee({ estSatPerVb, vsize: CFG.refundFeeVsize, amountSat: Number(s.htlc.amount),
            floorSats: CFG.refundFeeFloorSats, ceilSats: CFG.refundFeeCeilSats, dustSats: CFG.dustSats,
            lastFee, bumpFactor: CFG.refundBumpFactor });
          return { fee, bump: fee > lastFee };
        },
        rebroadcast: async (fee) => {
          const r = await refundBridgeHtlcBtc({ htlc: s.htlc, refundPriv: s.lspRefundPriv, feeSats: fee });
          s.refundFee = fee; s.lastBumpTip = tip; persistJobs();
          return r;
        },
      });
    },
  };
}

// fund/claim/refund helpers that shell out to the EXISTING audited BTC HTLC primitives. The SEQ-asset
// on-chain leg (asset<->asset bridging) reuses the SAME xchain code via a mirror CLI; wiring it is the
// remaining mechanical step (see report). These are the ONLY value-moving shells the bridge io calls.
function fundBridgeHtlcBtc({ claimPub, hashH, amountSat, cltv, refundPriv, refundPub, locateOnly }) {
  return new Promise((resolve, reject) => {
    if (!CFG.subasBtcRpc || !CFG.subasBtcWallet) return reject(new Error('BTC HTLC fund not configured (SUBAS_BTC_RPC + SUBAS_BTC_WALLET)'));
    const args = ['xsubas-fund-btc', '-maker-claim-pub', String(claimPub), '-hash', String(hashH),
      '-btc-amount', String(amountSat), '-btc-locktime', String(cltv),
      '-btc-rpc', CFG.subasBtcRpc, '-btc-wallet', CFG.subasBtcWallet, '-btc-chain', CFG.subasBtcChain];
    // Prefer -refund-pub (payer bridge): the LSP minted + persisted its refund keypair BEFORE this broadcast, so
    // the CLI builds the HTLC with OUR pubkey and neither mints nor returns an ephemeral key (the priv never
    // crosses the process boundary). -refund-priv stays supported for callers that hand a full key.
    if (refundPub) args.push('-refund-pub', String(refundPub));
    else if (refundPriv) args.push('-refund-priv', String(refundPriv));
    // DRY-LOCATE (broadcast NOTHING): scan the chain + wallet for an output already paying the deterministic
    // P2SH and return {funded,...}. Used for scan-before-broadcast crash-idempotent funding. Requires
    // -refund-pub/-refund-priv (present above) so the scanned P2SH matches what a real fund would produce.
    if (locateOnly) args.push('-locate-only');
    execFile(CFG.seqobCli, args, { timeout: CFG.mixedTimeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return reject(new Error(`${locateOnly ? 'locate' : 'fund'} BTC HTLC: ${scrubDetail(err.message)}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`${locateOnly ? 'locate' : 'fund'} BTC HTLC: bad JSON`)); }
    });
  });
}
// bitcoind can drop a wallet from its loaded set (a restart without wallet= lines, a manual
// unload) and every RPC against it then fails with -18 "Requested wallet does not exist or
// is not loaded". Seen live: the recoup claim retried exactly that error for half an hour
// while the LSP's fronted BTC sat unclaimed, until an operator loaded the wallet by hand.
// Self-heal: on a -18, load the wallet over raw RPC and retry the claim once.
async function btcLoadWallet(rpcUrl, wallet) {
  const r = await fetch(rpcUrl, { method: 'POST',
    body: JSON.stringify({ method: 'loadwallet', params: [String(wallet)] }) });
  const j = await r.json().catch(() => null);
  const msg = j && j.error && String(j.error.message || '');
  if (msg && !/already loaded/i.test(msg)) throw new Error(`loadwallet ${wallet}: ${msg}`);
}
function claimBridgeHtlcBtc({ htlc, preimage, claimPriv, refundPub, _retried }) {
  return new Promise((resolve, reject) => {
    if (!CFG.subasBtcRpc) return reject(new Error('BTC HTLC claim not configured (SUBAS_BTC_RPC)'));
    const args = ['xsubas-claim-btc', '-btc-rpc', CFG.subasBtcRpc, '-btc-chain', CFG.subasBtcChain,
      '-txid', String(htlc.txid), '-vout', String(htlc.vout), '-amount', String(htlc.amount),
      '-redeem-script', String(htlc.script), '-t-btc', String(htlc.cltv),
      '-refund-pub', String(refundPub || htlc.refundPub || ''), '-preimage', String(preimage), '-claim-priv', String(claimPriv)];
    const recoupWallet = CFG.bridgeRecoupWallet || CFG.subasBtcWallet;   // the LSP's own wallet receives the recoup
    if (recoupWallet) args.push('-btc-wallet', recoupWallet);
    execFile(CFG.seqobCli, args, { timeout: CFG.mixedTimeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) {
        if (!_retried && recoupWallet && /-18|does not exist or is not loaded/i.test(String(err.message))) {
          return btcLoadWallet(CFG.subasBtcRpc, recoupWallet)
            .then(() => claimBridgeHtlcBtc({ htlc, preimage, claimPriv, refundPub, _retried: true }))
            .then(resolve, (e2) => reject(new Error(`claim BTC HTLC: ${scrubDetail(e2.message)}`)));
        }
        return reject(new Error(`claim BTC HTLC: ${scrubDetail(err.message)}`));
      }
      resolve(String(stdout || '').trim());
    });
  });
}
function refundBridgeHtlcBtc({ htlc, refundPriv, feeSats }) {
  return new Promise((resolve, reject) => {
    if (!CFG.subasBtcRpc) return reject(new Error('BTC HTLC refund not configured (SUBAS_BTC_RPC)'));
    if (!htlc || !htlc.txid || !htlc.script || !htlc.cltv || !(Number(htlc.amount) > 0) || !refundPriv)
      return reject(new Error('refund BTC HTLC: missing htlc{txid,vout,amount,script,cltv} or refundPriv — fail closed'));
    // PAYER leg: no claim by the maker before T_btc -> reclaim the LSP-funded BTC HTLC on its refund branch,
    // back to the LSP wallet, with the LSP's refund priv. Param-based (from legState.btc.htlc + lspRefundPriv):
    // the MIRROR of claimBridgeHtlcBtc (which spends the claim branch via xsubas-claim-btc) — both compose the
    // SAME xchain HTLC spend (Refund/ClaimBTCLeg), so this refund spends the refund branch symmetrically.
    const args = ['xsubas-refund-btc', '-btc-rpc', CFG.subasBtcRpc, '-btc-chain', CFG.subasBtcChain,
      '-txid', String(htlc.txid), '-vout', String(htlc.vout || 0), '-amount', String(htlc.amount),
      '-redeem-script', String(htlc.script), '-t-btc', String(htlc.cltv), '-refund-priv', String(refundPriv)];
    // Fix 2 — REFUND FEE ADEQUACY: pass the estimatesmartfee-sized (and, on an RBF bump, escalated) absolute fee
    // so the refund confirms INSIDE the hold's remaining life. The CLI's refund tx is RBF-signalling, so a later
    // higher -spend-fee cleanly REPLACES this one. Omitted => the CLI's conservative default (back-compat).
    if (Number.isFinite(Number(feeSats)) && Number(feeSats) > 0) args.push('-spend-fee', String(Math.floor(Number(feeSats))));
    const refundWallet = CFG.bridgeRecoupWallet || CFG.subasBtcWallet;   // the LSP's own wallet receives the reclaimed BTC
    if (refundWallet) args.push('-btc-wallet', refundWallet);
    execFile(CFG.seqobCli, args, { timeout: CFG.mixedTimeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return reject(new Error(`refund BTC HTLC: ${scrubDetail(err.message)}`));
      resolve(String(stdout || '').trim());
    });
  });
}

// ══ BRIDGED-RAIL ASSET FRONTING ═══════════════════════════════════════════════
//
// WHY. A taker paying BTC over Lightning should never be slowed down by which rail
// the best-priced offer happens to rest on. The bridge already absorbs half of
// that: the taker's LN is held instantly and the LSP funds the on-chain BTC. But
// the ASSET still came from the maker, and a cross maker will not lock its asset
// until its node's anchor is past the BTC leg's height — by anchoring, a Bitcoin
// reorg that drops the BTC leg's block also drops the anchored Sequentia block
// (valid transactions return to the mempool and can be mined again, so anchor
// alignment lowers mismatch risk rather than automatically undoing transactions).
// That wait is the MAKER's safety and is correct. It just
// has no business being the USER's wait.
//
// So the LSP fronts the asset leg too: it locks its OWN inventory to the taker on
// the SAME hash H, at the same T_seq, and hands that leg over immediately. The
// taker claims it with P exactly as it would have claimed the maker's, which
// publishes P on Sequentia, which lets the LSP settle the held invoice. Every
// downstream step (observe P -> recoup-settle) is untouched — only the SOURCE of
// the asset leg changes.
//
// ⚠ THE INVARIANT THAT MAKES THIS SAFE: a job must NEVER both front an asset leg
// on H and fund a BTC HTLC on H.
//
// Without fronting, P becomes public only when the taker claims the MAKER's asset
// leg — so by the time the maker can use P to sweep the LSP's BTC HTLC, it has
// already delivered the asset. Fronting breaks that binding: the taker's claim of
// OUR leg publishes P while the maker has locked nothing, and any maker watching
// the chain could then take our BTC HTLC and simply never lock. We would be out
// the asset AND the on-chain BTC.
//
// The front therefore REPLACES the BTC funding rather than following it. A fronted
// job never funds a BTC HTLC, and releases the maker's lift instead of driving it.
// Economically the LSP has simply sold its own inventory at the book's best price:
// asset out, the taker's BTC-LN in, nothing else outstanding. Replenishing that
// inventory from the maker is an ordinary cross take the LSP can run later, on a
// hash of its own, with no user waiting on it.
//
// If the taker never claims, the LSP reclaims its asset on the refund branch after
// T_seq (seqob-cli xseq-refund, added for exactly this) and the taker's hold
// expires untouched — double no-loss, the same shape as the BTC path.

// Read-only JSON-RPC to a NAMED wallet on the Sequentia node. seqRpcCall is
// wallet-less (it serves the public /anchor read); inventory lives in a wallet.
async function seqWalletRpcCall(method, params = [], wallet = '') {
  if (!CFG.seqRpc) throw new Error('SEQ_RPC not configured');
  const u = new URL(CFG.seqRpc);
  const auth = 'Basic ' + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
  const base = `${u.protocol}//${u.host}`;
  const endpoint = wallet ? `${base}/wallet/${encodeURIComponent(wallet)}` : base;
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: auth },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'lsp-front', method, params }),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json();
  if (j.error) throw new Error((j.error && j.error.message) || `seq rpc ${method} error`);
  return j.result;
}

// CONFIRMED, unreserved atoms of `assetId` the front wallet can lock right now.
// Deliberately confirmed-only: xfund-seq broadcasts immediately (-no-wait), and
// building it on an unconfirmed input would leave the taker's leg dependent on a
// parent that may never confirm. Best-effort — an unreadable node advertises no
// inventory, so the job falls back to the maker path rather than promising an
// instant fill it cannot deliver.
async function frontableSeqAtoms(assetId) {
  if (!CFG.frontSeqWallet || !assetId) return 0;
  try {
    const utxos = await seqWalletRpcCall('listunspent', [1, 9999999], CFG.frontSeqWallet);
    let atoms = 0;
    for (const u of (utxos || [])) {
      if (String(u.asset || '').toLowerCase() !== String(assetId).toLowerCase()) continue;
      // Elements reports `amount` in whole units; the HTLC is denominated in atoms.
      atoms += Math.round(Number(u.amount || 0) * 1e8);
    }
    return atoms;
  } catch { return 0; }
}

// Lock the LSP's OWN asset in an on-chain HTLC paying `claimPub` (the REAL taker)
// on H, refundable to us after T_seq. -no-wait returns at broadcast (0-conf), which
// is the whole point: the taker is handed a leg it can claim in the same breath,
// with no block wait anywhere in the user's path.
function fundFrontedSeqLeg({ claimPub, hashH, atoms, asset, tSeq, refundPriv }) {
  return new Promise((resolve, reject) => {
    if (!CFG.seqRpc || !CFG.frontSeqWallet) return reject(new Error('asset fronting not configured (SEQ_RPC + FRONT_SEQ_WALLET)'));
    const args = ['xfund-seq', '-seq-rpc', CFG.seqRpc, '-seq-wallet', CFG.frontSeqWallet,
      '-asset', String(asset), '-seq-amount', String(atoms), '-hash', String(hashH),
      '-maker-claim-pub', String(claimPub), '-refund-priv', String(refundPriv),
      '-seq-locktime', String(tSeq), '-no-wait'];
    execFile(CFG.seqobCli, args, { timeout: CFG.mixedTimeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return reject(new Error(`front asset leg: ${scrubDetail(err.message)}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('front asset leg: bad JSON')); }
    });
  });
}

// SOURCE THE ASSET FROM AN LN-DELIVERING MAKER, AS PRINCIPAL.
//
// The gap this closes: rail-blind matching promises the best-priced offer is takeable whatever rail
// it rests on, but an offer whose ASSET leg is Lightning could not fill an ON-CHAIN receive, so the
// composer refused it outright. That refusal is the one thing rail-blind matching exists to prevent.
//
// Why it needed principal risk rather than another hop on the shared H. Every bridged leg so far
// forwards ONE preimage: the LSP terminates one rail and originates the other on the SAME H, so it is
// never exposed between them. A pure-LN (`xpln`) maker cannot participate in that — it negotiates its
// OWN H with whoever takes it, and only a bare-hash payer (the sub-asset makers) can be told to pay a
// hold on someone else's H. So there is no shared-H path to an xpln maker, and pretending otherwise
// would mean claiming an atomicity we do not have.
//
// What we do instead is what an LSP is for: TAKE THE OFFER OURSELVES, with our own nodes and our own
// H, and separately front the asset on-chain to the taker on the TAKER's H, recouping from the
// taker's held payment. Two atomic swaps, and the LSP carries the risk in between -- bounded, because
// it only fronts after this take has actually SETTLED, so the asset is ours before any of it is
// promised onward. That is the same front-then-recoup shape as every other bridged leg; only the
// source of the inventory is different.
async function sourceAssetOverLn({ assetId, atoms, offerId, makerPubkey }) {
  if (!CFG.subasLpRpc) throw new Error('cannot source the asset over Lightning: no LP asset node configured (SUBAS_LP_RPC)');
  const btcSock = targetFor('btc', null, null).rpc;
  if (!btcSock) throw new Error('cannot source the asset over Lightning: no LSP BTC Lightning node');
  const args = [
    'xpln', '-side', 'buy', '-relay', CFG.relay,
    '-asset', assetId, '-btc-asset', CFG.btcx,
    '-asset-ln-socket', CFG.subasLpRpc, '-ln-socket', btcSock,
    '-terms-wait', '60s', '-hold-wait', '90s',
  ];
  if (offerId) args.push('-offer-id', String(offerId));
  if (makerPubkey) args.push('-maker-pubkey', String(makerPubkey));
  const { err, out } = await new Promise((resolve) =>
    execFile(CFG.seqobCli, args, { timeout: CFG.swapTimeoutMs, maxBuffer: 8 << 20 },
      (e, so, se) => resolve({ err: e, out: (so || '') + (se || '') })));
  const m = out.match(/PURE-LN SWAP SETTLED:\s+(bought|sold)\s+(\d+)\s+([0-9a-f]+)\s+for\s+(\d+)\s+BTC sats/i);
  if (!m) throw new Error(`sourcing ${assetLabel(assetId)} over Lightning did not settle: ${scrubDetail(err ? String(err.message || err) : out.slice(-300))}`);
  const got = Number(m[2]);
  // Never front more than we actually bought. Fronting against a short fill would lock inventory we
  // do not have against a recoup sized for inventory we do.
  if (got < Number(atoms)) throw new Error(`sourced only ${got} of the ${atoms} needed — not fronting a leg we cannot cover`);
  console.error(`[bridge] sourced ${got} ${assetLabel(assetId)} over Lightning as principal (paid ${m[4]} sats) — now frontable on-chain`);
  return { ok: true, atoms: got, paidSats: Number(m[4]) };
}

// Fund the fronted asset leg and hand it to the taker. Idempotent across a re-drive
// (sa.frontedLeg is the marker), and it observes the SAME fund-safety discipline as
// the BTC path: mint + PERSIST the refund key BEFORE the irreversible broadcast, so
// a crash in that window can never leave our own inventory locked in an HTLC whose
// refund branch we cannot sign; then VERIFY-NOT-TRUST what actually landed on-chain
// before the taker is told to claim it.
async function frontAssetLeg({ job, s, sa }) {
  const atoms = Number(job.bridge_front.atoms);
  const tSeq = Number(job.bridge_front.t_seq);
  const claimPub = sa.takerSeqClaimPub || (job.bridge_terms && job.bridge_terms.taker_seq_claim_pub) || '';

  if (!sa.frontedLeg) {
    // OWN IT BEFORE PROMISING IT. When the matched maker delivers its asset over Lightning there is
    // no on-chain maker leg to claim later, so the inventory has to come from somewhere: buy it from
    // that maker as principal FIRST, and only then fund the taker's on-chain leg. Ordering is the
    // whole safety property — fronting first would lock an asset we might fail to source.
    // Idempotent: sourcedOverLn is persisted, so a re-drive never buys twice.
    if (job.bridge_front && job.bridge_front.source_over_ln && !s.sourcedOverLn) {
      const r = await sourceAssetOverLn({ assetId: sa.seqAsset, atoms,
        offerId: job.bridge_front.source_offer_id, makerPubkey: job.bridge_front.source_maker_pubkey });
      s.sourcedOverLn = { atoms: r.atoms, paid_sats: r.paidSats, at: Date.now() };
      persistJobs();
    }
    if (!s.frontRefundPriv || !s.frontRefundPub) {
      const rk = newBridgeClaimKeypair();
      s.frontRefundPriv = rk.privHex;   // the ONLY key that reclaims this leg after T_seq
      s.frontRefundPub = rk.pubHex;
      persistJobs();                    // durable BEFORE any broadcast
    }
    const funded = await fundFrontedSeqLeg({ claimPub, hashH: s.hashH, atoms,
      asset: sa.seqAsset, tSeq, refundPriv: s.frontRefundPriv });
    // The leg must be refundable with the key we persisted, or our own inventory is
    // locked in an HTLC only the taker can ever move.
    if (String(funded.refund_pub || '').toLowerCase() !== String(s.frontRefundPub).toLowerCase())
      throw new Error('fronted asset leg built on a refund pubkey that is not ours — refusing to record an un-refundable leg');
    sa.frontedLeg = { txid: funded.seq_htlc_txid, vout: funded.seq_htlc_vout ?? 0,
      amount: funded.amount || atoms, redeem_script: funded.redeem_script,
      t_seq: Number(funded.seq_locktime || tSeq), block_hash: String(funded.block_hash || '') };
    persistJobs();
    console.error(`[bridge] fronted asset leg broadcast ${sa.frontedLeg.txid}:${sa.frontedLeg.vout} (${atoms} atoms, 0-conf) — claimable by the taker with P now`);
  }

  // VERIFY-NOT-TRUST before handing it over: prove the leg we just built really pays
  // the taker on H, for the agreed asset and at least the agreed atoms. A mismatch
  // fails closed — the taker is never pointed at a leg it cannot claim, and ours
  // refunds at T_seq.
  const fl = sa.frontedLeg;
  let observed = null;
  try { observed = await xhtlcObserve({ rpc: CFG.seqRpc, txid: fl.txid, vout: fl.vout, hashH: s.hashH, redeem: fl.redeem_script }); }
  catch (e) { throw new Error(`fronted asset leg observe failed (re-drive; nothing handed to the taker): ${scrubDetail(String((e && e.message) || e))}`); }
  const v = checkMakerAssetLegObserved({ observed, expectAssetId: sa.seqAsset, expectAtoms: atoms });
  if (!v.ok) throw new Error(`fronted asset leg REFUSED (fail closed, not handed to the taker): ${v.reason}`);

  // Hand off exactly as the maker's leg would have been: the taker re-verifies
  // sha256(P)==H and claim==its own key, then claims self-custody. sa.onchain is what
  // observe reads P from, which is what settles the held invoice.
  // The taker RE-VERIFIES the leg before it will claim (verifySeqLeg): it rebuilds the
  // redeem script from H + its own claim key + the maker refund key + the LOCKTIME, and
  // checks the asset and amount. So the hand-off must carry the SAME field set the
  // maker's XcSeqLegLocked does — a leg missing `locktime` or `asset` is rejected
  // ("locktime must be a positive block height") and the taker correctly refuses to
  // claim a leg it cannot prove. block_hash is empty on a 0-conf front, which the
  // anchor gate already handles.
  // THE REFUND BRANCH OF A FRONTED LEG IS OURS, AND THE TERMS MUST SAY SO.
  //
  // The taker rebuilds the redeem script from H + its own claim key + the refund key
  // the TERMS name + the locktime, and refuses to claim unless it matches what is
  // on-chain. Those terms still named the MAKER's refund key while the leg we funded
  // carries ours, so the taker rejected it — "asset HTLC is not locked to this wallet"
  // — and the trade failed with our inventory already locked.
  //
  // Correct the terms, never the leg: building the front on the MAKER's refund key
  // would let a maker that delivered nothing reclaim our asset after T_seq. Naming
  // ourselves costs the taker nothing. Its security property is that the leg is
  // claimable by IT with P before T_seq and by the counterparty only after — and when
  // we front, we ARE the counterparty for this leg.
  sa.makerSeqRefundPub = s.frontRefundPub;
  if (job.bridge_terms) job.bridge_terms.maker_seq_refund_pub = s.frontRefundPub;

  sa.onchain = { txid: fl.txid, vout: fl.vout, redeem: fl.redeem_script };
  sa.makerSeqLeg = frontedLegHandoff({ leg: fl, asset: sa.seqAsset, tSeq });
  s.forwardRelayDone = true;
  job.maker_seq_leg = sa.makerSeqLeg;
  if (job.bridge_terms) job.bridge_terms.maker_seq_leg = sa.makerSeqLeg;
  job.bridge_front.delivered = true;
  persistJobs();

  // RELEASE THE MAKER'S LIFT. The TAKER's settlement is not taking its offer — it
  // was served from our own inventory — so freeing its single in-flight slot at
  // once keeps the offer takeable (including by our own replenish take below)
  // instead of wedged until its timeout.
  try {
    const sess = job._bridgeSession;
    if (sess) { await sess.fail('taker_abort', 'the LSP fronted this leg from inventory; releasing the lift'); sess.close(); }
  } catch { /* best-effort: the relay also frees it when the socket drops */ }
  job._bridgeSession = null;
  persistJobs();
  console.error('[bridge] fronted asset leg handed to the taker; maker lift released (no BTC HTLC was funded for this job)');

  // REPLENISH the inventory the front just spent: re-take the SAME offer as principal, on the LSP's
  // OWN schedule — the taker's settlement is already complete and never waits on this.
  maybeStartReplenish(job);
}

// ---------------------------------------------------------------------------
// INVENTORY REPLENISHMENT — the maker settlement of a FRONTED job, with the LSP
// as the effective taker.
//
// A front sells the LSP's own asset to the taker and recoups the taker's BTC-LN;
// the matched maker's offer — the reason this trade priced at all — has delivered
// nothing yet. Completing that settlement is what keeps the inventory stocked, and
// it happens HERE, on the LSP's own schedule (Bitcoin confirmations and all),
// invisible to the taker: seqob-cli xlift re-takes the SAME offer as a standard
// atomic cross-chain swap in which the LSP mints ITS OWN secret/hash, funds the
// BTC leg, and claims the maker's asset (locked to the LSP's claim key) into the
// FRONT wallet — restoring exactly what was fronted, at the price that won.
//
// DELIBERATELY NOT ON THE TAKER'S H. On the shared H the taker's claim of the
// fronted leg publishes P while the maker has locked nothing; any BTC HTLC then
// funded (or left standing) on that H is sweepable by the maker for free — the
// exact loss decideAssetFront's hard invariant refuses. On its OWN hash the
// replenish take needs no maker trust at all: worst case its BTC leg refunds at
// its T_btc (xlift persists the session to -state-file BEFORE any coins move, and
// the failure log prints the exact `seqob-cli xrefund` recovery command).
//
// Bounded and fail-open-to-skipped: decideReplenish (pure, tested) refuses when
// disabled, already-recorded (a re-driven hand-off can never double-take), the
// offer identity is missing, or the concurrency cap is reached — a skip only
// leaves the inventory lighter, never the taker or the maker exposed. The child
// outlives nothing: an LSP restart abandons it, the per-job record shows
// 'running' from a dead process, and the state file still recovers the BTC leg.
// ---------------------------------------------------------------------------
const REPLENISH = { live: 0 };
function maybeStartReplenish(job) {
  const live = (job.job_id && jobs.get(job.job_id)) || job;   // setJob spread-clones — always mutate the LIVE job
  const bf = live.bridge_front || {};
  const d = decideReplenish({ enabled: CFG.frontReplenish, alreadyStarted: !!bf.replenish,
    offerId: live.offer_id, makerPubkey: live.maker_pubkey, atoms: Number(bf.atoms),
    liveCount: REPLENISH.live, maxConcurrent: CFG.frontReplenishMax });
  if (!d.start) {
    // A re-driven hand-off arrives here with the record already written (alreadyStarted) — stay silent
    // then; only a NEW skip is recorded + logged once.
    if (!bf.replenish) {
      bf.replenish = { status: 'skipped', reason: d.reason, at: Date.now() };
      persistJobs();
      console.error(`[bridge] replenish skipped for job ${live.job_id}: ${d.reason}`);
    }
    return;
  }
  if (!CFG.subasBtcRpc || !CFG.subasBtcWallet || !CFG.seqRpc || !CFG.frontSeqWallet || !CFG.provDir) {
    bf.replenish = { status: 'skipped', at: Date.now(),
      reason: 'replenish needs SUBAS_BTC_RPC + SUBAS_BTC_WALLET + SEQ_RPC + FRONT_SEQ_WALLET + a durable PROV_DIR (for the recoverable session state file)' };
    persistJobs();
    console.error(`[bridge] replenish skipped for job ${live.job_id}: ${bf.replenish.reason}`);
    return;
  }
  const atoms = Number(bf.atoms);
  // The state file is server-local (holds the session's refund keys); it is NEVER stored on the job —
  // jobs are served to clients — only derived here and printed to the operator log.
  const stateFile = path.join(CFG.provDir, `replenish-${live.job_id}.json`);
  bf.replenish = { status: 'running', atoms, started_at: Date.now() };
  persistJobs();
  REPLENISH.live++;
  const args = ['xlift', '-relay', relayForOffer(live.relay_url), '-asset', String(bf.asset),
    '-offer-id', String(live.offer_id), '-maker-pubkey', String(live.maker_pubkey),
    '-amount', String(atoms),
    '-btc-rpc', CFG.subasBtcRpc, '-btc-wallet', CFG.subasBtcWallet, '-btc-chain', CFG.subasBtcChain,
    '-seq-rpc', CFG.seqRpc, '-seq-wallet', CFG.frontSeqWallet,   // the asset claims back into the FRONT wallet
    '-state-file', stateFile];
  console.error(`[bridge] replenish take started for job ${live.job_id}: xlift ${atoms} atoms of ${assetLabel(bf.asset)} from offer ${live.offer_id} (own hash, atomic; state ${stateFile})`);
  execFile(CFG.seqobCli, args, { timeout: CFG.frontReplenishTimeoutMs, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
    REPLENISH.live = Math.max(0, REPLENISH.live - 1);
    const j2 = (live.job_id && jobs.get(live.job_id)) || live;
    const rec = (j2.bridge_front && j2.bridge_front.replenish) || bf.replenish || {};
    const out = String(stdout || '') + String(stderr || '');
    const m = out.match(/CROSS SWAP SETTLED:\s*claimed\s+(\d+)/i);
    if (!err && m) {
      Object.assign(rec, { status: 'settled', claimed_atoms: Number(m[1]), finished_at: Date.now() });
      console.error(`[bridge] replenish SETTLED for job ${j2.job_id}: claimed ${m[1]} atoms back into ${CFG.frontSeqWallet}`);
    } else if (!err) {
      // exit 0 without the settle line — do not claim what was not proven.
      Object.assign(rec, { status: 'unverified', reason: scrubDetail(out), finished_at: Date.now() });
      console.error(`[bridge] replenish exited clean but UNVERIFIED for job ${j2.job_id}: ${rec.reason}`);
    } else {
      Object.assign(rec, { status: 'failed', reason: scrubDetail(out || String(err.message || err)), finished_at: Date.now() });
      console.error(`[bridge] replenish FAILED for job ${j2.job_id} (${rec.reason}) — the front already settled fair (LN in vs asset out); only the restock is missing. `
        + `If a BTC leg was locked, recover it after its T_btc with: ${CFG.seqobCli} xrefund -state-file ${stateFile} -btc-rpc <url> -btc-wallet ${CFG.subasBtcWallet} -btc-chain ${CFG.subasBtcChain} -wait`);
    }
    if (j2.bridge_front) j2.bridge_front.replenish = rec;
    persistJobs();
  });
}

// Reclaim a fronted asset leg the taker never claimed, after T_seq. The mirror of
// refundBridgeHtlcBtc on the asset side.
function refundFrontedSeqLeg({ leg, refundPriv, asset, tSeq, feeSats }) {
  return new Promise((resolve, reject) => {
    if (!CFG.seqRpc || !CFG.frontSeqWallet) return reject(new Error('asset refund not configured (SEQ_RPC + FRONT_SEQ_WALLET)'));
    if (!leg || !leg.txid || !leg.redeem_script || !(Number(leg.amount) > 0) || !refundPriv || !tSeq)
      return reject(new Error('refund fronted asset leg: missing leg{txid,vout,amount,redeem_script} / refundPriv / T_seq — fail closed'));
    const args = ['xseq-refund', '-seq-rpc', CFG.seqRpc, '-seq-wallet', CFG.frontSeqWallet,
      '-txid', String(leg.txid), '-vout', String(leg.vout || 0), '-amount', String(leg.amount),
      '-asset', String(asset), '-redeem-script', String(leg.redeem_script),
      '-t-seq', String(tSeq), '-refund-priv', String(refundPriv)];
    if (Number.isFinite(Number(feeSats)) && Number(feeSats) > 0) args.push('-spend-fee', String(Math.floor(Number(feeSats))));
    execFile(CFG.seqobCli, args, { timeout: CFG.mixedTimeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return reject(new Error(`refund fronted asset leg: ${scrubDetail(err.message)}`));
      resolve(String(stdout || '').trim());
    });
  });
}

// prepareBridgeLegs populates job.legState[unit] for every leg: the per-leg RPCs + amounts from the body,
// and — for the ONE fund-safe rail crossing the io wires (a taker that SELLS the asset and RECEIVES BTC
// over Lightning, against a REVERSE (buy) cross maker whose BTC leg is on-chain) — the MAKER SIDE via the
// real courier handshake (bridge-maker.runReverseBridgeTerms). That handshake hands the maker the LSP's
// OWN btc-claim pubkey, so the maker locks a real on-chain BTC HTLC paying the LSP on the maker's H; we
// ============================================================================
// PAYER-BRIDGE NODE-CAPABILITY GATE (Fix 3). A payer bridge's fund-safety DEPENDS on the LSP's BTC node being
// able to read a confirmed NON-wallet maker CLAIM (the sole on-chain source of P when the maker wins the T_btc
// race) — which REQUIRES an UNPRUNED node with a SYNCED txindex. On a pruned / non-txindex node the HTLC-spend
// classifier fails CLOSED (UNCERTAIN) forever, so the LSP can never recoup a maker-claim front. Rather than only
// WARN per-classifier-call, REFUSE to originate a payer bridge (prepareBridgeLegs) — and log loudly at bring-up
// — when the node is not capable. Shells to seqob-cli xsubas-node-caps (which runs the SAME
// xchain.CheckClassifierNodeCapabilities the classifier relies on); a non-zero exit (not capable / unreachable /
// old binary lacking the subcommand) => fail closed (refuse). Result cached with a short TTL.
function checkPayerBridgeNodeCaps() {
  return new Promise((resolve) => {
    if (!CFG.subasBtcRpc) return resolve({ ok: false, reason: 'SUBAS_BTC_RPC not configured — no BTC node to gate' });
    const args = ['xsubas-node-caps', '-btc-rpc', CFG.subasBtcRpc, '-btc-chain', CFG.subasBtcChain];
    if (CFG.subasBtcWallet) args.push('-btc-wallet', CFG.subasBtcWallet);
    execFile(CFG.seqobCli, args, { timeout: 20000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, reason: 'BTC node capable (unpruned + synced txindex)' });
      // Non-zero exit (1 = not capable; 2 = usage/node unreachable) OR ENOENT (an older seqob-cli without the
      // subcommand) — fail closed: refuse payer bridges. Surface the CLI's stderr reason for the operator.
      const reason = scrubDetail(String((stderr && String(stderr).trim()) || (err && err.message) || 'node-caps check failed'));
      resolve({ ok: false, reason });
    });
  });
}
let _payerBridgeCaps = null;   // { ok, reason, at } — cached node-caps verdict
const PAYER_CAPS_TTL_MS = 5 * 60 * 1000;
async function payerBridgeNodeCapsOk({ force = false } = {}) {
  const now = Date.now();
  if (!force && _payerBridgeCaps && (now - _payerBridgeCaps.at) < PAYER_CAPS_TTL_MS) return _payerBridgeCaps;
  const res = await checkPayerBridgeNodeCaps();
  _payerBridgeCaps = { ...res, at: now };
  return _payerBridgeCaps;
}

// parse+verify that HTLC (claim==LSP, H, refund, CLTV) BEFORE recording it, so leg-bridge only ever fronts
// once the recoup is provably locked to the LSP. Any other crossing shape (or a missing taker key) leaves
// the maker side UNSET, so every value move fails closed (stall, never mis-front). Async (opens a relay
// WS). Records the outcome on job.bridgeHandshake and the taker-facing terms on job.bridge_terms.
async function prepareBridgeLegs({ match, body, job }) {
  const plan = planSettlement(match);
  const { bridged, native } = classifyLegs(plan);
  job.legState = job.legState || {};
  for (const leg of [...bridged, ...native]) {
    const isBtc = leg.unit === 'btc';
    const s = job.legState[leg.unit] = job.legState[leg.unit] || {};
    s.unit = leg.unit; s.bridge = !!leg.bridge; s.lnSide = leg.lnSide || null;
    s.amountSat = bridgeLegAmount(body, leg);
    // On-chain end RPC/wallet: BTC leg -> bitcoind; asset leg -> the Sequentia node.
    s.onchainRpc = isBtc ? CFG.subasBtcRpc : CFG.seqRpc;
    s.onchainWallet = isBtc ? CFG.subasBtcWallet : CFG.seqWallet;
    s.tipRpc = s.onchainRpc;
    // The LN end of the leg lives on the TAKER's hosted node (its hold on H); the LSP pays it from its own
    // node (see makeBridgeIo's lspRpc). observe reads the hold via this rpc.
    s.lnRpc = s.lnRpc || (isBtc ? targetFor('btc', null, body.btc_node_key || null).rpc
                                : targetFor('seq', resolveAsset(body.asset), body.node_key || null).rpc);
  }

  // The maker handshake — ONLY for the proven, io-supported crossing: BTC leg bridged, lnSide 'receiver'
  // (taker sells the asset, receives BTC over LN), against a reverse maker. Everything else stays unwired
  // (fail closed). Never throws out of the job: a failure records job.bridgeHandshake.error and leaves the
  // maker side unset, so the driver fails closed rather than the job crashing.
  // ONE source of truth with the wallet's pre-Review capability check (bridge-driver.crossingShapeSupported):
  // the wired shape is BTC-leg bridged / lnSide 'receiver' (taker sells asset, receives BTC over LN) with a
  // native asset leg. If the wallet ever promised a bridge for another shape, this refuses it identically.
  const canBridge = crossingShapeSupported(plan);
  if (!canBridge) {
    // NAME THE SHAPE THAT WAS REFUSED, not just the list of shapes that are wired. The single sentence
    // this used to emit enumerated only BTC-leg crossings, so the one crossing takers actually hit here —
    // an ASSET-leg crossing, where the maker rests the asset on-chain and the taker wants it over
    // Lightning — surfaced as "not wired" with no hint that it is a different, missing capability rather
    // than a mis-shaped take. An operator reading a job error should be able to tell those apart.
    const al = plan.assetLeg;
    const assetCross = !!(al && al.bridge);
    job.bridgeHandshake = { ok: false, error: assetCross
      ? `this crossing needs the ASSET leg bridged (lnSide '${al.lnSide}': one end settles the asset over Lightning, the other on-chain). The LSP cannot DELIVER an asset over Lightning and be made whole for it yet, so it refuses the take outright rather than accept a hold it cannot fill. Wired today: a BTC-leg crossing with a native asset leg, either direction.`
      : 'this crossing shape is not wired (only a BTC-leg crossing with a native asset leg, either direction: taker-sells-asset/receives-BTC-over-LN vs a reverse maker, or taker-buys-asset/pays-BTC-over-LN vs a forward maker)' };
    return plan;
  }

  // PAYER bridge (buy: the taker pays BTC over LN, receives the asset on-chain). The TAKER mints H + holds P
  // and hands H + its OWN asset-claim key. The LSP runs the FORWARD maker handshake TERMS round (no funding
  // here) and records the recoup wiring: it will FUND an on-chain BTC HTLC paying the maker (receiverClaimPub)
  // on H, refundable to the LSP at T_btc — but only LATER (fundOnchain), after the taker's BTC-LN hold is HELD
  // (stepPayerLn). Sizes the hold from T_seq (requiredTakerHold). The post-fund BtcLegFunded send + the maker's
  // SeqLegLocked verify+relay (sendForwardBtcLegFunded) is the E2E-completion boundary (a LIVE forward maker,
  // which this environment does not run); the kept-alive session carries it.
  if (plan.btcLeg && plan.btcLeg.bridge && plan.btcLeg.lnSide === 'payer') {
    const takerHash = String(body.hash_h || body.payment_hash || '').toLowerCase();
    const takerSeqClaimPub = body.taker_seq_claim_pub || body.takerSeqClaimPub || '';
    if (!/^[0-9a-f]{64}$/.test(takerHash)) {
      job.bridgeHandshake = { ok: false, error: 'payer bridge needs hash_h (H = SHA256(P); the TAKER mints P) — fail closed' };
      return plan;
    }
    if (!/^[0-9a-fA-F]{66}$/.test(takerSeqClaimPub)) {
      job.bridgeHandshake = { ok: false, error: 'payer bridge needs taker_seq_claim_pub (the taker\'s OWN asset-claim key on H; the LSP never holds a taker key) — fail closed' };
      return plan;
    }
    if (!body.offer_id || !body.maker_pubkey) {
      job.bridgeHandshake = { ok: false, error: 'payer bridge needs offer_id + maker_pubkey to lift the forward maker' };
      return plan;
    }
    // OVERPAY GUARD. The LSP FUNDS the BTC leg for the taker; runForwardBridgeTerms binds the maker's demanded
    // BTC to expect.btcSats ONLY when it is > 0 (a 0/absent bound SKIPS the upper-bound check, so the maker
    // could demand ANY amount and the LSP would fund it). Require a real positive btc_sats BEFORE the terms
    // round so the price upper-bound always binds. Fail closed (nothing funded); the dispatch also 422s this
    // up front.
    if (!(Number(body.btc_sats) > 0)) {
      job.bridgeHandshake = { ok: false, error: 'payer bridge needs btc_sats > 0 to bound the price the LSP funds (else the maker could demand any BTC amount — overpay) — fail closed' };
      return plan;
    }
    if (!CFG.subasBtcRpc || !CFG.subasBtcWallet) {
      job.bridgeHandshake = { ok: false, error: 'BTC on-chain backend (SUBAS_BTC_RPC + SUBAS_BTC_WALLET) not configured — cannot fund the bridged BTC leg' };
      return plan;
    }
    // Fix 3 — NODE-CAPS GATE: a payer bridge's recoup reads a confirmed NON-wallet maker claim off-chain to learn
    // P, which needs an UNPRUNED node with a SYNCED txindex. Refuse to ORIGINATE the bridge (no handshake, no
    // funding) on an incapable node — else the front is stranded (the classifier fails closed forever). Fail
    // closed on an unreadable/incapable node (payer-bridge fund-safety depends on this classifier).
    const caps = await payerBridgeNodeCapsOk();
    if (!caps.ok) {
      job.bridgeHandshake = { ok: false, error: `payer bridge REFUSED — the LSP's BTC node cannot read a non-wallet maker claim (needs txindex + unpruned): ${caps.reason}. Payer-bridge recoup depends on it; fail closed (nothing funded).` };
      console.error('[bridge] payer bridge REFUSED (node caps):', caps.reason);
      return plan;
    }
    let session = null;
    try {
      session = await openForwardBridgeSession({
        offer: { offer_id: body.offer_id, maker_pubkey: body.maker_pubkey },
        relayBase: relayForOffer(body.relay_url),
        takeAtoms: BigInt(Number(body.asset_atoms) || 0),
      });
      const terms = await runForwardBridgeTerms({ session,
        expect: { btcSats: Number(body.btc_sats) || 0, seqAtoms: Number(body.asset_atoms) || 0 } });

      // Read the live seq tip to size + bound the taker's hold from T_seq. Unreadable => fail closed.
      let seqTip;
      try { const so = await xhtlcObserve({ rpc: CFG.seqRpc, txid: '0'.repeat(64), vout: 0 }); seqTip = Number(so && so.tip); }
      catch (e) {
        try { session.close(); } catch {}
        job._bridgeSession = null;
        job.bridgeHandshake = { ok: false, error: `payer bridge could not read the seq tip — fail closed (nothing funded): ${scrubDetail(String((e && e.message) || e))}` };
        persistJobs();
        return plan;
      }
      const holdReq = requiredTakerHold({ seqTip, seqRefundHeight: Number(terms.seqLocktime) });
      if (!holdReq.ok) {
        try { session.close(); } catch {}
        job._bridgeSession = null;
        job.bridgeHandshake = { ok: false, error: `payer bridge hold-life vs T_seq refused (nothing funded): ${holdReq.reason}` };
        persistJobs();
        console.error('[bridge] payer hold-life vs T_seq REFUSED:', holdReq.reason);
        return plan;
      }

      // BRIDGED BTC leg (payer): record the recoup wiring the fund action + the driver need.
      const sb = job.legState.btc;
      sb.hashH = takerHash;
      sb.receiverClaimPub = terms.makerBtcClaimPubHex;   // the on-chain HTLC's claim branch pays the maker with P
      sb.cltv = Number(terms.btcLocktime);               // T_btc — the LSP-refund height on the HTLC we fund
      sb.amountSat = Number(terms.btcAmount) || Number(body.btc_sats) || sb.amountSat;
      sb.lnSide = 'payer';
      sb.lnRpc = CFG.mixedBtcRpc || sb.lnRpc;             // the hold lives at the LSP's OWN node (also set in observe)
      sb.lnExpiryBlocks = holdReq.minFinalCltvBlocks;

      // NATIVE asset leg: the maker locks the asset TO THE TAKER on H (verified + relayed after funding).
      const sa = job.legState.asset;
      if (sa) {
        sa.makerSeqRefundPub = terms.makerSeqRefundPubHex; sa.seqLocktime = terms.seqLocktime;
        sa.seqAmount = terms.seqAmount; sa.seqAsset = resolveAsset(body.asset); sa.takerSeqClaimPub = takerSeqClaimPub;
      }

      job._bridgeSession = session;   // kept alive for the forward BtcLegFunded send + SeqLegLocked verify+relay (E2E boundary: a live maker)
      job.bridge_terms = { hash_h: takerHash, maker_btc_claim_pub: terms.makerBtcClaimPubHex,
        maker_seq_refund_pub: terms.makerSeqRefundPubHex, taker_seq_claim_pub: takerSeqClaimPub,
        btc_locktime: terms.btcLocktime, seq_locktime: terms.seqLocktime, seq_amount: terms.seqAmount, btc_amount: terms.btcAmount,
        seq_tip: seqTip, hold_expiry_secs: holdReq.holdExpirySecs, hold_min_final_cltv: holdReq.minFinalCltvBlocks };
      job.bridgeHandshake = { ok: true, direction: 'payer' };
      persistJobs();
      console.error('[bridge] forward maker terms: T_btc', terms.btcLocktime, 'T_seq', terms.seqLocktime, 'on taker H', takerHash);
    } catch (e) {
      // RELEASE THE LIFT, don't just drop the socket. session.fail() reaches the MAKER
      // through the courier so it frees its single in-flight slot at once; closing the
      // socket is what tells the RELAY. Without the explicit fail, a failed take left the
      // maker "busy" and the offer answering "another lift is in flight" for its whole
      // timeout — so a taker retrying down the book kept colliding with offers its own
      // previous attempts had wedged.
      try { session && (await session.fail('taker_abort', 'handshake failed; releasing the lift')); } catch {}
      try { session && session.close(); } catch {}
      job._bridgeSession = null;
      job.bridgeHandshake = { ok: false, error: `forward maker handshake failed (nothing funded): ${scrubDetail(String((e && e.message) || e))}` };
    }
    return plan;
  }

  const takerSeqRefundPub = body.taker_seq_refund_pub || body.takerSeqRefundPub || '';
  if (!/^[0-9a-fA-F]{66}$/.test(takerSeqRefundPub)) {
    job.bridgeHandshake = { ok: false, error: 'bridged sell needs taker_seq_refund_pub (the taker\'s OWN asset-refund key; the LSP never holds a taker key) — fail closed' };
    return plan;
  }
  if (!body.offer_id || !body.maker_pubkey) {
    job.bridgeHandshake = { ok: false, error: 'bridged take needs offer_id + maker_pubkey to lift the reverse maker' };
    return plan;
  }
  if (!CFG.subasBtcRpc || !CFG.subasBtcWallet) {
    job.bridgeHandshake = { ok: false, error: 'BTC on-chain backend (SUBAS_BTC_RPC + SUBAS_BTC_WALLET) not configured — cannot recoup the bridged BTC leg' };
    return plan;
  }
  const lspClaim = newBridgeClaimKeypair();   // the LSP's BTC claim key; its priv bounds the recoup
  let session = null;
  try {
    session = await openReverseBridgeSession({
      offer: { offer_id: body.offer_id, maker_pubkey: body.maker_pubkey },
      relayBase: relayForOffer(body.relay_url),
      takeAtoms: BigInt(Number(body.asset_atoms) || 0),
    });
    const hs = await runReverseBridgeTerms({ session,
      lspBtcClaimPubHex: lspClaim.pubHex, takerSeqRefundPubHex: takerSeqRefundPub,
      expect: { btcSats: Number(body.btc_sats) || 0, seqAtoms: Number(body.asset_atoms) || 0 } });

    // BRIDGED BTC leg (receiver): the maker's real on-chain BTC HTLC, verified locked to the LSP on H.
    const sb = job.legState.btc;
    sb.hashH = hs.hashHex;
    sb.htlc = { txid: hs.btcHtlc.txid, vout: hs.btcHtlc.vout, amount: hs.btcHtlc.amount,
      script: hs.btcHtlc.redeemScriptHex, cltv: hs.btcHtlc.cltv, lockedTo: 'lsp', refundPub: hs.btcHtlc.refundPubHex };
    sb.lspClaimPriv = lspClaim.privHex;      // LSP-held; the claim key that recoups exactly this HTLC
    sb.verifiedClaimLsp = true;              // parse-verified at handshake (P2SH binding re-checked in observe)
    sb.amountSat = hs.btcAmount;             // front the LN for exactly what the recoup pays
    // recvBolt11 / the taker's hold on H is filled by the taker's follow-up (it can only mint the hold
    // AFTER it learns H below); until then frontLn fails closed. lnExpiryBlocks irrelevant for a receiver leg.

    // NATIVE asset leg (direct taker<->maker): the terms the taker needs to fund its OWN asset HTLC.
    const sa = job.legState.asset;
    if (sa) { sa.makerSeqClaimPub = hs.makerSeqClaimPubHex; sa.seqLocktime = hs.seqLocktime; sa.seqAmount = hs.seqAmount; sa.seqAsset = resolveAsset(body.asset); }

    // W1 — LOCKTIME-ORDERING GATE. Before recording the handshake OK (which lets the driver front the
    // taker's LN hold), verify the maker's BTC-HTLC refund locktime T_btc is comfortably LATER, in
    // WALL-CLOCK, than the last moment the shared preimage P can be used against the LSP. Otherwise a
    // malicious maker with a SHORT T_btc that clears the pure core's naive block runway can front-bleed
    // the LSP: front the ~2h hold, refund its BTC at T_btc, THEN reveal P by claiming the taker's asset —
    // the LSP learns P too late and its recoup target is already gone (full-front loss). We read both tips
    // and refuse unless btc_refund_wall >= seq_refund_wall + hold_life + margin(6 BTC blocks). ANY failure
    // to read the tips or a failed gate => fail closed (nothing has been fronted): wipe the recoup wiring
    // so even a stray driver tick can only stall, close the session, and record the refusal.
    let btcTip, seqTip;
    try {
      const bo = await xhtlcObserve({ rpc: CFG.subasBtcRpc, wallet: CFG.subasBtcWallet, txid: sb.htlc.txid, vout: sb.htlc.vout });
      const so = await xhtlcObserve({ rpc: CFG.seqRpc, txid: '0'.repeat(64), vout: 0 });
      btcTip = Number(bo && bo.tip); seqTip = Number(so && so.tip);
    } catch (e) {
      try { session && session.close(); } catch {}
      job._bridgeSession = null;
      if (job.legState.btc) delete job.legState.btc.verifiedClaimLsp;
      job.bridgeHandshake = { ok: false, error: `locktime-ordering gate could not read chain tips — fail closed (nothing fronted): ${scrubDetail(String((e && e.message) || e))}` };
      persistJobs();
      return plan;
    }
    // The gate sizes the taker's required front-HTLC survival from T_seq itself (requiredTakerHold, one BTC-time
    // assumption) and demands the maker's T_btc give at least that many BTC blocks of recoup runway; a short or
    // self-traded T_btc (or a collapsed/too-far T_seq) fails closed here. The honest fleet with a SHORT T_btc is
    // correctly REFUSED and the wallet falls back to native — that is the fund-safe-by-construction behaviour.
    const gate = checkBridgeLocktimeOrdering({
      btcTip, btcRefundHeight: Number(sb.htlc.cltv),
      seqTip, seqRefundHeight: Number(hs.seqLocktime),
    });
    if (!gate.ok) {
      try { session && session.close(); } catch {}
      job._bridgeSession = null;
      if (job.legState.btc) delete job.legState.btc.verifiedClaimLsp;   // no recoup wiring survives a refusal
      job.bridgeHandshake = { ok: false, error: `locktime-ordering gate refused (nothing fronted): ${gate.reason}` };
      persistJobs();
      console.error('[bridge] locktime-ordering gate REFUSED:', gate.reason);
      return plan;
    }

    // W2 — HOLD-LIFE vs T_seq. The taker's BTC-LN hold must stay SETTLEABLE until strictly AFTER the maker's
    // latest possible asset claim (T_seq wall-clock) + reorg/settle margin — else an adversarial maker WAITS
    // for a short hold to lapse, THEN claims the taker's asset (reveals P): the taker's dead hold collects
    // nothing while its asset is gone (full asset loss). Two guards, both fail-closed (nothing fronted yet):
    //   FIX 2 — BOUND T_seq: refuse a maker whose T_seq is unreasonably far from the live seq tip, so the
    //     taker's hold AND the LSP's fronted-funds lock are bounded to a sane maximum (a few hours of blocks).
    //   Publish the required hold expiry + the front HTLC's min-final-CLTV (sized from T_seq + the live seq
    //     tip) so the taker mints a hold that outlives T_seq and the LSP routes its front (frontLn getroute)
    //     with an HTLC that cannot lapse before the maker's latest claim. requiredTakerHold enforces BOTH the
    //     bound and the LN max-CLTV feasibility; either failing => fail closed here (never front).
    const holdReq = requiredTakerHold({ seqTip, seqRefundHeight: Number(hs.seqLocktime) });
    if (!holdReq.ok) {
      try { session && session.close(); } catch {}
      job._bridgeSession = null;
      if (job.legState.btc) delete job.legState.btc.verifiedClaimLsp;
      job.bridgeHandshake = { ok: false, error: `hold-life vs T_seq refused (nothing fronted): ${holdReq.reason}` };
      persistJobs();
      console.error('[bridge] hold-life vs T_seq REFUSED:', holdReq.reason);
      return plan;
    }
    // EARLY handshake reject only: requiredTakerHold above already failed closed (holdReq.ok) if T_seq is
    // out of bound or the required CLTV exceeds the LN maximum. frontMinFinalCltv is recorded for diagnostics
    // and the taker's own hold sizing (via bridge_terms.hold_min_final_cltv), but is NO LONGER the minted
    // value — frontLn re-derives the mint target from the LIVE tips (frontHtlcMintTarget), pinning the front
    // HTLC's absolute expiry to T_btc - claimMargin, so no stale handshake delta can drift the minted expiry.
    sb.frontMinFinalCltv = holdReq.minFinalCltvBlocks;

    job._bridgeSession = session;            // kept alive so the taker's funded asset leg can be relayed in
    job.bridge_terms = { hash_h: hs.hashHex, maker_seq_claim_pub: hs.makerSeqClaimPubHex,
      seq_locktime: hs.seqLocktime, seq_amount: hs.seqAmount, btc_amount: hs.btcAmount,
      btc_htlc_txid: hs.btcHtlc.txid, btc_htlc_cltv: hs.btcHtlc.cltv,
      // W2 hold-life vs T_seq — the taker mints its BTC-LN hold with THIS expiry (seconds) so it stays
      // settleable until after T_seq + margin, and hands hold_min_final_cltv to /bridge/front so the LSP's
      // front HTLC carries enough CLTV runway. seq_tip is the live tip these were sized against.
      seq_tip: seqTip, hold_expiry_secs: holdReq.holdExpirySecs, hold_min_final_cltv: holdReq.minFinalCltvBlocks };
    job.bridgeHandshake = { ok: true };
    persistJobs();
    console.error('[bridge] maker locked BTC HTLC to the LSP:', hs.btcHtlc.txid, 'on H', hs.hashHex);
  } catch (e) {
    try { session && session.close(); } catch {}
    job._bridgeSession = null;
    job.bridgeHandshake = { ok: false, error: `maker handshake failed (nothing fronted): ${scrubDetail(String((e && e.message) || e))}` };
  }
  return plan;
}

// runBridgedSwapJob: the async job that drives a whole bridged take. Mirrors the over-0conf mixed path:
// persist-before-broadcast (the job is set BEFORE any funding), swap_nonce idempotency, resumable. The
// fund-safety is the pure driver; this only supplies the live io.
async function runBridgedSwapJob(body, job) {
  let match;
  try { match = buildBridgeMatchFromBody(body); }
  catch (e) { return { ok: false, error: `bridged take: ${scrubDetail(String((e && e.message) || e))}` }; }
  const plan = await prepareBridgeLegs({ match, body, job });
  if (plan.happyCoincidence) {
    return { ok: false, handled_by: 'native',
      error: 'this match is a happy coincidence (rails coincide) — settle it natively, not via the bridge' };
  }
  // The maker handshake must have secured the recoup (BTC HTLC locked to the LSP) before we drive any
  // value move — else the driver would only stall. Fail closed here with the exact reason.
  if (job.bridgeHandshake && job.bridgeHandshake.ok === false) {
    return { ok: false, rail: 'bridged', settlement_plan: bridgeplanSummary(plan),
      error: `bridged take not settled: ${job.bridgeHandshake.error}` };
  }
  const io = makeBridgeIo({ match, body, job });
  const r = await runBridgedSwap({ match, io, driverCfg: { pollMs: 3000, maxTicks: Math.ceil(CFG.mixedTimeoutMs / 3000) } });
  return r.ok
    ? { ok: true, settled: true, rail: 'bridged', finality: 'confirming', anchor_bound: true,
        settlement_plan: bridgeplanSummary(plan), legs: r.legs }
    // W2(b): a pre-front maxTicks exhaustion is RESUMABLE (nothing fronted, the taker's asset leg is
    // already committed) — surface `interrupted` so the job is marked 'interrupted' (re-driven by
    // resume-on-boot) rather than terminal 'failed', which would strand the taker.
    : { ok: false, rail: 'bridged', error: `bridged swap did not settle: ${scrubDetail(r.reason || 'unknown')}`,
        settlement_plan: bridgeplanSummary(plan), legs: r.legs || [], ...(r.interrupted ? { interrupted: true } : {}) };
}

// A compact, wire-friendly view of the plan for the wallet's honest net-terms display.
function bridgeplanSummary(plan) {
  const c = classifyLegs(plan);
  return { bridged: !plan.happyCoincidence,
    btc_leg: plan.btcLeg && { rail: plan.btcLeg.rail, bridge: plan.btcLeg.bridge, lnSide: plan.btcLeg.lnSide, jitInbound: plan.btcLeg.jitInbound },
    asset_leg: plan.assetLeg && { rail: plan.assetLeg.rail, bridge: plan.assetLeg.bridge, lnSide: plan.assetLeg.lnSide, jitInbound: plan.assetLeg.jitInbound },
    bridge_legs: c.bridged.map((l) => l.unit), jit_legs: c.jit.map((l) => l.unit) };
}

// /rails probe cache: 10s per asset (4 relay fetches per miss).
const _railsCache = new Map();

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
const authed = (req) => (req.headers['authorization'] || '') === `Bearer ${CFG.token}`;
// A request's body is read once, before any handler: a device's signature is over its bytes, and
// the gate and the handler must read the same parse of them. -> the bytes, or null for a body
// over the limit (the connection is dropped) or a request that broke off.
const BODY_MAX = 1 << 20;
function readRawBody(req) {
  return new Promise((resolve) => {
    const chunks = []; let size = 0, done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > BODY_MAX) { end(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => end(Buffer.concat(chunks)));
    req.on('error', () => end(null));
    req.on('close', () => end(null));
  });
}
// The JSON of a body: {} for none, null for bytes that are not JSON.
function parseBody(raw) {
  if (!raw || !raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')); } catch { return null; }
}
// What a handler reads: the parse the gate read (the server sets it before any handler runs).
function readBody(req) { return Promise.resolve(req.lspBody === undefined ? {} : req.lspBody); }

// Who may act on a hosted node, and who may list them all (device-auth.mjs).
const DEVICE_AUTH = makeDeviceAuth({
  legacy: CFG.allowLegacyBearer,
  deviceOfRecord: (nodeKey) => { const rec = PROV && PROV.getByKey(nodeKey); return rec ? rec.deviceTransportPubkey || null : null; },
  log: (...a) => console.error(...a),
});
const ADMIN_AUTH = makeAdminAuth({ adminToken: CFG.adminToken, publicToken: CFG.token });

// Read-only JSON-RPC to the Sequentia node (CFG.seqRpc = http://user:pass@host:port).
// Used only by the public /anchor read below.
async function seqRpcCall(method, params = []) {
  if (!CFG.seqRpc) throw new Error('SEQ_RPC not configured');
  const u = new URL(CFG.seqRpc);
  const auth = 'Basic ' + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
  const endpoint = `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: auth },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'lsp-anchor', method, params }),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json();
  if (j.error) throw new Error((j.error && j.error.message) || `seq rpc ${method} error`);
  return j.result;
}

// Read-only JSON-RPC to the LSP's OWN bitcoind (CFG.subasBtcRpc) — the node that funds + refunds the payer
// bridge's BTC HTLC. Used only for fee estimation (estimatesmartfee) when sizing/bumping a refund (Fix 2).
async function btcRpcCall(method, params = []) {
  if (!CFG.subasBtcRpc) throw new Error('SUBAS_BTC_RPC not configured');
  const u = new URL(CFG.subasBtcRpc);
  const auth = 'Basic ' + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
  const endpoint = `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: auth },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'lsp-fee', method, params }),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json();
  if (j.error) throw new Error((j.error && j.error.message) || `btc rpc ${method} error`);
  return j.result;
}

// Fee estimate (sat/vB) for a BTC tx that must confirm within `targetBlocks`, via estimatesmartfee. bitcoind
// returns feerate in BTC/kvB; convert to sat/vB. On a fresh chain (no fee data) estimatesmartfee returns no
// feerate (or an `errors` array) -> fall back to CFG.refundFeeFallbackSatPerVb so a refund is NEVER un-sized
// (an un-sized refund is exactly the Fix-2 fund-loss: it stalls 0-conf past the hold and a maker claim wins).
async function estimateBtcFeeSatPerVb(targetBlocks) {
  try {
    const r = await btcRpcCall('estimatesmartfee', [Math.max(1, Math.floor(Number(targetBlocks) || 1))]);
    const btcPerKvb = r && Number(r.feerate);
    if (Number.isFinite(btcPerKvb) && btcPerKvb > 0) return (btcPerKvb * 1e8) / 1000;
  } catch { /* node unreachable / no fee data -> fall back below */ }
  return CFG.refundFeeFallbackSatPerVb;
}

// Short-TTL cache for the no-param /anchor tip. That path is unauthenticated (the wallet needs it
// before login and the taker's T_seq guard polls it during a swap) and each miss costs two Sequentia
// RPCs, so a hot loop or a burst of clients would amplify into RPC load. The tip only moves once per
// block (~seconds apart at most), and it is fully public, so a couple of seconds of staleness is
// harmless. Only the no-param tip is cached; tx/block lookups are per-swap and keyed, not hot.
let _anchorTip = { at: 0, body: null };
const ANCHOR_TIP_TTL_MS = 3000;

// Payment names (lnaddr.mjs): `name@LNADDR_DOMAIN`, paid over LNURL-pay by any Lightning wallet
// and by receive code by a Sequentia wallet. Public, before the token check: a payer's wallet holds
// no token, and everything a wallet tells it is signed by the name's key. LNADDR=0 turns it off.
const lnaddrLog = (...a) => console.log(...a);
const lnaddrDomain = (process.env.LNADDR_DOMAIN || '').trim() || 'sequentiatestnet.com';
const lnaddr = (process.env.LNADDR || '').trim() === '0' ? null : makeLnaddr({
  domain: lnaddrDomain,
  base: (process.env.LNADDR_BASE || '').trim() || `https://${lnaddrDomain}/lsp`,
  storePath: (process.env.LNADDR_STORE || '').trim() || (CFG.provDir ? path.join(CFG.provDir, 'lnaddr-names.json') : ''),
  minSat: 1,
  maxSat: null,
  ...parseLnaddrEnv(process.env, { log: lnaddrLog }),
  log: lnaddrLog,
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (lnaddr) { try { if (await lnaddr.handle(req, res, url)) return; } catch (e) { console.log('[lnaddr]', e && e.message); if (!res.headersSent) return send(res, 500, { ok: false, error: 'payment name service failed' }); return; } }
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, service: 'seqln-lsp' });
  // GET /anchor            -> the Sequentia tip's CURRENT Bitcoin-anchor height.
  // GET /anchor?block=<hash> -> the Bitcoin-anchor height of THAT specific block.
  // GET /anchor?tx=<txid>    -> the Bitcoin-anchor height of the block that CONFIRMED that tx.
  // The cross-chain claim gate needs the anchor of the SWAP LEG'S OWN block (the block that holds the
  // maker's HTLC output), NOT the tip: a block's anchor is FIXED (it never rises as the chain
  // advances), and the leg's anchor must be >= the BTC-lock height so a Bitcoin reorg that drops
  // the BTC-lock block also drops the anchored Sequentia block (valid transactions return to the
  // mempool and can be mined again, so anchor alignment lowers rather than eliminates mismatch
  // risk). Serving it here (node-sourced, keyed to the leg's own tx/block) lets
  // the wallet verify the leg's real anchor instead of trusting the maker's self-reported number.
  // A null anchor_height means "not confirmed yet" (the caller WAITS). Public chain data, so it sits
  // before the token check like /health.
  if (req.method === 'GET' && url.pathname === '/anchor') {
    try {
      const txParam = url.searchParams.get('tx');
      const blockParam = txParam ? null : url.searchParams.get('block');
      // anchor_status is getanchorstatus's live node health ("ok").
      // pos_anchor_status is header anchorstatus (standing/replaced/undecided).
      const anchorStatus = async () => {
        try { const s = await seqRpcCall('getanchorstatus'); return (s && s.anchorstatus) ?? null; }
        catch { return null; }
      };
      const finalityFields = blk => ({
        poscertified: blk.poscertified ?? null,
        posfinal: blk.posfinal, posstatus: blk.posstatus, pos_anchor_status: blk.anchorstatus,
        anchordepth: blk.anchordepth, proofheight: blk.proofheight,
        unresolvedconflict: blk.unresolvedconflict, chain_operational: blk.chain_operational,
        healthy_chain: blk.healthy_chain,
      });
      const anchorOfBlock = async (hash) => {
        let blk; try { blk = await seqRpcCall('getblockheader', [hash, true]); }
        catch { return { ok: true, anchor_height: null }; }   // not yet confirmed/known
        // ORPHAN GUARD. getblock answers for blocks that are no longer part of
        // anything: it reads the block index, not the chain, so a header from an
        // orphaned block still returns a perfectly well-formed anchorheight. A
        // caller that trusts it is reading a verdict about a block the network has
        // abandoned — the exact defect the Go gate fixed with BlockOnActiveChain.
        // Core reports confirmations = -1 for a block off the active chain, so that
        // is the authoritative answer and it is published rather than inferred.
        const onActiveChain = (blk.confirmations ?? -1) >= 0;
        return { ok: true, block: hash, height: (blk.height ?? null),
          anchor_height: (blk.anchorheight ?? null), anchor_hash: (blk.anchorhash ?? null),
          on_active_chain: onActiveChain,
          ...finalityFields(blk),
          anchor_status: await anchorStatus() };
      };
      if (txParam) {
        if (!/^[0-9a-fA-F]{64}$/.test(txParam)) return send(res, 400, { ok: false, error: 'bad txid' });
        let tx; try { tx = await seqRpcCall('getrawtransaction', [txParam, true]); }
        catch { return send(res, 200, { ok: true, tx: txParam, anchor_height: null }); }   // unknown/unconfirmed
        if (!tx || !tx.blockhash) return send(res, 200, { ok: true, tx: txParam, anchor_height: null });   // in mempool, no block yet
        return send(res, 200, { ...(await anchorOfBlock(tx.blockhash)), tx: txParam });
      }
      if (blockParam) {
        if (!/^[0-9a-fA-F]{64}$/.test(blockParam)) return send(res, 400, { ok: false, error: 'bad block hash' });
        return send(res, 200, await anchorOfBlock(blockParam));
      }
      const now = Date.now();
      if (_anchorTip.body && (now - _anchorTip.at) < ANCHOR_TIP_TTL_MS)
        return send(res, 200, _anchorTip.body);
      const info = await seqRpcCall('getblockchaininfo');
      const blk = await seqRpcCall('getblockheader', [info.bestblockhash, true]);
      // The no-param tip reading is what an asset FUNDER waits on before it funds
      // (its anchor must reach the BTC-leg height first), so it carries the health
      // flag too — an unhealthy anchor must never be mistaken for a caught-up one.
      const body = { ok: true, height: info.blocks, ...finalityFields(blk),
        anchor_height: (blk.anchorheight ?? null), anchor_hash: (blk.anchorhash ?? null),
        anchor_status: await anchorStatus() };
      _anchorTip = { at: now, body };
      return send(res, 200, body);
    } catch {
      return send(res, 502, { ok: false, error: 'anchor unavailable' });   // generic — never surface the internal RPC endpoint
    }
  }
  // PUBLIC, read-only: what the room-to-receive service holds, sold and turned away, in aggregate
  // (sequentiatestnet.com/liquidity). No token, nothing identifying; cached a minute.
  if (req.method === 'GET' && url.pathname === '/stats/inbound') {
    try { return send(res, 200, await inboundStats()); }
    catch { return send(res, 502, { ok: false, error: 'stats unavailable' }); }
  }
  // Every provisioned node at once is the operator's to read, with the operator's own token:
  // the wallets' token and a device's signature open it no more than nothing does, and without
  // an operator token the endpoint is not there. Checked before the wallets' token on purpose.
  if (url.pathname === '/node/list') {
    if (!ADMIN_AUTH.enabled) return send(res, 404, { ok: false, error: 'not found' });
    if (!ADMIN_AUTH.allows(req.headers)) return send(res, 403, { ok: false, error: 'forbidden' });
    if (req.method !== 'GET') return send(res, 404, { ok: false, error: 'not found' });
    try {
      const nodes = [];
      // Refresh by KEY: several device-scoped nodes can share one asset id.
      for (const rec of (PROV ? PROV.list() : [])) {
        const r = await PROV.refresh(rec.key);
        nodes.push({ key: r.key, chain: r.chain || 'seq', asset_id: r.asset_id, label: r.label, status: r.status, node_id: r.node_id,
          host_pubkey: r.host_pubkey, ws_port: r.ws_port, public_ws_path: r.public_ws_path, network: r.network });
      }
      return send(res, 200, { ok: true, nodes });
    } catch (e) { return send(res, 500, { ok: false, error: e.message }); }
  }
  if (!authed(req)) return send(res, 401, { ok: false, error: 'unauthorized (Bearer token required)' });
  // The body, once; then the gate: a request that names a node goes on only when that node's own
  // device signed it (device-auth.mjs). Nothing below this line acts on a node for anyone else.
  const rawBody = await readRawBody(req);
  if (rawBody === null) return;
  req.lspBody = parseBody(rawBody);
  let gate;
  try { gate = DEVICE_AUTH.check({ method: req.method, target: req.url, headers: req.headers, rawBody, body: req.lspBody }); }
  catch (e) { return send(res, 500, { ok: false, error: e.message }); }
  if (!gate.ok) return send(res, gate.status, gate.body);
  try {
    // ----- ORDER BOOK (sub-asset rail): the wallet gates its BUY/SELL toggles on live
    // resting liquidity, and users post their own resting offers (permissionless). Offers
    // rest on the sub-asset relays (localhost, so the wallet reaches them via the LSP).
    //   GET /book?asset=<id> -> { sell_available, buy_available, sell_offers[], buy_offers[] }
    //   ln_direction 5 = resting BUY-asset-with-BTC (a party locks BTC on-chain) => user can SELL.
    //   ln_direction 4 = resting SELL-asset-for-BTC (a party pays asset over LN, INTERACTIVE) => user can BUY.
    // GET /book/unified?asset=<id> -> ONE price-sorted book merging the on-chain cross relay AND
    // the sub-asset LN relays, rail as metadata (Stage 2, rail-agnostic matching). Taker selection
    // is best-price rail-blind; the settlement router bridges the rails on take. The wallet reads
    // this instead of the two separate books. Each entry carries its raw offer so the wallet can
    // construct the take (cross HTLC or sub-asset LN) from the same payload.
    // GET /rails?asset=<id> -> which BTC<->asset rails have LIVE resting liquidity for
    // this asset, per side, so wallets can gate their rail toggles HONESTLY instead of
    // offering a rail with no maker (the "mixed swap did not settle" class). Universal
    // mapping: an offer with trade_dir SELL means the maker sells the asset => the USER
    // can BUY on that rail; BUY => the user can SELL. Rail identity comes from the
    // relay + the offer's settlement: :9955 BTC-leg = cross; :9965 lightning
    // ln_direction 0/1 = submarine, 2/3 = pure-LN; :9966/:9971 = sub-asset.
    if (req.method === 'GET' && url.pathname === '/rails') {
      const assetId = resolveAsset(url.searchParams.get('asset'));
      if (!assetId || assetId === CFG.btcx) return send(res, 400, { ok: false, error: '?asset=<sequentia asset id> is required (not BTC)' });
      const now = Date.now();
      const hit = _railsCache.get(assetId);
      if (hit && now - hit.at < 10_000) return send(res, 200, hit.body);
      const rails = { cross: { buy: false, sell: false }, submarine: { buy: false, sell: false },
                      pureln: { buy: false, sell: false }, subasset: { buy: false, sell: false } };
      const probe = async (relay, classify) => {
        try {
          const rr = await fetch(`${relay}/v1/market/${assetId}/BTC/orderbook`, { signal: AbortSignal.timeout(5000) });
          if (!rr.ok) return;
          for (const o of ((await rr.json()).offers || [])) {
            const rail = classify(o);
            if (!rail) continue;
            const dir = String(o.trade_dir || o.tradeDir || '');
            if (/SELL/.test(dir)) rails[rail].buy = true; else if (/BUY/.test(dir)) rails[rail].sell = true;
          }
        } catch { /* a down relay contributes no liquidity */ }
      };
      const lnRail = (o) => {
        const lt = o.lightning || o.Lightning;
        if (!lt) return null;
        const d = Number(lt.ln_direction ?? lt.lnDirection ?? 0);
        return d <= 1 ? 'submarine' : d <= 3 ? 'pureln' : 'subasset';
      };
      await Promise.all([
        probe(CFG.crossRelay, (o) => ((o.want_asset ?? o.wantAsset) === 'BTC' || (o.offer_asset ?? o.offerAsset) === 'BTC') ? 'cross' : null),
        probe(CFG.relay, lnRail),
        CFG.subasRelay && CFG.subasRelay !== CFG.relay ? probe(CFG.subasRelay, lnRail) : null,
        CFG.subasSellRelay && CFG.subasSellRelay !== CFG.relay ? probe(CFG.subasSellRelay, lnRail) : null,
      ].filter(Boolean));
      const body = { ok: true, asset: assetId, rails };
      _railsCache.set(assetId, { at: now, body });
      return send(res, 200, body);
    }
    if (req.method === 'GET' && url.pathname === '/book/unified') {
      const assetId = resolveAsset(url.searchParams.get('asset'));
      if (!assetId || assetId === CFG.btcx) return send(res, 400, { ok: false, error: '?asset=<sequentia asset id> is required (not BTC)' });
      // THE QUOTE SIDE. This endpoint used to hardcode BTC, so asset<->asset markets
      // (EURX/OILX) had no unified book AT ALL — they were quoted from the same-chain
      // covenant book on-chain or from /lnbook over Lightning, which really is two
      // books for one pair chosen by rail. The split was never by rail; it was by
      // PAIR TYPE, and this is where it lived.
      //
      // Same convention as /lnbook: a real Sequentia asset id for an asset-paired
      // market, else the BTC sentinel. Offer identity is unchanged and the entries'
      // `btcSats` simply carries the quote asset's atoms, so classifyRelayOffer,
      // mergeBook and every consumer work unmodified.
      const quoteParam = url.searchParams.get('quote');
      const quoteId = quoteParam && String(quoteParam).toUpperCase() !== 'BTC' ? resolveAsset(quoteParam) : null;
      if (quoteParam && !quoteId && String(quoteParam).toUpperCase() !== 'BTC')
        return send(res, 400, { ok: false, error: 'unknown ?quote asset' });
      if (quoteId && quoteId === assetId)
        return send(res, 400, { ok: false, error: '?quote must differ from ?asset' });
      const quoteKey = quoteId || 'BTC';
      // Every relay that rests liquidity for this pair, the PURE-LN one included:
      // leaving it out is what forced the ln/ln composer onto a separate book and let
      // it show a different matched offer than every other rail for the same market.
      const relays = [...new Set([CFG.crossRelay, CFG.subasRelay, CFG.subasSellRelay, CFG.plnRelay].filter(Boolean))];
      // The relay keys a market by EXACT base/quote order, and a same-chain resting order can
      // sit under either orientation of the pair — reading only <asset>/<quote> silently
      // dropped everything resting under <quote>/<asset> (the wallet's own book fetch reads
      // both for exactly this reason). Read both; the maker:offer_id dedupe collapses overlap.
      const markets = [`${assetId}/${quoteKey}`, `${quoteKey}/${assetId}`];
      const seen = new Set(), raw = [];
      for (const relay of relays) {
        for (const market of markets) {
          try {
            const rr = await fetch(`${relay}/v1/market/${market}/orderbook`, { signal: AbortSignal.timeout(5000) });
            if (!rr.ok) continue;
            for (const o of ((await rr.json()).offers || [])) {
              const key = (o.maker_pubkey || '') + ':' + (o.offer_id || '');
              if (seen.has(key)) continue; seen.add(key);
              // WHICH RELAY THIS OFFER CAME FROM. The book merges several relays, but a
              // TAKE is an interactive courier session that must be opened against the
              // relay actually holding the offer — anywhere else answers "offer not
              // found or not open". Merging without carrying the origin is what made a
              // matched offer unliftable.
              o._relay = relay;
              raw.push(o);
            }
          } catch { /* a down relay just contributes no liquidity */ }
        }
      }
      // quoteKey enables the same-chain asset<->asset family (the covenant CLOB / plain
      // same-chain intents) for asset-paired markets; a BTC quote keeps the classic shapes.
      const book = buildUnifiedBook(raw, { quote: quoteKey });
      return send(res, 200, { ok: true, asset: assetId, quote: quoteKey,
        asks: book.asks, bids: book.bids,
        best_ask: book.asks[0] || null, best_bid: book.bids[0] || null,
        counts: { asks: book.asks.length, bids: book.bids.length } });
    }
    if (req.method === 'GET' && url.pathname === '/book') {
      const assetId = resolveAsset(url.searchParams.get('asset'));
      if (!assetId || assetId === CFG.btcx) return send(res, 400, { ok: false, error: '?asset=<sequentia asset id> is required (not BTC)' });
      // Mixed same-chain (rails 7/8): ?quote=<real asset id> reads the <asset>/<quote> book —
      // the on-chain leg is the QUOTE asset in BTC's structural place. Absent/BTC = the classic book.
      const quoteParam = url.searchParams.get('quote');
      const quoteId = quoteParam && String(quoteParam).toUpperCase() !== 'BTC' ? resolveAsset(quoteParam) : null;
      const quoteKey = quoteId || 'BTC';
      const relays = [...new Set([CFG.subasSellRelay, CFG.subasRelay].filter(Boolean))];
      const seen = new Set(), sell = [], buy = [];
      for (const relay of relays) {
        let offers = [];
        try {
          const rr = await fetch(`${relay}/v1/market/${assetId}/${quoteKey}/orderbook`, { signal: AbortSignal.timeout(5000) });
          if (rr.ok) offers = (await rr.json()).offers || [];
        } catch { /* a down relay just contributes no liquidity */ }
        for (const o of offers) {
          const lt = o.lightning || {}, dir = Number(lt.ln_direction);
          if (dir !== 4 && dir !== 5) continue;
          const key = (o.maker_pubkey || '') + ':' + (o.offer_id || '');
          if (seen.has(key)) continue; seen.add(key);
          if (dir === 5) {
            const asset_amount = Number(o.want_amount || 0), btc_sats = Number(o.offer_amount || 0);
            sell.push({ offer_id: o.offer_id, maker_pubkey: o.maker_pubkey, ln_direction: 5,
              asset_amount, btc_sats, price_sats_per_atom: asset_amount ? btc_sats / asset_amount : null,
              maker_ln_node: o.maker_ln_node_pubkey || null, onchain_cltv: Number(lt.onchain_cltv || 0),
              expires_at: Number(o.expires_at_unix || 0), interactive: false });
          } else {
            const asset_amount = Number(o.offer_amount || 0), btc_sats = Number(o.want_amount || 0);
            buy.push({ offer_id: o.offer_id, maker_pubkey: o.maker_pubkey, ln_direction: 4,
              asset_amount, btc_sats, price_sats_per_atom: asset_amount ? btc_sats / asset_amount : null,
              maker_ln_node: o.maker_ln_node_pubkey || null, ln_connect_hints: o.ln_connect_hints || null,
              // the maker identity pubkey the wallet locks its BTC HTLC's CLAIM branch to, and the
              // maker's suggested on-chain CLTV delta (the wallet sets T_btc = btc_tip + this-or-more).
              maker_claim_pub: pubkeyHex(lt.maker_claim_pub), onchain_cltv: Number(lt.onchain_cltv || 0),
              expires_at: Number(o.expires_at_unix || 0), interactive: true });
          }
        }
      }
      // Sort each side BEST-FIRST so a taker's offers[0] is the best price, not a relay-random one
      // (the relay serves offers in Go-map iteration order). A SELLER (dir-5 'sell' offers: user gives
      // the asset, receives BTC) wants the HIGHEST sats/atom; a BUYER (dir-4 'buy': user pays BTC) the
      // LOWEST. price_sats_per_atom is null only for a zero-amount offer (filtered above), so treat null
      // as worst.
      sell.sort((a, b) => (b.price_sats_per_atom ?? -Infinity) - (a.price_sats_per_atom ?? -Infinity));
      buy.sort((a, b) => (a.price_sats_per_atom ?? Infinity) - (b.price_sats_per_atom ?? Infinity));
      return send(res, 200, { ok: true, asset: assetId, asset_label: assetLabel(assetId), quote: quoteKey,
        sell_available: sell.length > 0, buy_available: buy.length > 0, sell_offers: sell, buy_offers: buy });
    }

    // GET /lnbook?asset=<id> -> the PURE-LN order book from the SAME relay xpln lifts from (CFG.relay,
    // the pure-LN maker relay on the box). The wallet MUST price + pin the pure-LN rail off this, NOT
    // the on-chain cross book (a different market): quoting the cross book showed a price/amounts that
    // the settle never honoured (xpln lifts a pure-LN offer, whole-offer) and enabled Review on a dead
    // rail whenever cross had liquidity but pure-LN did not. Offer identity mirrors xpln.go exactly:
    // a pure-LN offer carries lightning.ln_direction 2 (LnAssetLNForBTCLN -> the taker can SELL the
    // asset) or 3 (LnBTCLNForAssetLN -> the taker can BUY); asset = base_amount; btc = want_amount,
    // or offer_amount when the offer's give-leg IS the BTC sentinel. Returned best-first so offers[0]
    // is exactly what a pinned xpln will take.
    if (req.method === 'GET' && url.pathname === '/lnbook') {
      const assetId = resolveAsset(url.searchParams.get('asset'));
      if (!assetId || assetId === CFG.btcx) return send(res, 400, { ok: false, error: '?asset=<sequentia asset id> is required (not BTC)' });
      // The QUOTE side: a real Sequentia asset id for an asset<->asset pure-LN market (e.g. EURX/OILX),
      // else the BTC sentinel (asset<->BTC). Offer identity is unchanged; the give-leg / "btc_sats" field
      // simply carries the quote asset's atoms. `btc_sats` keeps its name for wire compatibility.
      const quoteParam = url.searchParams.get('quote');
      const quoteId = quoteParam && String(quoteParam).toUpperCase() !== 'BTC' ? resolveAsset(quoteParam) : null;
      const quoteKey = quoteId || 'BTC';
      const seen = new Set(), sell = [], buy = [];
      let offers = [];
      try {
        const rr = await fetch(`${CFG.relay}/v1/market/${assetId}/${quoteKey}/orderbook`, { signal: AbortSignal.timeout(5000) });
        if (rr.ok) offers = (await rr.json()).offers || [];
      } catch { /* relay down -> empty book -> the wallet honestly reports the rail unavailable */ }
      for (const o of offers) {
        const lt = o.lightning || {}, dir = Number(lt.ln_direction);
        if (dir !== 2 && dir !== 3) continue;                     // not a pure-LN offer
        const key = (o.maker_pubkey || '') + ':' + (o.offer_id || '');
        if (seen.has(key)) continue; seen.add(key);
        const asset_amount = Number(o.base_amount || 0);
        let btc_sats = Number(o.want_amount || 0);
        if (o.offer_asset === quoteKey) btc_sats = Number(o.offer_amount || 0);
        const row = { offer_id: o.offer_id, maker_pubkey: o.maker_pubkey, ln_direction: dir,
          asset_amount, btc_sats, price_sats_per_atom: asset_amount ? btc_sats / asset_amount : null,
          expires_at: Number(o.expires_at_unix || 0) };
        if (dir === 3) buy.push(row); else sell.push(row);        // 3 => taker BUYs, 2 => taker SELLs
      }
      // Best-first for the taker: a BUYER wants the LOWEST sats/atom, a SELLER the HIGHEST.
      buy.sort((a, b) => (a.price_sats_per_atom ?? Infinity) - (b.price_sats_per_atom ?? Infinity));
      sell.sort((a, b) => (b.price_sats_per_atom ?? -Infinity) - (a.price_sats_per_atom ?? -Infinity));
      return send(res, 200, { ok: true, asset: assetId, asset_label: assetLabel(assetId),
        quote_asset: quoteKey, quote_asset_label: quoteId ? assetLabel(quoteId) : 'BTC',
        buy_available: buy.length > 0, sell_available: sell.length > 0, buy_offers: buy, sell_offers: sell });
    }

    // POST /offer { offer: <signed Offer protojson> } -> forward to the sub-asset relay.
    // The wallet builds + SIGNS the offer (non-custodial); the LSP only relays the bytes and
    // routes by ln_direction (5 -> sell relay, 4 -> buy relay). Posting is permissionless.
    if (req.method === 'POST' && url.pathname === '/offer') {
      const body = await readBody(req);
      const offer = body && body.offer;
      const dir = Number(offer && offer.lightning && offer.lightning.ln_direction);
      if (!offer || (dir !== 4 && dir !== 5)) return send(res, 400, { ok: false, error: 'body { offer: <signed Offer> } with lightning.ln_direction 4 (resting SELL) or 5 (resting BUY)' });
      if (!offer.maker_sig || !offer.maker_pubkey) return send(res, 400, { ok: false, error: 'offer must be SIGNED (maker_sig + maker_pubkey); the LSP never signs on your behalf' });
      const relay = dir === 5 ? CFG.subasSellRelay : CFG.subasRelay;
      if (!relay) return send(res, 503, { ok: false, error: `no sub-asset relay configured for ln_direction=${dir}` });
      try {
        const rr = await fetch(`${relay}/v1/offers`, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(offer), signal: AbortSignal.timeout(8000) });
        const txt = await rr.text();
        if (!rr.ok) return send(res, 502, { ok: false, error: 'relay rejected the offer: ' + txt.slice(0, 240) });
        let st = null; try { st = JSON.parse(txt); } catch { /* status is best-effort */ }
        return send(res, 200, { ok: true, offer_id: (st && st.offer_id) || offer.offer_id,
          status: (st && st.status) || 'OPEN', ln_direction: dir,
          note: dir === 4 ? 'Resting SELL is INTERACTIVE: your LN node must be reachable at settlement to pay the asset when a taker locks BTC.' : 'Resting BUY: you lock BTC on-chain when taken.' });
      } catch (e) { return send(res, 502, { ok: false, error: 'post to relay failed: ' + e.message }); }
    }
    // POST /nodes/list { keys:[...] } -> { provisioned:[{key,asset_id,chain}] }.
    // Resolve candidate device node keys against the PROV REGISTRY ONLY (getByKey re-reads
    // the registry file; it NEVER calls getinfo/listpeerchannels). This is deliberate: a node
    // blocked at HSM init (waiting for its signer) can't answer its RPC, but must still be
    // discoverable so the wallet can connect the signer and un-block it (the reconnect
    // chicken-and-egg). Self-scoped: only keys that resolve to a node this device provisioned
    // come back (a key the device couldn't derive simply isn't in the registry). Keys are
    // lowercased (getByKey lowercases too).
    if (req.method === 'POST' && url.pathname === '/nodes/list') {
      const body = await readBody(req);
      const keys = body && Array.isArray(body.keys) ? body.keys : null;
      if (!keys) return send(res, 400, { ok: false, error: 'body { keys: ["seq:<assetHex>:<devicePub>" | "btc:<devicePub>", ...] } required' });
      const provisioned = [], seen = new Set();
      for (const raw of keys) {
        if (typeof raw !== 'string') continue;
        const key = raw.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const rec = PROV && PROV.getByKey(key);
        if (rec) provisioned.push({ key: rec.key || key, asset_id: rec.asset_id || null, chain: rec.chain || null });
      }
      return send(res, 200, { provisioned });
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      // `?nodes=<key1>,<key2>` = the requesting device's own provision keys, so /status also
      // reports that device's provisioned-node channels (see status()). Only the device that
      // derived a key knows it, so this is self-scoped.
      const deviceKeys = (url.searchParams.get('nodes') || '').split(',').map((s) => s.trim()).filter(Boolean);
      return send(res, 200, await status(deviceKeys));
    }
    // Per-asset hosted-node provisioning: spin up (or re-attach) a SeqLN node for an
    // asset, keyed to the connecting device. Non-custodial (keyless node + device pin).
    if (req.method === 'POST' && url.pathname === '/node/provision') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      if (!body) return send(res, 400, { ok: false, error: 'bad json body' });
      const chain = CHAINS[String(body.chain || 'seq').toLowerCase()] || 'seq';
      if (!/^[0-9a-fA-F]{66}$/.test(body.device_transport_pubkey || '')) {
        return send(res, 400, { ok: false, error: 'device_transport_pubkey (33-byte compressed hex) is required — the node pins it so only your device can sign' });
      }
      let provArgs;
      if (chain === 'btc') {
        // Per-user BTC: a keyless testnet4 node keyed to THIS device (not the shared demo).
        if (!PROV.CFG.chains.btc) return send(res, 501, { ok: false, error: 'per-user BTC provisioning is not enabled on this LSP (set BTC_RPC_PORT + BTC_CLI)' });
        provArgs = { chain: 'btc', deviceTransportPubkey: body.device_transport_pubkey, label: body.label || 'BTC' };
      } else {
        const assetId = resolveAsset(body.asset);
        if (!assetId || assetId === CFG.btcx) return send(res, 400, { ok: false, error: 'asset must be a Sequentia asset (GOLD or a 32-byte hex id), or pass chain:"btc"' });
        provArgs = { chain: 'seq', assetId, deviceTransportPubkey: body.device_transport_pubkey, label: body.label || assetLabel(assetId) };
      }
      try {
        const rec = await PROV.provision(provArgs);
        return send(res, 200, { ok: true, chain: rec.chain || 'seq', key: rec.key, asset_id: rec.asset_id, label: rec.label, status: rec.status,
          node_id: rec.node_id, host_pubkey: rec.host_pubkey, ws_port: rec.ws_port,
          public_ws_path: rec.public_ws_path, network: rec.network });
      } catch (e) { return send(res, 409, { ok: false, error: String((e && e.message) || e) }); }
    }
    // Readiness of ONE provisioned node (the wallet polls this after provisioning, showing a
    // "preparing your node…" progress, before it asks for a deposit address). A fresh node
    // boots + rescans, so its rpc socket is absent for the first seconds; `ready` flips true
    // once getinfo answers. Fast + non-blocking (a single getinfo attempt with an 8s cap).
    // POST /node/invoice { node_key, asset, amount /* asset sats */, preimage?, payment_hash? }
    //   -> { bolt11, payment_hash }.  Mint an asset invoice on the node_key's OWN hosted node
    //   (self-scoped). Two custody modes:
    //     HODL (recommended, LSP stays blind to P): pass `payment_hash` (= H). The node holds
    //       the payment by H and does NOT learn P; the DEVICE settles later via /node/settle
    //       AFTER the maker's payment is held. Requires the holdinvoice plugin on the node.
    //     NORMAL (weaker): pass `preimage` (= P). The node is created WITH P and auto-settles
    //       on payment, so the node/LSP learns P at mint time (see the buy P-custody note).
    //   HODL with `bolt11: true` also answers a BOLT11 under H that the node signed, for a payer
    //   that pays only an invoice (hold-bolt11.mjs): the node's own invoice under a throwaway
    //   hash, deleted, H put in its place, signed by `signinvoice`. `expiry` (seconds, default
    //   3600) is then the invoice's expiry too.
    if (req.method === 'POST' && url.pathname === '/node/invoice') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      const nodeKey = ((body && body.node_key) || '').toLowerCase();
      const amount = Number(body && body.amount);
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key (POST /node/provision first)' });
      // The BRIDGED-SELL taker registers a HODL hold on H at its own BTC-LN node so the LSP's front (a
      // bare-hash sendpay on H) lands HELD there — that node is a BTC node, not an asset node, so an asset
      // id is neither present nor meaningful (the amount is BTC sats). Require an asset only for a Sequentia
      // asset node (the sub-asset HODL buy); a BTC node holds by hash with no asset. On a Sequentia node the
      // hold and the invoice name the asset, so only an HTLC in it is taken: the node's own asset, which the
      // caller's must match.
      const assetId = (rec.chain === 'btc') ? null : resolveAsset(body && body.asset);
      if (!nodeKey || !(amount > 0) || (rec.chain !== 'btc' && !assetId)) return send(res, 400, { ok: false, error: 'body { node_key, amount (sats), payment_hash? | preimage?, asset (Sequentia asset nodes only) } required' });
      if (assetId && String(rec.asset_id || '').toLowerCase() !== assetId) return send(res, 400, { ok: false, error: `this hosted node holds ${assetLabel(String(rec.asset_id || ''))}, not ${assetLabel(assetId)}` });
      const amtMsat = String(Math.round(amount) * 1000);           // asset sats -> asset msat
      const label = 'buy-' + crypto.randomUUID();
      const H = body && body.payment_hash ? String(body.payment_hash).toLowerCase() : null;
      const P = body && body.preimage ? String(body.preimage).toLowerCase() : null;
      try {
        let inv;
        if (H) {
          // HODL: register H to be HELD (holdinvoice-seq creates NO bolt11 — the maker pays the
          // hash directly via sendpay to this node id). The DEVICE holds P; settle via /node/settle.
          // W2 HOLD-LIFE vs T_seq — the BRIDGED-SELL taker passes `expiry` (seconds) so its hold on H stays
          // valid until strictly AFTER the maker's latest asset claim (T_seq) + margin; without a long-enough
          // expiry the maker could wait for a short hold to lapse, then reveal P and take the asset. Absent
          // (the sub-asset HODL buy) => the plugin default. The plugin's fifth parameter is `cltv`, which it
          // reports and does not enforce.
          const holdArgs = [`payment_hash=${H}`, `amount_msat=${amtMsat}`, `label=${label}`, 'description=asset buy (HODL)'];
          if (Number(body && body.expiry) > 0) holdArgs.push(`cltv=${Math.ceil(Number(body.expiry))}`);
          if (assetId) holdArgs.push(`asset=${assetId}`);
          if (!/^[0-9a-f]{64}$/.test(H)) return send(res, 400, { ok: false, error: 'payment_hash is 32 bytes of hex' });
          inv = await lnrpcKw('holdinvoice', holdArgs, rec.rpc, SIGNER_RPC_TIMEOUT_MS);
          const ni = await lnrpc('getinfo', [], rec.rpc, SIGNER_RPC_TIMEOUT_MS).catch(() => ({}));
          let bolt11 = null;
          if (body && body.bolt11 === true) {
            const tmpLabel = 'holdtpl-' + crypto.randomUUID();
            const expiry = Number(body.expiry) > 0 ? Math.ceil(Number(body.expiry)) : 3600;
            const desc = body.description ? String(body.description).slice(0, 128) : 'trade';
            const tpl = await lnrpcKw('invoice', [`amount_msat=${amtMsat}`, `label=${tmpLabel}`, `description=${desc}`, `expiry=${expiry}`,
              `preimage=${crypto.randomBytes(32).toString('hex')}`, ...hostedInvoiceArgs(rec)], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
            await lnrpcKw('delinvoice', [`label=${tmpLabel}`, 'status=unpaid'], rec.rpc, SIGNER_RPC_TIMEOUT_MS).catch(() => {});
            bolt11 = (await lnrpcKw('signinvoice', [`invstring=${withPaymentHash(tpl.bolt11, H)}`], rec.rpc, SIGNER_RPC_TIMEOUT_MS)).bolt11;
          }
          return send(res, 200, { ok: true, bolt11, payment_hash: H, hodl: true, node_id: ni.id || rec.node_id || null, amount_msat: Number(amtMsat) });
        } else {
          // NORMAL invoice. Use keyword args so the optional `preimage` can be set without
          // positional padding: lightning-cli -k invoice amount_msat=.. label=.. preimage=..
          // On a Sequentia node the invoice names the node's asset, with allow_unfunded: the inbound
          // channel is the LSP's to open and may still be opening (invoice-asset.mjs).
          const kv = [`amount_msat=${amtMsat}`, `label=${label}`, 'description=asset buy'];
          if (P) kv.push(`preimage=${P}`);
          kv.push(...hostedInvoiceArgs(rec));
          inv = await lnrpcKw('invoice', kv, rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        }
        return send(res, 200, { ok: true, bolt11: inv.bolt11, payment_hash: inv.payment_hash, hodl: !!H });
      } catch (e) {
        return send(res, 502, { ok: false, error: `invoice: ${e.message}` });
      }
    }

    // GET /node/invoice-status?node=<key>&payment_hash=<H> -> { state, held, settled, htlc_expiry, btc_tip,
    // amount_msat, received_msat }. Poll this
    // after /swap {side:buy} so the wallet knows when the maker's payment is HELD (state 'accepted')
    // and it is safe to /node/settle. Uses the holdinvoice plugin's holdinvoicelookup (registry-scoped).
    if (req.method === 'GET' && url.pathname === '/node/invoice-status') {
      if (!PROV) return send(res, 501, { ok: false, error: 'provisioning not enabled' });
      const nodeKey = (url.searchParams.get('node') || '').toLowerCase();
      const H = (url.searchParams.get('payment_hash') || '').toLowerCase();
      if (!nodeKey || !H) return send(res, 400, { ok: false, error: '?node=<key>&payment_hash=<H> required' });
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key' });
      try {
        const l = await lnrpc('holdinvoicelookup', [H], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        // FUND-SAFETY (bridged-sell taker) — surface the ACTUAL committed incoming-HTLC CLTV (block height) and
        // this node's live Bitcoin tip so the taker can verify, before exposing any asset, that the front the LSP
        // ROUTED actually stays settleable until after T_seq — never trusting the min-final-CLTV it merely
        // REQUESTED (getroute may commit a shorter final CLTV). Best-effort: on a read hiccup we return null and
        // the taker fails closed (refuses to fund) rather than trusting an unverifiable runway. htlc_expiry is the
        // MIN expiry over the incoming HTLC(s) for H (the earliest-lapsing one governs settleability).
        let htlcExpiry = null, btcTip = null;
        try {
          const info = await lnrpc('getinfo', [], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
          if (info && Number.isFinite(Number(info.blockheight))) btcTip = Number(info.blockheight);
          const lh = await lnrpc('listhtlcs', [], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
          const mine = ((lh && lh.htlcs) || []).filter((x) => String(x.payment_hash || '').toLowerCase() === H
            && x.direction === 'in' && Number.isFinite(Number(x.expiry)));
          if (mine.length) htlcExpiry = Math.min(...mine.map((x) => Number(x.expiry)));
        } catch { /* leave htlc_expiry/btc_tip null -> the taker fails closed */ }
        // amount_msat is what the hold was registered for, received_msat what the HTLCs held under
        // it carry: the plugin holds any amount, so whoever settles compares the two first.
        return send(res, 200, { ok: true, state: l.state,
          held: l.state === 'accepted', settled: l.state === 'settled', htlc_expiry: htlcExpiry, btc_tip: btcTip,
          amount_msat: l.amount_msat != null ? Number(l.amount_msat) : null, received_msat: l.received_msat != null ? Number(l.received_msat) : null });
      } catch (e) { return send(res, 502, { ok: false, error: `lookup: ${e.message}` }); }
    }

    // POST /node/settle { node_key, payment_hash, preimage } -> { settled:true }.  Device-settle
    // a HODL invoice with P, releasing the maker's HELD payment to the taker and revealing P to
    // the maker via the LN settle. Call ONLY after the maker's payment is held (so revealing P
    // is safe). Self-scoped. Requires the holdinvoice plugin.
    if (req.method === 'POST' && url.pathname === '/node/settle') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      const nodeKey = ((body && body.node_key) || '').toLowerCase();
      const H = ((body && body.payment_hash) || '').toLowerCase();
      const P = ((body && body.preimage) || '').toLowerCase();
      if (!nodeKey || !H || !P) return send(res, 400, { ok: false, error: 'body { node_key, payment_hash, preimage } required' });
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key' });
      try {
        await lnrpc('holdinvoicesettle', [H, P], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        return send(res, 200, { ok: true, settled: true });
      } catch (e) {
        return send(res, 502, { ok: false, error: `settle: ${e.message}` });
      }
    }

    // GET /node/history?node_key= -> { items: [{ dir, kind, asset, amount_msat, fee_msat?, at, payment_hash,
    // description, note }], unread }: everything the hosted node settled over Lightning, newest first, from
    // its own records: invoices paid to it, holds it settled (a sub-asset buy's asset, a BTC sale), and
    // payments it made by invoice or by bare hash (node-history.mjs says where each is kept). `note` is the
    // wallet's swap note for that hash (POST /node/swap-note), `unread` the records the node could not
    // give. Read-only; the node answers RPC while its device signer is attached.
    if (req.method === 'GET' && url.pathname === '/node/history') {
      if (!PROV) return send(res, 200, { ok: true, items: [] });
      const nodeKey = String(url.searchParams.get('node_key') || '').toLowerCase();
      const rec = nodeKey ? PROV.getByKey(nodeKey) : null;
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key' });
      try {
        const r = await readNodeHistory((m, kv) => lnrpcKw(m, kv, rec.rpc, SIGNER_RPC_TIMEOUT_MS),
          { asset: rec.chain === 'btc' ? 'btc' : (rec.asset_id || null) });
        return send(res, 200, { ok: true, items: r.items, unread: r.unread });
      } catch (e) { return send(res, 502, { ok: false, error: e.message }); }
    }

    // POST /node/swap-note { node_key, payment_hash, note: { pay: { asset, atoms, rail }, recv: {...}, title } }
    // keeps the wallet's account of a settled swap on the user's own hosted node (its datastore, under
    // [seqwallet-swap, hash]), so /node/history names both legs of the swap on any device, the one that
    // settled on-chain included. Only for a hash the node itself settled; a note never creates a row.
    if (req.method === 'POST' && url.pathname === '/node/swap-note') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      const nodeKey = String((body && body.node_key) || '').toLowerCase();
      const H = String((body && body.payment_hash) || '').toLowerCase();
      const note = cleanNote(body && body.note);
      if (!nodeKey || !/^[0-9a-f]{64}$/.test(H) || !note) return send(res, 400, { ok: false, error: 'body { node_key, payment_hash, note: { pay: { asset, atoms }, recv: { asset, atoms }, title? } } required' });
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key' });
      try {
        const r = await readNodeHistory((m, kv) => lnrpcKw(m, kv, rec.rpc, SIGNER_RPC_TIMEOUT_MS), { limit: Infinity });
        if (!r.items.some((i) => i.payment_hash === H)) return send(res, 409, { ok: false, error: 'this node has settled nothing under that hash' });
        await lnrpcKw('datastore', [`key=${JSON.stringify([NOTE_STORE, H])}`, `hex=${Buffer.from(JSON.stringify({ ...note, at: note.at || Math.floor(Date.now() / 1000) })).toString('hex')}`, 'mode=create-or-replace'], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        return send(res, 200, { ok: true });
      } catch (e) { return send(res, 502, { ok: false, error: e.message }); }
    }

    // POST /node/receive { node_key, amount (asset sats), description? } -> { bolt11, payment_hash }.
    // A PLAIN (non-HODL) invoice to RECEIVE over Lightning into the user's own hosted node. The node
    // signs the bolt11 with its node key (device-co-signed), so its signer must be online. Distinct
    // from /node/invoice (which is the HODL buy path); this is the generic Receive-tab invoice.
    if (req.method === 'POST' && url.pathname === '/node/receive') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      const nodeKey = ((body && body.node_key) || '').toLowerCase();
      const amount = Number(body && body.amount);
      if (!nodeKey || !(amount > 0)) return send(res, 400, { ok: false, error: 'body { node_key, amount (asset sats), description? } required' });
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key (POST /node/provision first)' });
      const amtMsat = String(Math.round(amount) * 1000);
      const label = 'recv-' + crypto.randomUUID();
      const desc = (body && body.description) ? String(body.description).slice(0, 128) : 'Lightning receive';
      // A Sequentia node's invoice names its asset, so it is paid only in that asset, and is made with
      // allow_unfunded: the wallet asks for the inbound channel just before, and the LSP may still be
      // opening it (invoice-asset.mjs).
      try {
        const kvr = [`amount_msat=${amtMsat}`, `label=${label}`, `description=${desc}`, ...hostedInvoiceArgs(rec)];
        const inv = await lnrpcKw('invoice', kvr, rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        return send(res, 200, { ok: true, bolt11: inv.bolt11, payment_hash: inv.payment_hash, amount_msat: Number(amtMsat) });
      } catch (e) { return send(res, 502, { ok: false, error: `invoice: ${e.message}` }); }
    }

    // POST /node/pay { node_key, bolt11 } -> { paid, preimage, amount_msat, destination }. The user's
    // hosted node PAYS a Lightning invoice in its own asset (named, never left to a default); an invoice
    // that names another asset is answered 400 before anything is sent. The device
    // approves the payment first and signs every commitment; a decline is answered 403 { declined: true }
    // before any HTLC exists. retry_for bounds the routing attempt so a dead route can't hang forever.
    if (req.method === 'POST' && url.pathname === '/node/pay') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      const nodeKey = ((body && body.node_key) || '').toLowerCase();
      const bolt11 = String((body && body.bolt11) || '').trim();
      if (!nodeKey || !bolt11) return send(res, 400, { ok: false, error: 'body { node_key, bolt11 } required' });
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key' });
      // The client sends wantHash / amount_msat / min_final_cltv / max_cltv so the node can BIND the
      // payment to the swap and BOUND its timelock. These were advisory (ignored) until now; a maker
      // paying its outgoing leg against an incoming hold needs the route capped below the hold's
      // expiry, or a counterparty holding the outgoing HTLC can be settled after the incoming one
      // has been failed back. Enforce them here, before anything is committed.
      const wantHash = String((body && body.wantHash) || '').toLowerCase();
      const wantMsat = body && body.amount_msat != null ? Math.round(Number(body.amount_msat)) : null;
      const maxCltv = body && body.max_cltv != null ? Math.round(Number(body.max_cltv)) : null;
      // The most the payer pays in routing fees (msat), when it names one: the fee its ticket showed.
      const maxFeeMsat = body && body.maxfee_msat != null ? Math.max(0, Math.round(Number(body.maxfee_msat))) : null;
      let decoded = null;
      try {
        decoded = await lnrpcKw('decode', [`string=${bolt11}`], rec.rpc, 8000);
      } catch (e) {
        return send(res, 400, { ok: false, error: `decode: ${scrubDetail(String((e && e.message) || e))}` });
      }
      const decHash = String((decoded && decoded.payment_hash) || '').toLowerCase();
      const decMsat = decoded && decoded.amount_msat != null ? Math.round(Number(decoded.amount_msat)) : null;
      const decFinal = Number((decoded && decoded.min_final_cltv_expiry) || 18);
      if (wantHash && decHash !== wantHash) return send(res, 400, { ok: false, error: `invoice payment_hash ${decHash} is not the swap hash` });
      if (wantMsat != null && decMsat != null && decMsat !== wantMsat) return send(res, 400, { ok: false, error: `invoice amount ${decMsat} msat != expected ${wantMsat}` });
      if (maxCltv != null && !(maxCltv > 0)) return send(res, 400, { ok: false, error: 'max_cltv leaves no timelock room' });
      if (maxCltv != null && decFinal > maxCltv) return send(res, 400, { ok: false, error: `invoice min_final_cltv ${decFinal} exceeds the ${maxCltv}-block cap` });
      // The invoice names the asset it is paid in, and the node pays only in its own: one in another
      // asset is refused here, before the device is asked or anything is sent.
      const av = payAssetVerdict({ rec, decoded, bolt11, label: assetLabel });
      if (!av.ok) return send(res, 400, { ok: false, error: av.error });
      // The node's asset: a Sequentia node pays in the asset it was provisioned for, named explicitly; a
      // Bitcoin node has no assets.
      const payAsset = (rec.chain || 'seq') !== 'btc' && /^[0-9a-f]{64}$/i.test(String(rec.asset_id || '')) ? String(rec.asset_id).toLowerCase() : null;
      if ((rec.chain || 'seq') !== 'btc' && !payAsset) return send(res, 500, { ok: false, error: 'this hosted node has no asset on record, so it cannot pay' });
      const declined = (amountMsat) => send(res, 403, { ok: false, declined: true, error: declinedMessage({ amountMsat, assetId: payAsset }) });
      const runKey = `${nodeKey}:${decHash || wantHash}`;
      payRunStart(runKey);
      try {
      try {
        const args = [`bolt11=${bolt11}`, 'retry_for=45'];
        if (maxCltv != null) args.push(`maxdelay=${maxCltv}`);
        if (maxFeeMsat != null) args.push(`maxfee=${maxFeeMsat}`);
        if (payAsset) args.push(`asset=${payAsset}`);
        const r = await lnrpcKw('pay', args, rec.rpc, 60_000);
        return send(res, 200, { ok: true, paid: r.status === 'complete', preimage: r.payment_preimage || null,
          amount_msat: r.amount_msat != null ? Number(r.amount_msat) : null, destination: r.destination || null });
      } catch (payErr) {
        // The device declined it (over its payment limit): final, and nothing was sent. The direct
        // hop below would only be declined again.
        if (isDeclined(payErr)) return declined(decMsat != null ? decMsat : wantMsat);
        // A `pay` whose call did not answer (60 s) has an HTLC out: the payment is followed
        // (pay-status), never tried another way nor answered declined, which reads as final. One
        // whose parts cannot be read is answered as not known.
        let sent;
        try { sent = await lnrpcKw('listsendpays', [`payment_hash=${decHash || wantHash}`], rec.rpc, SIGNER_RPC_TIMEOUT_MS); }
        catch (e) { return send(res, 502, { ok: false, error: `pay: ${scrubDetail(String((payErr && payErr.message) || payErr))}; its payments could not be read: ${scrubDetail(String((e && e.message) || e))}` }); }
        const out = wentOut(sent && sent.payments);
        if (out === null) return send(res, 502, { ok: false, error: `pay: ${scrubDetail(String((payErr && payErr.message) || payErr))}; its payments could not be read` });
        if (out) {
          const st = payStatusOf(sent.payments, { active: true });
          return send(res, 200, { ok: true, paid: st.state === 'complete', pending: st.state !== 'complete', preimage: st.preimage, via: 'in-flight' });
        }
        // FALLBACK: decode + direct-hop sendpay + waitsendpay. The hosted-leaf
        // topology (private asset channels, no public gossip) defeats CLN pay's
        // route search — seen live killing every wallet-maker lift at the
        // outgoing leg. Mirrors the proven Go directHop (leg_lightning.go).
        try {
          const dec = await lnrpcKw('decode', [`string=${bolt11}`], rec.rpc, 8000);
          const dest = String(dec.payee || dec.destination || '').toLowerCase();
          const hash = String(dec.payment_hash || '').toLowerCase();
          const amt = Math.round(Number(dec.amount_msat));
          const secret = dec.payment_secret ? String(dec.payment_secret) : null;
          if (!/^[0-9a-f]{66}$/.test(dest) || !/^[0-9a-f]{64}$/.test(hash) || !(amt > 0)) throw new Error('decode gave no dest/hash/amount');
          const pc = await lnrpcKw('listpeerchannels', [`id=${dest}`], rec.rpc, 8000);
          const ch = ((pc && pc.channels) || []).find((c) => c.peer_id === dest && c.state === 'CHANNELD_NORMAL'
            && c.short_channel_id && Number(c.spendable_msat || 0) >= amt
            && !(payAsset && c.channel_asset && String(c.channel_asset).toLowerCase() !== payAsset));
          if (!ch) throw new Error('no route and no direct channel with enough spendable');
          // The direct hop uses exactly the invoice's final delay, already checked against max_cltv.
          const route = [{ id: dest, channel: ch.short_channel_id, direction: ch.direction || 0,
            amount_msat: amt, delay: decFinal, style: 'tlv' }];
          const spArgs = [`route=${JSON.stringify(route)}`, `payment_hash=${hash}`];
          if (secret) spArgs.push(`payment_secret=${secret}`);
          if (bolt11) spArgs.push(`bolt11=${bolt11}`);
          await preapprovePayment(rec.rpc, { bolt11, amountMsat: amt, assetId: payAsset });
          await lnrpcKw('sendpay', spArgs, rec.rpc, 15_000);
          const w = await lnrpcKw('waitsendpay', [`payment_hash=${hash}`, 'timeout=90'], rec.rpc, 100_000);
          return send(res, 200, { ok: true, paid: w.status === 'complete', preimage: w.payment_preimage || null,
            amount_msat: amt, destination: dest, via: 'direct-hop' });
        } catch (e2) {
          if (e2 instanceof PaymentDeclined) return send(res, 403, { ok: false, declined: true, error: e2.message });
          // `reason` says what failed for the page to word (invoice-asset.mjs payFailureReason);
          // `error` stays the node's own words, for developer detail.
          const payMsg = String((payErr && payErr.message) || payErr);
          return send(res, 502, { ok: false, reason: payFailureReason({ decoded, error: payMsg }),
            error: `pay: ${scrubDetail(payMsg)} (direct-hop fallback: ${scrubDetail(String((e2 && e2.message) || e2))})` });
        }
      }
      } finally { payRunEnd(runKey); }
    }

    // GET /node/pay-status?node=<key>&payment_hash=<H> -> { state: 'none'|'pending'|'complete'|'failed', preimage }.
    // How the node's payments under H stand (listsendpays): complete with its preimage once any part
    // of one completed, pending while any is in flight or a /node/pay for it runs here, failed only
    // once every attempt failed and none can follow (pay-final.mjs). A payer asks this before it
    // calls a payment failed.
    if (req.method === 'GET' && url.pathname === '/node/pay-status') {
      if (!PROV) return send(res, 501, { ok: false, error: 'provisioning not enabled' });
      const nodeKey = (url.searchParams.get('node') || '').toLowerCase();
      const H = (url.searchParams.get('payment_hash') || '').toLowerCase();
      if (!nodeKey || !/^[0-9a-f]{64}$/.test(H)) return send(res, 400, { ok: false, error: '?node=<key>&payment_hash=<H> required' });
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key' });
      try {
        const sp = await lnrpcKw('listsendpays', [`payment_hash=${H}`], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        const run = PAY_RUNS.get(`${nodeKey}:${H}`) || { active: 0, endedAt: null };
        const st = payStatusOf(sp && sp.payments, { active: run.active > 0, endedAt: run.endedAt });
        // Parts it cannot read say nothing of the payment: answered as not read, never as an end.
        if (st.state === 'unknown') return send(res, 502, { ok: false, error: 'pay-status: the node\'s payments could not be read' });
        return send(res, 200, { ok: true, state: st.state, preimage: st.preimage });
      } catch (e) { return send(res, 502, { ok: false, error: `pay-status: ${scrubDetail(String((e && e.message) || e))}` }); }
    }

    // GET /node/pay-quote?node=<key>&bolt11=<invoice> -> { fee_msat, route_found }. The routing fee a
    // payment of the invoice from the node would pay now (getroute to the payee, in the node's own
    // asset): what a ticket shows before the payment, and what /node/pay's maxfee_msat then caps.
    if (req.method === 'GET' && url.pathname === '/node/pay-quote') {
      if (!PROV) return send(res, 501, { ok: false, error: 'provisioning not enabled' });
      const nodeKey = (url.searchParams.get('node') || '').toLowerCase();
      const bolt11 = String(url.searchParams.get('bolt11') || '').trim();
      const rec = nodeKey ? PROV.getByKey(nodeKey) : null;
      if (!rec || !rec.rpc || !bolt11) return send(res, 400, { ok: false, error: '?node=<key>&bolt11=<invoice> required' });
      try {
        const dec = await lnrpcKw('decode', [`string=${bolt11}`], rec.rpc, 8000);
        const dest = String(dec.payee || '').toLowerCase();
        const amt = Math.round(Number(dec.amount_msat));
        if (!/^[0-9a-f]{66}$/.test(dest) || !(amt > 0)) return send(res, 400, { ok: false, error: 'the invoice names no payee or amount' });
        const asset = (rec.chain || 'seq') !== 'btc' && /^[0-9a-f]{64}$/i.test(String(rec.asset_id || '')) ? String(rec.asset_id).toLowerCase() : null;
        const rArgs = [`id=${dest}`, `amount_msat=${amt}`, 'riskfactor=10', `cltv=${Number(dec.min_final_cltv_expiry || 18)}`];
        if (asset) rArgs.push(`asset=${asset}`);
        const r = await lnrpcKw('getroute', rArgs, rec.rpc, SIGNER_RPC_TIMEOUT_MS).catch(() => null);
        const route = (r && r.route) || [];
        if (!route.length) return send(res, 200, { ok: true, route_found: false, fee_msat: null });
        return send(res, 200, { ok: true, route_found: true, fee_msat: (parseInt(String(route[0].amount_msat), 10) || amt) - amt, delay: Number(route[0].delay) });
      } catch (e) { return send(res, 502, { ok: false, error: `pay-quote: ${scrubDetail(String((e && e.message) || e))}` }); }
    }

    // POST /node/payhash { node_key, node_id, hash, amount_msat, min_final_cltv, connect_hints? } -> { committed, status }.
    // The user's hosted node commits a BARE-HASH HTLC to node_id keyed on `hash`, with a final-hop CLTV of
    // min_final_cltv blocks — the primitive the LSP PAYER leg-bridge needs (the seqln holdinvoice mints NO
    // bolt11, so the taker pays the LSP's hold by hash, mirror of the receiver-bridge / sub-asset bare-hash
    // sendpay). FUND-SAFETY: this is a HOLD payment — it lands HELD at the LSP and settles only at the very end
    // (when the LSP recoups with P read from the on-chain asset claim). So it FIRES sendpay and returns the
    // instant the HTLC is committed ('pending'); it MUST NOT waitsendpay (that blocks until settle, deadlocking
    // the taker's own verify+claim step that reveals P). A route/commit failure exposes nothing — the taker's
    // BTC is only ever in an in-flight HTLC that refunds at its final-hop CLTV if never settled. The DEVICE
    // approves the payment first (a decline is answered 403 { declined: true } with nothing sent) and signs
    // every commitment; the route is built in the node's own asset.
    if (req.method === 'POST' && url.pathname === '/node/payhash') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      const nodeKey = ((body && body.node_key) || '').toLowerCase();
      const dest = String((body && body.node_id) || '').trim().toLowerCase();
      const hash = String((body && body.hash) || '').trim().toLowerCase();
      const amtMsat = Math.round(Number(body && body.amount_msat));
      const minFinalCltv = Math.max(0, Math.ceil(Number(body && body.min_final_cltv) || 0));
      if (!nodeKey || !/^[0-9a-f]{66}$/.test(dest) || !/^[0-9a-f]{64}$/.test(hash) || !(amtMsat > 0))
        return send(res, 400, { ok: false, error: 'body { node_key, node_id (66-hex), hash (64-hex), amount_msat, min_final_cltv } required' });
      const rec = PROV.getByKey(nodeKey);
      if (!rec || !rec.rpc) return send(res, 404, { ok: false, error: 'unknown node key' });
      try {
        // Best-effort connect to the destination first so getroute can find a channel to it. Non-fatal: a taker
        // already channeled to the LSP routes without it, and connect alone cannot create routable liquidity.
        for (const h of (Array.isArray(body.connect_hints) ? body.connect_hints : [])) {
          if (h && h.address) { try { await lnrpc('connect', [dest, String(h.address), String(h.port || 9735)], rec.rpc, SIGNER_RPC_TIMEOUT_MS); } catch {} }
        }
        // final-hop CLTV delta = min_final_cltv so the committed incoming HTLC at the LSP stays settleable past
        // T_seq (the LSP re-verifies the ACTUAL committed CLTV via listhtlcs before it funds the maker BTC leg).
        const finalCltv = minFinalCltv > 0 ? minFinalCltv : 18;
        // Route in the node's own asset: named for a Sequentia node, none for a Bitcoin node.
        const hashAsset = (rec.chain || 'seq') !== 'btc' && /^[0-9a-f]{64}$/i.test(String(rec.asset_id || '')) ? String(rec.asset_id).toLowerCase() : null;
        if ((rec.chain || 'seq') !== 'btc' && !hashAsset) return send(res, 500, { ok: false, error: 'this hosted node has no asset on record, so it cannot pay' });
        const rArgs = [`id=${dest}`, `amount_msat=${amtMsat}`, 'riskfactor=10', `cltv=${finalCltv}`];
        if (hashAsset) rArgs.push(`asset=${hashAsset}`);
        const route = await lnrpcKw('getroute', rArgs, rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        if (!route || !Array.isArray(route.route) || !route.route.length)
          return send(res, 502, { ok: false, error: 'no route from your Bitcoin Lightning node to the service hold node — move Bitcoin to Lightning first (a channel with the service), then retry' });
        // FIRE the HTLC on the BARE HASH; do NOT waitsendpay (see the fund-safety note above). It is HELD at the
        // LSP the instant sendpay returns 'pending'; the driver then verifies the maker's asset leg + self-claims.
        await preapprovePayment(rec.rpc, { destination: dest, paymentHash: hash, amountMsat: amtMsat, assetId: hashAsset });
        const sp = await lnrpc('sendpay', [JSON.stringify(route.route), hash], rec.rpc, SIGNER_RPC_TIMEOUT_MS);
        const status = (sp && sp.status) || 'pending';
        return send(res, 200, { ok: true, committed: status === 'pending' || status === 'complete', status,
          payment_hash: hash, amount_msat: amtMsat });
      } catch (e) {
        if (e instanceof PaymentDeclined) return send(res, 403, { ok: false, declined: true, committed: false, error: e.message });
        return send(res, 502, { ok: false, error: `payhash: ${scrubDetail(String((e && e.message) || e))}` });
      }
    }

    if (req.method === 'GET' && url.pathname === '/node/getinfo') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const nodeKey = url.searchParams.get('node') || '';
      const rec = PROV.getByKey(nodeKey);
      if (!rec) return send(res, 404, { ok: false, error: 'unknown node key' });
      const info = await PROV.getinfo(rec);        // null while the node is still booting
      return send(res, 200, { ok: true, ready: !!info, node_id: (info && info.id) || rec.node_id || null,
        blockheight: (info && info.blockheight) || null,
        synced: !!(info && info.warning_lightningd_sync == null && info.blockheight != null) });
    }
    // Stranded-deposit report for ONE provisioned node: the on-chain balance not yet in a channel.
    // The wallet polls this after a "Move to Lightning" to auto-detect "deposit landed, no channel"
    // (onchain_msat > 0 && channels === 0 -> stranded) and (re)call POST /channel/open.
    if (req.method === 'GET' && url.pathname === '/node/onchain') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const nodeKey = url.searchParams.get('node') || '';
      const rec = PROV.getByKey(nodeKey);
      if (!rec) return send(res, 404, { ok: false, error: 'unknown node key' });
      const chain = rec.chain === 'btc' ? 'btc' : 'seq';
      // Probe reachability first: a keyless node blocked at HSM init (no device signer) can't
      // answer RPC, so onchain would read 0 — which is "unknown", NOT "no deposit". node_up lets
      // the wallet say "keep your wallet open so the signer connects" instead of "nothing here".
      let channels = 0, node_up = false, channel_states = null;
      try { const ns = await nodeStatus(rec.rpc, 'prov'); channels = ns.channels.length; node_up = true; } catch { /* down/booting/awaiting-signer */ }
      // Every channel the node lists, by funding outpoint and state (closed ones included): the
      // wallet says a channel is closed only once the node reports it so (lnupgrade.js).
      if (node_up) {
        try {
          const pc = await lnrpc('listpeerchannels', [], rec.rpc, STATUS_RPC_TIMEOUT_MS);
          channel_states = (pc.channels || []).map((c) => ({ funding_txid: c.funding_txid || null,
            funding_outnum: c.funding_outnum ?? null, state: c.state || null }));
        } catch { /* left null: the wallet then says nothing about the node's channels */ }
      }
      const on = node_up
        ? await onchainForReport(rec.rpc, chain, chain === 'btc' ? null : rec.asset_id).catch(() => ({ onchain_msat: 0, outputs: [] }))
        : { onchain_msat: 0, outputs: [] };
      return send(res, 200, { ok: true, node_key: rec.key, node_id: rec.node_id, asset_id: rec.asset_id,
        chain, node_up, onchain_msat: on.onchain_msat, outputs: on.outputs || [], channels, channel_states,
        stranded: node_up && on.onchain_msat > 0 && channels === 0 });
    }
    // "Send home": every coin of a provisioned node's asset outside its channels (what a close paid
    // the node, an interrupted deposit) to `destination`, the wallet's own address. The node's
    // device signs it only to an address that wallet named to it (approveCloseDestination), so no
    // caller can steer it elsewhere: to any other address the device returns it unsigned and the
    // node sends nothing. A Sequentia address is the unconfidential one: the device signs explicit
    // outputs only. -> { ok, txid }.
    if (req.method === 'POST' && url.pathname === '/node/withdraw') {
      if (!PROV) return send(res, 501, { ok: false, error: 'per-asset node provisioning is not enabled on this LSP' });
      const body = await readBody(req);
      if (!body || !body.node || !body.destination) return send(res, 400, { ok: false, error: 'need { node, destination }' });
      const destination = String(body.destination);
      if (!/^[0-9A-Za-z]{14,120}$/.test(destination)) return send(res, 400, { ok: false, error: 'destination is not an address' });
      const rec = PROV.getByKey(String(body.node));
      if (!rec) return send(res, 404, { ok: false, error: 'unknown node key' });
      const args = [`destination=${destination}`, 'satoshi=all', 'minconf=0'];
      if (rec.chain !== 'btc') args.push(`asset=${rec.asset_id}`);
      try {
        const w = await lnrpcKw('withdraw', args, rec.rpc);
        if (!w || !w.txid) throw new Error('withdraw gave no txid');
        return send(res, 200, { ok: true, txid: w.txid, destination });
      } catch (e) {
        return send(res, 400, { ok: false, error: String((e && e.message) || e) });
      }
    }
    // "Move to Lightning": the hosted node's on-chain deposit address for a chain/asset.
    if (req.method === 'GET' && url.pathname === '/channel/deposit') {
      const chain = CHAINS[String(url.searchParams.get('chain') || '').toLowerCase()];
      if (!chain) return send(res, 400, { ok: false, error: "chain must be 'btc' or 'seq'" });
      const nodeKey = url.searchParams.get('node') || null;
      const assetId = chain === 'seq' ? (resolveAsset(url.searchParams.get('asset') || 'GOLD') || CFG.gold) : null;
      const { rpc } = targetFor(chain, assetId, nodeKey);
      if (!rpc) return send(res, 501, { ok: false, error: `no hosted Lightning node for that ${chain === 'btc' ? 'BTC node' : 'asset'} — provision it first (POST /node/provision)` });
      return send(res, 200, await channelDeposit(chain, assetId, nodeKey));
    }
    // Poll a "Move to Lightning" channel-open job.
    if (req.method === 'GET' && url.pathname.startsWith('/channel/open/')) {
      const id = url.pathname.slice('/channel/open/'.length);
      const job = channelJobs.get(id);
      if (!job) return send(res, 404, { ok: false, error: 'unknown channel job id' });
      // ok:true = the poll succeeded; the job's own `status` (active|failed|…) is the
      // source of truth, so the wallet can read a failed job's error without a throw.
      return send(res, 200, { ...scrubJobSecrets(job), ok: true });
    }
    // One-transaction funding: start, complete with the wallet's unsigned transaction, or cancel.
    if (req.method === 'POST' && ['/channel/start', '/channel/complete', '/channel/cancel'].includes(url.pathname)) {
      const body = await readBody(req);
      if (!body) return send(res, 400, { ok: false, error: 'bad json body' });
      const run = { '/channel/start': startExternalFunding, '/channel/complete': completeExternalFunding,
        '/channel/cancel': cancelExternalFunding }[url.pathname];
      const r = await run(body);
      return send(res, r.ok ? 200 : (r.code || 400), r.ok ? scrubJobSecrets(r) : r);
    }
    // Start a "Move to Lightning" channel-open (background: watch deposit -> fundchannel).
    if (req.method === 'POST' && url.pathname === '/channel/open') {
      const body = await readBody(req);
      if (!body) return send(res, 400, { ok: false, error: 'bad json body' });
      const r = startChannelOpen(body);
      return send(res, r.ok ? 202 : 400, r);
    }
    // JIT INBOUND: give the user's OWN hosted asset node inbound liquidity so it can
    // RECEIVE (the missing half of Move-to-Lightning). The LP (SUBAS_LP_RPC) opens a
    // 0-conf asset channel TOWARD the user's node. Idempotent, fail-closed. Call this
    // BEFORE creating the device invoice + POST /swap for a per-user sub-asset receive.
    //   POST /channel/inbound {node_key, asset, amount}  (amount in ASSET SATS)
    // WHAT DOES INBOUND COST? Quote before anything is opened, so a purchase is never a surprise.
    // Priced like Phoenix's liquidity sale (percentage of the amount, with a floor), but denominated
    // in whatever is being bought -- native BTC or any LSP-supported asset, charged in its own units.
    //   GET /channel/inbound/quote?asset=<id|BTC>&amount=<units>
    if (req.method === 'GET' && url.pathname === '/channel/inbound/quote') {
      // No asset named: the room is for what the named node holds (inboundRequestAsset), and BTC
      // when no node is named either.
      const qNodeKey = url.searchParams.get('node_key') || '';
      const rawAsset = inboundRequestAsset(url.searchParams.get('asset'), (PROV && qNodeKey) ? PROV.getByKey(qNodeKey) : null) || 'BTC';
      const isBtc = rawAsset === 'BTC';
      const assetId = isBtc ? 'BTC' : resolveAsset(rawAsset);
      if (!isBtc && !assetId) return send(res, 400, { ok: false, error: 'asset must be BTC or a Sequentia asset id' });
      const months = parseMonths(url.searchParams.get('months'), CFG.inboundMonths, CFG.inboundDefaultMonths);
      if (months == null) return send(res, 400, { ok: false, error: `months must be one of ${CFG.inboundMonths.join(', ')}`, months_allowed: CFG.inboundMonths });
      let q = quoteInboundFee(Number(url.searchParams.get('amount') || 0), { isBtc, assetId, months, ...(isBtc ? {} : await inboundLimitsFor(assetId)) });
      if (q.ok) {
        const short = await inboundFundingProblem(assetId, q.amount);
        if (short) { logRefused(assetId, q.amount, url.searchParams.get('node_key') || '', 'quote'); q = { ...q, ok: false, ...short }; }
      }
      const nodeKey = url.searchParams.get('node_key') || '';
      // Room this node already has (or has opening) for this amount is not sold again: the open
      // would add nothing (provisionInbound's already_had_inbound), so a fee paid for it bought
      // nothing. Refused here, before any payment, with what the node can already receive.
      if (q.ok && nodeKey) {
        const there = await inboundRoomThere(nodeKey, assetId, q.amount);
        if (there) q = { ...q, ok: false, already_have_room: true, pending: there.pending,
          receivable: Math.floor(Number(there.channel.receivable_msat || 0) / 1000),
          reason: there.pending
            ? 'a channel with this much room to receive is already opening to this node; it is ready in about a block'
            : `this node can already receive ${Math.floor(Number(there.channel.receivable_msat || 0) / 1000)} in one channel; ask for more room than that` };
      }
      const owed = nodeKey ? debtOwed(nodeKey, assetId) : 0;
      // A fee this node already paid for room in this asset that was never opened.
      const paidWaiting = nodeKey ? paidWaitingFee(inboundFees, nodeKey, assetId) : null;
      if (q.ok && nodeKey) holdQuote({ node_key: nodeKey, asset: assetId, amount: q.amount, months, due: q.fee + owed });
      // A prepaid purchase needs somewhere to send the fee. Best-effort: a quote must still render
      // when the LP is unreachable, so the mode is simply reported as unavailable rather than 500ing.
      let payTo = null, payErr = null;
      if (q.ok) { try { payTo = await inboundFeeAddress(assetId); } catch (e) { payErr = String((e && e.message) || e); } }
      return send(res, q.ok ? 200 : 400, {
        ...q,
        asset: assetId,
        asset_label: isBtc ? 'BTC' : (assetLabel(assetId) || assetId.slice(0, 8)),
        // Both ways to pay, and what each means, so the caller can offer a real choice.
        modes: ['prepaid', 'deferred'],
        months_allowed: CFG.inboundMonths,
        pay_to: payTo,
        prepaid_unavailable: payErr,
        already_owed: owed,
        paid_waiting: paidWaiting,
        due_now: q.ok ? q.fee + owed : 0,   // a deferred debt is charged on the next purchase
        // The mining fee for the funding tx is the LP's cost and is not separable per request here,
        // so say so rather than implying the quoted number is the only cost, as Phoenix does.
        note: 'fee is charged in the asset being bought; the LP also pays the on-chain funding fee',
      });
    }
    if (req.method === 'POST' && url.pathname === '/channel/inbound') {
      const body = await readBody(req);
      if (!body) return send(res, 400, { ok: false, error: 'bad json body' });
      // 'BTC' is room to receive bitcoin, from the testnet4 LP (inboundLp); anything else names a
      // Sequentia asset. A request naming no asset is for what its node holds (inboundRequestAsset).
      const want = inboundRequestAsset(body.asset, (PROV && body.node_key) ? PROV.getByKey(body.node_key) : null);
      const isBtc = want === 'BTC';
      const assetId = isBtc ? 'BTC' : resolveAsset(want);
      if (!assetId || (!isBtc && assetId === CFG.btcx)) return send(res, 400, { ok: false, error: 'asset must be BTC or a Sequentia asset id' });
      if (isBtc && !CFG.inboundBtcLpRpc) return send(res, 400, { ok: false, error: 'room to receive BTC is not sold on this LSP' });
      const amount = Number(body.amount || 0);
      if (!(amount > 0)) return send(res, 400, { ok: false, error: 'amount (asset sats to be receivable) is required' });
      // CHARGE FOR IT. The fee is quoted here from the same function the quote endpoint uses, so the
      // price cannot drift between what was shown and what is charged, and any debt already carried
      // by this node falls due now.
      const lim = isBtc ? {} : await inboundLimitsFor(assetId);
      const months = parseMonths(body.months, CFG.inboundMonths, CFG.inboundDefaultMonths);
      if (months == null) return send(res, 400, { ok: false, error: `months must be one of ${CFG.inboundMonths.join(', ')}`, months_allowed: CFG.inboundMonths });
      let q = quoteInboundFee(amount, { isBtc, assetId, months, ...lim });
      // Out of range is not free. Below the smallest sale the room opened (and charged) is that
      // smallest sale; above the largest there is no sale. Both used to skip the fee and open the
      // channel anyway, because the charge below runs only for a quote that is ok.
      let openAmount = amount;
      if (!q.ok && q.min != null && amount < q.min) { openAmount = q.min; q = quoteInboundFee(openAmount, { isBtc, assetId, months, ...lim }); }
      else if (!q.ok && q.max != null && amount > q.max) return send(res, 400, { ok: false, error: q.reason, min: q.min, max: q.max });
      // The service keeps the channel open until then; after it, it may close it.
      const until = expiresAt(Date.now(), months);
      const owed = debtOwed(body.node_key, assetId);
      const due = (q.ok ? q.fee : 0) + owed;
      const mode = String(body.mode || CFG.inboundCollectMode || 'deferred').toLowerCase();
      const charged = q.ok && due > 0 && CFG.inboundFeeBps > 0;
      if (charged && mode !== 'prepaid' && mode !== 'deferred') {
        return send(res, 400, { ok: false, error: `unknown collection mode ${mode} (use "prepaid" or "deferred")` });
      }
      // A prepaid fee is checked and recorded before the stock: once seen it keeps its price and its
      // purchase, whether or not the LP can open the room right now, and the quote names it to the
      // node (paid_waiting) until that room opens. A recorded fee is not checked again: the price it
      // was checked at may have moved since, and the LP may have spent its output.
      if (charged && mode === 'prepaid') {
        const feeKey = String(body.fee_txid || '').toLowerCase();
        const prior = inboundFees.get(feeKey);
        const reused = feeReuseProblem(prior, { nodeKey: body.node_key, assetId, amount });
        if (reused) return send(res, 409, { ok: false, error: reused, mode });
        // Its room is open already (a retry whose answer was lost): done, and nothing new is opened
        // on that payment.
        if (prior && prior.opened_at) return send(res, 200, { ok: true, already_opened: true, already_had_inbound: true,
          channel_id: prior.channel_id || null, opened_at: prior.opened_at, months: prior.months, expires_at: prior.expires_at, mode });
        if (!prior) {
          const held = heldFeeDue(heldQuotes, { nodeKey: body.node_key, assetId, amount: openAmount, months, holdMs: CFG.inboundQuoteHoldMs });
          const least = feeDueAccepted(due, held, CFG.inboundFeeToleranceBps);
          let seen;
          try { seen = await verifyInboundFeePaid({ txid: body.fee_txid, assetId, least }); }
          catch (e) {
            // 402: the request is well-formed, the payment is what is missing. Hand back the price,
            // what was seen of the payment, and the address, so the caller can tell waiting for a
            // confirmation from a payment too small, and pay and retry without re-quoting.
            let payTo = null; try { payTo = await inboundFeeAddress(assetId); } catch {}
            return send(res, 402, { ok: false, error: String((e && e.message) || e), paid: e && e.paid != null ? e.paid : null,
              least, fee: q.fee, already_owed: owed, due_now: due, pay_to: payTo, asset: assetId, mode });
          }
          recordFeeUse(body.fee_txid, { node_key: body.node_key || '', asset: assetId, amount, months, expires_at: until, paid: seen.paid });
          debtClear(body.node_key, assetId);
        }
      }
      // Room the LP cannot fund is not sold. A prepaid fee already recorded stays good for this same
      // purchase, or a smaller one, once the LP holds the coins.
      {
        const short = await inboundFundingProblem(assetId, openAmount);
        if (short) { logRefused(assetId, openAmount, body.node_key, 'purchase'); return send(res, 503, { ok: false, error: short.reason, lp_short: true, fundable: short.fundable, asset: assetId }); }
      }
      if (charged && mode === 'deferred' && owed > CFG.inboundDebtCap) {
        return send(res, 402, { ok: false, mode, already_owed: owed, cap: CFG.inboundDebtCap,
          error: `this node already owes ${owed} for inbound liquidity, which is over the ${CFG.inboundDebtCap} limit · settle it (mode "prepaid") before buying more` });
      }
      try {
        const r = await provisionInbound({ nodeKey: body.node_key, assetId, amount: openAmount });
        // Only record the debt once the channel actually exists — charging for a channel that failed
        // to open would be billing for nothing. An idempotent no-op is not a new sale either.
        let nowOwed = owed;
        if (mode === 'deferred' && q.ok && !r.already_had_inbound && CFG.inboundFeeBps > 0) nowOwed = debtAdd(body.node_key, assetId, q.fee);
        // A fee whose purchase opened nothing stays the node's, waiting (paid_waiting in the quote),
        // for the next room it buys.
        if (mode === 'prepaid' && body.fee_txid && !r.already_had_inbound) markFeeOpened(body.fee_txid, { room: openAmount, channel_id: r.channel_id || null });
        // A sale is a channel that exists now and did not before.
        if (!r.already_had_inbound) appendLine(SALES_FILE, { at: Date.now(), asset: assetId, room: openAmount, months,
          fee: q.ok ? q.fee : 0, mode, rate: await feeRateNow(assetId).catch(() => null), expires_at: until });
        return send(res, 200, { ...r, fee_charged: mode === 'prepaid' && !r.already_had_inbound ? due : 0, fee_owed: mode === 'deferred' ? nowOwed : 0, mode,
          months, expires_at: until });
      } catch (e) {
        if (e && e.lp_short) return send(res, 503, { ok: false, error: e.message, lp_short: true, fundable: e.fundable, asset: assetId });
        return send(res, 502, { ok: false, error: String((e && e.message) || e) });
      }
    }
    // PAY A ROOM FEE OVER LIGHTNING. Room opened during a trade is charged as a deferred debt (above);
    // once the trade has paid the user BTC, the wallet pays that debt from it. Two calls:
    //   POST /channel/inbound/settle {node_key, asset:'BTC'}               -> { owed, bolt11, payment_hash }
    //   POST /channel/inbound/settle {node_key, asset:'BTC', payment_hash} -> { settled, paid, owed }
    // The first has the LP invoice what this node owes, under a label naming the node and the asset;
    // the second clears the debt by what that invoice says was received, once per payment.
    if (req.method === 'POST' && url.pathname === '/channel/inbound/settle') {
      const body = await readBody(req);
      if (!body || !body.node_key) return send(res, 400, { ok: false, error: 'body { node_key, asset } required' });
      if (!/^btc$/i.test(String(body.asset || ''))) return send(res, 400, { ok: false, error: 'only a BTC room fee is paid over Lightning' });
      if (!CFG.inboundBtcLpRpc) return send(res, 400, { ok: false, error: 'room to receive BTC is not sold on this LSP' });
      const nodeKey = String(body.node_key).toLowerCase(), assetId = 'BTC';
      try {
        if (body.payment_hash) {
          const done = inboundFees.get('ln:' + String(body.payment_hash).toLowerCase());
          if (done) return send(res, 200, { ok: true, settled: true, already: true, paid: done.paid, owed: debtOwed(nodeKey, assetId) });
          const li = await lnrpcKw('listinvoices', [`payment_hash=${String(body.payment_hash).toLowerCase()}`], CFG.inboundBtcLpRpc, STATUS_RPC_TIMEOUT_MS);
          const v = roomFeePaid(li, { nodeKey, assetId, paymentHash: body.payment_hash });
          if (!v.paid) return send(res, 409, { ok: false, settled: false, error: v.reason, owed: debtOwed(nodeKey, assetId) });
          recordFeeUse('ln:' + String(body.payment_hash).toLowerCase(), { node_key: nodeKey, asset: assetId, paid: v.sat, mode: 'lightning', label: v.label });
          const owed = debtClear(nodeKey, assetId, v.sat);
          return send(res, 200, { ok: true, settled: true, paid: v.sat, owed });
        }
        const owed = debtOwed(nodeKey, assetId);
        if (!(owed > 0)) return send(res, 200, { ok: true, owed: 0 });
        const inv = await lnrpcKw('invoice', [`amount_msat=${owed * 1000}`, `label=${roomFeeLabel(nodeKey, assetId, Date.now())}`,
          'description=Room to receive BTC', 'expiry=600'], CFG.inboundBtcLpRpc, STATUS_RPC_TIMEOUT_MS);
        return send(res, 200, { ok: true, owed, bolt11: inv.bolt11, payment_hash: inv.payment_hash });
      } catch (e) {
        return send(res, 502, { ok: false, error: String((e && e.message) || e), owed: debtOwed(nodeKey, assetId) });
      }
    }
    // "Move back to chain": cooperatively close a channel on the user's own hosted node, sending
    // the reclaimed funds straight to the wallet's on-chain address. Device-signed (see closeChannel).
    if (req.method === 'POST' && url.pathname === '/channel/close') {
      const body = await readBody(req);
      if (!body) return send(res, 400, { ok: false, error: 'bad json body' });
      const r = await closeChannel(body);
      return send(res, r.ok ? 200 : 400, r);
    }
    // Poll an over-cap (anchor-gated) mixed swap started asynchronously by POST /swap.
    if (req.method === 'GET' && url.pathname.startsWith('/swap/')) {
      const id = url.pathname.slice('/swap/'.length);
      const job = jobs.get(id);
      if (!job) return send(res, 404, { ok: false, error: 'unknown job id' });
      return send(res, 200, { ok: true, ...scrubJobSecrets(job) });
    }
    // BRIDGE PHASE 1b — FRONT-BEFORE-FUND hold-ready. The taker, having learned H from POST /swap's
    // bridge_terms, registers a hold on H at its OWN BTC-LN node, then calls this with its recv_node_id to
    // signal HOLD-READY. The LSP records the node id (the front's target) so the pure driver — already
    // running for this job — fronts the taker's hold as soon as the recoup is secured (maker BTC HTLC
    // confirmed + amount + runway + wall-clock locktime ordering), which is STRICTLY BEFORE the taker exposes
    // any asset. The taker then polls GET /swap/<id> for status 'fronted' and only THEN funds + relays its
    // asset (POST /bridge/asset). This ordering is the fund-safety fix: a declined/undriven front strands
    // nothing (the taker has funded nothing yet). Idempotent (a re-post just re-affirms the node id).
    if (req.method === 'POST' && url.pathname === '/bridge/front') {
      const body = await readBody(req);
      if (!body || !body.job_id) return send(res, 400, { ok: false, error: 'need { job_id, recv_node_id }' });
      const job = jobs.get(body.job_id);
      if (!job) return send(res, 404, { ok: false, error: 'unknown bridge job id' });
      if (job.rail !== 'bridged') return send(res, 400, { ok: false, error: 'not a bridged job' });
      if (!body.recv_node_id) return send(res, 400, { ok: false, error: 'recv_node_id (the taker BTC-LN node holding the hold on H) required' });
      // The maker handshake must have secured the recoup (BTC HTLC parse-verified locked to the LSP) before we
      // arm the front, else there is nothing to recoup against. verifiedClaimLsp is set + the locktime gate
      // passed only on a clean handshake; without it the driver can only stall, so refuse hold-ready plainly.
      const sb = job.legState && job.legState.btc;
      if (!(sb && sb.htlc && sb.verifiedClaimLsp && sb.hashH))
        return send(res, 409, { ok: false, error: `bridge job is not past a verified maker handshake yet (status '${job.status}') — poll GET /swap/${body.job_id} for bridge_terms first, then re-post hold-ready.` });
      // The driver must be LIVE to front (same authority the asset hand-off uses); a terminated/never-started
      // driver will never front, so recording hold-ready would leave the taker polling forever. Fail closed.
      if (job._driverLive !== true)
        return send(res, 409, { ok: false, error: `bridge job driver is not live to front (status '${job.status}', driverLive=${job._driverLive === true}) — cannot arm the front. Refusing.` });
      sb.recvNodeId = String(body.recv_node_id);   // the front's target; observe() flips recvReady:true -> the driver fronts
      // The taker may still report the front HTLC's min-final-CLTV it wants; record the MAX for diagnostics.
      // This NO LONGER sets the minted value: frontLn re-derives the mint target from the LIVE tips at pay time
      // (frontHtlcMintTarget) and pins the front HTLC's absolute expiry to T_btc - claimMargin, which both covers
      // the taker's required survival to T_seq AND stays recoupable by the LSP — the taker cannot request more
      // than the maker's T_btc can safely cover (a larger ask that would overshoot T_btc simply fails the mint
      // gate). The taker independently re-verifies the ACTUAL minted incoming-HTLC expiry (swap.js step-4.5).
      if (Number(body.recv_min_final_cltv) > 0)
        sb.frontMinFinalCltv = Math.max(Number(sb.frontMinFinalCltv) || 0, Math.ceil(Number(body.recv_min_final_cltv)));
      persistJobs();
      return send(res, 202, { ok: true, hold_ready: true, status: job.status,
        note: 'hold-ready recorded; the LSP will front your BTC-LN hold on H as soon as the recoup is secured. '
            + 'Poll GET /swap/' + body.job_id + ' until status is "fronted", then fund + relay your asset (POST /bridge/asset). Do NOT fund your asset before "fronted".' });
    }
    // BRIDGE PHASE 1b (PAYER, buy-btcln-assetchain): the INVERSE of /bridge/front. The taker BUYS the asset
    // and PAYS BTC over Lightning; it minted H and holds P. Having learned the sizing from POST /swap's
    // bridge_terms, it calls this and the LSP ISSUES a BTC-LN HOLD invoice on H at its OWN node. The taker
    // pays it -> the payment lands HELD at the LSP (NOT captured). Only after that does the driver fund the
    // on-chain BTC HTLC to the maker (stepPayerLn, gated by checkPayerFundGate). Returns the node id + H +
    // amount (and a bolt11 if the node mints one) + the required hold expiry so the taker's hold stays
    // settleable until after T_seq. Idempotent (a re-post just re-affirms the hold on H).
    if (req.method === 'POST' && url.pathname === '/bridge/hold') {
      const body = await readBody(req);
      if (!body || !body.job_id) return send(res, 400, { ok: false, error: 'need { job_id }' });
      const job = jobs.get(body.job_id);
      if (!job) return send(res, 404, { ok: false, error: 'unknown bridge job id' });
      if (job.rail !== 'bridged') return send(res, 400, { ok: false, error: 'not a bridged job' });
      // The forward-maker terms must have secured the recoup wiring (receiverClaimPub = the maker's BTC claim
      // + T_btc) before we issue a hold, else there is nothing the eventual fund pays. verifiedClaimLsp is a
      // receiver-leg concept; the payer leg is armed once receiverClaimPub + cltv + hashH are recorded.
      const sb = job.legState && job.legState.btc;
      if (!(sb && sb.lnSide === 'payer' && sb.hashH && sb.receiverClaimPub && sb.cltv))
        return send(res, 409, { ok: false, error: `this bridge job is not a payer-side BTC-LN buy past its forward-maker terms (status '${job.status}') — poll GET /swap/${body.job_id} for bridge_terms first, then re-post.` });
      const lspRpc = CFG.mixedBtcRpc || (targetFor('btc', null, null).rpc);
      if (!lspRpc) return send(res, 503, { ok: false, error: 'no LSP BTC-LN node configured (MIXED_BTC_RPC) to issue the hold' });
      const amtSats = Number(sb.amountSat || 0);
      if (!(amtSats > 0)) return send(res, 409, { ok: false, error: 'the BTC leg amount is not established yet' });
      const amtMsat = String(Math.round(amtSats) * 1000);
      const H = String(sb.hashH).toLowerCase();
      const label = 'bridge-hold-' + body.job_id;
      try {
        // seqln holdinvoice signature: holdinvoice(payment_hash, amount_msat, label, description, cltv). The
        // 5th positional param is `cltv` = the required MIN-FINAL-CLTV in BLOCKS covering T_seq (sized from
        // T_seq via requiredTakerHold), NOT an expiry-in-seconds. Pass it so the hold's incoming HTLC is bound
        // to enough CLTV to stay settleable until strictly after the maker's latest asset claim (T_seq).
        //
        // ⚠ SEQLN-FORK CHANGE NEEDED for invoice-side enforcement: the M0 holdinvoice plugin ACCEPTS `cltv`
        // but currently IGNORES it — it mints NO bolt11 (external-hash invoice signing is unimplemented), so it
        // cannot stamp min_final_cltv_expiry on an invoice, and the taker pays by bare-hash sendpay choosing its
        // own final-hop CLTV. So passing cltv here is forward-compatible (a fork that HONORS it will enforce it)
        // but does NOT itself force the taker's HTLC today. The ENFORCED backstop is checkPayerFundGate in
        // fundOnchain: it reads the taker's ACTUAL committed incoming-HTLC CLTV (listhtlcs) and REFUSES to fund
        // the maker BTC leg unless it covers T_seq — so a too-short hold stalls no-loss (nothing funded). We
        // also return hold_min_final_cltv below so the taker sizes its payment's final-hop CLTV up front.
        const minFinalCltv = Number(job.bridge_terms && job.bridge_terms.hold_min_final_cltv);
        const holdArgs = [H, amtMsat, label, 'rail-crossing buy (LSP payer bridge)', minFinalCltv > 0 ? String(Math.ceil(minFinalCltv)) : '0'];
        const inv = await lnrpc('holdinvoice', holdArgs, lspRpc, SIGNER_RPC_TIMEOUT_MS);
        const ni = await lnrpc('getinfo', [], lspRpc, SIGNER_RPC_TIMEOUT_MS).catch(() => ({}));
        sb.holdIssued = true; sb.lnRpc = lspRpc; persistJobs();
        const expirySecs = Number(job.bridge_terms && job.bridge_terms.hold_expiry_secs);
        // CONNECT HINTS — the LSP's own reachable addresses, so the taker's node can `connect` to it before
        // getroute (a bare-hash sendpay needs a route to node_id). Best-effort; a taker already channeled to the
        // LSP (its BTC Move-to-Lightning peer) routes without them. bolt11 is null (seqln mints none): the target
        // is BARE HASH — { node_id, payment_hash(H), amount_msat, hold_min_final_cltv, connect_hints }.
        const connectHints = []
          .concat(Array.isArray(ni.address) ? ni.address : [])
          .concat(Array.isArray(ni.binding) ? ni.binding : [])
          .map((a) => (a && a.address ? { type: a.type || null, address: a.address, port: a.port || null } : null))
          .filter(Boolean);
        return send(res, 200, { ok: true, payment_hash: H, node_id: ni.id || null, bolt11: inv.bolt11 || null,
          amount_msat: Number(amtMsat), connect_hints: connectHints,
          hold_min_final_cltv: minFinalCltv > 0 ? Math.ceil(minFinalCltv) : null,
          hold_expiry_secs: expirySecs > 0 ? Math.ceil(expirySecs) : null,
          note: 'Pay this hold on H at the returned node_id (bare-hash sendpay). Size your payment\'s final-hop '
              + 'CLTV to at least hold_min_final_cltv blocks so your incoming HTLC stays settleable until after '
              + 'T_seq — the LSP verifies the ACTUAL committed CLTV (listhtlcs) and funds the maker BTC leg only '
              + 'once your hold is HELD with enough CLTV. Poll GET /swap/' + body.job_id + ' for settlement.' });
      } catch (e) {
        return send(res, 502, { ok: false, error: `bridge hold: ${scrubDetail(String((e && e.message) || e))}` });
      }
    }
    // BRIDGE PHASE 2 (rail-crossing SELL): AFTER the LSP has FRONTED (status 'fronted'), the taker funds its
    // OWN asset HTLC self-custody (claim=maker-with-P, refund=taker-after-T_seq) and hands the funded asset
    // outpoint here. The LSP records it (so the native asset leg reads LOCKED) and RELAYS it to the maker over
    // the kept-alive courier session (maker claims it, revealing P; the taker then settles its already-fronted
    // hold with P and receives BTC-LN; the LSP recoups the maker's BTC HTLC with P). The LSP never holds a
    // taker key. FUND-SAFETY: this REJECTS the hand-off unless the front is confirmed (bridgeFrontConfirmed),
    // so the taker never exposes its asset before it is guaranteed payment.
    if (req.method === 'POST' && url.pathname === '/bridge/asset') {
      const body = await readBody(req);
      if (!body || !body.job_id) return send(res, 400, { ok: false, error: 'need { job_id, taker_seq_leg }' });
      const job = jobs.get(body.job_id);
      if (!job) return send(res, 404, { ok: false, error: 'unknown bridge job id' });
      // W2(a): accept the asset hand-off ONLY while a bridged driver is AUTHORITATIVELY live to front it —
      // job._driverLive (set/cleared synchronously with runBridgedSwap) AND the courier session still open.
      // Gating on this instead of job.status closes the LAG hole: after the driver exhausts maxTicks it stops
      // (nothing will ever front), but job.status stays 'confirming' through ~1.5s of post-loop awaits and
      // flips terminal only in the caller .then. In that lag the OLD status check still admitted (status
      // 'confirming' + _bridgeSession non-null), so relaying the taker's asset would hand it to the maker
      // with no front ever = strand. _driverLive is false the instant the driver stops, so the hand-off now
      // fails closed. (A past-handoff job re-driven by resume-on-boot has a null session -> also refused; it
      // needs no second hand-off.) The predicate subsumes the session check, so both facts are surfaced.
      if (!bridgeAssetHandoffAdmissible(job))
        return send(res, 409, { ok: false, error: `bridge job is not live to accept the asset hand-off (status '${job.status}', driverLive=${job._driverLive === true}, session=${!!job._bridgeSession}) — its driver is not running to front the hold, so funding the asset now would strand it. Refusing.` });
      // W2 — FRONT-BEFORE-FUND. REJECT the asset hand-off unless the front is CONFIRMED. This is the load-
      // bearing reorder: the taker must not expose its asset (relaying it lets the maker claim + reveal P)
      // until the LSP has actually paid the taker's hold on H. If the taker skipped /bridge/front, or the
      // front has not yet committed (recoup not yet secured, e.g. the maker BTC HTLC is still 0-conf), refuse
      // here — the taker keeps its asset (it should not have funded yet) and simply retries once 'fronted'.
      if (!bridgeFrontConfirmed(job))
        return send(res, 409, { ok: false, error: `the LSP has NOT fronted your BTC-LN hold yet (status '${job.status}') — do NOT fund or relay your asset before the front is confirmed. Register your hold on H, POST /bridge/front with your recv_node_id, poll GET /swap/${body.job_id} until status is "fronted", then retry. Refusing to relay (fail closed; nothing of yours is exposed).` });
      const leg = body.taker_seq_leg || {};
      if (!leg.txid || !leg.redeem_script)
        return send(res, 400, { ok: false, error: 'taker_seq_leg{txid,vout,amount,redeem_script,locktime,asset[,block_hash]} required' });
      // W2(a) — RELAY-TIME LOCKTIME GATE. This is a second COMMITMENT point: relaying the taker's asset leg
      // EXPOSES it to the maker's claim (the maker then reveals P). The front is already secured by the front-
      // time gate, but the BTC tip may have DRIFTED further since; re-run the SAME wall-clock locktime-ordering
      // gate against LIVE tips BEFORE relaying — a maker whose short T_btc has drifted into the danger window
      // must be refused HERE too, so the LSP is never left unable to recoup. A refusal does NOT strand the
      // taker: its hold simply expires and the front returns (no-loss), and it refunds its asset at T_seq.
      {
        let btcTip = NaN, seqTip = NaN;
        const _sb = job.legState && job.legState.btc;
        if (_sb && _sb.htlc && _sb.htlc.txid) {
          try {
            const bo = await xhtlcObserve({ rpc: CFG.subasBtcRpc, wallet: CFG.subasBtcWallet, txid: _sb.htlc.txid, vout: _sb.htlc.vout });
            const so = await xhtlcObserve({ rpc: CFG.seqRpc, txid: '0'.repeat(64), vout: 0 });
            btcTip = Number(bo && bo.tip); seqTip = Number(so && so.tip);
          } catch { /* a tip momentarily unreadable -> NaN -> the gate fails closed below (never relay unverified) */ }
        }
        // RELAY-time re-check (the second commitment point, against live tips) — same one-BTC-time gate; a
        // drifted/short T_btc that can no longer cover the taker's required front-HTLC survival is refused here too.
        const relayGate = bridgeAssetRelayLocktimeVerdict({ job, btcTip, seqTip });
        if (!relayGate.ok) {
          console.error('[bridge] /bridge/asset relay REFUSED by live-tip locktime gate:', relayGate.reason);
          return send(res, 422, { ok: false, error: `refusing to relay the taker asset leg: the live-tip locktime-ordering gate is unsafe (a short/drifted maker T_btc would let it refund its BTC before the LSP can recoup with P). The asset was NOT exposed — refund it at your T_seq. Detail: ${relayGate.reason}` });
        }
      }
      job.legState = job.legState || {};
      const sa = job.legState.asset = job.legState.asset || {};
      sa.onchain = { txid: leg.txid, vout: Number(leg.vout || 0), redeem: leg.redeem_script };   // native lock (redeem lets observe read P from the maker's claim, W2b)
      const sb = job.legState.btc; if (sb && body.recv_node_id && !sb.recvNodeId) sb.recvNodeId = String(body.recv_node_id);   // defensive: the front's target is normally set at /bridge/front
      persistJobs();
      // Relay the taker's asset leg -> the maker claims it (reveals P). Fire-and-forget: the maker's claim is
      // anchor-gated (can take minutes) and the driver reads P from the front's pay result / the on-chain claim.
      // FUND-SAFETY (W2 FRONT-BEFORE-FUND): this relay — and hence the taker exposing its asset — happens ONLY
      // AFTER the front is confirmed (the bridgeFrontConfirmed gate above). So a maker that claims the instant
      // it gets the relay finds the taker ALREADY guaranteed payment (the LSP's hold pay on H is live); the
      // taker settles with the revealed P and receives its BTC-LN, and the LSP recoups the maker's BTC HTLC.
      // A PERMANENT LSP death after the relay is covered by resume-on-boot (it re-attaches the in-flight front
      // and recoups). The old front-AFTER-relay hole — relay exposes the asset while no front is yet in flight
      // — is closed: the relay can no longer run before the front.
      const session = job._bridgeSession; job._bridgeSession = null;   // one relay per session
      relayTakerAssetLeg({ session, takerSeqLeg: leg })
        .then((r) => { job.relay_preimage = r && r.preimageHex ? r.preimageHex : null; persistJobs(); })
        .catch((e) => { console.error('[bridge] relay asset leg:', e && e.message); })
        .finally(() => { try { session.close(); } catch {} });
      return send(res, 202, { ok: true, relayed: true, note: 'asset leg relayed to the maker; poll GET /swap/' + body.job_id + ' for settlement' });
    }
    if (req.method === 'POST' && url.pathname === '/swap') {
      const body = await readBody(req);
      if (!body) return send(res, 400, { ok: false, error: 'bad json body' });
      // SUB-ASSET external-BTC HODL BUY: taker pays BTC ON-CHAIN, receives the asset OVER
      // LIGHTNING; the taker's OWN hosted node holds the asset payment by H (holdinvoice-seq,
      // no bolt11) and the DEVICE settles with P out-of-band. Always ASYNC (the maker must
      // PayHash + the device must settle), and the LSP never sees P. Distinct from the legacy
      // asset_bolt11 per-user path (auto-settle); keyed on body.hodl===true. Fires BEFORE the
      // ln/ln default so it never falls through to runSwap (pure-LN).
      if (body.side === 'buy' && body.hodl === true) {
        reapJobs();
        const r = startSubasBuyHodl(body);
        return send(res, r.ok ? 202 : (r.code || 400), r);
      }
      // Rails select the settlement path (default ln/ln = the unchanged pure-LN route).
      // EXCEPTION: a SELL carrying a device btc_claim_pub is a SUB-ASSET sell (asset over
      // Lightning -> BTC ON-CHAIN HTLC, ln_direction=5). The wallet omits rails, so default
      // them to ln/chain here instead of letting it fall through to the pure-LN (xpln) path.
      let payRail = body.payRail, recvRail = body.recvRail;
      if (body.side === 'sell' && body.btc_claim_pub && !payRail && !recvRail) {
        payRail = 'ln'; recvRail = 'chain';
      }
      payRail = payRail || 'ln'; recvRail = recvRail || 'ln';
      // W3(c): a ln/ln take is the UNCHANGED pure-LN route ONLY when it is NOT a bridged take. This branch
      // runs BEFORE the bridge branch below, so without the bridge:true exemption (mirror of the chain/chain
      // branch) a genuine bridged take whose BOTH taker rails are on Lightning — legitimate when the resting
      // MAKER's rails differ — was swallowed by pure-LN runSwap, settling an UNRELATED swap over the shared
      // node and falsely reporting 'settled'. isPureLnTake carries that exemption so it falls through.
      if (isPureLnTake({ payRail, recvRail, bridge: body.bridge })) {
        const r = await runSwap(body);                          // UNCHANGED pure-LN
        return send(res, r.ok ? 200 : 502, r);
      }
      if (payRail === 'chain' && recvRail === 'chain' && body.bridge !== true) {
        // On-chain <-> on-chain is the SeqOB order-book HTLC path the wallet runs
        // itself; the LSP does not settle it. (A bridged take can legitimately have both
        // TAKER rails on-chain while the MAKER's differ, so it is exempt — handled below.)
        return send(res, 200, { ok: false, handled_by: 'wallet_onchain', finality: 'anchor-bound',
          error: 'on-chain <-> on-chain is settled by the wallet\'s own on-chain rail (the SeqOB order book), not the LSP' });
      }
      // RAIL-BLIND BRIDGED TAKE: a genuine rail crossing (the taker took an offer whose rails DIFFER
      // from the taker's). The deployed xsub* binaries cannot execute it (planExecutionName == null);
      // the LSP bridges the mismatched leg(s) via the pure driver (bridge-driver.runBridgedSwap), which
      // obeys leg-bridge.nextBridgeStep per crossed leg + gates the shared preimage for atomicity. Always
      // an async job (anchor-gated), with swap_nonce idempotency + persist-before-broadcast (mirrors the
      // mixed path), so a lost 202 + retry never funds twice and a restart resumes, never strands funds.
      if (body.bridge === true) {
        reapJobs();
        const bnonce = (typeof body.swap_nonce === 'string' && body.swap_nonce.trim()) ? body.swap_nonce.trim() : '';
        if (bnonce) {
          const hit = bridgeResult.get(bnonce);
          if (hit) { const { ts, ...r } = hit; return send(res, r.ok ? 200 : 502, { ...r, idempotent_replay: true }); }
          for (const [jid, j] of jobs) {
            if (j.swap_nonce === bnonce && j.rail === 'bridged') {
              return send(res, 202, { ...j, job_id: jid, poll: '/swap/' + jid, idempotent_replay: true });
            }
          }
        }
        // Validate the match UP FRONT so a malformed cross (or a coincidence) fails closed with a clear
        // message instead of spawning a job that can only stall.
        let planPreview;
        try { planPreview = planSettlement(buildBridgeMatchFromBody(body)); }
        catch (e) { return send(res, 422, { ok: false, error: `bridged take: ${scrubDetail(String((e && e.message) || e))}` }); }
        if (planPreview.happyCoincidence) {
          return send(res, 422, { ok: false, handled_by: 'native',
            error: 'this match is a happy coincidence (rails coincide) — settle it natively, not via the bridge' });
        }
        // OVERPAY GUARD (payer-direction buy): the LSP FUNDS the BTC leg, so a real positive btc_sats bound is
        // required — runForwardBridgeTerms only binds the maker's demanded BTC when expect.btcSats > 0. Refuse
        // up front (422) rather than spawn a job whose handshake would fail closed anyway.
        if (planPreview.btcLeg && planPreview.btcLeg.bridge && planPreview.btcLeg.lnSide === 'payer' && !(Number(body.btc_sats) > 0)) {
          return send(res, 422, { ok: false, error: 'payer-direction bridged buy needs btc_sats > 0 to bound the price the LSP funds (else the maker could demand any BTC amount — overpay) — refusing' });
        }
        // Hole 6 — SELF-TRADE / EXPOSURE CAP (payer direction only: the LSP FRONTS real BTC on-chain). A
        // self-trading counterparty (taking repeatedly against its own resting offer) could otherwise lock the
        // LSP's liquidity + fees at will. Rate-limit payer-bridge jobs per offer and cap the concurrent on-chain
        // exposure (total fronted sats + job count). No protocol fee — a service-side rate/exposure limit. The
        // same-nonce idempotent replay above already returned, so this only bounds genuinely NEW jobs.
        if (planPreview.btcLeg && planPreview.btcLeg.bridge && planPreview.btcLeg.lnSide === 'payer') {
          const adm = payerBridgeAdmission({ offerId: body.offer_id || null, btcSats: Number(body.btc_sats) || 0 });
          if (!adm.ok) return send(res, 429, { ok: false, error: `payer-bridge admission refused (self-trade / exposure cap): ${adm.reason}` });
        }
        const jobId = crypto.randomUUID();
        const job = { job_id: jobId, status: 'confirming', side: body.side, asset: body.asset,
          rail: 'bridged', finality: 'confirming', settlement_plan: bridgeplanSummary(planPreview),
          // Persist the maker offer identity so a funded-but-unrelayed PAYER leg can RECONNECT its forward session
          // on resume (hole 5), and record the fronted-BTC bound so the exposure cap can sum live jobs (hole 6).
          ...(body.offer_id ? { offer_id: body.offer_id } : {}), ...(body.maker_pubkey ? { maker_pubkey: body.maker_pubkey } : {}),
          // WHICH RELAY holds this offer, resolved against our OWN configured set (never
          // the client's raw string). The courier session dies whenever the maker fleet
          // restarts, and the reconnect above re-opens it — against the CROSS relay by
          // default. For an offer resting anywhere else that reconnect just times out
          // ("courier timed out") with the BTC leg already funded on-chain, so the take
          // stalls until its locktime. Persist it with the job so the reconnect goes back
          // to the same relay the handshake used.
          relay_url: relayForOffer(body.relay_url),
          requested_btc_sats: Number(body.btc_sats) || null,
          ...(bnonce ? { swap_nonce: bnonce } : {}), requested_amount: body.amount ?? null, started_ms: Date.now() };
        setJob(jobId, job);   // persist BEFORE any funding (a restart sees 'interrupted', not a 404)
        const run = runBridgedSwapJob(body, job)
          // W2(b): interrupted (pre-front maxTicks exhaustion) -> 'interrupted' (resumable), NOT 'failed'.
          // Do NOT cache an interrupted result under the nonce: a retry must be able to re-drive it.
          .then((r) => { setJob(jobId, { ...jobs.get(jobId), ...r, status: r.ok ? 'settled' : (r.interrupted ? 'interrupted' : 'failed'), done_ms: Date.now() }); if (bnonce && !r.interrupted) bridgeResult.set(bnonce, { ...r, ts: Date.now() }); return r; })
          .catch((e) => { const r = { ok: false, error: String((e && e.message) || e) }; setJob(jobId, { ...jobs.get(jobId), ...r, status: 'failed', done_ms: Date.now() }); return r; })
          .finally(() => { if (bnonce) bridgeInflight.delete(bnonce); });
        if (bnonce) bridgeInflight.set(bnonce, run);
        return send(res, 202, { ...job, ok: true, poll: `/swap/${jobId}`,
          bridged: true, bridge_legs: job.settlement_plan.bridge_legs, jit_legs: job.settlement_plan.jit_legs,
          note: 'rail-blind bridged take: the LSP bridges the mismatched leg(s) on one shared preimage. '
              + 'Poll GET /swap/<job_id> for completion; each crossed leg is anchor-gated + refund-safe.' });
      }
      // W3(b) — REFUSE-CROSSED. A take that carries the maker's per-leg rails AND genuinely CROSSES rails
      // (a bridge is required) MUST set bridge:true so it enters the non-custodial bridged driver above. If
      // it reaches here without bridge:true, do NOT let it fall through to the CUSTODIAL submarine dispatch:
      // with a resting submarine maker that path would execute an UNRELATED swap out of the LSP's OWN funds
      // and report 'settled' — a false success while the client's actual bridged take never happened. Fail
      // closed with 422. (takeRailsCrossed returns false for non-cross / undeterminable shapes, so a plain
      // legitimate submarine — asset-LN <-> BTC-on-chain, no maker rails — is unaffected.)
      if (body.maker_btc_rail && body.maker_asset_rail
        && takeRailsCrossed({ side: body.side, payRail, recvRail,
             makerBtcRail: body.maker_btc_rail, makerAssetRail: body.maker_asset_rail,
             takerAssetInbound: !!body.taker_asset_inbound, takerBtcInbound: !!body.taker_btc_inbound })) {
        return send(res, 422, { ok: false, finality: 'unsupported',
          error: 'this take crosses rails (a bridge is required) but bridge:true was not set — refusing to route it through the custodial submarine path (which would move the LSP\'s own funds on an unrelated swap and misreport success). Retry the take with bridge:true.' });
      }
      // MIXED (one leg 'ln', one 'chain') -> a submarine swap. Two shapes settle:
      // asset-on-chain <-> BTC-Lightning (xsubbuy/xsublift, always), and the MIRROR
      // asset-over-LN + BTC-on-chain (xsubas) for a BUY when this LSP is configured with
      // a sub-asset backend (SUBAS_BTC_RPC + SUBAS_ASSET_LN + a maker on SUBAS_RELAY).
      const side = body.side;
      // Sub-asset is reachable when the BTC leg is configured AND either a shared asset
      // node (SUBAS_ASSET_LN, smoke test) or the per-user path (an LP for JIT inbound +
      // the request naming a provisioned node_key) is available.
      const perUserReq = !!(body.node_key && body.asset_bolt11 && body.payment_hash);
      const subasReady = !!(CFG.subasBtcRpc && (CFG.subasAssetLn || (perUserReq && CFG.subasLpRpc)));
      const subasSellReady = !!(CFG.subasBtcRpc && CFG.subasSellRelay);
      // The settlement router names the binary for this (rail-blind-matched) shape — a single
      // source of truth shared with runMixed; the outer gate only adds backend readiness.
      let execName = null;
      try { execName = planExecutionName(side, settlementPlanForSide(side, payRail, recvRail)); } catch {}
      // P3.3 — RETIRE THE CUSTODIAL SUBMARINE for any shape now covered non-custodially. xsublift (asset
      // on-chain in, BTC-LN out) and xsubbuy (BTC-LN in, asset on-chain out) are LP-FRONTED out of the LSP's
      // OWN funds (-ln-socket = the LSP's node; -btc-wallet/-seq-wallet = the LSP's wallets) — custodial, and
      // a fund-safety liability. The sell shape (asset on-chain -> BTC-LN) is EXACTLY the W2 non-custodial
      // bridge's wired shape, so route it there (bridge:true). The mirror buy (BTC-LN -> asset on-chain) has
      // NO non-custodial route today, so gate it honestly rather than move LSP funds. Fail closed BEFORE the
      // custodial runMixed is ever reached. (xsubas / xsubas-sell — the genuinely non-custodial sub-asset
      // paths — are unaffected.)
      if (execName === 'xsublift') {
        return send(res, 422, { ok: false, finality: 'unsupported',
          error: 'sell-asset-on-chain / receive-BTC-over-Lightning is now settled by the NON-custodial rail-crossing bridge, not the custodial submarine (which fronts the LSP\'s own funds). Retry the take with bridge:true (plus maker_btc_rail/maker_asset_rail + offer_id/maker_pubkey + taker_seq_refund_pub).' });
      }
      if (execName === 'xsubbuy') {
        // NARROWED to non-bridge legacy: a bridge:true buy already routed into the non-custodial bridged
        // driver above (and returned). Only a LEGACY non-bridge buy reaches here — its custodial submarine
        // (which fronts the LSP's own funds) is retired. Point it at the non-custodial route: the P2P reverse
        // submarine (an interactive maker) or the LSP payer leg-bridge, both driven with bridge:true.
        return send(res, 422, { ok: false, finality: 'unsupported',
          error: 'pay-BTC-over-Lightning / receive-asset-on-chain is now settled by the NON-custodial rail-crossing bridge (a P2P reverse-submarine maker, else the LSP payer leg-bridge), not the custodial submarine (which fronts the LSP\'s own funds). Retry the take with bridge:true (plus maker_btc_rail/maker_asset_rail + offer_id/maker_pubkey + hash_h/taker_seq_claim_pub; the taker mints H and holds P). Or pay BTC ON-CHAIN and receive the asset over Lightning (the HODL buy: side:buy, hodl:true).' });
      }
      const backendReady = execName === 'xsubas' ? subasReady
        : execName === 'xsubas-sell' ? subasSellReady : false;
      const supported = !!execName && backendReady;
      if (!supported) {
        return send(res, 422, { ok: false, finality: 'unsupported',
          error: `mixed pay=${payRail}/recv=${recvRail} for a ${side} has no maker/backend on this LSP `
               + '(asset-on-chain <-> BTC-Lightning always; asset-over-LN + BTC-on-chain needs a sub-asset backend). '
               + 'Use both-Lightning, both-on-chain, or a supported mixed shape.' });
      }
      // SUB-ASSET SELL always answers SYNCHRONOUSLY: the wallet needs P + the BTC HTLC
      // terms in the response to claim on-chain with its device key.
      if (execName === 'xsubas-sell') {
        // Idempotency + double-pay guard, keyed by the client-supplied swap_nonce. The asset is paid
        // INSIDE runMixed; if the wallet loses this response it re-calls with the SAME nonce, and we
        // MUST return the already-settled result rather than pay a second time. A missing/blank nonce
        // is an old client: no idempotency, runs fresh exactly as before (back-compat).
        const nonce = (typeof body.swap_nonce === 'string' && body.swap_nonce.trim()) ? body.swap_nonce.trim() : '';
        if (nonce) {
          const hit = getSubasSellResult(nonce);          // EXACT-match only; never another swap's result
          if (hit) { const { ts, ...payload } = hit; return send(res, 200, { ...payload, idempotent_replay: true }); }
        }
        let r;
        const inflight = nonce ? subasSellInflight.get(nonce) : null;
        if (inflight) {
          r = await inflight;                              // a retry raced the original run -> await it, never launch a second
        } else {
          // FUND-SAFETY (double-pay race): RESERVE the single-flight slot SYNCHRONOUSLY, before any
          // await. The old code set the slot only AFTER preSpawnGuardSubasSell (which awaits a node
          // RPC — a real macrotask window), so a same-nonce retry arriving during that await found no
          // in-flight entry, ran the guard too, both saw "no pay yet" and BOTH spawned xsubas-sell —
          // paying the asset TWICE for one BTC HTLC. Now a late arrival awaits THIS run instead.
          let settle;
          const slot = nonce ? new Promise((res2) => { settle = res2; }) : null;
          if (nonce) subasSellInflight.set(nonce, slot);
          try {
            // PRE-SPAWN RECOVERY GUARD: a same-nonce retry must NEVER re-pay an asset a prior attempt
            // may already have paid. Recover a settled result, HOLD if a pay is in-flight/unprovable,
            // and only run fresh when the node PROVES no pay for H ever left (or there's no nonce).
            if (nonce) {
              const guard = await preSpawnGuardSubasSell(body);
              if (guard.action === 'recover') { putSubasSellResult(nonce, guard.result); r = guard.result; }
              else if (guard.action === 'hold') { r = guard.result; }
              // guard.action === 'rerun' -> a fresh run is safe; runMixed pre-cleans the stale file.
            }
            if (r === undefined) {
              r = await runMixed({ ...body, payRail, recvRail });
              if (nonce && r && r.ok && r.settled) putSubasSellResult(nonce, r);   // store BEFORE the finally delete
            }
          } catch (e) {
            r = { ok: false, error: 'sub-asset sell failed: ' + scrubDetail(String((e && e.message) || e)) };
          } finally {
            if (nonce) { settle(r); subasSellInflight.delete(nonce); }   // resolve late awaiters, then free the slot
          }
        }
        return send(res, r.ok ? 200 : 502, r);
      }
      reapJobs();
      const mixNonce = (typeof body.swap_nonce === 'string' && body.swap_nonce.trim()) ? body.swap_nonce.trim() : '';
      // Under the 0-conf cap -> the submarine skips the anchor-bury wait, so the swap
      // is fast: answer SYNCHRONOUSLY with the preimage. Over the cap (or unknown
      // amount) -> the anchor gate takes many Bitcoin blocks, so run it in the
      // background and hand back a pollable job instead of holding the connection.
      const amt = Number(body.amount || 0);
      const under0conf = CFG.mixedMax0conf > 0 && amt > 0 && amt <= CFG.mixedMax0conf;
      if (under0conf) {
        // Idempotency (fund-safety): a same-nonce retry (a lost 200 then a re-POST) must NOT fund a
        // second submarine HTLC. Replay a completed run, or join an in-flight one, keyed by the nonce.
        if (mixNonce) {
          const hit = mixedResult.get(mixNonce);
          if (hit) { const { ts, ...r } = hit; return send(res, r.ok ? 200 : 502, { ...r, idempotent_replay: true }); }
          const inf = mixedInflight.get(mixNonce);
          if (inf) { const r = await inf; return send(res, r && r.ok ? 200 : 502, r); }
        }
        let settle;
        const slot = mixNonce ? new Promise((res2) => { settle = res2; }) : null;
        if (mixNonce) mixedInflight.set(mixNonce, slot);
        let r;
        try {
          r = await runMixed({ ...body, payRail, recvRail });
          if (r.ok) { r.zero_conf = true; r.finality = 'confirming'; }
          if (mixNonce) mixedResult.set(mixNonce, { ...r, ts: Date.now() });
        } catch (e) {
          r = { ok: false, error: 'mixed swap failed: ' + scrubDetail(String((e && e.message) || e)) };
        } finally {
          if (mixNonce) { settle(r); mixedInflight.delete(mixNonce); }
        }
        return send(res, r.ok ? 200 : 502, r);
      }
      // Idempotency (fund-safety): a same-nonce re-POST — a lost 202 then a retry, or a restart-then-
      // retry — must return the EXISTING job, never fund a SECOND on-chain HTLC from the hosted wallet.
      // The nonce is persisted IN the job record, so the scan also matches an 'interrupted' job after a
      // restart. (A missing nonce is an old client: no dedupe, exactly as before.)
      if (mixNonce) {
        for (const [jid, j] of jobs) {
          if (j.swap_nonce === mixNonce) {
            return send(res, 202, { ...j, job_id: jid, poll: '/swap/' + jid, idempotent_replay: true });
          }
        }
      }
      const jobId = crypto.randomUUID();
      const job = { job_id: jobId, status: 'confirming', side, asset: body.asset,
        rail: 'mixed', pay_rail: payRail, recv_rail: recvRail, finality: 'confirming',
        ...(mixNonce ? { swap_nonce: mixNonce } : {}),   // idempotency key, persisted with the job
        requested_amount: body.amount ?? null, started_ms: Date.now() };
      setJob(jobId, job);   // persist on creation (a restart sees 'interrupted', not a 404)
      runMixed({ ...body, payRail, recvRail })
        .then((r) => setJob(jobId, { ...job, ...r, status: r.ok ? 'settled' : 'failed', done_ms: Date.now() }))
        .catch((e) => setJob(jobId, { ...job, status: 'failed', error: String((e && e.message) || e), done_ms: Date.now() }));
      return send(res, 202, { ...job, ok: true,
        poll: `/swap/${jobId}`,
        note: 'over the 0-conf cap: the on-chain leg is anchor-gated to Bitcoin (several blocks). '
            + 'Poll GET /swap/<job_id> for completion; the wallet stays responsive.' });
    }
    send(res, 404, { ok: false, error: 'not found' });
  } catch (e) { send(res, 500, { ok: false, error: e.message }); }
});
// ---------------------------------------------------------------------------
// GAP B — the central device-signer WS-ROUTER.
//
// ONE endpoint, `GET /lsp-ws-node/<id>` (WebSocket upgrade), reaches EVERY
// provisioned node: it looks <id> up in the provision registry and byte-bridges
// the browser's WebSocket to that node's Noise responder (127.0.0.1:<signerPort>,
// the hsmd proxy's SEQLN_SIGNER_LISTEN). So a SINGLE static Caddy rule
// `wss://…/lsp-ws-node/*  ->  reverse_proxy 127.0.0.1:<LSP_PORT>` serves all
// nodes — no per-node Caddy edits, ever. Each provision's `public_ws_path` is
// exactly this path. The router is keyless: the Noise_XK handshake + signer
// frames flow end-to-end browser<->proxy; the LSP never sees a plaintext byte.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// PREEMPT-ARM WIRING (Specula watchtower, Phase G — withhold-revoke defense).
//
// When a device signer drops MID-ROUND (a commitment_signed is in flight and the
// peer's revoke is still outstanding — an HTLC in any non-terminal state), arm
// speculad to broadcast OUR CURRENT commitment first, so a peer who withholds the
// revoke cannot later force a stale close in their favour. On a clean device
// reconnect, dis-arm. The device-presence signal is the ws-bridge itself (onDrop
// = the device's Noise ws went down; onUp = it is spliced back), which is the only
// authoritative source because the arm/dis-arm must run on the box WHILE the device
// is gone (the browser cannot reach the node RPC then).
//
// This wiring's ONLY responsibility is flipping the boolean. It never computes or
// passes a commit_num: speculad's own guards (broadcast only when
// preempt_commit_num == meta.current_commit_num == armed_commit_num, AND the
// funding outpoint is still unspent) make a stale/revoked broadcast impossible, so
// this is reorg-safe by construction. Idempotent: re-arming/re-disarming is a no-op
// in wt_store_set_preempt_armed (write/unlink), and a completed round auto-clears
// the flag via wt_store_advance regardless. Fail-soft: a node that is itself down
// just skips (a missed disarm is harmless — the next clean advance clears it).
// ---------------------------------------------------------------------------

// A commitment round is complete only once every HTLC is irrevocably committed (or
// removed) — i.e. it sits in a terminal *_ACK_REVOCATION state. Any other htlc state
// (ADD/REMOVE paired with COMMIT / REVOCATION / ACK_COMMIT) means a commitment_signed
// is in flight and the peer revoke is still outstanding: the withhold-revoke window.
function htlcMidRound(state) { return !/ACK_REVOCATION$/.test(String(state || '')); }

const armInflight = new Map();   // rec.key -> Promise: single-flight per node so a flapping link never fires overlapping RPC storms
function armForNode(recRaw, down) {
  const key = recRaw && recRaw.key;
  if (!key) return Promise.resolve();
  const prev = armInflight.get(key) || Promise.resolve();
  const next = prev.then(() => armForNodeInner(recRaw, down)).catch(() => {});
  armInflight.set(key, next);
  return next;
}
async function armForNodeInner(recRaw, down) {
  // Resolve the FULL record (getByWsId does not attach .rpc); getByKey applies withRpc.
  const rec = PROV.getByKey(recRaw.key) || recRaw;
  if (!rec || !rec.rpc) return;
  let channels;
  try {
    const pc = await lnrpc('listpeerchannels', [], rec.rpc, 8000);
    channels = pc.channels || [];
  } catch { return; }   // node down/booting/awaiting-signer: nothing to (or need to) arm
  for (const ch of channels) {
    const cid = ch.channel_id || ch.short_channel_id;
    if (!cid) continue;
    if (down) {
      // Arm ONLY channels caught mid-round; a plain idle tab-close must never force-close.
      const mid = Array.isArray(ch.htlcs) && ch.htlcs.some((h) => htlcMidRound(h.state));
      if (!mid) continue;
      try {
        await lnrpcKw('setpreemptarmed', [`id=${cid}`, 'armed=true'], rec.rpc, 8000);
        console.error('[preempt-arm]', rec.key, cid, 'ARMED (mid-round device drop)');
      } catch (e) { console.error('[preempt-arm] arm failed', rec.key, cid, e.message); }
    } else {
      // Clean disarm on reconnect (belt-and-suspenders; speculad also auto-clears on
      // every advance). Idempotent: disarming an un-armed channel is a harmless no-op.
      try { await lnrpcKw('setpreemptarmed', [`id=${cid}`, 'armed=false'], rec.rpc, 8000); } catch { /* un-armed / node down: harmless */ }
    }
  }
}

let wsConnSeq = 0;
server.on('upgrade', (req, socket) => {
  try {
    const u = new URL(req.url, `http://127.0.0.1:${CFG.port}`);
    const m = u.pathname.match(/^\/lsp-ws-node\/([A-Za-z0-9._-]+)$/);
    if (!m) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
    if (!PROV) { socket.end('HTTP/1.1 501 Not Implemented\r\n\r\n'); return; }
    const rec = PROV.getByWsId(m[1]);
    if (!rec) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
    if (!acceptUpgrade(req, socket)) return;
    const id = ++wsConnSeq;
    bridgeWsToTcp(socket, req, {
      tcpHost: '127.0.0.1', tcpPort: rec.signerPort, tcpRetryMs: 120000, id,
      log: (...a) => console.error('[ws-router]', `[${rec.public_ws_path}]`, ...a),
      // Device-presence -> watchtower preempt-arm. onUp: device signer back -> dis-arm.
      // onDrop: device gone -> arm any channel caught mid-round. Fire-and-forget: the
      // callbacks must never throw into the bridge's socket handlers (armForNode swallows).
      onUp: () => { armForNode(rec, false); },
      onDrop: () => { armForNode(rec, true); },
    });
  } catch (e) {
    try { socket.end('HTTP/1.1 500 Internal Server Error\r\n\r\n'); } catch {}
    console.error('[ws-router] upgrade error:', e.message);
  }
});

// The stats answer, from the LP and the books, a minute at most old.
let _inboundStats = { at: 0, body: null };
async function inboundStats() {
  if (_inboundStats.body && Date.now() - _inboundStats.at < 60_000) return _inboundStats.body;
  if (!CFG.subasLpRpc) throw new Error('no LP configured');
  await refreshNodeLabels().catch(() => {});
  const [listfunds, peerchannels, rates, policyHex] = await Promise.all([
    lnrpc('listfunds', [], CFG.subasLpRpc, STATUS_RPC_TIMEOUT_MS),
    lnrpc('listpeerchannels', [], CFG.subasLpRpc, STATUS_RPC_TIMEOUT_MS),
    elementsCall('getfeeexchangerates').catch(() => null),
    policyAssetHex(),
  ]);
  const debts = {};
  for (const [k, v] of inboundDebts) { const a = String(k.split('|')[1] || '').toLowerCase(); if (a && a !== 'btc') debts[a] = (debts[a] || 0) + Number(v || 0); }
  const body = buildInboundStats({
    listfunds, peerchannels, rates, policyHex, debts, now: Date.now(),
    label: (a) => nodeLabels.byId.get(String(a).toLowerCase()) || (a === String(policyHex).toLowerCase() ? 'tSEQ' : null),
    sales: readLines(SALES_FILE), refused: readLines(REFUSED_FILE),
    cfg: { headroomBps: CFG.subasInboundHeadroomBps, reserve: CFG.subasInboundReserve,
      minRef: CFG.inboundRefMin / 1e8, maxRef: CFG.inboundRefMax / 1e8, floorRef: CFG.inboundRefFeeFloor / 1e8,
      lowRef: 1000, months: CFG.inboundMonths, annualBps: CFG.inboundFeeBps },
  });
  _inboundStats = { at: Date.now(), body };
  return body;
}
// Once an hour, what the LP holds and has locked, per asset: utilization over time.
async function snapshotInboundStock() {
  if (!STOCK_FILE || !CFG.subasLpRpc) return;
  try {
    const st = await inboundStats();
    appendLine(STOCK_FILE, { at: Date.now(), assets: st.assets.map((a) => ({ asset: a.asset, free: a.free_atoms, locked: a.locked_atoms, channels: a.channels, rate: a.price_ref ? a.price_ref * 1e8 : null })) });
  } catch (e) { console.warn('[lsp] inbound stock snapshot skipped:', e && e.message); }
}
setInterval(snapshotInboundStock, 3_600_000).unref();

server.listen(CFG.port, '127.0.0.1', () => {
  console.error(`[lsp] listening http://127.0.0.1:${CFG.port}  asset-rpc ${CFG.hostedAssetRpc}  btc-rpc ${CFG.hostedBtcRpc}  relay ${CFG.relay}`);
  if (CFG.allowLegacyBearer) {
    const bar = '!'.repeat(96);
    console.error(`${bar}\n[lsp] WARNING: LSP_ALLOW_LEGACY_BEARER=1. Requests that name a hosted node are let through on the\n`
      + '[lsp] WARNING: shared bearer token alone, without the signature of the node\'s own device. Anyone who\n'
      + '[lsp] WARNING: learns a node key can then command that node. Unset it once every wallet in use signs.\n' + bar);
  } else {
    console.error('[lsp] a request that names a hosted node must be signed by that node\'s own device (LSP_ALLOW_LEGACY_BEARER is off)');
  }
  if (ADMIN_AUTH.enabled) console.error('[lsp] GET /node/list answers the operator token (LSP_ADMIN_TOKEN)');
  else if (ADMIN_AUTH.problem === 'unset') console.error('[lsp] GET /node/list is off (no LSP_ADMIN_TOKEN)');
  else console.error(`[lsp] WARNING: LSP_ADMIN_TOKEN is not usable (${ADMIN_AUTH.problem}); GET /node/list stays off`);
  // Fix 3 — BRING-UP NODE-CAPS CHECK: warm the payer-bridge capability verdict once and log it loudly. A payer
  // bridge's recoup reads a confirmed NON-wallet maker claim to learn P (needs txindex + unpruned); an incapable
  // node cannot recoup a maker-claim front, so prepareBridgeLegs REFUSES payer bridges until the node is fixed.
  // Best-effort (never blocks/fails boot): if SUBAS_BTC_RPC is unset the LSP serves no payer bridges anyway.
  if (CFG.subasBtcRpc) {
    payerBridgeNodeCapsOk({ force: true })
      .then((caps) => {
        if (caps.ok) console.error('[lsp] payer-bridge node caps OK —', caps.reason);
        else console.error('[lsp] WARNING: payer-bridge node caps NOT OK — payer bridges will be REFUSED until fixed (txindex=1, prune=0):', caps.reason);
      })
      .catch((e) => console.error('[lsp] payer-bridge node-caps check errored (payer bridges refused until it passes):', (e && e.message) || e));
  }
  // RESUME in-flight BRIDGE jobs (persist-before-broadcast + resumable). A bridged swap whose driver died
  // with the old process is recovered by re-running ONLY the pure driver against its persisted legState —
  // NOT the maker handshake (the maker already locked its BTC HTLC; re-handshaking would lock another).
  // Resume any NON-TERMINAL bridged job in which the LSP has real (or crash-strandable) exposure on its BTC
  // HTLC, in EITHER direction:
  //   • RECEIVER (sell): it FRONTED (s.btc.frontHeld — re-attach the in-flight hold pay so the LSP learns P
  //     off the settle and recoups the maker's BTC HTLC) or the asset was RELAYED (s.asset.onchain — the maker
  //     will claim + reveal P). A mere-handshake job (no front, no relay) has nothing at stake and its relay
  //     needs the now-gone session, so it is left no-loss.
  //   • PAYER (buy): it FUNDED the on-chain BTC HTLC (s.btc.htlc) — re-drive to settle the held LN when P is
  //     public or refund at T_btc. Fund-safety-critical: without it, a crash after the maker claims our BTC
  //     would never settle the held LN = LSP loss. No maker session needed (P is read on-chain).
  //   • PAYER crash-mid-broadcast (s.btc.intendedRedeem but NO s.btc.htlc): fundOnchain persists the LSP refund
  //     key + the intended redeemScript BEFORE the irreversible funding broadcast, and s.htlc only AFTER it. A
  //     crash/error/reorg in that window leaves the BTC funded on-chain (movable only by our persisted key)
  //     while the state shows no htlc. Gating solely on s.btc.htlc would STRAND it — so such a payer leg is
  //     ALSO resumed and its funded output RE-DERIVED from the chain (the authoritative source) before driving.
  // All re-run ONLY the pure driver against the persisted legState — NOT the maker handshake (re-handshaking
  // would lock another HTLC). Gating on s.btc.htlc/intendedRedeem (not merely `interrupted`) also covers a HARD
  // kill that never marked the job 'interrupted'. Fund-safety is unchanged: the driver obeys nextBridgeStep
  // exactly. Each job resumes in its OWN guarded async IIFE (the payer chain-recover awaits a dry-locate), so
  // one job's recover/drive never blocks or fails another, and never fails boot.
  for (const [id, job] of jobs) {
    (async () => {
    try {
      if (job.rail !== 'bridged') return;
      if (job.status === 'settled' || job.status === 'failed') return;   // terminal — nothing to resume
      const s = job.legState || {};
      // Resume on a funded/observed HTLC (either direction) OR a payer leg with a persisted intended
      // redeemScript but no htlc yet (crash-mid-broadcast — recovered from chain below). Nothing else is at
      // stake (a mere-handshake receiver relay needs the now-gone session), so it is left no-loss.
      if (!(s.btc && (s.btc.htlc || (s.btc.lnSide === 'payer' && s.btc.intendedRedeem)))) return;
      const bt = job.bridge_terms || {};
      let rbody;
      if (s.btc.lnSide === 'payer') {
        // CRASH-MID-BROADCAST RECOVERY (re-derive from the authoritative source = the chain). The intended
        // redeemScript is persisted but s.htlc is not, so a crash struck in the broadcast->persist window.
        // DRY-LOCATE (broadcast nothing) the output already paying our deterministic P2SH and ADOPT it into
        // s.htlc BEFORE driving — so observe() reads the real HTLC (its funded amount, and onchainKnownFunded,
        // which arms the transient/reorg guard) and the driver recoups/refunds it, even if the taker's hold is
        // momentarily unreadable. VERIFY-NOT-TRUST that the located script equals the intended one (never adopt
        // an HTLC our persisted key cannot refund). If nothing is located (the crash was BEFORE any broadcast
        // landed, or bitcoind is unreadable), leave s.htlc unset — the driver's own fundOnchain re-locates/
        // re-funds idempotently (scan-before-broadcast), so recovery is never lost either way. Best-effort.
        if (!s.btc.htlc && s.btc.intendedRedeem) {
          try {
            const located = await fundBridgeHtlcBtc({ claimPub: s.btc.receiverClaimPub, hashH: s.btc.hashH,
              amountSat: s.btc.amountSat, cltv: s.btc.cltv, refundPub: s.btc.lspRefundPub, locateOnly: true });
            if (located && located.funded && located.btc_htlc_txid
                && String(located.btc_htlc_script || '').toLowerCase() === String(s.btc.intendedRedeem).toLowerCase()) {
              s.btc.htlc = { txid: located.btc_htlc_txid, vout: located.btc_htlc_vout, amount: located.btc_htlc_amount,
                script: located.btc_htlc_script, cltv: located.btc_locktime, lockedTo: 'receiver' };
              persistJobs();
              console.error('[lsp] bridge resume RECOVERED a crash-stranded funded BTC HTLC from chain for', id, located.btc_htlc_txid);
            } else {
              console.error('[lsp] bridge resume: no funded BTC HTLC on chain yet for', id, '(intendedRedeem persisted, pre-broadcast crash) — driver fundOnchain will re-locate/re-fund idempotently');
            }
          } catch (e) { console.error('[lsp] bridge resume chain-recover skipped for', id, e && e.message); }
        }
        // PAYER bridge (BUY): the LSP FUNDED the on-chain BTC HTLC (real exposure), so it MUST re-drive to
        // recoup — settle the held LN the instant P is public (the taker's asset claim, primary; or the maker's
        // BTC-HTLC spend, backstop) or REFUND at T_btc. Fund-safety-critical: without re-driving, a crash after
        // the maker claims our BTC HTLC would leave the held LN unsettled = LSP loss. No maker session is needed
        // (observe reads P on-chain; the fund is already done). A job that funded but never relayed (no
        // s.asset.onchain, session gone) can only refund at T_btc — still no-loss. The payer take shape is
        // payRail 'ln' / recvRail 'chain' (mirror of the receiver's chain/ln).
        // D — RESUME FROM PERSISTED ON-CHAIN FACTS. Drive btc_sats off the ACTUAL funded amount
        // (legState.btc.amountSat, with an HTLC-output fallback) — NEVER bridge_terms.btc_amount, which a
        // 0-price maker could have set to 0 while the LSP still funded the real price (a resume off that would
        // drive a 0-sat / unbounded leg). fundedBtcSatsForResume encodes exactly that precedence.
        rbody = { side: job.side || 'buy', asset: job.asset, payRail: 'ln', recvRail: 'chain',
          maker_btc_rail: 'chain', maker_asset_rail: 'chain', taker_asset_inbound: true,
          btc_sats: fundedBtcSatsForResume(s.btc), asset_atoms: bt.seq_amount };
      } else {
        // RECEIVER bridge (SELL): fronted or relayed only — a mere-handshake job (no recvNodeId/front/relay)
        // has nothing at stake and its relay needs the gone session, so leave it no-loss.
        if (!(s.btc.verifiedClaimLsp && s.btc.recvNodeId && (s.btc.frontHeld || (s.asset && s.asset.onchain)))) return;
        rbody = { side: job.side, asset: job.asset, payRail: 'chain', recvRail: 'ln',
          maker_btc_rail: 'chain', maker_asset_rail: 'chain', taker_btc_inbound: true,
          btc_sats: bt.btc_amount, asset_atoms: bt.seq_amount };
      }
      const match = buildBridgeMatchFromBody(rbody);
      const io = makeBridgeIo({ match, body: rbody, job });
      job.status = 'confirming'; job.interrupted = false; job.error = null; persistJobs();
      console.error('[lsp] resuming bridged job', id, `(${s.btc.lnSide || 'receiver'}-side re-drive recoup on the ${s.btc.htlc ? 'persisted' : 'to-be-relocated'} BTC HTLC)`);
      runBridgedSwap({ match, io, driverCfg: { pollMs: 3000, maxTicks: Math.ceil(CFG.mixedTimeoutMs / 3000) } })
        // A resumed run that again exhausts pre-front stays 'interrupted' (resumable on the next boot),
        // not 'failed' — the taker's committed asset must never be stranded by a marking.
        .then((r) => { setJob(id, { ...jobs.get(id), ...(r.ok ? { ok: true, settled: true, status: 'settled', interrupted: false } : (r.interrupted ? { ok: false, status: 'interrupted', interrupted: true, error: `resumed bridged swap not yet settled (pre-front): ${r.reason || 'unknown'}` } : { ok: false, status: 'failed', error: `resumed bridged swap did not settle: ${r.reason || 'unknown'}` })), legs: r.legs, done_ms: Date.now() }); })
        .catch((e) => { setJob(id, { ...jobs.get(id), ok: false, status: 'failed', error: String((e && e.message) || e), done_ms: Date.now() }); });
    } catch (e) { console.error('[lsp] bridge resume skipped for', id, e && e.message); }
    })();
  }
  // T10 restart-invisibility: the per-user lightningd nodes are spawned DETACHED, so they SURVIVE an
  // LSP restart — only our in-process view of them is lost. Proactively re-attach on boot (getinfo is a
  // read, no signer needed) so /status + /node/list report them `running` immediately, and a wallet
  // reconnecting after the restart hits the cheap re-attach path (rec exists + running) instead of a
  // re-boot. Best-effort + non-blocking: a node still booting/awaiting-signer just stays as-is and is
  // picked up by the next refresh. Never fail the boot on it.
  if (PROV) {
    (async () => {
      let up = 0, seen = 0;
      for (const rec of PROV.list()) {
        seen++;
        try { const r = await PROV.refresh(rec.key); if (r && r.status === 'running') up++; } catch { /* down/booting; leave it */ }
      }
      if (seen) console.error(`[lsp] boot re-attach: ${up}/${seen} hosted node(s) already running (survived the restart)`);
    })().catch(() => {});
  }
});
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

# Everything the wallet can say

Written by `tooling/messages-index.mjs` from the code: do not edit it by hand. What the messages mean, when
and where they show is in [MESSAGES.md](MESSAGES.md). An **error** listed here is what the code throws;
the page may show other words for it, and keeps this under "Technical details".

## ark-rail.js

| Text | Kind |
|---|---|
| A market trade of … for … with a maker’s BTC desk. Enter what you pay. | text |
| An Ark trade is a market trade: choose Market. | `ARK_WORDS.market`, text |
| An Ark trade settles the asset in leaves: choose Leaf for the other side. | `ARK_WORDS.leafToo`, text |
| BTC over the Bitcoin ark’s Lightning gateway, the asset in leaves, under one hash | text |
| Choose Leaf for the asset’s side. | text |
| Enter how much you pay. | text |
| In the Ark: … spendable | text |
| Review the trade | text |
| Sent: it moves on below. | text |
| Settle BTC in the Bitcoin ark, over its Lightning gateway | `b.title`, text |
| The Bitcoin ark is not open in this wallet yet. | `ARK_WORDS.closed`, text |
| The best offer for this pair is not an Ark trade. | `ARK_WORDS.notArk`, text |
| The maker’s leaf is paid to you under the maker’s hash first; the Ark pays its invoice only once that leaf is held for good. Keep this page open until then. | text |
| You have no BTC in the Ark to pay with. | `ARK_WORDS.empty`, text |
| Your Ark makes the invoice; your leaf pays the maker under its hash, and the maker’s BTC releases it. Keep this page open until it settles. | text |
| Your BTC is in the Ark: choose Ark, or move it on-chain first. | `ARK_WORDS.inArk`, text |
| Your trades with BTC | text |

## asset-picker.js

| Text | Kind |
|---|---|
| +… more · keep typing to find them. | `PICKER_WORDS.more` |
| All assets | `PICKER_WORDS.all` |
| No matching assets. | `PICKER_WORDS.none`, text |
| Search assets | `PICKER_WORDS.search` |
| Type to search every asset, or paste an asset id. | `PICKER_WORDS.hint`, text |
| Type to search every asset. | `PICKER_WORDS.hintSearch`, text |
| Your assets | `PICKER_WORDS.yours` |
| Your wallet is still syncing; your assets appear here in a moment. | `PICKER_WORDS.syncing`, text |

## blindsig.js

| Text | Kind |
|---|---|
| bad hex | error |
| coordinator returned an invalid blind signature | error |
| could not draw a usable blinding factor | error |
| integer does not fit in … bytes | error |
| not invertible | error |
| odd-length hex | error |
| this runtime provides no WebCrypto; a CoinJoin credential cannot be created safely without it | error |

## btc-ark.js

| Text | Kind |
|---|---|
| A receive code | `BTC_WORDS.toCode`, text |
| Amount in BTC (optional) | `BTC_WORDS.amountHint`, text |
| An invoice | `BTC_WORDS.toInvoice` |
| Bitcoin network fees: about … BTC. | text |
| Enter an amount. | text |
| From what you hold for instant payments | `BTC_WORDS.fromInstant`, text |
| From your Bitcoin address | `BTC_WORDS.fromAddress`, text |
| Invoice ready. Share it to receive … BTC. | `BTC_WORDS.invoiceReady`, text |
| It arrives after a Bitcoin block. | `BTC_WORDS.arrivesBlock`, text |
| It arrives in seconds. | `BTC_WORDS.arrivesNow`, text |
| Make an invoice for BTC. Once it is paid, the BTC is yours in seconds. | `BTC_WORDS.recvSub`, text |
| Making the invoice… | `BTC_WORDS.invoiceWait`, text |
| Moving … BTC to your Bitcoin address, one Bitcoin block at a time. | `BTC_WORDS.exitMoving`, text |
| No fees | `BTC_WORDS.noFee` |
| Not paid: the payment came back, and the BTC is in your balance again. | `BTC_WORDS.payCameBack`, text |
| Nothing was sent: this payment could not go out just now. Try again in a few minutes. | `BTC_WORDS.refusedLater`, text |
| Nothing was sent: this payment could not go out just now. Your Bitcoin address holds … BTC: a payment to an address of up to that goes from there. | `BTC_WORDS.refusedChain`, text |
| Nothing was sent: … | `BTC_WORDS.failed`, text |
| On its way: waiting for the other side to accept it. | `BTC_WORDS.payWaiting`, text |
| Paid ✓ … BTC · fee … BTC | `BTC_WORDS.paid`, text |
| Paste an invoice | `BTC_WORDS.payHint`, text |
| Paste an invoice to pay it with your BTC. | `BTC_WORDS.paySub`, text |
| Pay an invoice | `BTC_WORDS.payTitle`, text |
| Paying… | `BTC_WORDS.paying` |
| Receive BTC with an invoice | `BTC_WORDS.recvTitle`, text |
| Received ✓ … BTC. | `BTC_WORDS.received`, text |
| Send … BTC? | `BTC_WORDS.review`, text |
| Sending… | `BTC_WORDS.sending` |
| Sent … BTC (… s). | `BTC_WORDS.sent`, text |
| Sent … BTC. It arrives after a Bitcoin block. | `BTC_WORDS.sentBlock`, text |
| Sent … BTC; the rest did not go out: …. Send the rest again. | `BTC_WORDS.sentPart`, text |
| The faucet could not send BTC just now. Try again in a few minutes. | `BTC_WORDS.faucetLater`, text |
| The service for instant payments asked … BTC to take in … BTC, more than the wallet pays by itself, so that BTC stays at your Bitcoin address. | `BTC_WORDS.boardFeeHeld`, text |
| The service holding | text |
| The service holding BTC for instant payments asked for … BTC to renew … BTC, more than the wallet pays by itself, so the wallet no longer renews it. To avoid that fee, send your BTC to your Bitcoin address. | `BTC_WORDS.renewFeeAsked`, text |
| The service holding BTC for instant payments charged … BTC to renew … BTC, more than the wallet pays by itself, so the wallet no longer renews it. To avoid that fee, send your BTC to your Bitcoin address. | `BTC_WORDS.renewFeeHeld`, text |
| The service holding … BTC for instant payments stopped renewing it, and it needs renewing within a day. To move it to your Bitcoin address yourself, first receive about … BTC at your Bitcoin address: it pays the Bitcoin network fees once confirmed. | `BTC_WORDS.exitNeedsFees`, text |
| The service holding … BTC for instant payments stopped renewing it, so it is moving to your Bitcoin address. Bitcoin network fees: about … BTC, paid from your Bitcoin address. | `BTC_WORDS.exitStarted`, text |
| The service holding … BTC for instant payments stopped renewing it. Moving that out alone would cost more than it holds, so it stays there and is renewed once the service answers again. | `BTC_WORDS.exitNotWorth`, text |
| This invoice asks for …. Only invoices for BTC are paid here. | `BTC_WORDS.notBtc`, text |
| This invoice is more than can be paid in seconds now. Ask for a receive code or a Bitcoin address instead, and pay that from Send. | `BTC_WORDS.payTooLarge`, text |
| This invoice names no amount. | text |
| You can pay up to … BTC this way now. | `BTC_WORDS.payUpTo`, text |
| You can send up to … BTC this way now. | `BTC_WORDS.upTo`, text |
| Your Bitcoin address does not hold all of it, so the rest comes from what you hold for instant payments. | `BTC_WORDS.inTwo`, text |
| a description hash is 64 hex characters | error |
| refused: a payment from the ark could hold the wallet's VTXOs longer than the … blocks and the exit delay it allows | error |
| refused: the ark's server … … fee to board … sat, more than the … sat the wallet pays by itself | error |
| the ark does not pay this destination | error |
| the ark made an invoice that does not commit to the description asked for | error |
| the invoice does not decode | error |
| the invoice is not a Bitcoin invoice | error |
| the invoice names no amount | error |
| the payment failed | error |
| … BTC arrived at your Bitcoin address, moved there because the service holding it for instant payments stopped renewing it. Bitcoin network fees: about … BTC. | `BTC_WORDS.exitArrived` |
| … BTC arriving | `BTC_WORDS.arriving` |

## btc-lightning.js

| Text | Kind |
|---|---|
| no route to the payee now | error |
| refused: the payment's lock bound is not a positive whole number of blocks | error |
| the invoice does not decode | error |
| the invoice is not a Bitcoin invoice | error |
| the invoice names no amount | error |
| the node cannot receive that much now | error |
| the node made no invoice for the hold | error |
| the node's invoice is not the hold asked for | error |

## btc-wait.js

| Text | Kind |
|---|---|
| The last testnet4 block was found | text |
| The last testnet4 block was found … | text |
| The last testnet4 block was found … ago | text |
| The last testnet4 block was found … ago: testnet4 is slow right now, so this can take a while longer. | `blockAgeText()`, text |
| Waits on one Bitcoin block · about 10 minutes. You can close the wallet meanwhile. | `T4_WAIT`, text |
| waits on one Bitcoin block · about 10 minutes | `T4_WAIT_SHORT` |

## chart.js

| Text | Kind |
|---|---|
| Charts by TradingView Lightweight Charts™ | text |

## coinjoin-protocol.js

| Text | Kind |
|---|---|
| a mixed output of mine is in the wrong asset; refusing to sign | error |
| a mixed output of mine is … atoms, not the … the round promised; refusing to sign | error |
| coinjoin client needs a … hook | error |
| my change is in the wrong asset; refusing to sign | error |
| my change is … atoms, not the … I registered; refusing to sign | error |
| my change output is missing from the round; refusing to sign | error |
| need at least … atoms to mix one denomination; have … | error |
| no open round is mixing that asset right now | error |
| no transparent UTXOs of that asset to mix | error |
| one of my mixed outputs is missing from the round; refusing to sign | error |
| round failed: no reason given | error |
| round … is no longer available: … | error |
| the round contains an output of mine I did not register; refusing to sign | error |
| the round credits me … atoms, not the … it owes; refusing to sign | error |
| the round owes me change but no change address was registered; refusing to sign | error |
| the round pays the same address of mine twice; refusing to sign | error |
| timed out waiting for the round to reach … | error |

## coinjoin.js

| Text | Kind |
|---|---|
| a UTXO I registered is missing from the round; refusing to sign | error |
| coinjoin is not initialised | error |
| coordinator HTTP … | error |
| no open round is mixing SBTC right now | error |
| not enough transparent balance to mix one denomination (need … atoms, have …) | error |
| the bridge has not credited SBTC yet; the mix can be resumed once it does | error |
| this coordinator is not running a Bitcoin lane | error |

## confidential-pay.js

| Text | Kind |
|---|---|
| amount must be greater than zero | error |
| no rate | error |

## contracts.js

| Text | Kind |
|---|---|
| A template on this wallet's list | text |
| Amount (atoms of the dripped asset) | text |
| Broadcast … | `done.textContent` |
| Check it and add it to this wallet's list | text |
| Checked before signing | text |
| Fee rate (atoms of the dripped asset per 1,000 vB) | text |
| Find the UTXOs it holds | text |
| Fund it from this wallet: add this wallet's UTXOs for what the inputs do not cover, and the change | text |
| Input …, as the request calls it | text |
| Input …, checked against the chain | text |
| It names itself | text |
| Or paste a descriptor (descriptor.json) | text |
| Output … opens a contract | text |
| Parameters: … | text |
| Path chosen by | text |
| Pay to (an address; this wallet's by default) | text |
| Pays output … | text |
| Recompute its address | text |
| Sign and broadcast | text |
| Sign this contract spend? | text |
| The instance: {"instance": 2, "template_hash", "params", "slots", "genesis"} | text |
| The request: {"path", "coin", "inputs"?: [{"is": "contract"}, {"is": "wallet", ...}, {"is": "foreign", ..., "witness"}, {"is": "sibling", "coin", "instance"}], "outputs": [{"to": "contract\|wallet\|pay\|fee\|open\|foreign", "address"\|"script", "asset", "amount"}], "spender", "next_slots", ...} | text |
| This wallet's contract key ( | text |
| This wallet's contract key (… | text |
| This wallet's contract key (…): | text |
| This wallet's contract key (…): … | text |
| UTXO and path | text |
| Use this template | text |
| Values the spender chose | text |
| What it does | text |
| What it is | text |
| What it spends | text |
| What this spend | text |
| What this spend does | text |
| Where the UTXOs go | text |
| Who can take it | text |
| Write the request by hand | text |
| Your balance change | text |
| address … | text |
| choose a template first | error |
| find the UTXOs and choose one | error |
| no explicit UTXO at this address | error |
| path … (…): …. … | text |
| recompute an instance first | error |
| script … | text |
| template hash … | text |
| the drip's size did not settle | error |
| the node refused the transaction: … | error |
| this wallet holds too little of … in explicit UTXOs: the spend needs … more atoms and finds … | error |
| … (added by hand) | text |
| … v… (carried by the kit) | text |
| …:… is not an explicit output on the chain | error |
| ……:… … atoms of …… | text |

## covenant-fill-host.js

| Text | Kind |
|---|---|
| The wallet holds too little … for the fee of taking the funds back. | error, text |
| broadcast failed: … | error |
| could not fetch genesis hash: … | error |
| fee/credit asset must not be the covenant sold asset A | error |
| insufficient transparent …: need …, have … (a further … is held in confidential outputs, which an on-chain covenant fill cannot spend; send it to yourself at a transparent address first) | error |

## covenant-flow.js

| Text | Kind |
|---|---|
| median time … is not a time (below …) | error |
| sell and recv amounts must be >= 1 | error |

## covenant-order.js

| Text | Kind |
|---|---|
| Broadcasting… | status |
| Building your FILL spend… | status, text |
| Settling. Anchor-bound to Bitcoin. | status, text |
| Verifying the resting order… | status, text |
| could not verify covenant output on-chain: funded scriptPubKey unavailable | error |
| could not verify covenant output on-chain: … | error |
| covenant FILL tx assembly needs the buildCovenantFillTx wasm helper (not yet in this build) | error |
| internal key … is not the NUMS point: it is a key path that takes the order back from under any taker; takers and the relay refuse such an order, so the wallet places only NUMS-keyed ones | error |
| invalid refund outpoint vout … | error |
| matched is missing covenant terms | error |
| matched order is not a covenant (interactive settlement path) | error |
| no output …:… on the chain | error |
| non-NUMS internal key: maker-cancellable order; refusing to fill without opt-in | error |
| output …:… hides its asset or value: an order rests in the clear | error |
| output …:… holds asset …, and the order sells … | error |
| output …:… holds …, and the order sells …: the relay lists an order only at exactly its amount | error |
| sell … below min_lot … | error |
| the order's amount and rate overflow the fill leaf's arithmetic: no taker could fill it | error |
| the order's txid must be 64 hex | error |
| the order's vout must be a non-negative integer | error |
| this resting order holds less than the fill now (part of it was taken); nothing was sent, take another offer | error |

## covenant-sim.js

| Text | Kind |
|---|---|
| not hex: … | error |
| template … is not seqdex/order version 2 (…) or version 1 (…) | error |
| terms of … bytes, not 156 | error |
| … does not fit … bytes | error |
| … must be … bytes | error |

## covenant.js

| Text | Kind |
|---|---|
| assetA/assetB must be 32 bytes | error |
| expiryLocktime must be >= 0 | error |
| filled … * rate_num … overflows the leaf's signed 64-bit arithmetic | error |
| filled … below min_lot … | error |
| filled … out of range (locked …) | error |
| invalid hex | error |
| invalid outpoint txid length … (expected 32 bytes) | error |
| invalid outpoint vout … (Elements issuance/pegin flags forbidden in explicit fill tx) | error |
| makerProg must be 32 bytes for a v1 taproot payout | error |
| makerX must be 32 bytes | error |
| no order to fill | error |
| no output … (2k for input …) to credit the maker | error |
| non-NUMS internal key: order is maker-cancellable (key-path rug risk); reject unless explicitly allowed | error |
| not a taproot output: … | error |
| not a v1 taproot scriptPubKey: … | error |
| odd hex length | error |
| output … (2k+1 for input …) hides its asset; the FILL leaf reads it explicit | error |
| output … credits the maker … atoms, below the ceiling price … | error |
| output … does not hold the asset the order is paid in explicitly | error |
| output … does not pay the maker's program | error |
| output … hides the maker's credit | error |
| output … holds the asset the order sells but does not pay the order's own script, so the leaf reads it as a remainder that does not rest again | error |
| output … rests the order again but hides its value | error |
| output … rests … atoms again, below min_lot … | error |
| rateNum, rateDen, minLot must be >= 1 | error |
| reconstructed spk … != on-chain spk … | error |
| remainder … below min_lot … (would be dust-griefing) | error |
| take … fills its order whole and has no gap output for 2k+1 (…) | error |
| take …: credit … below the ceiling price … | error |
| take …: order … is taken twice | error |
| take …: the gap at … holds the asset the order sells, which the leaf reads as a remainder | error |
| take …: the order's FILL leaf would refuse this transaction: … | error |
| the fill takes … of … atoms (remainder …), below min_lot … | error |
| this builder pins a v1 taproot maker payout | error |
| … … is 2^63 or more: the tapscript FILL leaf's signed 64-bit arithmetic reads it as negative, so anyone could fill the order for any credit; an order whose price or size needs 64 bits is a Simplicity order (seqdex/order, covenant-sim.js), whose fill compares the price on 128-bit products | error |

## default-arca.js

| Text | Kind |
|---|---|
| A payment of more than … USD to this wallet goes to the address. | `DEFAULT_WORDS.byAddressAbove`, text |
| A payment of … USD or more goes to the address. | `DEFAULT_WORDS.byAddressLarge`, text |
| A payment of … … may have gone before the page closed: check Activity before sending it again. | `DEFAULT_WORDS.pendingMaybeSent`, text |
| A receive code is paid on its own: send it without other recipients. | `DEFAULT_WORDS.codeMixed`, text |
| A receive code takes Sequentia assets. For BTC, use an address or an invoice. | `DEFAULT_WORDS.codeBtc`, text |
| A small part of what you send, shown once it is sent | `DEFAULT_WORDS.feeKeptSome`, text |
| Amount (optional) | `DEFAULT_WORDS.amountHint` |
| Any Sequentia asset, any amount, paid to your confidential address. | `DEFAULT_WORDS.receiveTipConf`, text |
| Anyone reading the chain can see that a payment was made, but not its asset or amount. | `DEFAULT_WORDS.confidentialHidden`, text |
| Anyone reading the chain can see that this payment is …, but not how much. | `DEFAULT_WORDS.confidentialAmountHidden`, text |
| Asks the payer to hide the amount, and the asset where it can, from everyone but you and them. | `DEFAULT_WORDS.confidentialTip`, text |
| At most … … | text |
| At most … … (…) | `DEFAULT_WORDS.feeAtMost`, text |
| Check your balance before sending it again. | `DEFAULT_WORDS.rowMaybeSentSub`, text |
| Coming back | `DEFAULT_WORDS.rowComingBack` |
| Did not arrive | `DEFAULT_WORDS.rowNotArrived`, text |
| Everyone can still see that a payment was made. A payment that arrives in seconds is never confidential, so this one arrives after the next block, in about a minute. BTC is never confidential: to receive BTC, turn this off. | `DEFAULT_WORDS.confidentialNote`, text |
| Fee … … (…) | `DEFAULT_WORDS.feeHint`, text |
| Fewer options | `DEFAULT_WORDS.fewerOptions` |
| Getting … ready to be …. … Keep this page open. | `DEFAULT_WORDS.movingOut`, text |
| Give the receive code instead: it is paid there. | `DEFAULT_WORDS.giveCode`, text |
| Goes through in about a minute | `DEFAULT_WORDS.bringIn`, `DEFAULT_WORDS.goesThrough`, `DEFAULT_WORDS.settling`, text |
| Goes through within about … minutes | `DEFAULT_WORDS.bringIn`, `DEFAULT_WORDS.goesThrough`, text |
| It arrives after the next block, in about a minute. | `DEFAULT_WORDS.arrivesNextBlock`, text |
| It arrives in seconds. | `DEFAULT_WORDS.sendLine`, text |
| It arrives shortly. | `arrivesWords()`, text |
| It arrives within … minute…. | `arrivesWords()`, text |
| Keep this page open meanwhile. | text |
| Keep this page open. | text |
| Making your receive code… | `DEFAULT_WORDS.receiveWait`, text |
| Max sizes a payment to a receive code. For this recipient, type the amount. | `DEFAULT_WORDS.maxArkElsewhere`, text |
| May have been sent | `DEFAULT_WORDS.rowMaybeSent`, text |
| More options | `DEFAULT_WORDS.moreOptions` |
| Moving … … so it can be sent in seconds. | `DEFAULT_WORDS.moving`, text |
| New code | `DEFAULT_WORDS.newCode` |
| No fees | `DEFAULT_WORDS.noFee` |
| None of your funds can be taken home right now. Nothing was sent: try again later. | `DEFAULT_WORDS.homeNothing`, text |
| None of your … can be sent this way right now: try again in a moment. | `DEFAULT_WORDS.sendNoneNow`, text |
| Not enough tSEQ for the stake and its fee: stake a little less, or hold an asset that can pay the fee. | `DEFAULT_WORDS.stakeFeeShort`, text |
| Not enough tSEQ for the stake and its fee: the fee is paid in … instead, chosen below. Press Review stake again. | `DEFAULT_WORDS.stakeFeeOther`, text |
| Not enough …: … … short. | `DEFAULT_WORDS.notEnough`, text |
| Not sent | `DEFAULT_WORDS.rowNotMade` |
| Nothing left your wallet. | `DEFAULT_WORDS.rowNotMadeSub`, text |
| Nothing was sent, and your money is still yours. It can go to an address: ask for one, or paste one. | `DEFAULT_WORDS.bringRefused`, text |
| Nothing was sent, and your money is still yours. The … to be moved in is less than the fee to move it, so it is too small to move. | `DEFAULT_WORDS.bringTooSmall`, text |
| On its way: it arrives once the other wallet takes it. | `DEFAULT_WORDS.lnOnItsWay`, text |
| Part of this has not vested yet, and can be used once it has. Nothing has moved. | `DEFAULT_WORDS.vestingRefusedUndated`, text |
| Part of this vests on …, and can be used from then. Nothing has moved. | `DEFAULT_WORDS.vestingRefused`, text |
| Part of this … is still arriving: it can be sent within … minute…. | `DEFAULT_WORDS.stillArrivingWithin`, text |
| Part of this … is still arriving: try again in a moment. | `DEFAULT_WORDS.stillArrivingWithin`, `DEFAULT_WORDS.stillArriving`, text |
| Payment arriving… | `DEFAULT_WORDS.paymentArriving` |
| Ready shortly. | `readyWords()` |
| Ready within … minute…. | `readyWords()`, text |
| Receive a restricted asset | `DEFAULT_WORDS.restrictedReceive`, text |
| Received …. | `DEFAULT_WORDS.faucetReceived` |
| Scan or share to get paid in BTC or any asset. | `DEFAULT_WORDS.receiveLine`, text |
| Scan or share to get paid in BTC or any asset. Your wallet is still finding everything it holds. | `DEFAULT_WORDS.findingTip`, text |
| Send to the address | `DEFAULT_WORDS.toAddress`, text |
| Send … … | `DEFAULT_WORDS.sendInstead`, text |
| Send … …? | `DEFAULT_WORDS.sendTitle`, text |
| Sending … …. Keep this page open until it is sent. | `DEFAULT_WORDS.sendingLater`, text |
| Sending… | `DEFAULT_WORDS.sending` |
| Sent … … (… s). | `DEFAULT_WORDS.sent`, text |
| Sent … …. It arrives after the next block, in about a minute. | `DEFAULT_WORDS.sentBlock`, text |
| Sent … …. … | `DEFAULT_WORDS.sentLater`, text |
| Show address | `DEFAULT_WORDS.showAddress` |
| Show receive code | `DEFAULT_WORDS.showCode`, text |
| Syncing… finding everything this wallet holds is taking far longer than it should. Nothing has moved, and your funds are still yours. Reload the page to start again. | `DEFAULT_WORDS.findingLong`, text |
| Syncing… finding everything this wallet holds. | `DEFAULT_WORDS.finding`, text |
| Syncing… the service that holds your funds for instant payments is not answering, so this wallet has not found them yet. They are still yours, and show here once it answers. | `DEFAULT_WORDS.findingStalled`, text |
| Syncing… this wallet has a long history, so finding everything it holds takes a few minutes. Nothing has moved, and it opens by itself once it has. | `DEFAULT_WORDS.findingSlow`, text |
| Take my funds home | `DEFAULT_WORDS.homeButton`, text |
| Take them home | `DEFAULT_WORDS.homeConfirm`, text |
| Take your funds home? | `DEFAULT_WORDS.homeTitle`, text |
| Taking longer than usual: this goes ahead by itself, or nothing is sent | `DEFAULT_WORDS.goesThroughLate`, text |
| Taking your funds home… | `DEFAULT_WORDS.homeWorking`, text |
| That's less than the least that can be sent in seconds ( | text |
| That's less than the least that can be sent in seconds (… | text |
| That's less than the least that can be sent in seconds (… … | text |
| That's less than the least that can be sent in seconds (… …). Nothing was sent. | `minimumPaymentWords()`, text |
| The faucet sent …. It shows in your balance as soon as your wallet has taken it in, usually within a few minutes. | `DEFAULT_WORDS.faucetOnItsWay`, text |
| The fee changed while your money was moved in, so nothing was sent. Here it is with the fee now. | `DEFAULT_WORDS.feeMoved`, text |
| The fee comes out of your …, so this is the most you can send. | `DEFAULT_WORDS.feeOutOfAll`, text |
| The fee went up, so nothing was sent. Here it is with the fee now. | `DEFAULT_WORDS.feeRose`, text |
| The same payment is already on its way: sending this pays it twice. | `DEFAULT_WORDS.sameOnItsWay`, text |
| The service that holds your funds for instant payments is not answering, so this wallet has not found them yet. Nothing has moved. They are still yours: they show in your balance once it answers, and can be sent from then. | `DEFAULT_WORDS.findingStalledPay`, text |
| The service that holds your funds for instant payments is not answering. Your funds are still yours: wait for it to come back, or take them home to your own address now. | `DEFAULT_WORDS.homeLine`, text |
| They reach your own address in about … hours, and cannot be sent until then. Open this wallet again after that to finish. | `DEFAULT_WORDS.homeWhen`, text |
| They reach your own address shortly, and cannot be sent until then. | `DEFAULT_WORDS.homeWhen`, text |
| This amount can’t be sent to an address right now. Send it to a receive code, or pay an invoice. | `DEFAULT_WORDS.addressShort`, text |
| This can't arrive in seconds from what you hold now, so it goes to the address. … | `DEFAULT_WORDS.byAddress`, text |
| This can’t arrive in seconds right now, so it goes to the address. | `DEFAULT_WORDS.byAddressNoWay`, text |
| This can’t arrive in seconds right now. Give the receive code instead: it is paid at the address. | `DEFAULT_WORDS.invoiceNoWay`, text |
| This could not be made ready just now. Nothing was spent: try again in a moment. | `DEFAULT_WORDS.notMoved`, text |
| This couldn’t go through in seconds and came back to you. Send it to the address instead? It arrives after the next block, in about a minute. | `DEFAULT_WORDS.lnCameBack`, text |
| This couldn’t go through in seconds, and nothing was sent. Send it to the address instead? It arrives after the next block, in about a minute. | `DEFAULT_WORDS.lnNotThrough`, text |
| This is taking longer than usual. Nothing was sent, and your money is still yours. | `DEFAULT_WORDS.bringLate`, text |
| This payment could not go through yet: nothing was sent, and your money stays in your wallet. | `DEFAULT_WORDS.settleGaveUp`, text |
| This payment takes … because it is larger than what you can send instantly, so it waits for the next block. | text |
| This payment takes … because it is larger than what you can send instantly, so it waits for the next block. You can send up to … … instantly. | text |
| This payment takes … because it is larger than what you can send instantly, so it waits for the next block. You can send up to … … instantly. Keep this page open. | `DEFAULT_WORDS.waitBlock`, text |
| This payment’s amount and asset can still be worked out by anyone reading the chain. | `DEFAULT_WORDS.confidentialSeen`, text |
| This … can be sent only to an address. Ask for an address to pay, or paste one. | `DEFAULT_WORDS.toAddressOnly`, text |
| This … is less than the fee to send it, so it cannot be sent yet. Once more arrives, it can. | `DEFAULT_WORDS.belowFee`, text |
| Up to … … goes instantly. | text |
| Vests on … | `DEFAULT_WORDS.vestsOn`, text |
| What goes to a confidential address hides its amount, though anyone reading the chain can see …; the other amounts are visible on the chain. | `DEFAULT_WORDS.confidentialMixedAmountHidden`, text |
| What goes to a confidential address hides its asset and amount; the other amounts are visible on the chain. | `DEFAULT_WORDS.confidentialMixedHidden`, text |
| What was being made ready has not arrived yet. It stays yours: try again in a few minutes. | `DEFAULT_WORDS.notReady`, text |
| Working out what it costs… | `DEFAULT_WORDS.homeQuoting`, text |
| You can send up to … … instantly. | text |
| You can send up to … …: the fee comes out of your balance. | `DEFAULT_WORDS.sendUpTo`, text |
| Your money is being moved: this goes ahead by itself (…). | `DEFAULT_WORDS.waitRound`, text |
| Your money was still not ready to pay with after … of waiting, which is longer than usual. Nothing was sent, and your money is still yours. | `DEFAULT_WORDS.notLiveGaveUp`, text |
| Your payment of … … to … did not arrive. Report a problem, so it can be put right. | `DEFAULT_WORDS.notArrived`, text |
| Your payment of … … to … was not made: nothing left your wallet. Send it again. | `DEFAULT_WORDS.notMade`, text |
| Your wallet has not finished opening, so nothing has moved. If it does not open, reload the page. | `DEFAULT_WORDS.stillOpening`, text |
| Your wallet is still opening; this goes on by itself once it has. | `DEFAULT_WORDS.waitOpening`, text |
| Your wallet is taking far longer than it should to find everything it holds, so nothing has moved. Reload the page to start again; your funds are still yours. | `DEFAULT_WORDS.findingLongPay`, text |
| about 10 minutes | `DEFAULT_WORDS.tenMinutes` |
| about a minute | `DEFAULT_WORDS.aMinute`, `DEFAULT_WORDS.arrivingSoon` |
| no operator is pinned | error |
| sent confidentially | `DEFAULT_WORDS.confidentialPurpose` |
| taking longer than usual; the wallet keeps at it | `DEFAULT_WORDS.takingLonger` |
| usually within … minutes | `DEFAULT_WORDS.boardWhen` |
| within about two days | `DEFAULT_WORDS.comingBackWhen` |
| within about … hour… | `DEFAULT_WORDS.comingBackWithin` |
| … cannot be made ready right now: the network has too little of it free. Nothing has moved: try again later. | `DEFAULT_WORDS.cannotMoveNow` |
| … is a supervised asset and cannot be sent to a confidential address or in the same payment as one. | `DEFAULT_WORDS.supervisedConfidential` |
| … is not ready to be … yet: the network makes it ready as soon as it can, and it stays yours meanwhile. It is … then, while this page is open; or come back later and press the button again. | `DEFAULT_WORDS.movingWaits` |
| … shows operator key …, not the pinned …: not joined | error |
| … · arrives in seconds | `DEFAULT_WORDS.hintSeconds` |
| … · takes …. Up to … … goes instantly. | `DEFAULT_WORDS.hintWait` |
| … … arriving, in about a minute | `DEFAULT_WORDS.arrivingIn` |
| … … being redone after a Bitcoin reorganisation | `DEFAULT_WORDS.redoing` |
| … … cannot be taken home right now. Nothing of it was sent: try again later. | `DEFAULT_WORDS.homeNotNow` |
| … … moved out of the Ark to keep it safe while you were away | `DEFAULT_WORDS.keptSafe` |
| … … of this vests on …, and can be used from then. Nothing has moved. | `DEFAULT_WORDS.notVested` |
| … … on its way to your own address. | `DEFAULT_WORDS.homeOnWay` |
| … … on its way to your own address: it arrives in about … hours, once this wallet is open. | `DEFAULT_WORDS.homeOnWay` |
| … … to this address is already on its way, so nothing more was sent. … … To pay the same again, send once it has arrived. | `DEFAULT_WORDS.sentAlready` |
| … … vests on … | `DEFAULT_WORDS.vests` |
| … … was not sent: nothing left your wallet. | `DEFAULT_WORDS.pendingNotSent` |
| … …, network fees about … | `DEFAULT_WORDS.homeAsset` |

## error-details.js

| Text | Kind |
|---|---|
| Technical details | `DETAILS_WORDS.more` |

## explorer-script-hash.js

| Text | Kind |
|---|---|
| not a script: … | error |

## faucet-wallet.js

| Text | Kind |
|---|---|
| The faucet pays each asset once per wallet. Once your wallet has an asset from it, trade for more of it in the wallet. | `FAUCET_WORDS.rule`, text |
| no scriptPubKey | error |
| not a segwit address: … | error |

## fee-panel.js

| Text | Kind |
|---|---|
| About … bytes. | `sizeBox.textContent`, text |
| Confirmation time target | text |
| It pays now | text |
| It pays now … | text |
| It pays now … … | text |
| It pays now … … (≈ … …) | text |
| It pays now … … (≈ … …), | text |
| It pays now … … (≈ … …), … | text |
| It pays now … … (≈ … …), …, for about | text |
| It pays now … … (≈ … …), …, for about … | text |
| It pays now … … (≈ … …), …, for about … bytes. | `prevBox.textContent`, text |
| Network fee: no asset to pay it in | `sumText.textContent`, text |
| Network fee: set once the amount is entered | text |
| Network fee: set once the amount is entered · | text |
| Network fee: set once the amount is entered · custom | `sumText.textContent`, text |
| Pay the fee in | text |
| Per … bytes | text |
| The network takes nothing below | text |
| The network takes nothing below … | text |
| The network takes nothing below …. | text |
| Total for this transaction | text |
| … minute (… block) | `o.textContent` |

## fee-verdict.js

| Text | Kind |
|---|---|
| Accepted for fees by the nodes this wallet sends to | text |
| Accepted for fees by the nodes this wallet sends to; 1 … … | text |
| Accepted for fees by the nodes this wallet sends to; 1 … …. The fee is shown in both before signing. | text |
| Below … the network will not relay this transaction at all. Raise the rate, or choose Recommended. | text |
| Blocks are full, with about | text |
| Blocks are full, with about … | text |
| Blocks are full, with about … block | text |
| Blocks are full, with about … block of transactions waiting. At this rate yours is ahead of them. | text |
| No published market price for | text |
| No published market price for … | text |
| No published market price for …, so other block producers’ price servers cannot value it. | text |
| Only … of the | text |
| Only … of the … | text |
| Only … of the … nodes this wallet sends to accept | text |
| Only … of the … nodes this wallet sends to accept … | text |
| Only … of the … nodes this wallet sends to accept … for fees, and one that refuses it would drop the transaction. Pick another asset. | text |
| The block producer does not accept fees in | text |
| The block producer does not accept fees in … | text |
| The block producer does not accept fees in …. Pick another fee asset. | text |
| The next block has room for it at this rate. | text |
| The nodes this wallet sends to accept it, so the payment may confirm only in a block one of their producers makes. Every send can be replaced: if it waits, replace it and pay the fee in another asset. | text |
| The nodes this wallet sends to list | text |
| The nodes this wallet sends to list … | text |
| The nodes this wallet sends to list … at a rate of zero, which refuses it. | text |
| The transaction would be rejected before it reached a block producer. Pick another asset. | text |
| This clears the relay minimum, but blocks are full and the next one takes nothing below | text |
| This clears the relay minimum, but blocks are full and the next one takes nothing below … | text |
| This clears the relay minimum, but blocks are full and the next one takes nothing below …, with about | text |
| This clears the relay minimum, but blocks are full and the next one takes nothing below …, with about … | text |
| This clears the relay minimum, but blocks are full and the next one takes nothing below …, with about … block | text |
| This clears the relay minimum, but blocks are full and the next one takes nothing below …, with about … block of transactions waiting. Yours will wait until the queue clears. | text |

## idle-stake.js

| Text | Kind |
|---|---|
| Checking that this wallet is in no pool… | `IDLE_WORDS.checking`, text |
| Could not check whether this wallet is in a pool. Nothing was done; try again in a moment. | `IDLE_WORDS.readFailed`, text |
| It is locked until about …. When the lock has passed, this wallet shows you that step to | text |
| It is locked until about …. When the lock has passed, this wallet shows you that step to confirm, the next time you open it. About two weeks after that, it can return to your wallet: that is a step you confirm too. | `IDLE_WORDS.takeBackLater`, text |
| It stops counting as stake once this confirms, and is ready to return to your wallet about two weeks later. | `IDLE_WORDS.takeBackNow`, text |
| Join a pool | `IDLE_WORDS.joinHead`, text |
| Keep staked | `IDLE_WORDS.keepStaked` |
| Missing some blocks | `poolVerdict()`, text |
| Mostly offline | `poolVerdict()` |
| No pool can be suggested right now: none of the pools making blocks meets everything this wallet asks of a pool | text |
| No pool can be suggested right now: none of the pools making blocks meets everything this wallet asks of a pool it suggests. You can still choose one yourself on the Stake tab. | `IDLE_WORDS.noPoolFits`, text |
| No pool is making blocks right now, so there is none to join yet. | `IDLE_WORDS.noPoolProducing`, text |
| Not in a pool. | `IDLE_WORDS.statusNone`, text |
| Not in a pool: your stake makes no blocks and earns nothing, because this wallet cannot make blocks itself. Choose a pool below. | `IDLE_WORDS.statusIdle`, text |
| Not now | `IDLE_WORDS.notNow` |
| Not producing yet | `poolVerdict()`, text |
| Producing its share | `poolVerdict()`, text |
| Take back | `IDLE_WORDS.takeBackButton` |
| Take back now | `IDLE_WORDS.takeBackNowButton`, text |
| Take back when it unlocks | `IDLE_WORDS.takeBackLaterButton`, text |
| Take it back | `IDLE_WORDS.takeBackHead`, text |
| The pool makes blocks with your stake. Your stake does not move, the pool can never spend it, and you can leave | text |
| The pool makes blocks with your stake. Your stake does not move, the pool can never spend it, and you can leave without asking anyone. Pools producing their share come first, then the smallest; none holding a third of all stake is offered. | `IDLE_WORDS.joinNote`, text |
| This list could not be refreshed: it is from …. | `IDLE_WORDS.boardStale`, text |
| This takes back your … stake. Your other stakes stay as they are, and are asked about next time. | `IDLE_WORDS.takeBackWhich`, text |
| This wallet is already in a pool, or joining one. Nothing was done. | `IDLE_WORDS.alreadyInPool`, text |
| Too small to make blocks yet | `poolVerdict()`, text |
| What would you like to do with it? | `IDLE_WORDS.ask`, text |
| When its lock has passed, this wallet shows you that step to confirm. | `IDLE_WORDS.set`, text |
| You chose to take back your … stake once it unlocked. Take it back now, or keep it staked. | `IDLE_WORDS.dueBody`, text |
| Your stake can return to your wallet. | `IDLE_WORDS.returnDueTitle`, text |
| Your stake is not making blocks | `IDLE_WORDS.title`, text |
| Your stake’s lock has passed. | `IDLE_WORDS.dueTitle`, text |
| Your … stake has been taken back and can now return to your balance. | `IDLE_WORDS.returnDueBody`, text |
| Your … stake is in no pool, so it makes no blocks and earns nothing: this wallet cannot make blocks itself. | `IDLE_WORDS.why`, text |
| Your … stakes, … in all, are in no pool, so they make no blocks and earn nothing: this wallet cannot make blocks itself. | `IDLE_WORDS.whyMany`, text |
| its lock has passed, and you chose to take it back | `IDLE_WORDS.reminderDue` |
| you chose to take it back: when its lock has passed, you are asked to confirm | `IDLE_WORDS.reminderSet` |
| … · … of all stake · … | `IDLE_WORDS.poolLine` |

## index.html

| Text | Kind |
|---|---|
| A channel with room to receive | text |
| A channel with room to receive … | text |
| A channel with room to receive … … | text |
| A channel with room to receive … … is opening to you; it is ready in about a block. | text |
| A deposit on your | text |
| A deposit on your … | text |
| A deposit on your … Lightning node could not be finished: your device refused | text |
| A deposit on your … Lightning node could not be finished: your device refused to sign it, because the transaction it was asked for did not pay into the channel. The funds are | text |
| A deposit on your … Lightning node could not be finished: your device refused to sign it, because the transaction it was asked for did not pay into the channel. The funds are still on that node. Nothing will retry automatically. | text |
| A payment of what the wallet holds for instant payments | text |
| A receive code | text |
| A replacement must pay what it replaces plus the network’s minimum increment, so the network refuses anything below | text |
| A wallet-local label (not in the registry). Click to edit. | `m2.title`, text |
| A wallet-local name so you can read and send this asset. Stored only in this browser, not the public registry. Set the precision to match the asset issuance, or amounts will be scaled wrong. | text |
| AID mismatch (server | text |
| AID mismatch (server … | text |
| AID mismatch (server … != local | text |
| AID mismatch (server … != local … | text |
| AID mismatch (server … != local …) | error, text |
| About … blocks of transactions are waiting | text |
| About … blocks of transactions are waiting; the next block takes nothing below … | text |
| About … blocks of transactions are waiting; the next block takes nothing below …. | text |
| Accepted by the network. Waiting for the next block… | status |
| Add room to receive | text |
| All assets | text |
| Already paid: your earlier fee covers room for up to | text |
| Already paid: your earlier fee covers room for up to … | text |
| Already paid: your earlier fee covers room for up to … … | text |
| Already paid: your earlier fee covers room for up to … …. Nothing more to pay. | `quote.textContent`, text |
| Amount (…) | text |
| Amount exceeds your on-chain | text |
| Amount exceeds your on-chain … | text |
| Amount exceeds your on-chain … balance. | `st.textContent`, text |
| Another asset (paste its id) | text |
| Another transaction is spending the UTXOs of | text |
| Another transaction is spending the UTXOs of … | text |
| Another transaction is spending the UTXOs of …, on which this payment is built | `parentWords()`, text |
| Another transaction is spending the UTXOs of …, on which this payment is built: | text |
| Another transaction is spending the UTXOs of …, on which this payment is built: … | `parentWords()`, text |
| Another transaction is spending the same UTXOs: | text |
| Another transaction is spending the same UTXOs: … | `spendingWords()`, text |
| Asking the service to open the channel to you… | status, text |
| Asking your Lightning node to open the channel… | text |
| Asking your Lightning node to start the channel… | text |
| Asset id | text |
| At that rate it is normally in the next block; a faster fee helps only when blocks are full. | text |
| Available on-chain: … | text |
| Available on-chain: … … | text |
| BTC HTLC funding tx did not confirm in time (testnet4 ~10 min blocks) | error, text |
| BTC in fees ( | text |
| BTC in fees. It moves on by itself every minute while this page is open. | text |
| BTC — Bitcoin | text |
| Bitcoin (testnet4) payment | text |
| Bitcoin Ark (Bark): BTC on an ark on Bitcoin itself | `k.title`, text |
| Bitcoin and Sequentia assets can't be sent in the same transaction | error, text |
| Bitcoin can only be sent to a non-confidential address (tb1…). This is a confidential Sequentia address: ask the recipient for their non-confidential address, or send a Sequentia asset instead. | text |
| Bitcoin mix stopped: | text |
| Bitcoin mix stopped: … | `st.textContent`, text |
| Bitcoin testnet4 | text |
| Bitcoin testnet4: about | text |
| Bitcoin testnet4: about … | text |
| Bitcoin testnet4: about … blocks of transactions are waiting. | text |
| Bitcoin testnet4: the next block has room for everything waiting ( | text |
| Bitcoin testnet4: the next block has room for everything waiting (… | text |
| Bitcoin testnet4: the next block has room for everything waiting (… transactions). | text |
| Blinded address (tsqb1…): what it receives on Sequentia has its amount and asset hidden on the chain. BTC always arrives at your usual tb1 address. | `#recvTip.textContent`, text |
| Both together pay (sat/vB) | text |
| Bringing your … node online… | `st.innerHTML` |
| Broadcasting… | `st.innerHTML` |
| Challenge string | `#oampSignChallengeLabel.textContent` |
| Channel funding broadcast; waiting for it to confirm… | text |
| Channel … stays open: | text |
| Channel … stays open: … | text |
| Channel … stays open: …. | text |
| Checking ark Lightning receive fee… | `output.textContent`, text |
| Checking it is still unconfirmed… | text |
| Checking the round pays exactly what it promised… | text |
| Checking… | text |
| Choose a password of at least | text |
| Choose a password of at least … | text |
| Choose a password of at least … characters. | `st.textContent`, error, text |
| Choose the asset, or paste its 64-character id. | error, text |
| Click to switch which currency you enter amounts in (affects every field) | `node.title`, text |
| Close the channel | text |
| Closing the channel (your device is co-signing)… | status, text |
| Collapse the hidden assets | `hdr.title`, text |
| Confirm & sign | text |
| Confirm Bitcoin (testnet4) payment | text |
| Confirm Sequentia payment | text |
| Confirm Sequentia stake | text |
| Confirm restricted-asset transfer | text |
| Confirmed in block | text |
| Confirmed in block … | text |
| Confirmed in block … · …… confirmation | text |
| Connecting your device signer… | status, text |
| Connecting your node to the routing peer (your device co-signs the handshake)… | text |
| Connecting your … | text |
| Connecting your … Lightning node… | status, text |
| Connection hiccup — reconnecting (your funds are safe; this will finish)… | text |
| Continue in background | `no.textContent`, text |
| Contract spends need a newer wallet build: this pkg/ has no contract engine. | text |
| Converted … staking reward…. | notice, text |
| Converting now — a Bitcoin leg waits on confirmations and can take a while. It is safe to close this; it resumes on its own. | text |
| Coordinator ready · … open lane… · … recent round… | text |
| Coordinator ready · … open lane… · … recent round… · a mix starts when a second person joins, so joining is what gets it going | `#cjStatus.textContent`, text |
| Copy failed | `btn.textContent` |
| Copy transaction id | text |
| Could not bring your device signer online for your Lightning node. | error, text |
| Could not bring your device signer online for your hosted node. Check your connection and try again. | error, text |
| Could not bring your device signer online. Check your connection and try again. | error, text |
| Could not check the market: | text |
| Could not check the market: … | `#acErr.textContent`, text |
| Could not create the invoice: | text |
| Could not create the invoice: … | `st.textContent`, text |
| Could not open the channel: | text |
| Could not open the channel: … | notice, text |
| Could not price the room to receive: | text |
| Could not price the room to receive: … | text |
| Could not reach the service: | text |
| Could not reach the service: … | `quote.textContent`, text |
| Could not read that image. | `status.textContent`, text |
| Could not save payment: | text |
| Could not save payment: … | `st.textContent`, text |
| Couldn’t finish moving | text |
| Couldn’t finish moving … | text |
| Couldn’t finish moving … to Lightning: | text |
| Couldn’t finish moving … to Lightning: … | notice, text |
| Creating the invoice… | `st.innerHTML` |
| Crude Oil (barrel) | text |
| Done. A channel with room for | text |
| Done. A channel with room for … | text |
| Done. A channel with room for … … | text |
| Done. A channel with room for … … is opening to you, paid by your earlier fee | text |
| Done. A channel with room for … … is opening to you, paid by your earlier fee; the service keeps it open until …. | `st.textContent`, text |
| Done. A channel with room for … … is opening to you; you can receive over Lightning once it confirms | text |
| Done. A channel with room for … … is opening to you; you can receive over Lightning once it confirms, and the service keeps it open until …. | `st.textContent`, text |
| Done. Closing transaction | text |
| Done. Closing transaction … | text |
| Done. Closing transaction …. Your | text |
| Done. Closing transaction …. Your … | text |
| Done. Closing transaction …. Your … arrives in this wallet once it confirms. | status, text |
| Done. Lightning channel | text |
| Done. Lightning channel is active | text |
| Done. Lightning channel is active with … … spendable. | text |
| Done. Mixed Bitcoin sent to | text |
| Done. Mixed Bitcoin sent to … | `st.textContent`, text |
| Done: Bitcoin sent to a fresh address of yours. | text |
| Encrypted with AES-256-GCM (PBKDF2-SHA256) in this browser. Your recovery phrase stays in memory while unlocked and locks on reload. | `txt.textContent`, text |
| Enter a rate above zero. | text |
| Enter a valid amount of room to receive, or leave it empty. | text |
| Enter a valid amount. | `st.textContent`, text |
| Enter an amount greater than zero. | `st.textContent`, text |
| Enter an amount of BTC to mix. | `#cjBtcStatus.textContent`, text |
| Enter an amount. | `st.textContent`, text |
| Enter your current password. | `st.textContent`, text |
| Enter your password. | `#revealErr.textContent`, `#unlockErr.textContent`, text |
| Enter your recovery phrase | `#importErr.textContent`, error, text |
| Exit from the Bitcoin ark | text |
| Exit started for | text |
| Exit started for … | text |
| Exit started for … VTXO(s): | text |
| Exit started for … VTXO(s): … | text |
| Exit started for … VTXO(s): … BTC to | text |
| Exit started for … VTXO(s): … BTC to … | text |
| Exit started for … VTXO(s): … BTC to …, about | text |
| Exit started for … VTXO(s): … BTC to …, about … | text |
| Exit started for … VTXO(s): … BTC to …, about … BTC in fees. It moves on by itself every minute while this page is open. | `st.textContent`, text |
| Exit the VTXOs worth it | text |
| Exiting ……: … | text |
| Exiting ……: …, claimable at block … | text |
| Failed to load: … | `#boot.innerHTML` |
| Failed: … | `st.textContent`, status |
| Failed: … Your fee is paid and kept: the wallet asks again each time it opens, and the room opens once the service has the …. To use it now for a smaller room, choose at most what the service can open. | `st.textContent`, text |
| Faucet error: … | `#faucetStatus.textContent`, `fs.textContent`, text |
| Fee paid in | text |
| Fee paid in BTC (Bitcoin testnet4); this is a parent-chain payment. | `hb.textContent`, `hint.textContent`, text |
| Fee … ( | text |
| Fee … (… | text |
| Fee … (…%, at least | text |
| Fee … (…%, at least … | text |
| Fee … (…%, at least …). | `lnRoomPriceText()`, text |
| Fee …, the minimum. | text |
| Fee …, the minimum. … | text |
| Fee …, the minimum. … of | text |
| Fee …, the minimum. … of … | text |
| Fee …, the minimum. … of … of room at | text |
| Fee …, the minimum. … of … of room at … | text |
| Fee …, the minimum. … of … of room at …% a year would be only | text |
| Fee …, the minimum. … of … of room at …% a year would be only … | text |
| Fee …, the minimum. … of … of room at …% a year would be only …. | text |
| Fee …, the minimum. … of … of room at …% a year would be only …. The service keeps this channel open for | text |
| Fee …, the minimum. … of … of room at …% a year would be only …. The service keeps this channel open for … | text |
| Fee …, the minimum. … of … of room at …% a year would be only …. The service keeps this channel open for …. Receiving uses up the room and spending makes it again. | `lnRoomPriceText()`, text |
| Fee …. … | text |
| Fee …. … of | text |
| Fee …. … of … | text |
| Fee …. … of … of room at | text |
| Fee …. … of … of room at … | text |
| Fee …. … of … of room at …% a year; never less than | text |
| Fee …. … of … of room at …% a year; never less than … | text |
| Fee …. … of … of room at …% a year; never less than …. | text |
| Fee-bump (RBF replacement) | text |
| Finished moving … | text |
| Finished moving … to Lightning | notice, text |
| Found a sale under way. It goes on by itself. | notice, text |
| Found … sales under way. They go on by themselves. | notice, text |
| Funds in a Lightning channel or another shared contract are out of reach, and the issuer can never spend your funds. | text |
| Getting the price… | `line.textContent`, `quote.textContent`, text |
| Getting your hosted node deposit address… | text |
| Gold (troy ounce) | text |
| HTTP … | error |
| Have the service open a channel to you, so | text |
| Have the service open a channel to you, so … | text |
| Have the service open a channel to you, so … can arrive over Lightning | text |
| Held by this wallet’s legacy m/3/0 identity. Not spendable from here; moving it to the m/5/0 identity needs the platform. | text |
| Hidden assets ( | text |
| Hide asset from list | text |
| Hide the details | `row.title`, text |
| Hide this asset from the balance list and the default asset pickers. It still counts toward your total and can be found by search. | `hb.title`, text |
| Hide xpub | `#btnXpub.textContent` |
| History error: … | text |
| How much do you want to be able to receive? | text |
| How room to receive works | text |
| In Lightning: … | text |
| In Lightning: … … | text |
| In Lightning: … … (channel | text |
| In Lightning: … … (channel ) | `inLn.textContent`, text |
| Invalid phrase: … | `#importErr.textContent`, text |
| Invoice copied. | notice |
| Invoice ready. Requested | text |
| Invoice ready. Requested … | text |
| Invoice ready. Requested … BTC. | `st.textContent`, text |
| Invoice ready. Requested … BTC. … | `st.textContent`, text |
| Invoice ready. Share it to receive | text |
| Invoice ready. Share it to receive … | text |
| Invoice ready. Share it to receive … … | text |
| Invoice ready. Share it to receive … …. | `st.textContent`, text |
| Issue more … | text |
| Issued. Could not reach the asset registry ( | text |
| Issued. Could not reach the asset registry (… | text |
| Issued. Could not reach the asset registry (…). | notice, text |
| Issued. It lists in the public registry once the issuance confirms on-chain. | notice, text |
| Issued. Registry listing is still pending; it will appear once the issuance confirms. | notice, text |
| Issued. Registry listing was declined: | text |
| Issued. Registry listing was declined: HTTP … | notice, text |
| Issuer clawback is disclosed and in force. | text |
| It pays its fee in an asset no producer prices, so no child can make it worth mining, and this transaction does not signal replace-by-fee. | text |
| It pays its fee in an asset no producer prices, so no child can make it worth mining. Use Replace and pay the fee in another asset. | text |
| It signs that transaction only after the channel’s way back is signed. | text |
| It signs that transaction only once it is sure it can bring the amount back. | text |
| Its fee is paid and kept for this purchase; the wallet asks again each time it opens. | text |
| Its fee is paid; the wallet finishes it the next time it opens. | text |
| Keep the channel open for | text |
| Keep this page open until it is sent. | text |
| Keeps this transaction’s inputs but sends new outputs, replacing it before it confirms. The new fee must be higher than the one it replaces. | text |
| Label this asset | text |
| Label to send | text |
| Leave it empty to move without room to receive. | text |
| Lightning channel and pays its balance straight to this wallet, on chain. Your device signs the close only because it pays your balance to an address of this wallet. If the routing peer is offline the close falls back to a slower unilateral one, which pays your Lightning node's own address instead. | text |
| Lightning channel in the background. Keep the wallet open; we’ll let you know when it’s ready. | text |
| Lightning channel in the background. We’ll let you know when it’s open. | text |
| Lightning channel is opening in the background. Keep using the wallet; we’ll let you know when it’s ready. | text |
| Lightning device signers: | text |
| Lightning device signers: … | `el.title`, text |
| Lightning node asked this device to sign | text |
| Lightning node could not be finished: your device refused | text |
| Lightning node is not set up on the service yet. Reopen the wallet, then try again. | text |
| Lightning node. Reopen the wallet so the node comes online, then try again. | text |
| Lightning payments received incur an ark receive fee, deducted from the amount sent. | `output.textContent`, text |
| Lightning status unavailable: | text |
| Lightning status unavailable: … | `#lnBalStatus.textContent`, text |
| Lightning → on-chain | text |
| Listed in the asset registry (chain-verified). | notice, text |
| Listed in the asset registry (domain-verified). | notice, text |
| Live camera needs a secure (https) connection. Upload or photograph the QR instead. | `status.textContent`, text |
| Live camera unavailable ( | text |
| Live camera unavailable (… | text |
| Live camera unavailable (…). Upload or photograph the QR instead. | `status.textContent`, text |
| Locked until Sequentia block | text |
| Locked until Sequentia block … | text |
| Locked until Sequentia block …. | text |
| Message to sign (paste it whole, exactly as issued) | `#oampSignChallengeLabel.textContent`, text |
| Minimum channel is 546 sats (the dust limit). | `st.textContent`, text |
| Mix failed: … | `st.textContent`, text |
| Mixed. Transaction … | text |
| Mixed. Transaction …… | `st.textContent`, text |
| Mixing … × … … | text |
| More is ready to receive | text |
| More is ready to receive … | text |
| More is ready to receive …. | text |
| More room to receive | text |
| Move to Lightning | text |
| Move … | text |
| Move … between on-chain and Lightning | text |
| Move … into a Lightning channel | text |
| Move … on-chain | text |
| Move … out of Lightning, on chain | text |
| Move … to Lightning | text |
| Moved … to Lightning | notice, text |
| Moving the funds on your Lightning node to its own address first… | text |
| Name (optional) | text |
| Network minimum: … | text |
| Network minimum: …. | text |
| New Lightning channel open | notice, text |
| New address | `#btnNewAddr.textContent` |
| New passwords do not match. | `st.textContent`, text |
| No Bitcoin transactions yet. | text |
| No Lightning channel for | text |
| No Lightning channel for … | text |
| No Lightning channel for … yet | `bo.title`, text |
| No Lightning payments yet. | text |
| No Lightning route to the other side had room for this amount, so nothing was sent. Try a smaller amount or a different offer. | `prettyErrWords()`, text |
| No Lightning route to the person you are paying could carry this payment, so nothing was sent. Try again in a minute, or ask them for a new invoice. | text |
| No QR code found in that image. Try another. | `status.textContent`, text |
| No VTXO in the ark to exit. | `list.textContent`, text |
| No block producer currently accepts | text |
| No block producer currently accepts … | text |
| No block producer currently accepts … for the on-chain funding fee, so it cannot be moved into Lightning yet. It becomes movable once a producer accepts it for fees. | text |
| No coordinator configured for this wallet ( | text |
| No coordinator configured for this wallet (… | text |
| No coordinator configured for this wallet (…). | `#cjStatus.textContent`, text |
| No decimal places: | text |
| No decimal places: … | text |
| No decimal places: … is counted in whole units only, like tickets or shares. | text |
| No decimal places: … is counted in whole units only, like tickets or shares. You issue … …. | text |
| No decimal places: … is counted in whole units only, like tickets or shares. You issue … …. This cannot be changed after issuing. | `#isPrecHint.textContent`, text |
| No mixes yet. | text |
| No movements of | text |
| No movements of … | text |
| No movements of … yet. | `none.textContent`, text |
| No need: it was confirmed in block | text |
| No need: it was confirmed in block … | text |
| No need: it was confirmed in block … meanwhile. | text |
| No pool has declared itself yet. | text |
| No pool has declared itself yet. … signer(s) are producing blocks for themselves; a staker becomes a pool by committing a payout policy on-chain, and appears here when it does. | text |
| No price for this amount: | text |
| No price for this amount: the service did not answer | `quote.textContent`, text |
| No price for this room: | text |
| No price for this room: the service did not answer | text |
| No price for this room: the service did not answer. Leave it empty to move without room to receive. | text |
| No restricted transfers yet. | text |
| No signers are producing yet. | text |
| No stakes yet. | text |
| No staking rewards yet. A block pays its own fees, so rewards appear once a block you (or your pool) produced carried some. | text |
| No transactions yet. | text |
| Non-confidential transfer; amounts are as entered. | text |
| None of the assets you hold is accepted for fees yet. | `hint.textContent`, text |
| Not encrypted yet: your recovery phrase is stored in plain text in this browser. Set a password below to encrypt it. | `txt.textContent`, text |
| Not enough … | text |
| Not enough … to cover the amount plus the on-chain network fee (the fee is paid in | text |
| Not enough … to cover the amount plus the on-chain network fee (the fee is paid in … | text |
| Not enough … to cover the amount plus the on-chain network fee (the fee is paid in …). Move a slightly smaller amount so a little | text |
| Not enough … to cover the amount plus the on-chain network fee (the fee is paid in …). Move a slightly smaller amount so a little … | text |
| Not enough … to cover the amount plus the on-chain network fee (the fee is paid in …). Move a slightly smaller amount so a little … is left for the fee. | text |
| Not in the asset registry. Anyone can issue an asset with any ticker. Verify the issuer before trusting or trading it. | `b.title`, text |
| Not opening the channel: the funding transaction does not pay the channel exactly the amount you chose. | error, text |
| Not opening the channel: the funding transaction is wrong ( | text |
| Not opening the channel: the funding transaction is wrong (… | text |
| Not opening the channel: the funding transaction is wrong (…). | error, text |
| Not opening the channel: the signed funding transaction is not the one your node expects. | error, text |
| Not opening the channel: your node expects a different funding transaction. | error, text |
| Nothing to convert right now. Rewards are gathered per asset until a batch is worth converting. | text |
| Nothing was paid. | text |
| Nothing was spent. | text |
| On-chain → Lightning | text |
| On-chain ⇄ Lightning | text |
| Once open, the channel lets you send payments. To receive right away too, use this option. | text |
| Only eligible, categorised holders may receive it. | text |
| Open a channel to send and receive | text |
| Open a channel to send and receive … | text |
| Open a channel to send and receive … instantly. | text |
| Open a new channel | text |
| Open in the explorer | text |
| OpenAMP (restricted asset) | text |
| OpenAMP HTTP … | error, text |
| OpenAMP transfer failed: | text |
| OpenAMP transfer failed: … | `#sendErr.textContent`, text |
| Opening the Lightning channel (your device is co-signing the funding)… | text |
| Opening the channel to you… | status, text |
| Opening your … Lightning channel in the background. We’ll let you know when it’s open. ✕ | `b.innerHTML` |
| Paid now on chain, plus the network fee of that payment. | text |
| Paid ✓ · preimage …… | `st.textContent`, text |
| Password updated. | `st.textContent` |
| Passwords do not match. | `st.textContent`, error, text |
| Paste an invoice. | `st.textContent`, text |
| Paste the asset id below | text |
| Pay the fee and open | `ok.textContent`, text |
| Paying over Lightning… | `st.innerHTML` |
| Paying the fee for room to receive… | status, text |
| Paying the fee, | text |
| Paying the fee, … | text |
| Paying the fee, … … | text |
| Paying the fee, … …… | status, text |
| Payment failed: … | text |
| Point the camera at an address QR, or upload an image. | `status.textContent`, text |
| Pool list unavailable right now. | text |
| Precision (decimals, 0-8) | text |
| Preparing your Lightning node (booting and syncing)… | status, text |
| Preparing your Lightning node (it may be starting up)… | status, text |
| Preparing your Lightning node… | status, text |
| Preparing… | `btn.textContent`, `ok.textContent` |
| Price feed last updated | text |
| Price feed last updated … | text |
| Price feed last updated … ago; values may be off until it refreshes. | `b.title`, text |
| Price feed not reached this session; shown values use cached rates of unknown age. | `b.title`, text |
| Pricing each VTXO… | `list.textContent`, text |
| Pricing the room to receive… | status, text |
| Provisioning your Lightning BTC node… | status, text |
| Provisioning your asset | text |
| Provisioning your asset Lightning node… | status, text |
| Provisioning your … | text |
| Provisioning your … Lightning node… | status, text |
| QR decoder is unavailable; paste or type the address instead. | `status.textContent`, text |
| Reading your Lightning balance… | `st.innerHTML` |
| Ready to mix | text |
| Ready to receive | text |
| Ready to receive … | text |
| Ready to receive … over Lightning | text |
| Ready to receive … over Lightning … | text |
| Ready to receive … over Lightning …. | `box.textContent`, text |
| Ready to receive … over Lightning …. Make the invoice then. | `st.textContent`, text |
| Ready, but no mix is open to join right now. | `#cjStatus.textContent`, text |
| Receive … over Lightning | text |
| Received … ✓ · | status, text |
| Received ✓ … | text |
| Received ✓ … … | text |
| Received ✓ … … over Lightning. | `st.textContent`, text |
| Recipient AID | `.previousElementSibling.textContent` |
| Recording your previous payment… | `btn.textContent`, text |
| Registering mixed address … of … (anonymously)… | text |
| Registering … UTXO(s) for … denomination(s)… | text |
| Reissuance token of | text |
| Reissuance token of … | text |
| Remove this encrypted wallet from the browser? Make sure you have your recovery phrase backed up. | browser question, text |
| Remove this wallet from the browser? Make sure you have your recovery phrase. | text |
| Replace failed: … | notice, text |
| Replace transaction (RBF) | text |
| Replace with a higher fee (RBF) | text |
| Replaced by … | text |
| Replaced by … in a block: it spent the UTXOs of | text |
| Replaced by … in a block: it spent the UTXOs of … | text |
| Replaced by … in a block: it spent the UTXOs of …, on which this payment is built | `parentWords()`, text |
| Replaced by …… | text |
| Replaced by …… in a block | `spendingWords()`, text |
| Replaces … | text |
| Requested by … | text |
| Requesting from the faucet… | text |
| Restricted asset: every transfer needs the policy server co-signature. | text |
| Restricted assets can't be sent together with on-chain assets | error, text |
| Reward attribution is not in this build of the wallet yet. | text |
| Room to receive | text |
| Room to receive (optional) | text |
| Room to receive failed: | text |
| Room to receive this much | text |
| Room to receive this much … | text |
| Room to receive this much … is already opening to you; it is ready | text |
| Room to receive this much … is already opening to you; it is ready once a Bitcoin block confirms it | text |
| Room to receive this much … is already opening to you; it is ready once a Bitcoin block confirms it. | `lnRoomShortText()`, text |
| Room to receive … | text |
| Room to receive …: | text |
| Room to receive …: … | notice, text |
| SBTC credited. Joining a round… | text |
| Same payment as | text |
| Same payment as … | text |
| Same payment as …, at a higher fee | text |
| Save label | text |
| Scan a QR code | text |
| See your UTXOs and their addresses, and consolidate them | text |
| Self-custodial subject to disclosed clawback and co-sign powers. | text |
| Send failed: … | `#oampSignCallbackStatus.textContent`, text |
| Send mixed funds to the bridge | text |
| Send one restricted asset at a time | error, text |
| Send to | text |
| Sending Bitcoin to be pegged as SBTC… | text |
| Sending it to the network… | text |
| Sending the mixed funds back as Bitcoin… | text |
| Sending… | `#oampSignCallbackStatus.innerHTML` |
| Sends a small transaction to yourself that spends this one and pays a higher fee, so a producer takes both together. | text |
| Sends the same payment again at a higher fee. The fee can be paid in any asset you hold that producers accept. | text |
| Sent the speed-up | text |
| Sent the speed-up … | text |
| Sent the speed-up …… | `st.textContent`, text |
| Sent to … | text |
| Sent to …. | `#oampSignCallbackStatus.textContent`, text |
| Sent … · | status, text |
| Sent … · arriving… | `#faucetStatus.textContent`, `fs.textContent`, text |
| Sent. Your … | text |
| Sent. Your … Lightning channel is opening in the background. Keep using the wallet; we’ll let you know when it’s ready. | notice, text |
| Sent; waiting for it to confirm… | text |
| Sequentia Ark (Arca): | text |
| Sequentia Ark (Arca): … | text |
| Sequentia Ark (Arca): … in the operator’s tree | `k.title`, text |
| Sequentia HTLC funding tx did not confirm in time | error, text |
| Sequentia address (tb1… or tsqb1…) | text |
| Set the amount you will be able to receive | text |
| Setting up your | text |
| Setting up your … | text |
| Setting up your … Lightning channel in the background. Keep the wallet open; we’ll let you know when it’s ready. | notice, text |
| Show blinded address | `#btnConf.textContent`, text |
| Show details | `item.title` |
| Show the details | `row.title`, text |
| Show the fills | `item.title`, text |
| Show the hidden assets | `hdr.title`, text |
| Show this asset in the balance list and the default asset pickers again. | `ub.title`, text |
| Show usual address | `#btnConf.textContent`, text |
| Show xpub | `#btnXpub.textContent` |
| Signed. Waiting for everyone else… | text |
| Signing &amp; submitting… | `st.innerHTML` |
| Signing and sending the channel funding… | text |
| Signing and sending the on-chain deposit… | text |
| Signing my own UTXOs… | text |
| Signing… | `st.innerHTML` |
| Silver (troy ounce) | text |
| Something went wrong - please try again. | `prettyErrWords()`, text |
| Speed up | `ok.textContent`, text |
| Speed up (child pays for parent) | text |
| Speed up failed: | text |
| Speed up failed: … | `st.textContent`, notice, text |
| Speeds up … | text |
| Speeds up …… | text |
| Staked from this wallet. Taking a stake back needs a newer wallet build; reload, or update this wallet. | `#stakeNote.textContent`, text |
| Starting the exit… | `st.textContent`, text |
| Starting… | `st.textContent` |
| Still sending — check History after sync | `st.textContent`, text |
| Supervised asset: its issuer can freeze holdings at ordinary addresses, by consensus rule. | text |
| Supervised asset: its issuer can freeze holdings at ordinary addresses, by consensus rule. Funds in a Lightning channel or another shared contract are out of reach, and the issuer can never spend your funds. | text |
| Supervised asset: its issuer can freeze holdings at ordinary addresses, by consensus rule. Funds in a Lightning channel or another shared contract are out of reach, and the issuer can never spend your funds. This is part of the asset's identity and cannot be added or removed later. | `b.title`, text |
| Swap: … for | text |
| Swap: … for … | `swapLine()`, text |
| Swapped … for | text |
| Swapped … for … | text |
| Sync failed: … | text |
| Sync failed: …. Showing your wallet as of …. | text |
| Synced to block … · Sequentia + Bitcoin testnet4 | `#tipline.textContent`, text |
| Syncing your Bitcoin history… | text |
| Syncing your history… | text |
| Syncing… showing your wallet as of | text |
| Syncing… showing your wallet as of … | text |
| Syncing… showing your wallet as of …. | text |
| Take your VTXOs out of the Bitcoin ark to your Bitcoin address without the ark server, paying the Bitcoin fees from that address | text |
| Takes your VTXOs to your Bitcoin address without the ark server: every transaction above each VTXO is broadcast, a block at a time, and its fee is paid by a child from your Bitcoin address's confirmed BTC. After the exit delay the VTXO is claimed to your address. Use it when the ark refuses you or is down; while it answers, sending to your Bitcoin address costs far less. | text |
| That is not an amount. | `#acErr.textContent`, text |
| That is not enough for the whole walk: receive more BTC there first. | text |
| That looks like a mainnet address; this is a Sequentia testnet wallet. | error, text |
| The 6 months are over | text |
| The BTC HTLC funding output was not found on-chain. | error, text |
| The BTC HTLC is not locked to this wallet’s claim key. | error, text |
| The BTC HTLC on-chain amount does not match the quote. | error, text |
| The BTC HTLC redeem script does not match H + the claim/refund keys. | error, text |
| The account key with its origin path, which is what a watch-only import asks for. | text |
| The amount and the fee for room to receive ( | text |
| The amount and the fee for room to receive (… | text |
| The amount and the fee for room to receive (… … | text |
| The amount and the fee for room to receive (… …) together exceed your on-chain | text |
| The amount and the fee for room to receive (… …) together exceed your on-chain … | text |
| The amount and the fee for room to receive (… …) together exceed your on-chain … balance. | error, text |
| The amount and the fee for room to receive together exceed your on-chain | text |
| The amount and the fee for room to receive together exceed your on-chain … | text |
| The amount and the fee for room to receive together exceed your on-chain … balance. | `st.textContent`, text |
| The amount changed since you pressed Max, because the wallet’s funds or the fee changed. It is still all of it, less the fee. | text |
| The amount you issue now is all there will ever be: nobody, you included, can issue more. | `#isReissueHint.textContent`, text |
| The channel was kept open for the whole time; the room in it depended on what you received and spent. The service may now close it, and what is on your side comes back to you on chain. To keep receiving, buy room again. | text |
| The child pays … sat (… vB, … input…); the two together … sat/vB. | `line.textContent`, text |
| The exit could not be priced: | text |
| The exit could not be priced: … | `list.textContent`, text |
| The explorer does not show it right now. | text |
| The faucet sent | text |
| The fee is too low for the network to accept; raise the fee rate and try again. | `prettyErrWords()`, text |
| The funds that would pay for this swap are held at a blinded address, and a swap that pays you at your usual address spends funds held in the clear. Send them to your usual address first, or tick "Receive at a blinded address of this wallet" - nothing was sent. | `prettyErrWords()`, text |
| The network fee is paid in this asset. | `hint.textContent`, text |
| The network relays nothing below | text |
| The next block has room for everything waiting. | text |
| The other side answered with a different swap from the one you reviewed (paying you less, paying elsewhere or changing how you are paid), so this wallet signed nothing and nothing moved. Take another offer. | `prettyErrWords()`, text |
| The other side declined: | text |
| The other side declined: … | text |
| The other side declined: …. This wallet signed nothing, so nothing was traded. | `prettyErrWords()`, text |
| The other side did not answer in time. This wallet signed nothing, so nothing was traded. | `prettyErrWords()`, text |
| The other side did not recognise this payment, so nothing was sent. Their offer has probably expired - reload the book and try again. | `prettyErrWords()`, text |
| The other side of that offer has gone offline, so it can no longer be filled - reload the market and take a current one. | `prettyErrWords()`, text |
| The other side of this trade changed before it completed, so it was refused rather than paid to the wrong party. Nothing was sent; anything already locked is returned automatically. | `prettyErrWords()`, text |
| The other side’s Lightning node could not accept the payment just now, so nothing was sent. This usually clears on its own - try again, or take a different offer. | `prettyErrWords()`, text |
| The payment leaves your side and goes back to the service’s side: you can receive 70 again, without paying for it again. | text |
| The person you are paying cannot receive this much over Lightning yet, so nothing was sent. Ask them for a new invoice once they can. | text |
| The policy server has frozen this account across every restricted asset. Transfers are refused until the freeze is lifted. | text |
| The price of the room to receive is still loading. | text |
| The replacement pays about | text |
| The replacement pays about … | text |
| The replacement pays about …, | text |
| The replacement pays about …, … | text |
| The replacement pays about …, …. | text |
| The requester responded with HTTP | text |
| The requester responded with HTTP … | text |
| The requester responded with HTTP …. | `#oampSignCallbackStatus.textContent`, text |
| The revealed preimage does not hash to H. | error, text |
| The routing peer did not answer, so the channel closed unilaterally (transaction | text |
| The routing peer did not answer, so the channel closed unilaterally (transaction … | text |
| The routing peer did not answer, so the channel closed unilaterally (transaction …). Your | text |
| The routing peer did not answer, so the channel closed unilaterally (transaction …). Your … | text |
| The routing peer did not answer, so the channel closed unilaterally (transaction …). Your … goes to your Lightning node's own address after the channel's delay. | status, text |
| The service could not check your fee payment just now. Try again in a minute. | `lnRoomErrorText()`, text |
| The service could not reach your | text |
| The service could not reach your … | text |
| The service could not reach your … Lightning node. Reopen the wallet so the node comes online, then try again. | `lnRoomErrorText()`, text |
| The service does not hold enough | text |
| The service does not hold enough … | text |
| The service does not hold enough … to open that room to receive right now | text |
| The service does not hold enough … to open that room to receive right now: the channel needs | text |
| The service does not hold enough … to open that room to receive right now: the channel needs … | text |
| The service does not hold enough … to open that room to receive right now: the channel needs … … | text |
| The service does not hold enough … to open that room to receive right now: the channel needs … … and it is | text |
| The service does not hold enough … to open that room to receive right now: the channel needs … … and it is … | text |
| The service does not hold enough … to open that room to receive right now: the channel needs … … and it is … … | text |
| The service does not hold enough … to open that room to receive right now: the channel needs … … and it is … … short. | `lnRoomShortText()`, text |
| The service does not hold enough … to open that room to receive right now; it can open at most … …. | `lnRoomShortText()`, text |
| The service has not seen your fee payment yet, after | text |
| The service has not seen your fee payment yet, after … | text |
| The service has not seen your fee payment yet, after … minutes of asking. | `lnRoomErrorText()`, text |
| The service keeps this channel open for | text |
| The service opened a channel smaller than the room asked for. Nothing more is charged for it; ask the service operator to look at it. | `lnRoomErrorText()`, text |
| The service opened the channel, but it is not usable yet. It may still finish on its own: look at your Lightning balance again in a few minutes before paying anything more. | `lnRoomErrorText()`, text |
| The service opens a channel to you with 100 USDX of its own on its side. You pay once, before it opens: at 5% a year, half a year of 100 USDX of room costs 2.50 USDX. | text |
| The service opens between | text |
| The service opens between … | text |
| The service opens between … and | text |
| The service opens between … and … | text |
| The service opens between … and … … | text |
| The service opens between … and … … of room. | `quote.textContent`, text |
| The service sees your fee payment of | text |
| The service sees your fee payment of … | text |
| The service sees your fee payment of … … | text |
| The service sees your fee payment of … …, but it asks at least | text |
| The service sees your fee payment of … …, but it asks at least … | text |
| The service sees your fee payment of … …, but it asks at least … … | text |
| The service sees your fee payment of … …, but it asks at least … … for this room. | `lnRoomErrorText()`, text |
| The service sells between | text |
| The service sells between … | text |
| The service sells between … and | text |
| The service sells between … and … | text |
| The service sells between … and … … | text |
| The service sells between … and … … of room to receive. Change the amount, or leave it empty to move without room to receive. | text |
| The service’s side: you can receive it | text |
| The stuck transaction | text |
| The total appears once there is a recipient and an amount to size the transaction with. | text |
| The wallet could not read the network just now. | `why.textContent`, text |
| The wallet is open in another tab | text |
| There is not enough balance or Lightning capacity to complete this at the size requested. Try a smaller amount. | `prettyErrWords()`, text |
| These are the tb1 addresses this wallet hands out — the same ones on Sequentia and on Bitcoin testnet4. | text |
| This build of the wallet’s signer has no mixing support (pkg/ predates coinjoinSignInputs). Rebuild lwk_wasm from SWK. | `#cjStatus.textContent`, text |
| This cannot be changed after issuing. | text |
| This closes your | text |
| This closes your … | text |
| This closes your … Lightning channel and pays its balance straight to this wallet, on chain. Your device signs the close only because it pays your balance to an address of this wallet. If the routing peer is offline the close falls back to a slower unilateral one, which pays your Lightning node's own address instead. | text |
| This device signs every payment, so keep this page open while you use Lightning. | text |
| This invoice cannot be paid now. | `st.textContent`, text |
| This invoice is paid in | text |
| This invoice is paid in … | text |
| This invoice is paid in …, which this wallet holds no Lightning balance in. | text |
| This invoice is paid in …. | `st.textContent`, text |
| This invoice is paid in …; choose | text |
| This invoice is paid in …; choose … | text |
| This invoice is paid in …; choose … to pay it. | `st.textContent`, text |
| This is an Electrum seed. With it you can receive and send on-chain, on Sequentia and on Bitcoin, but Lightning, Ark, swaps, staking, delegation, CoinJoin and leaves will not be available: they need a BIP39 recovery phrase. | text |
| This is not an invoice the wallet can pay: | text |
| This is not an invoice the wallet can pay: … | text |
| This is not an invoice the wallet can pay: …. | text |
| This is one of your own addresses: only the fee leaves the wallet. | text |
| This is part of the asset's identity and cannot be added or removed later. | text |
| This is taking longer than expected, so the wallet stopped waiting. It may still complete in the background - check your balance and Recent trades before trying again. | `prettyErrWords()`, text |
| This is the legacy form of the same key: nothing is paid to these addresses, but it is the form a node takes for verifymessage, so it is what someone imports to check a signature made on the Sign tab. | text |
| This needs a BIP39 recovery phrase; a wallet imported from an Electrum seed cannot use it. Create a new wallet and move your funds to it. | text |
| This phrase is valid both as a BIP39 recovery phrase and as an Electrum seed. OK: import it as an Electrum seed. Cancel: import it as a BIP39 phrase. | browser question, text |
| This pool has committed to no payout policy, so by default it keeps everything its blocks earn. Nothing on the chain obliges it to pay you. | text |
| This pool pays a committed address. The chain stops it redirecting the reward silently, but does not check that address shares anything with you. | text |
| This signer has not declared itself a pool: it has committed to no payout policy and never asked for | text |
| This signer has not declared itself a pool: it has committed to no payout policy and never asked for delegations. It keeps everything its blocks earn, and nothing on the chain obliges it to pay you. | text |
| This speed-up pays about | text |
| This speed-up pays about … | text |
| This speed-up pays about …. With it, the two together pay | text |
| This speed-up pays about …. With it, the two together pay … | text |
| This speed-up pays about …. With it, the two together pay …. | text |
| This transaction conflicts with one already in the mempool or a block; it may have already confirmed. Refresh to check; a confirmed transaction needs no bump. | `prettyErrWords()`, text |
| This transaction does not signal replace-by-fee; use Speed up (CPFP) instead. | notice, text |
| This transaction is in a block already. | error, text |
| This transaction is not on the network any more. | error, text |
| This wallet receives one reissuance token ( | text |
| This wallet receives one reissuance token (TICKER | text |
| This wallet receives one reissuance token (TICKER-RT), shown in your balance. Whoever holds it can issue more | text |
| This wallet receives one reissuance token (TICKER-RT), shown in your balance. Whoever holds it can issue more … | text |
| This wallet receives one reissuance token (TICKER-RT), shown in your balance. Whoever holds it can issue more … at any time, so keep it as safe as the asset itself. Burning or losing it fixes the supply. | `#isReissueHint.textContent`, text |
| To receive over Lightning, the other side of a channel needs room for what arrives. The service opens a channel to you with that room on its side. You pay its fee once, in | text |
| To receive over Lightning, the other side of a channel needs room for what arrives. The service opens a channel to you with that room on its side. You pay its fee once, in … | text |
| To receive over Lightning, the other side of a channel needs room for what arrives. The service opens a channel to you with that room on its side. You pay its fee once, in …, on chain. | text |
| To receive … | text |
| To receive … over Lightning, add room to receive first; it is ready in about a block. | text |
| To receive … over Lightning, move some | text |
| To receive … over Lightning, move some … | text |
| To receive … over Lightning, move some … to Lightning first; you choose how much you can receive in the same step. | text |
| To yourself: nothing left the wallet | text |
| To yourself: only the fee left the wallet | text |
| Together with the amount it is more than you hold on-chain. | text |
| Together: … BTC in fees ( | text |
| Together: … BTC in fees (… | text |
| Together: … BTC in fees (… transactions), paid from | text |
| Together: … BTC in fees (… transactions), paid from … | text |
| Together: … BTC in fees (… transactions), paid from …, which holds | text |
| Together: … BTC in fees (… transactions), paid from …, which holds … | text |
| Together: … BTC in fees (… transactions), paid from …, which holds … BTC confirmed. | `st.textContent`, text |
| Total balance | text |
| Total leaving your enclave | text |
| Trade undone: … | text |
| Trade undone: … for | text |
| Trade undone: … for … | text |
| Two lines, because a descriptor covers one branch: the first derives your | text |
| Two lines, because a descriptor covers one branch: the first derives your receive addresses, the second your change. Import both — a wallet given only the first would | text |
| Two lines, because a descriptor covers one branch: the first derives your receive addresses, the second your change. Import both — a wallet given only the first would miss every change output. They come as a pair rather than one combined descriptor | text |
| Two lines, because a descriptor covers one branch: the first derives your receive addresses, the second your change. Import both — a wallet given only the first would miss every change output. They come as a pair rather than one combined descriptor because this network's node refuses that form. | text |
| USD. Check the fee rate before signing. | text |
| Unavailable — this build reports the account key without its origin path, which a descriptor needs. | `#xpubText.textContent`, text |
| Unavailable — unlock the wallet and try again. | `#xpubText.textContent`, text |
| Unavailable: … | `out.textContent` |
| Up to date. | text |
| Upload / photograph a QR | text |
| Use that tab, or close it and reload this one. | text |
| Verified in the Sequentia asset registry | `s.title`, text |
| View in history | text |
| Waiting for a block | text |
| Waiting for other participants… | text |
| Waiting for the SBTC to be credited (Bitcoin confirmations)… | text |
| Waiting for the deposit to confirm on-chain… | text |
| Waiting for the mix to take the new addresses… | text |
| Waiting for the mix's transaction… | text |
| Waiting for the next block. | text |
| Waiting for the next block. If it misses one, speed-up options appear here. | text |
| Waiting for the service to see your fee payment | text |
| Waiting for the service to see your fee payment (… min so far) | text |
| Waiting for the service to see your fee payment (… min so far): it counts it once a Bitcoin block confirms it, often ten minutes or more… | status, text |
| Waiting for your Lightning node to answer — keep this wallet open and unlocked, it needs your device to sign… | text |
| Wallet encrypted. Your recovery phrase is no longer stored in plain text. | `st.textContent`, text |
| Wallet is still opening. Please request from the faucet again shortly. | `#faucetStatus.textContent`, text |
| We suggest creating a new wallet and moving your funds to it. OK: open this wallet anyway. Cancel: go back. | text |
| What does this mean? | `a.title`, text |
| What it does | text |
| What it pays cannot be read here. | text |
| What it pays is not known here. | text |
| What it pays is not known here; its fee is shown. | text |
| What the marks mean | text |
| Whoever holds this can issue more | text |
| Whoever holds this can issue more … | text |
| Whoever holds this can issue more …. Keep it safe. | `tb.title`, text |
| Whoever pays you moves value from the service’s side to yours: 60 USDX is now yours on Lightning, and 40 is left to receive. | text |
| Why it is waiting | text |
| Working on your Lightning channel ( | text |
| Working on your Lightning channel (… | text |
| Working on your Lightning channel (…)… | text |
| You are buying with BTC right now. Wait until its payment is sent: from then on the swap goes on without this browser, and what you bought, or your BTC, comes to this same phrase. | text |
| You buy 100 USDX of room to receive, for 6 months | text |
| You can already receive this much | text |
| You can already receive this much … | text |
| You can already receive this much … over Lightning. | text |
| You can already receive this much … over Lightning; no new channel was needed. | `st.textContent`, text |
| You can already receive up to | text |
| You can already receive up to … | text |
| You can already receive up to … … | text |
| You can already receive up to … … over Lightning in one channel. Ask for more room than that. | `lnRoomShortText()`, text |
| You can now receive | text |
| You can now receive … | text |
| You can now receive … over Lightning | notice, text |
| You can pay up to | text |
| You can pay up to … | text |
| You can pay up to … … | text |
| You can pay up to … … over Lightning now; this invoice asks for | text |
| You can pay up to … … over Lightning now; this invoice asks for … | text |
| You can pay up to … … over Lightning now; this invoice asks for … … | text |
| You can pay up to … … over Lightning now; this invoice asks for … …. | text |
| You can receive | text |
| You can receive up to | text |
| You can receive up to … | text |
| You can receive up to … … | text |
| You can receive up to … … over Lightning now. Ask for less | text |
| You can receive up to … … over Lightning now. Ask for less, or add room to receive. | text |
| You can receive up to … … over Lightning now. More is ready to receive | text |
| You can receive up to … … over Lightning now. More is ready to receive … | text |
| You can receive up to … … over Lightning now. More is ready to receive …: ask for less, or make the invoice then. | `st.textContent`, text |
| You can receive up to … … over Lightning. | text |
| You can receive up to … … over Lightning. More is ready to receive …. | `box.textContent`, text |
| You can receive: | text |
| You can send | text |
| You can send: | text |
| You can soon receive | text |
| You can soon receive … | text |
| You can soon receive … over Lightning | notice, text |
| You cannot receive | text |
| You cannot receive … | text |
| You cannot receive … over Lightning now. Receive it on-chain with your address above. | text |
| You have a sale under way. It goes on without this browser: import the same phrase again to follow it. | text |
| You have no | text |
| You have no … | text |
| You have no … on Lightning to pay this from. | text |
| You have no … on Lightning to pay this from. Move some | text |
| You have no … on Lightning to pay this from. Move some … | text |
| You have no … on Lightning to pay this from. Move some … to Lightning first; it takes about two minutes. | text |
| You hold 100 USDX on Lightning and have no room left. To receive more, spend some, or buy more room: the service adds a channel with it on its side. | text |
| You hold … | text |
| You hold … … | text |
| You hold … …, not enough for it. | text |
| You issue … | text |
| You issue … … | text |
| You issue … …. | text |
| You receive 60 USDX | text |
| You receive 70 USDX: the channel is full on your side | text |
| You spend 30 USDX | text |
| You typed … | text |
| You typed … … | text |
| You typed … … -> sending | text |
| You typed … … -> sending … | text |
| You typed … … -> sending … … | text |
| Your Lightning channel is already open | notice, text |
| Your Lightning node is not reachable right now, so nothing was sent. Reopen the wallet to reconnect it, then try again. | `prettyErrWords()`, text |
| Your Lightning node is ready. Preparing the channel… | status, text |
| Your address for BTC and every Sequentia asset: the same tb1 address on both chains. | `#recvTip.textContent`, text |
| Your device signs every transaction and channel update for the channel. | text |
| Your earlier fee pays for this room… | status, text |
| Your fee for room to receive | text |
| Your fee for room to receive is already paid, and that room is not open yet: the wallet asks the service again each time it opens. To use the fee now for a smaller room, open Receive over Lightning for | text |
| Your fee for room to receive is already paid, and that room is not open yet: the wallet asks the service again each time it opens. To use the fee now for a smaller room, open Receive over Lightning for that asset | text |
| Your fee for room to receive is already paid, and that room is not open yet: the wallet asks the service again each time it opens. To use the fee now for a smaller room, open Receive over Lightning for that asset. | error, text |
| Your fee is paid and kept: the wallet asks again each time it opens, and the room opens once the service has the | text |
| Your fee is paid and kept: the wallet asks again each time it opens, and the room opens once the service has the … | text |
| Your fee is paid and kept: the wallet asks again each time it opens, and the room opens once the service has the …. To use it now for a smaller room, choose at most what the service can open. | text |
| Your fee is paid and kept; the wallet asks again the next time it opens. | text |
| Your hosted Lightning node did not complete that request, so nothing was created. It may still be starting up — try again shortly, or with a smaller amount. | `prettyErrWords()`, text |
| Your node and its peer are signing the way back before any funds move… | text |
| Your side: you can send it | text |
| Your staking key (the site recovers this from the signature) | `#oampSignPubkeyLabel.textContent`, text |
| Your wallet is locked; unlock it and try again. | text |
| Your wallet is still reading the chain since you opened it. Try again once it finishes; Balance shows your last known balance meanwhile. | `SYNCING_SPEND_TEXT`, text |
| Your wallet moves this amount to Lightning in one transaction. From then on it can pay instantly. | text |
| Your wallet pays this amount into a Lightning channel on your hosted node, in one on-chain transaction. | text |
| Your x-only pubkey | `#oampSignPubkeyLabel.textContent`, text |
| Your … Lightning node asked this device to sign | text |
| Your … Lightning node asked this device to sign … | text |
| Your … Lightning node asked this device to sign …, and it | text |
| Your … Lightning node asked this device to sign …, and it refused: | text |
| Your … Lightning node asked this device to sign …, and it refused: … | text |
| Your … Lightning node asked this device to sign …, and it refused: …. That is the device protecting your funds, and it is also why the | text |
| Your … Lightning node asked this device to sign …, and it refused: …. That is the device protecting your funds, and it is also why the node will not start — it keeps asking for the same signature. | text |
| Your … Lightning node is not set up on the service yet. Reopen the wallet, then try again. | `lnRoomErrorText()`, text |
| Your … on Lightning is ready to pay | text |
| Your … on Lightning is ready to pay once a Bitcoin block confirms its channel | text |
| Your … on Lightning is ready to pay once a Bitcoin block confirms its channel. Pay the invoice then. | text |
| Your … payment | text |
| Your … payment … | text |
| Your … payment … is spending the same UTXOs | `spendingWords()`, text |
| Your … reached your Lightning node, but the service matched it to a channel that only receives, so it is not in a channel yet. It is safe on your node’s own address; move it again to put it in a channel. | `st.textContent`, text |
| about … … | text |
| add at least one recipient | error |
| ambiguous amount: enter 1000 for one thousand or use , for decimals | error |
| amount exceeds the protocol maximum | error |
| amount must be greater than zero | error |
| bad hex length | error |
| bad m/5/0 enclave key | error |
| balance … … | `availLine.textContent` |
| below the network minimum stake, so it cannot produce yet | text |
| block … | text |
| block … changes how the network signs stake records, and a spend signed now could miss the blocks before it; try again once block … is mined | error |
| channel opening | text |
| could not read the Bitcoin tip height | error |
| could not read the chain height, which decides how this must be signed; try again | error |
| decimal places must be 0 to 8 | error |
| document hash must be 64 hex characters (32 bytes) | error |
| enter a fee rate above zero | error |
| enter a recipient address | error |
| enter a ticker | `err.textContent` |
| enter a valid amount | error |
| enter an amount to stake | error |
| enter the address first, so the fee can be sized | error |
| enter the challenge text | error |
| enter the message you want to sign | error |
| enter the recipient AID | error |
| esplora utxo read failed: HTTP … | error |
| esplora utxo read returned a non-array | error |
| explorer lookup failed for input … (…:…) | error |
| hide details | text |
| input … prevout script does not match your enclave script | error |
| input … spends a confidential/unresolved prevout; cannot verify the sighash | error |
| insufficient BTC for amount + fee | error |
| insufficient BTC for the move and its fee | error |
| insufficient BTC for the move, its fee, and exit reserve | error |
| issue amount must be greater than zero | error |
| issuer domain is not a valid domain name | error |
| its fee asset is priced by no producer | error |
| just now | `agoText()` |
| local enclave pubkey is unavailable | error |
| local label | text |
| maker BTC leg output not found in …… | error |
| malformed transfer draft | error |
| max … decimals for this asset | error |
| moving in refused | error |
| multi-key recipient address is missing user_pubkey and script_pubkey | error |
| no asset in this wallet is priced for fees on this node | error |
| no confirmed BTC to move | error |
| no fee rate for …; try again | error |
| no invoice returned | error |
| no spendable BTC; testnet4 balance is empty | error |
| not all confirmed | text |
| not moved in | error |
| nothing left to send after the fee | error |
| open your wallet first | error |
| paste the message the site asked you to sign | error |
| payment did not complete | error |
| precision must be a whole number 0-8 | `err.textContent` |
| prevout …:… not found | error |
| priced assets only | text |
| rates may be stale · feed not reached | text |
| recipient pubkey could not be verified against recipient AID | error |
| recipient script_pubkey does not match locally derived enclave script | error |
| recipient user_pubkey is not a member of recipient AID | error |
| reissuance token | text |
| room to receive: the service gave no address for the fee (…) | error |
| room to receive: the service gave no price | error |
| sending · to yourself: only the fee leaves the wallet | text |
| sending · … | text |
| seq tip: HTTP … | error |
| sighash mismatch at input … (local …… vs server ……); refusing to sign | error |
| signed inputs do not match your spent enclave inputs; refusing to sign | error |
| stake is below the network minimum of … tSEQ | error |
| that is your own staking key; delegating to yourself is what already happens with no pool at all | error |
| the Bitcoin explorer answered … | error |
| the Bitcoin tip height is unreadable | error |
| the channel funding address is confidential | error |
| the device signer is not online | error |
| the fee (… sat) is under … sat/vB for this … vB transaction | error |
| the fee is past the one shown | error |
| the last delegation change has not confirmed yet; wait for it | error |
| the order does not rest yet | error |
| the payment did not complete | error |
| the server answered HTTP … | error |
| the service gave no address for the fee (…) | error |
| the service has not seen your fee payment after … minutes | error |
| the stock makes codes | error |
| the trade engine is not ready yet | error |
| the wallet holds no asset a producer prices | error |
| the wallet is locked | error |
| the wallet is locked; unlock it in its own page first | error |
| this is an Electrum "standard" seed, whose addresses are legacy (1… / m…) ones. Only Electrum segwit seeds can be imported for now. | error |
| this is an Electrum 2FA seed, whose wallet needs TrustedCoin as cosigner; it cannot be imported. | error |
| this review has expired; try again | error |
| this review no longer matches the open wallet; try again | error |
| this transaction is not in the wallet any more; refresh and try again | error |
| this wallet cannot read that transaction, so it signs nothing | error |
| this wallet cannot sign for its address | error |
| this wallet has no seed loaded, so it cannot sign the delegation record | error |
| this wallet has no staking key | error |
| this wallet holds no leaves | error |
| this wallet holds nothing it can place an order from | error |
| this wallet is not delegating | error |
| to_sign contains duplicate input … | error |
| to_sign references an invalid input index | error |
| trade finality: HTTP … | error |
| unexpected broadcast response: … | error |
| unknown precision for asset ……; label it before sending | error |
| you are already delegating to that pool | error |
| you are not delegating | error |
| you hold no asset a block producer accepts for fees | error |
| zero fee | text |
| · Bitcoin anchor depth | text |
| · Bitcoin anchor depth … | text |
| · Version … | `e.textContent` |
| · a mix starts when a second person joins, so joining is what gets it going | text |
| · confirmed, anchor depth pending | text |
| · it is in your balance. | status, text |
| · it shows in your balance as soon as the wallet sees it, usually within a minute. | status, text |
| · just sent, the explorer has not listed it yet | text |
| · legacy identity (read-only) | `w.textContent`, text |
| · not accepted everywhere yet | text |
| · not accepted for fees | text |
| · one market order | text |
| · pending, not yet confirmed | text |
| · verified by … | text |
| … BTC, … blocks to expiry, exit costs … BTC | text |
| … Keep this page open until it is sent. | `st.innerHTML` |
| … Nothing was spent. | `prettyErrWords()` |
| … Paid now on chain, plus the network fee of that payment. You hold … …, not enough for it. | `quote.textContent` |
| … Room to receive failed: … Its fee is paid and kept for this purchase; the wallet asks again each time it opens. | `st.textContent` |
| … Together with the amount it is more than you hold on-chain. | `line.textContent` |
| … We suggest creating a new wallet and moving your funds to it. OK: open this wallet anyway. Cancel: go back. | browser question |
| … You can already receive this much … over Lightning. | `st.textContent` |
| … You can close this window: the purchase goes on, and a paid fee is kept. | `st.innerHTML` |
| … amount is below the tx fee | error |
| … days ago | `agoText()` |
| … has a Lightning channel | `bo.title` |
| … has no live price right now; values are shown in USD | `sel.title` |
| … has no live price; shown in USD | text |
| … is requesting this signature. Review it below; nothing is sent until you press Send after signing. | `warn.textContent` |
| … is sent to its recipient's approval code: the 40-character code their wallet shows for …. Ask them for it and paste it here. | `RESTRICTED_SEND_WORDS.needsCode` |
| … min ago | `agoText()` |
| … · just sent, the explorer has not listed it yet | text |
| … · not accepted everywhere yet | `o.textContent` |
| …, in an asset no producer prices: a fee in that asset buys nothing. | `stuckLine()` |
| …: … per denomination · … | `o.textContent` |
| …; refusing to sign | error |
| …Remove this wallet from the browser? Make sure you have your recovery phrase. | browser question |
| ⇄ enter in … | `node.textContent` |
| ⇄ no … price - switch to … | `node.textContent` |
| ▸ … fills · one market order | text |
| ▾ Hidden assets (…) | text |
| ▾ … fills · one market order | `caret.textContent` |
| ⚠ OpenAMP account frozen | text |
| ⚠ This fee is worth about … USD. Check the fee rate before signing. | text |
| ⚡ LN connecting… | `el.textContent`, text |
| ⚡ LN offline | `el.textContent`, text |
| ⚡ LN ready | `el.textContent`, text |
| ⚡ LN … ch | `el.textContent`, text |
| ⚡ Lightning offline | `el.textContent`, text |
| ⚡ Lightning… | `el.textContent` |
| ✓ Confirmed in block …. | status |
| ✕ Recipient ⊡ Scan Asset Amount Max | `r.innerHTML` |

## indicators.js

| Text | Kind |
|---|---|
| Bollinger bands 20, 2 | text |
| Moving average 25 | text |
| Moving average 7 | text |

## input-help.js

| Text | Kind |
|---|---|
| Bitcoin and other assets go in separate payments. Remove one of them and send it afterwards. | `INPUT_WORDS.notTogether`, text |
| Enter an amount above zero. | `INPUT_WORDS.zero`, text |
| Enter an amount. | `INPUT_WORDS.noAmount`, text |
| Enter who to pay: an address, a payment name, a receive code or an invoice. | `INPUT_WORDS.noRecipient`, text |
| The wallet cannot read the network just now, so nothing was sent. Check your connection and try again in a minute. | `INPUT_WORDS.explorer`, text |
| The wallet is locked. Unlock it with your password, then try again. | `INPUT_WORDS.locked`, text |
| This address is not right: a character is missing or wrong. Copy it again from whoever gave it to you, and do not correct it by hand. | `INPUT_WORDS.badAddress`, text |
| This address is on the real Bitcoin or Liquid network, and this wallet is on the testnet. Ask for a testnet address: it starts with tb1. | `INPUT_WORDS.mainnet`, text |
| This amount can be read in two ways. Write 1000 for one thousand, or use a comma for decimals. | `INPUT_WORDS.twoWays`, text |
| This asset has at most … decimal places. | `INPUT_WORDS.decimals`, text |
| This asset is counted in whole units: enter no decimals. | `INPUT_WORDS.decimals`, text |
| This is not an amount. Write a number, like …. | `INPUT_WORDS.notNumber`, text |
| This is too little for Bitcoin to carry. Send at least … BTC to this address. | `INPUT_WORDS.dust`, text |
| This review was open too long, so its figures may be old. Close it and start again. | `INPUT_WORDS.expired`, text |
| This wallet has no confirmed BTC to send yet. | `INPUT_WORDS.noBtc`, text |
| You do not have enough BTC for this amount and its network fee. Enter less, or press Max to send everything. | `INPUT_WORDS.shortBtc`, text |

## leaf-rail.js

| Text | Kind |
|---|---|
| A leaf settles with Lightning only through the operator’s gateway, which this composer does not run: choose Leaf or On-chain on both sides. | `LEAF_WORDS.ln`, text |
| A take from leaves gives you a leaf: choose Leaf to receive to, or Limit to place an order on the chain from your leaves. | `LEAF_WORDS.marketChain`, text |
| A trade that gives you a leaf is paid from leaves: choose Leaf to pay from too. | `LEAF_WORDS.payToo`, text |
| Accept another wallet’s swap offer | text |
| BTC is never a leaf: it settles over Lightning, on the chain or in the Ark. Choose Ark for BTC to settle the asset in leaves. | `LEAF_WORDS.btc`, text |
| Cancelled: its VTXOs are free again. | text |
| Choose how the other side settles. | text |
| Complete a swap you offered | text |
| Complete the swap | text |
| Completing signs your side of the reassignment the acceptance carries; the wallet checks that it keeps your VTXOs and outputs exactly as offered, and the operator co-signs it. | text |
| Enter both amounts: what you give and what you want. | error, text |
| Enter how much you receive. | error, text |
| Fills the best on-chain order the operator’s round can take, selling … for …. Enter what you receive. | text |
| Give this offer to the other wallet. It answers with an acceptance, which you paste below to complete the swap. | text |
| Join a leaf operator in the Leaves tab to pay from leaves. | `LEAF_WORDS.join`, text |
| List it on the relay | text |
| Listed on the relay at …. | text |
| Make the offer | text |
| No on-chain order of … for … rests that the operator’s round can take. | error, text |
| Offers … for … to another wallet that holds leaves of this operator, at the two amounts above. Nothing is signed until the other wallet accepts and you complete it. | text |
| Order after the fill | text |
| Paste the acceptance first. | error, text |
| Paste the offer | text |
| Paste the offer first. | error, text |
| Paste the other wallet’s acceptance | text |
| Placed: order …… rests once the operator’s round is final; list it below then. | text |
| Places an order selling … for … on the chain, out of your leaves: it rests there with you offline, anyone fills it, and what it is paid lands on the chain under the order’s key. It is cancelled only by its refund, after its date. | text |
| Read the offer | text |
| Review the completion | text |
| Review the order | text |
| Review the take | text |
| Send this acceptance back to the wallet that offered: it completes the swap, and your new leaf arrives at your next sync. | text |
| Settle this leg with leaves of the operator’s tree | `b.title`, text |
| Smallest fill, in … (a tenth of the order unless set) | text |
| Swap …… done: both assets moved in one reassignment. | text |
| Sync and refresh | text |
| Taken (……): the forfeit goes in at the wallet’s next sync once the operator builds the round; the leaf comes once the round is final. Follow it in the Leaves tab. | text |
| The best order cannot be taken from leaves. | error, text |
| The fill is final once the round’s block is certified and its Bitcoin anchor buried as deep as the operator asks, which may be no Bitcoin block at all. Final is not beyond Bitcoin: if Bitcoin reorganises below it, so does Sequentia, and the fill is undone until the round is mined again. The take goes ahead only on what is shown. | text |
| The order does not rest yet. | error, text |
| The other wallet pays | text |
| This wallet has no open offer to complete. | error, text |
| Your orders placed from leaves | text |
| Your swaps in progress | text |
| a take from leaves, in the operator’s round | text |
| an in-tree swap with another wallet | text |
| an order placed on the chain from leaves | text |
| both amounts must be above zero | error |
| give …, get … | text |
| listed (…) | text |

## leaf-request.js

| Text | Kind |
|---|---|
| amount must be a positive number of atoms | error |
| asset must be a 64-hex asset id | error |
| name the amount to send | error |
| name the asset to send: no asset is a default | error |
| the receive request is for operator …, not this wallet's | error |
| the receive request is for the chain of genesis …, not this wallet's | error |
| the receive request: it has no prefix | error |
| the receive request: it is not hex after its prefix | error |
| the receive request: its prefix "…" is not a word | error |
| the receive request: the text is not one | error |
| the receive request: … | error |
| the request asks for asset …, not … | error |

## leaves.js

| Text | Kind |
|---|---|
| (own … ms, waited … ms behind …) | `waitedWords()` |
| A channel leaf holds a balance for this wallet and one for the operator. A payment from it into another wallet's channel of the same operator is final for the receiver at once, with no round between: the operator signs the receiver a credit note, enforceable on the chain without anyone's help, against capacity already in the receiver's leaf. The payer relies on the operator for that one request: the operator could co-sign the payer's new state and keep the receiver's note back. Care opens a channel in each asset the operator makes channels of, half of the wallet's leaves of it in it, folds the credit it was paid, and closes it into a round near its expiry; an exit takes it home on the chain alone. | text |
| A single-use receive request: a fresh key, this wallet's mailbox and the exit delay asked for. The payment arrives in the mailbox, which sync reads. | text |
| After a sync, at most every ten minutes, the wallet takes up every claim named for one of its addresses and signs a refresh plan for a leaf of a round once its refresh could run within ten days, so a closed wallet keeps it across its expiry. A leaf received or boarded out of round is free to pay, and is refreshed into a round once its refresh could run within ten days. A planned leaf is paid out of round by no wallet: a payment the unplanned leaves cannot cover gives the planned leaves it needs up in the next round and is made once that round is final, by itself. Release does that for one plan now. | text |
| Amount, in atoms | text |
| Amount, in atoms (optional) | text |
| An address of this wallet on the leaf wallet's chain, the same key as the wallet's own addresses: pay it to have a UTXO to board, or a fee UTXO for an exit. | text |
| Ask the testnet faucet to pay it | text |
| Asking the faucet… | text |
| Asset to ask the faucet for | text |
| At the start of the last command | text |
| Balances per rail | text |
| Board …: fee …, the node's floor now; … vB, spending … UTXO(s). The board goes ahead only on this fee. | text |
| Brings an on-chain UTXO into the operator's tree. The operator registers the board before it is broadcast, so a refused board spends nothing; the funds are spendable once the board is final. The fee is paid in the asset boarded unless another is named. | text |
| Broadcast on these fees | text |
| By a channel | text |
| By a leaf | text |
| Chain time (median) | text |
| Checked on this node | text |
| Claims taken up | text |
| Close into a round | text |
| Compare the operator key … with the one the operator publishes through a channel you trust: the wallet has pinned it, and refuses any server that names another. | text |
| Could not read the wallet | text |
| Covers what this wallet holds out of round | text |
| Developer mode | `MODE_WORDS.developer` |
| Distributions paid from here | text |
| Earlier leaves still being checked after the restore: … left, a few at a time while the wallet is idle. What the wallet holds now is complete. | text |
| Every refusal the leaf wallet made, in its own words. | text |
| Every way the wallet can move value, side by side, each with its own balance and controls, and the developer tools. | `MODE_WORDS.developerLine`, text |
| Exit delay asked, in 512-second units (optional) | text |
| Exit fee UTXO | text |
| Finding what your wallet holds… | text |
| Its state now | text |
| Join an operator | text |
| Kept by itself | text |
| Kept by itself: claims and refresh plans | text |
| Kept for this wallet. Sites that ask the wallet for its mode follow it. | `MODE_WORDS.note`, text |
| Kept in a plain leaf beside it, in atoms (optional) | text |
| Last sync: … (…) | text |
| Least exit delay accepted, in 512-second units (optional) | text |
| Leaves and their dates | text |
| Leaves are a developer-mode rail. Choose developer mode in Settings to work with them. | text |
| Leaves of no round refreshed into one, to be planned | text |
| Look up claims | text |
| Mailbox: … accepted, … refused, … waiting | text |
| Make a receive request | text |
| Next sync the schedule asks for | text |
| No channels. | text |
| No claims under this wallet's addresses. | text |
| No leaves held. | text |
| No refresh plans. | text |
| Node JSON-RPC URL | text |
| Node RPC password (optional) | text |
| Node RPC user (optional) | text |
| None. | text |
| Not accepted: the security deposit that backs these instant payments is missing or being withdrawn, so this wallet takes no payment that rests on it. Nothing was signed. | `BOND_WORDS.refused`, text |
| Not read yet in this page. | text |
| Not run yet in this page. | text |
| Not yet: this wallet is settling what it was just paid, and takes a new instant payment once that is done, in a few minutes. Nothing was signed. | `BOND_WORDS.holding`, text |
| On the testnet, the faucet can pay this request as a leaf. | text |
| On-chain is what the leaf wallet reads from its node. A VTXO received out of round and not yet refreshed is operator-confirmed: it relies on the operator and its sender not colluding until a round settles it. A round is final once its block is certified and its Bitcoin anchor buried as deep as the operator asks, which may be no Bitcoin block at all. Final is not beyond Bitcoin: if Bitcoin reorganises below it, so does Sequentia, and the round is undone until it is mined again. | text |
| One figure per asset, and the wallet chooses how value moves. | `MODE_WORDS.userLine`, text |
| Open in the next round | text |
| Open: the leaves to give up (comma separated; every live leaf of one asset when empty) | text |
| Operator key (pinned) | text |
| Operator server URL | text |
| Paying through the next round | text |
| Pays a receive request or a payment code. By a channel: when the text names the receiver's channel in the asset and this wallet's channel there can pay it, at once and with no round. By a leaf: out of round, VTXOs of the asset, those furthest from their exit date first, each into a checkpoint, then the reassignment into the receiver's leaf and the change. Either way, when the route is left to the wallet. No asset is a default. | text |
| Plan … · … · leaf … · … | text |
| Plans cancelled (their leaf moved) | text |
| Receive request or payment code | text |
| Receive request … | text |
| Refreshed from (the free window) | text |
| Required by this wallet | text |
| Run the exit again | text |
| Run …: refused | text |
| Run …: … | text |
| Send to a receive request | text |
| Settle now: each VTXO is given up for one new leaf in the next round, under a fresh key. The operator's fee, VTXO by VTXO, before anything is signed: | text |
| Show an on-chain address | text |
| Sign and board | text |
| Sign and hand over | text |
| Since …. Each leaf below still goes home from this wallet's record and the chain alone: its Exit drill asks nothing of the operator. | text |
| Sync and schedule | text |
| Synced daily from | text |
| Taken home from | text |
| That's less than the least that can be sent in seconds. Nothing was sent. | text |
| The claim is final: the funds are on-chain, in this wallet. | text |
| The faucet paid … into this request; the wallet reads it from its mailbox. | `d.textContent`, text |
| The faucet refused: | text |
| The faucet refused: … | `d.textContent`, text |
| The fee is now more than was shown, so nothing was sent. | `FEE_OVER_WORDS`, text |
| The leaf is taken on-chain from its record alone, without the operator: each node of its path, then, once the exit delay has run, the claim to one of this wallet's addresses. Each run goes as far as the chain allows; run it again, or let sync move it on, until the claim is final. | text |
| The operator cannot be reached | text |
| The operator could not be reached: … | text |
| The operator serves these assets issuer-operated: each round's float is minted by the issuer through its mint limiter, and every batch's sweep can only burn. Supply asks the operator for its report and reads each mint and burn it lists again on this wallet's node; it does not prove the list complete. | text |
| The operator's bond | text |
| The operator's equivocation bond: two messages its key signed under one VTXO's salt burn it whole. The wallet reads it at care's pace and, once it has seen it bonded, takes no payment out of round while it is missing or in notice, nor more than it is worth. It also watches its evidence against the chain and sends the slash itself should the operator key sign twice. | text |
| The operator's side | text |
| The operator's side, in atoms | text |
| The payment changed since it was shown, so nothing was sent. | `QUOTE_CHANGED_WORDS`, text |
| The report | text |
| The wallet keeps leaves against one operator. It pins the operator's key and the node's chain when it joins, and refuses any server that names another. The node must validate its anchors (-validateanchor) and keep a transaction index (-txindex). | text |
| This asset is frozen by its issuer for this wallet: nothing was sent. | text |
| This page asks again | text |
| This panel could not be drawn: | text |
| This panel could not be drawn: … | text |
| This payment was declined; nothing was sent. | `DECLINED_WORDS`, text |
| This receive code was paid already: ask for a new one. Nothing was sent. | `CODE_PAID_WORDS`, text |
| This run broadcasts nothing before the claim. | text |
| This run broadcasts, before anything is signed for the chain: | text |
| This wallet is out of date for this: update it, then try again. Nothing was taken. | `UPDATE_WORDS`, text |
| This wallet's side | text |
| User mode | `MODE_WORDS.user` |
| What care answered | text |
| What sync answered | text |
| What watch_bond answered | text |
| Working… | text |
| accepted …: …, …… | text |
| broadcast ……, … vB, fee … | text |
| claim … | text |
| claim …: … | text |
| covers it until … at the earliest; sync by …; steps: … | text |
| exit …: ……… | text |
| exit: ………… | `x.textContent` |
| gives … (…) | text |
| new leaf …: …… | text |
| next: … | text |
| none: a tree on Sequentia holds no BTC | `lt.textContent` |
| participation …: …… | text |
| refused: … | text |
| the claim, once the leaf is in a block and its exit delay of … s has run: fee about … at the floor then | text |
| the claim: … | text |
| the mode is 'developer' or 'user' | error |
| transaction …: … vB, fee …, paid from … | text |
| · a state sent, not answered | text |
| · held as … | text |
| … VTXO(s) no longer held (spent, exited, lost) | text |
| … channel … · ……… | text |
| … · … · …… · to … | text |
| …: fee …, … ppm of … (the wallet's bound … ppm) | text |
| …: the unplanned leaves fall short, so … planned leaf(s) (…) are given up in the next round for leaves no plan names; the payment is asked again once that round is final. | text |

## lightning-to-ark.js

| Text | Kind |
|---|---|
| BTC channels: their balance is not read since the move yet | text |
| BTC move given up: its invoice was not paid | text |
| BTC move received in the ark, | text |
| BTC not moved now: | text |
| BTC receive status: | text |
| BTC: no channel that is locked in | text |
| BTC: waiting for the ark to say its limits | text |
| BTC: waiting while a person uses the wallet | text |
| BTC: … sat in the channel, too little to move | text |
| From your Lightning channel | text |
| From your Lightning channel to the tree | text |

## ln-history.js

| Text | Kind |
|---|---|
| Paid over Lightning | `plainLine()`, text |
| Received over Lightning | `plainLine()`, text |
| Swapped … for | text |
| Swapped … for … | text |
| … over Lightning | `swapLine()` |

## ln-limit.js

| Text | Kind |
|---|---|
| This payment is over the daily limit your device sets for payments like it…. Nothing was sent. | `lnLimitRefusal()`, text |

## ln-rail.js

| Text | Kind |
|---|---|
| A … Lightning channel is opened for you when you place the order (near-instant). | text |
| Add … to Lightning | text |
| Lightning isn't available for … right now. | text |
| Move … to Lightning | text |
| No Lightning channel for … yet. | text |
| Receive to on-chain, or rebalance the … channel. | text |
| The service has no … Lightning liquidity to front right now — use on-chain, or move … into a channel from the Balance tab. | text |
| Top up the … channel from the Balance tab. | text |
| Your … Lightning channel has no inbound room to receive. | text |
| Your … Lightning channel has no spendable balance to pay from. | text |
| Your … Lightning node is ready — a channel is opened when you place the order. | text |
| Your … Lightning node is ready. Open a channel from the Balance tab to trade … over Lightning. | text |

## lnaddr.js

| Text | Kind |
|---|---|
| A name has 3 to 32 characters: lowercase letters, digits, - and _. | text |
| Anyone can look this name up and pay you at it, in any amount they choose, and see the address each payment goes to. A Sequentia wallet can pay it while this wallet is closed; other wallets, while it is open. | `NAME_WORDS.tip`, text |
| Change name | `NAME_WORDS.change` |
| Choose your own | `NAME_WORDS.choose`, text |
| Confirm that you checked the mark with the recipient before sending. | `NAME_WORDS.recentNotConfirmed`, text |
| Enter an amount. | error, text |
| First payment to …. Check it with the recipient. | `NAME_WORDS.firstPay`, text |
| First payment to …. Its mark is …. Check it with the recipient. | `NAME_WORDS.firstPay`, text |
| For a wallet that can't look names up, or to pay without a connection. Each code is paid once; a new one shows when it is. | `NAME_WORDS.fullTip`, text |
| Get a name | `NAME_WORDS.getName`, text |
| Get a name other wallets can pay you at, in any amount they choose. | `NAME_WORDS.none`, text |
| Getting a name… | `NAME_WORDS.getting`, text |
| I checked this mark with the recipient | `NAME_WORDS.confirmRecent`, text |
| LNURL-pay (LUD-06, LUD-16) at this service: a payer picks the amount and this page makes the invoice on the Bitcoin ark while it is open. A Sequentia wallet paying it is given one of the signed receive codes this page leaves with the service. | `NAME_WORDS.devTip`, text |
| Lightning address | `NAME_WORDS.devLabel` |
| No wallet goes by that name. | error, text |
| No word name is free for this wallet now. Choose your own instead. | `NAME_WORDS.noWordName`, text |
| Payment to …@… | text |
| Remove name | `NAME_WORDS.remove` |
| Removing… | `NAME_WORDS.removing` |
| Saving… | `NAME_WORDS.saving` |
| Show full code | `NAME_WORDS.showFull`, text |
| Show name | `NAME_WORDS.showName` |
| Someone paying you at this name for the first time can check your mark with you. | `NAME_WORDS.yourMark`, text |
| The address answered with an invoice for another amount. | error, text |
| The address answered with an invoice for something other than this payment. | error, text |
| The address answered with an invoice that does not read. | error, text |
| The address answered with an invoice that is not for BTC. | error, text |
| The address could not be reached. Check your connection and try again. | error, text |
| The address refused the payment. | text |
| The name could not be saved. Check your connection and try again. | error, text |
| The names you have paid could not be read, so nothing was sent. | `NAME_WORDS.pinsUnreadable`, text |
| The recipient's wallet is offline. Try again when it is open. | `OFFLINE_WORDS`, text |
| This address does not take payments. | error, text |
| This address takes BTC only. | error, text |
| This address takes between … and … BTC. | error, text |
| This name gave a receive code its wallet did not sign, so nothing was sent. Ask the recipient for their full code. | `NAME_WORDS.unsigned`, text |
| This name has been registered since …. | `NAME_WORDS.registeredSince`, text |
| This name now belongs to another wallet than the one you paid before, so nothing was sent. Ask the recipient for their full code. | `NAME_WORDS.changed`, text |
| This name was registered …. Confirm it with the recipient before sending. | `NAME_WORDS.registeredRecent`, text |
| Too many lookups from your network. Try again in a minute. | `NAME_WORDS.busy`, text |
| Too many names were made from your network just now. Try again in a few minutes. | `NAME_WORDS.newBusy`, text |
| Use a word name instead | `NAME_WORDS.useWords`, text |
| Your mark is …. Someone paying you at this name for the first time can check it. | `NAME_WORDS.yourMark`, text |
| Your payment name | `NAME_WORDS.label`, text |
| Your payment name is …. You can change or remove it in Settings. | `NAME_WORDS.settingsLine`, text |
| Your wallet is locked; unlock it and try again. | error, text |
| a signed field holds a line break | error |
| no code | error |
| no phrase | error |
| not a payment name | error |
| not hex | error |
| the request names metadata of another name | error |

## lncredit.js

| Text | Kind |
|---|---|
| It has signed for it: closing the channel pays it to you, and it cannot take it back. | text |
| Your node's provider has signed for … it is to pay you. It becomes yours once | text |
| Your node's provider has signed for … it is to pay you. It becomes yours once the payment it was made for is complete. | text |
| Your node's provider owes you …, paid to you while your device was away. | text |
| Your node's provider owes you …, paid to you while your device was away. It has signed for it: closing the channel pays it to you, and it cannot take it back. | text |

## lnupgrade.js

| Text | Kind |
|---|---|
| All of them | text |
| One of them | text |
| One of them … | text |
| Your … channel from before the Lightning service's upgrade is not carried over: | text |
| Your … channel from before the Lightning service's upgrade is not carried over: your device signs no step of it. It | text |
| Your … channel from before the Lightning service's upgrade is not carried over: your device signs no step of it. It … | text |
| Your … … | text |
| Your … … channels from before the Lightning service's upgrade are not | text |
| Your … … channels from before the Lightning service's upgrade are not carried over: your device signs no step of them. | text |

## lsp-auth.js

| Text | Kind |
|---|---|
| a request is signed with at most … device keys | error |
| auth: a device key is 32 bytes of hex | error |
| auth: not a body hash | error |
| auth: not a device key | error |
| auth: not a method | error |
| auth: not a nonce | error |
| auth: not a request target | error |
| auth: not a timestamp | error |
| device_transport_pubkey must be a 33-byte compressed public key in hex | error |
| … must be a list of node keys | error |
| … must be a node key | error |

## market-view.js

| Text | Kind |
|---|---|
| Best ask | `MARKET_WORDS.ask` |
| Best bid | `MARKET_WORDS.bid` |
| Book by rail (bids · depth, asks · depth) | `MARKET_DEV_WORDS.bookByRail`, text |
| Last trade …, … ago | `MARKET_WORDS.lastTrade`, text |
| No trades in the last 24 hours | `MARKET_WORDS.noDay`, text |
| No trades in this range | `MARKET_WORDS.noRange`, text |
| No trades yet | `MARKET_WORDS.noTrades`, text |
| Nobody is buying or selling right now | `MARKET_WORDS.noBook`, text |
| Recent trades | `MARKET_WORDS.trades` |

## node-reject.js

| Text | Kind |
|---|---|
| A UTXO this transaction spends has already been spent, most likely by another payment from this wallet that it had not seen yet. Nothing was sent: refresh and try again. | text |
| A UTXO this transaction spends is already spent by a transaction still waiting for a block. Nothing was sent: wait for that one to confirm, or speed it up, then try again. | text |
| A transaction must pay its fee in exactly one asset. Nothing was sent: choose a single fee asset and try again. | text |
| An amount in this transaction is too small for the network to relay. Nothing was sent: send a larger amount. | text |
| An order on the book can only take | text |
| An order on the book can only take … | text |
| An order on the book can only take … you hold in the clear, and you hold | text |
| An order on the book can only take … you hold in the clear, and you hold … | text |
| An order on the book can only take … you hold in the clear, and you hold … … | text |
| An order on the book can only take … you hold in the clear, and you hold … … that way | text |
| An order on the book can only take … you hold in the clear, and you hold … … that way; the other … … is at blinded outputs. Send it to yourself at your usual address (Send, to your tb1 address from Receive), then place the order again. | `shortfallText()`, text |
| It spends a block reward that is not mature yet. Nothing was sent: try again once it has more confirmations. | text |
| Not enough … | text |
| Not enough …: | text |
| Not enough …: … | text |
| Not enough …: … … | text |
| Not enough …: … … short, counting the network fee when it is paid in | text |
| Not enough …: … … short, counting the network fee when it is paid in … | text |
| Not enough …: … … short, counting the network fee when it is paid in …. Lower the amount, or pay the fee in another asset. | `shortfallText()`, text |
| The asset’s supervision rules refuse this transfer. Nothing was sent: check the asset’s terms with its issuer. | text |
| The fee is too low for the network to accept, or the node does not accept that fee asset. Nothing was sent: raise the fee rate, or pay the fee in another asset, and try again. | text |
| The network is too busy to take this transaction at its fee. Nothing was sent: raise the fee rate and try again. | text |
| The network refused this because a supervised asset cannot pay the fee of a transaction that spends UTXOs held at a blinded address. Nothing was sent: pay the fee in another asset, or first send those UTXOs to your usual address, paying that fee in another asset. | text |
| The network refused this transaction, so nothing was sent. Refresh and try again; if it is refused again, the wallet’s log in the browser console has the reason. | `nodeRejectText()`, text |
| The transaction this one would replace does not allow replacement. Nothing was sent: wait for it to confirm, or speed it up with a child payment instead. | text |
| This asset is frozen by its supervisor, so it cannot move right now. Nothing was sent. | text |
| This transaction is time-locked to a later block or time, so the network does not accept it yet. Nothing was sent: try again later. | text |
| This transaction is too small for the network to relay. Nothing was sent: send a larger amount. | text |
| Too many of this wallet’s transactions are waiting in a row for a block. Nothing was sent: wait for the next block, then try again. | text |
| You need a little more | text |
| You need a little more … | text |
| You need a little more … for the network fee: | text |
| You need a little more … for the network fee: … | text |
| You need a little more … for the network fee: … … | text |
| You need a little more … for the network fee: … … short. Receive a little more | text |
| You need a little more … for the network fee: … … short. Receive a little more … | text |
| You need a little more … for the network fee: … … short. Receive a little more …, or pay the fee in another asset. | `shortfallText()`, text |

## oamp-enclave.js

| Text | Kind |
|---|---|
| OpenDAMP covenant assets are not supported by this OpenAMP enclave flow | error, text |
| enclave address does not match locally derived script | error |
| enclave asset ID does not match request | error |
| enclave clawback leaf does not match asset | error |
| enclave contract has not been verified against issuance | error |
| enclave contract hash mismatch | error |
| enclave contract issuance commitment does not derive asset ID | error |
| enclave control block does not use the NUMS internal key | error |
| enclave control block has an invalid leaf version | error |
| enclave control block has an unexpected length | error |
| enclave control block parity disagrees with derived output key | error |
| enclave issuance transaction unavailable | error |
| enclave metadata contradicts committed … | error |
| enclave policy key does not match asset | error |
| enclave script_pubkey does not match locally derived enclave script | error |
| enclave taproot tweak out of range | error |
| enclave transfer leaf does not commit to your enclave pubkey | error |
| enclave transfer leaf has an unexpected script layout | error |
| invalid clawback sibling hash | error |
| invalid committed clawback flag | error |
| invalid enclave committed contract | error |
| invalid enclave hex | error |
| invalid enclave issuer key | error |
| invalid enclave pubkey | error |
| invalid issuance hash | error |
| missing enclave address | error |
| missing enclave clawback metadata | error |
| missing or invalid enclave contract/issuance data | error |

## order-note.js

| Text | Kind |
|---|---|
| a note nonce is 12 bytes | error |
| the note key needs the private key tree | error |

## own-txs.js

| Text | Kind |
|---|---|
| an unknown confidential prefix … | error |
| invalid transaction hex | error |
| the transaction has bytes past its end | error |
| the transaction is cut short | error |
| unknown transaction flags … | error |

## pay-code.js

| Text | Kind |
|---|---|
| a receive code needs the wallet's address | error |
| the code asks for something this wallet cannot do (…) | error |
| the code has a broken escape | error |
| the code names no way to pay | error |
| the code names … twice | error |

## paylock-host.js

| Text | Kind |
|---|---|
| What you received in the last hour or so cannot back this sale yet: try again a little later. | error, text |
| Your BTC is split into too many pieces (UTXOs) for one swap. Swap a smaller amount, or join them first: open Settings, Your UTXOs, and press Consolidate UTXOs. You can swap after one Bitcoin confirmation. | text |
| Your confirmed BTC does not cover this amount and the network fee. Bitcoin you received a moment ago can be used after its first confirmation. | text |
| no UTXOs a buyer would accept | error |
| not enough confirmed BTC for the amount and the network fee | error |
| the explorer answered … | error |
| the explorer does not know … | error |
| the signed transaction does not hold the lock | error |
| the tip height is unreadable | error |
| this browser did not store the swap | error |

## paylock-recover.js

| Text | Kind |
|---|---|
| the note key needs the private key tree | error |

## paylock-view.js

| Text | Kind |
|---|---|
| Bitcoin network fee | text |
| Bought … with BTC | text |
| Buy … with BTC | text |
| Buying … for … | text |
| Confirm: pay … | text |
| Confirm: sell … | text |
| Found again from your recovery phrase. | text |
| If the buyer doesn't pay, your asset comes back in about two hours. Open the wallet then. | text |
| Keep this page open for a minute or two, until your payment is sent. If it closes before that, nothing was paid: open the wallet again within half an hour and the swap goes on by itself. | text |
| Keep this page open until your payment is sent. | text |
| Once you confirm, the seller locks the asset for you and the swap can't be cancelled. | text |
| Once you confirm, your asset is locked for the buyer and the swap can't be cancelled. | text |
| Purchase of … | text |
| Purchase of … not made: nothing paid | text |
| Purchase of …: paid after the deadline | text |
| Sale of … | text |
| Sale of … not paid: asset returned | text |
| Sell … for BTC | text |
| Selling … for … | text |
| Sequentia network fee | text |
| The asset arrives after one Bitcoin block, usually about 10 minutes. | text |
| This price is held for you for …:…. | `left.textContent`, text |
| You are paid after one Bitcoin block, usually about 10 minutes. The bitcoin moves to your balance while the wallet is open. | text |
| You can close the wallet. | text |
| You can close the wallet. For extra safety, open it again within an hour to check that the asset arrived. | text |
| You can close the wallet. Open it again later to bring in the bitcoin, or your asset if nobody pays. | text |

## paylock.js

| Text | Kind |
|---|---|
| Asset locked. Waiting for the buyer's payment to confirm | status, text |
| Checking the seller's lock. This takes about a minute | text |
| Locking your asset | status, text |
| Looking for the seller's lock on the chain | status, text |
| Nobody paid. Your asset comes back about an hour after the deadline | status, text |
| Nobody paid: your asset is back in your wallet | text |
| Paid. Collecting the asset | status, text |
| Paid. Moving the bitcoin to your wallet | status, text |
| Payment sent. Waiting for a Bitcoin block | status, text |
| Preparing your payment: | text |
| Preparing your payment: … | text |
| Preparing your payment: …. Trying again | text |
| Reaching the service that completes the swap | status, text |
| Sending your payment | text |
| Swap complete: the asset is in your wallet | text |
| Swap complete: the bitcoin is in your wallet | text |
| Terms didn't match the offer: | text |
| Terms didn't match the offer: … | error, text |
| The asset arrived. Waiting for it to be final | status, text |
| The bitcoin is in your wallet | status, text |
| The maker could not lock the asset - nothing was spent. | error, text |
| The maker never locked the asset - nothing was spent. | error, text |
| The offer's deadline passed while you were deciding - nothing was spent. | error, text |
| The payment confirmed after the deadline | status, text |
| The payment confirmed after the deadline, so it did not buy the asset. Only the seller can return it | text |
| The payment did not confirm in time, so your wallet took it back. Only the network fee was spent | text |
| The payment did not confirm in time. Taking it back | status, text |
| The payment left Bitcoin's chain | status, text |
| The purchase was not made: | text |
| The purchase was not made: … | text |
| The purchase was not made: …. Nothing was spent. | error, text |
| The swap did not go through. Nothing was paid | text |
| The swap was not confirmed in time. | error, text |
| Too close to the deadline to pay - nothing was spent. | error, text |
| Waiting for the seller to lock the asset | status, text |
| no completion service took the refund: no answer | error |
| no terms | `termsRefusal()` |
| taker cancelled before committing | told to the other side |
| the buyer did not pay | told to the other side |
| the completion service answered … | error |
| the deadline is too close | told to the other side |
| the deadline … is more than … blocks above Bitcoin's tip … | `termsRefusal()` |
| the deadline … leaves no time to pay from Bitcoin's tip … | `termsRefusal()` |
| the floor … is not below Bitcoin's tip … | `termsRefusal()` |
| the lock stopped being payable: … | error |
| the refund must open at the deadline | `termsRefusal()` |
| the seller could not lock the asset | told to the other side |
| the taker took too long | told to the other side |
| the terms are not those of the offer | `termsRefusal()` |
| the terms carry a fee pot, which this wallet does not use | `termsRefusal()` |
| the terms do not name this wallet's keys | `termsRefusal()` |
| the terms name one key for both sides | `termsRefusal()` |
| the terms' … is not a usable number | `termsRefusal()` |
| too close to the deadline to pay | error |

## pending-sends.js

| Text | Kind |
|---|---|
| Pending payment storage blocked | text |
| Pending payment storage failed | text |
| Pending payment storage open timed out | text |
| Pending payment storage transaction timed out | text |

## problem-report.js

| Text | Kind |
|---|---|
| Also send my address | `REPORT_WORDS.addressesBox`, text |
| Describe what happened. | `REPORT_WORDS.needDescription`, text |
| Emissio account code (optional) | `REPORT_WORDS.codeLabel`, text |
| If it is accepted, it is credited to your Emissio account. | `REPORT_WORDS.credited`, text |
| Paste it to be credited if the report is accepted. | `REPORT_WORDS.codeHint`, text |
| Report a problem | `REPORT_WORDS.title`, text |
| Report sent. Its number is #…. Thank you. | `REPORT_WORDS.sent`, text |
| Report sent. Thank you. | `REPORT_WORDS.sent`, text |
| Send report | `REPORT_WORDS.send` |
| Sending… | `REPORT_WORDS.sending` |
| Tell us what went wrong. Reports help fix the testnet before more people use it. | `REPORT_WORDS.intro`, text |
| That account code was not found, so the report was sent without it. | `REPORT_WORDS.codeUnknown`, text |
| The report could not be sent. Check your connection and try again. | `REPORT_WORDS.failed`, text |
| The report includes this wallet's version, its mode and its recent errors. It never includes your recovery phrase or your keys. | `REPORT_WORDS.includes`, text |
| This address will be sent: | `REPORT_WORDS.addressesWill`, text |
| This looks like your recovery phrase. Never share it with anyone: remove it, then send again. | `REPORT_WORDS.phrase`, text |
| This report is too long. Shorten it, then send again. | `REPORT_WORDS.tooLarge`, text |
| This report was already sent. | `REPORT_WORDS.already`, text |
| Too many reports from here. Try again later. | `REPORT_WORDS.tooMany`, text |
| What happened? | `REPORT_WORDS.descriptionLabel` |
| What will be sent | `REPORT_WORDS.preview`, text |
| What you did, what you expected, and what happened instead. | `REPORT_WORDS.descriptionHint`, text |

## pset-scope.js

| Text | Kind |
|---|---|
| A hidden payment to this wallet is not counted: whoever built this transaction can make it one this wallet can never read or spend. | `SCOPE_WORDS.hidden`, text |
| Another coin in this transaction creates | text |
| Another coin in this transaction creates … | text |
| Another coin in this transaction creates …; none of yours are used for it. | `SCOPE_WORDS.issues`, text |
| It cannot be confirmed until after | text |
| It cannot be confirmed until after block | text |
| It cannot be confirmed until after block … | text |
| It cannot be confirmed until after block …. | `SCOPE_WORDS.lockHeight`, text |
| It cannot be confirmed until after … | text |
| It cannot be confirmed until after …. | `SCOPE_WORDS.lockUntil`, text |
| It stays valid until this coin is spent: to cancel the order, send all | text |
| It stays valid until this coin is spent: to cancel the order, send all your … | text |
| It stays valid until this coin is spent: to cancel the order, send all your … to yourself, which spends this coin too. | `SCOPE_WORDS.staysValid`, text |
| Network fee | `SCOPE_WORDS.fee` |
| The one payment it covers | `SCOPE_WORDS.payment`, text |
| This transaction cannot confirm until | text |
| This transaction cannot confirm until about | text |
| This transaction cannot confirm until about … | text |
| This transaction cannot confirm until about … after your coin of | text |
| This transaction cannot confirm until about … after your coin of … | text |
| This transaction cannot confirm until about … after your coin of … confirmed. | `SCOPE_WORDS.lockTime`, text |
| This transaction cannot confirm until … | text |
| This transaction cannot confirm until … block | text |
| This transaction cannot confirm until … block after your coin of | text |
| This transaction cannot confirm until … block after your coin of … | text |
| This transaction cannot confirm until … block after your coin of … confirmed. | `SCOPE_WORDS.lockBlocks`, text |
| What you send and receive here counts only what all of your signatures cover. | `SCOPE_WORDS.counts`, text |
| You receive | `SCOPE_WORDS.youReceive` |
| You send | `SCOPE_WORDS.youSend` |
| Your coin it spends | `SCOPE_WORDS.coin`, text |
| Your signature | `SCOPE_WORDS.signature` |
| a hidden amount (amount and asset cannot be read) | `SCOPE_WORDS.hiddenAmount` |
| allowSighash: "…" covers no output, and this wallet never signs it | `refusalWords()` |
| allowSighash: "…" is not a hash type name (all, single, all\|anyonecanpay, single\|anyonecanpay) | `refusalWords()` |
| an asset this wallet has no name for (……) | `SCOPE_WORDS.unnamedAsset` |
| covers every coin in the transaction but only this one payment. The other payments can still change after you sign. | `scopeWords()` |
| covers every payment but only this coin. Other coins can be added to the transaction or taken out after you sign. | `scopeWords()` |
| covers only this coin and this one payment. Everything else in the transaction can still change after you sign: other coins and payments can be added, removed or replaced. | `scopeWords()` |
| data record (no coins) | `SCOPE_WORDS.dataRecord` |
| input … claims this wallet's coin is a peg-in; it signs nothing | `refusalWords()` |
| input … describes this wallet's coin differently from the coin the wallet holds; it signs nothing | `refusalWords()` |
| input … spends a coin of this wallet that it does not hold unspent; it signs only coins it holds | `refusalWords()` |
| input … would issue an asset with this wallet's coin; this wallet does not sign that for a site | `refusalWords()` |
| network fee | `SCOPE_WORDS.feePayment` |
| none: this transaction pays no network fee | `SCOPE_WORDS.feeNone` |
| not covered by your signature: whoever completes the transaction sets it | `SCOPE_WORDS.feeFree` |
| output … is a network fee whose amount this wallet cannot read; it signs nothing | `refusalWords()` |
| the transaction is not the one shown; nothing was signed | `refusalWords()` |
| this wallet could not sign every coin it showed; nothing was signed | `refusalWords()` |
| this wallet holds none of the inputs in that transaction | `refusalWords()` |
| to an address this wallet cannot read | `SCOPE_WORDS.toUnreadable` |
| to an unspendable data record (cannot be spent) | `SCOPE_WORDS.toUnspendable` |
| to this wallet | `SCOPE_WORDS.toYou` |
| … (the rangeproof flag), which this wallet does not sign with | `refusalWords()` |
| … for the whole transaction; none of it comes out of your balance | `SCOPE_WORDS.feeOfOther` |
| … for the whole transaction; what your coins pay of it comes out of what you receive (You receive is already net of it) | `SCOPE_WORDS.feeOfReceive` |
| … for the whole transaction; what your coins pay of it is in You send | `SCOPE_WORDS.feeOf` |
| … in the one payment your signature covers; whoever completes the transaction can add more | `SCOPE_WORDS.feeInPayment` |
| … of the smallest units of an asset this wallet cannot read | `SCOPE_WORDS.unreadableAssetAmount` |
| … of the smallest units of an asset this wallet has no name for (……) | `SCOPE_WORDS.unnamed` |
| …, and the transaction has no output …: the signature would cover no output; this wallet never signs that | `refusalWords()` |
| …, which the site did not declare (allowSighash: "…") | `refusalWords()` |
| …, which this wallet does not sign with | `refusalWords()` |
| …: it would cover none of the outputs, so anyone could send the coin anywhere; this wallet never signs that | `refusalWords()` |

## receive-fee.js

| Text | Kind |
|---|---|
| Ark Lightning receive fee unavailable. The fee is deducted from the amount sent. | `receiveFeeText()`, text |
| Expected net: … BTC. Ark Lightning receive fee: … BTC (deducted). | `receiveFeeText()`, text |
| invalid quote | error |
| missing quote | error |

## restricted-host.js

| Text | Kind |
|---|---|
| …:… is not an explicit UTXO | error |
| …:… is spent | error |

## restricted-trade.js

| Text | Kind |
|---|---|
| Bitcoin buys …, and … buys …. Get … first, then trade it for …. | `RESTRICTED_WORDS.btcVia`, text |
| Copy your approval code | `RESTRICTED_WORDS.copyCode`, text |
| No one is buying … right now. Check back later. | `RESTRICTED_WORDS.noneBuying`, text |
| No one is selling … right now. Check back later. | `RESTRICTED_WORDS.noneSelling`, text |
| Only approved holders can hold …. Ask its issuer to approve this wallet and give them your approval code. | `RESTRICTED_WORDS.approvalUnnamed`, text |
| Only holders approved by … can hold …. Ask them to approve this wallet, then come back to buy. | `RESTRICTED_WORDS.approvalNamed`, text |
| Open …'s page | `RESTRICTED_WORDS.openPage`, text |
| Part of this … is still vesting, until about …. Try a smaller amount, or come back then. | `RESTRICTED_WORDS.waits.vesting`, text |
| Part of this … is still vesting. Try a smaller amount, or come back later. | `RESTRICTED_WORDS.waits.vesting`, text |
| Pay with … | `RESTRICTED_WORDS.payWith`, text |
| Takes about … minutes, as what you pay is first moved to where this trade is made. Keep this page open. | `RESTRICTED_WORDS.takes`, text |
| That is more of this asset than can change hands today: try a smaller amount, or come back later. | `RESTRICTED_WORDS.waits.velocity`, text |
| That is more than this asset allows in one trade: try a smaller amount. | `RESTRICTED_WORDS.waits.limit`, text |
| The seller cannot sell this asset right now. Try another offer, or come back later. | `RESTRICTED_WORDS.sellerHeld`, text |
| This wallet can receive … from a later date, as its issuer set. | `RESTRICTED_WORDS.waits.receive_window`, text |
| This wallet can receive … from about …, as its issuer set. | `RESTRICTED_WORDS.waits.receive_window`, text |
| This wallet is not approved for this asset at the moment. | `RESTRICTED_WORDS.reasons.category_denied`, text |
| This wallet is not yet approved for this asset. | `RESTRICTED_WORDS.reasons.category`, `RESTRICTED_WORDS.reasons.not_whitelisted`, text |
| This wallet is not yet known to this asset's issuer. | `RESTRICTED_WORDS.reasons.unregistered`, text |
| This wallet is paused for this asset by its issuer. | `RESTRICTED_WORDS.reasons.frozen`, text |
| UTXO …:… is not … | error, text |
| You also get …. | `RESTRICTED_WORDS.viaKeep`, text |
| Your bitcoin bought …. It buys … by itself as soon as an offer allows; until then the … is yours. | `RESTRICTED_WORDS.viaWaiting`, text |
| Your bitcoin bought …. It buys … once its issuer approves this wallet; until then the … is yours. | `RESTRICTED_WORDS.viaApproval`, text |
| Your bitcoin bought …; it is yours to trade or send. | `RESTRICTED_WORDS.viaHeld`, text |
| a fill below the order's least lot … | error |
| a fill of … of … | error |
| a remainder below the order's least lot … | error |
| the UTXOs hold … of …, … of … | error |
| the UTXOs hold … of …, … of …, … of the fee … | error |
| the asset is not one its policy server co-signs | error |
| the enclave policy key disagrees with the verified asset | error |
| the fee is never paid in the restricted asset | error |
| the fee is paid in an asset other than the one bought | error |
| the fee is paid in an asset other than the one sold | error |
| the maker named a UTXO of ours | error |
| the maker named no change script | error |
| the maker signed another transaction | error |
| the maker's UTXOs are not its enclave's | error |
| the maker's UTXOs are not the price's asset | error |
| the maker's UTXOs include ours | told to the other side |
| the maker's signatures have already expired | error |
| the offer's policy key is not the one its policy server lists | error |
| the order holds another asset | error |
| the order's UTXO is not at the script its terms build | error |
| the order's policy key is not the one its policy server lists | error |
| the policy server lists no policy key for the asset | error |
| the policy server named another transaction (…); the trade … is followed | error |
| the policy server named no transaction; the trade … is followed | error |
| the wallet holds less of the asset than the trade | error |
| … buys …, and … buys bitcoin. Trade … for … first, then … for bitcoin. | `RESTRICTED_WORDS.btcViaSell` |
| … can change hands from about …, as its issuer set. | `RESTRICTED_WORDS.waits.lockin` |
| … cannot change hands yet: its issuer set a date from which it can. | `RESTRICTED_WORDS.waits.lockin` |
| … has as many holders as its issuer allows right now. Come back later. | `RESTRICTED_WORDS.waits.holder_cap` |
| … is bought with …. Choose one to pay with; paying with bitcoin directly comes with a network upgrade. | `RESTRICTED_WORDS.btcOther` |
| … is sold for …. Choose what to get; getting bitcoin directly comes with a network upgrade. | `RESTRICTED_WORDS.btcOtherSell` |
| …'s issuer does not allow this trade right now. Come back later. | `RESTRICTED_WORDS.waits.other` |

## rewards.js

| Text | Kind |
|---|---|
| Converting… | `decisionText()` |

## sbtc.js

| Text | Kind |
|---|---|
| SBTC bridge HTTP | text |
| SBTC bridge HTTP … | error, text |
| bridge returned no SBTC address | error |
| bridge returned no deposit address | error |
| peg-in needs a Sequentia recipient address | error |
| peg-out needs a Bitcoin destination address | error |

## seqln.js

| Text | Kind |
|---|---|
| HTTP … — … | text |
| Instant and final · pure Lightning, nothing on-chain, no Bitcoin-reorg risk. | text |
| LSP returned no deposit address | error, text |
| Lost connection while opening the channel. It may still be completing on the server — reopen the wallet to resume. | text |
| Lost connection while the channel confirms. Its funding is on chain; reopen the wallet to see it open. | text |
| approveCloseDestination: a node key and a script in hex are required | error |
| channel open failed | error |
| channel open timed out | error |
| connectDevice: node must be 'asset' or 'btc' | error |
| connectProvisioned: a node key or a 32-byte-hex assetId is required | error |
| fundChannel: a sendOnchain hook is required (the wallet signs the deposit) | error |
| fundChannel: chain must be 'btc' or 'seq' | error |
| fundChannelDirect: a fund hook is required (the wallet builds and signs the funding) | error |
| provisionAndConnect: deriveIdentity(assetId) is required | error |
| the Lightning service named no funding address | error |
| the Lightning service named no funding txid | error |
| the request timed out - nothing of yours was committed | error |
| waitNodeReady: a node key is required | error |
| your Lightning node is still preparing (booting + syncing); try again in a moment | error |
| your device signer for that Lightning node is not running | error |

## seqob.js

| Text | Kind |
|---|---|
| Building your half of the swap… | status, text |
| HTTP … | error |
| Opening lift… | status |
| Sent to the maker; awaiting co-sign… | status, text |
| Signing and broadcasting… | status, text |
| bad DER | error |
| bad DER r | error |
| bad DER s | error |
| ciphertext too short | error |
| maker did not answer: the other side did not co-sign in time, and this wallet signed nothing, so nothing was traded | error |
| maker refused: the maker could not co-sign this lift; this wallet signed nothing, so nothing was traded | error |
| maker: … | error |
| negative varint | error |
| no co-signed swap returned by the maker | error |
| odd hex length | error |
| offer missing maker_pubkey/offer_id | error |
| relay did not accept the lift | error |
| relay returned a mismatched maker key (possible MITM); aborting | error |
| relay: … | error |
| unknown time_in_force … | error |
| unsupported wiretype … | error |

## signmessage.js

| Text | Kind |
|---|---|
| Bitcoin Signed Message: | text |
| message too long to sign | error |

## site-orders.js

| Text | Kind |
|---|---|
| An order against BTC trades at once and never rests on the book. Nothing was placed. | `SITE_WORDS.neverRests`, text |
| Asked by | `SITE_WORDS.askedBy` |
| No one confirmed a price for this within … seconds. Nothing has moved. | `SITE_WORDS.noFirmOffer`, text |
| Nobody offers … for … at this moment. It is usually offered again within a few minutes. Nothing has moved. | `SITE_WORDS.offeredSoon`, text |
| Not enough … is ready to place this order yet: what arrived recently is ready once it settles. Nothing moved. | `SITE_WORDS.notReady`, text |
| Nothing on the book meets that price right now. | `SITE_WORDS.priceNotMet`, text |
| Nothing on the book meets your price now, so the order rests on the book at your price: anyone can fill it, all or in parts, while your wallet is closed. What it is paid arrives in your wallet. | `SITE_WORDS.restText`, text |
| One trade, at the best price the book offers now. | `SITE_WORDS.tradeText`, text |
| Place an order? | `SITE_WORDS.restTitle`, text |
| Smallest part filled | `SITE_WORDS.smallest`, text |
| Take back what is left of your order? | `SITE_WORDS.takeBackTitle`, text |
| The order comes off the book and what is left of it returns to your wallet. | `SITE_WORDS.takeBackText`, text |
| The price moved before this was sent: it is now … for …. Nothing has moved. | `SITE_WORDS.priceMoved`, text |
| The smallest fill is more than the order. Nothing was placed. | `SITE_WORDS.minFillTooBig`, text |
| This order could not be placed. Nothing moved. | `SITE_WORDS.cannotRest`, text |
| This order would trade at once. Nothing was placed. | `SITE_WORDS.wouldTrade`, text |
| This review is no longer current. Nothing has moved. | `SITE_WORDS.lapsed`, text |
| What is left can be taken back from | `SITE_WORDS.takeBack`, text |
| You sell | `SITE_WORDS.youSell` |
| Your wallet was finishing something it started and could not price this within … seconds. Nothing has moved. | `SITE_WORDS.walletBusy`, text |
| a limit order needs a price: quote atoms per whole base unit | error |
| amount must be a positive number of base atoms | error |
| base and quote must differ | error |
| base must be a 32-byte hex asset id | error |
| min_fill must be a positive number of base atoms | error |
| no such order of this site | error |
| post_only and rest: false cannot be asked together: one only rests, the other never does | error |
| post_only must be true or false | error |
| quote must be a 32-byte hex asset id or 'BTC' | error |
| rest must be true or false | error |
| side must be 'buy' or 'sell' | error |
| take_back_after must be whole seconds from … (an hour) to … (a week) | error |
| this order can be taken back from …; until then it stays on the book for anyone to fill at your price | `SITE_WORDS.notYet` |
| type must be 'market' or 'limit' | error |
| …: options of a limit order | error |

## speed-up.js

| Text | Kind |
|---|---|
| Nothing in this transaction is this wallet's to speed it up with. | error, text |
| Taking longer than usual. | `SPEED_WORDS.cannot`, text |
| Taking longer than usual: the wallet paid a little more to speed it up. | `SPEED_WORDS.spedUp`, text |
| This wallet holds too little BTC to speed this up. | error, text |

## stake-records.js

| Text | Kind |
|---|---|
| A step with a pool is already waiting for the network, or this wallet is in a pool now. | text |
| A step with a pool is already waiting for the network, or this wallet is in a pool now. Nothing was sent. | `STEP_WAITS`, text |
| At today’s network fees, leaving this pool costs more than the membership holds. | text |
| At today’s network fees, leaving this pool costs more than the membership holds. Your stake is not affected and can still be taken back; the membership can be left once fees are lower. | text |
| Leave this pool, then join the other one. | text |
| Moving now would leave too little with this pool to pay for a move after it. | text |
| Moving now would leave too little with this pool to pay for a move after it. Leave this pool, then join the other one. | text |
| Nothing moved; your funds are where they were. Open the step again to see today’s figures. | text |
| Nothing was sent. | text |
| Nothing was sent. Here it is again with today’s figures. | text |
| Pick a pool above, or paste a pool’s key. | text |
| Something changed since this was shown: the network’s fee, or a UTXO it uses. | text |
| Something changed since this was shown: the network’s fee, or a UTXO it uses. Nothing was sent. Here it is again with today’s figures. | text |
| The network did not take this step. Nothing moved; your funds are where they were. | text |
| The network did not take this step. Nothing moved; your funds are where they were. Try again in a few minutes. | text |
| The network did not take this step: its fee is less than the network asks for today. | text |
| The network did not take this step: its fee is less than the network asks for today. Nothing moved; your funds are where they were. Open the step again to see today’s figures. | text |
| This wallet’s staking history is too long to read here. | text |
| Today’s network fees have not been read yet, so nothing was built. Nothing was done. | text |
| Try again in a few minutes. | text |
| Your stake is not affected and can still be taken back; the membership can be left once fees are lower. | text |
| a UTXO in the explorer’s list has an invalid txid | error |
| a UTXO in the explorer’s list has no confirmed status | error |
| a UTXO in the explorer’s list has no value | error |
| a UTXO in the explorer’s list has no vout | error |
| a UTXO in the explorer’s list is not an object | error |
| a confirmed UTXO in the explorer’s list has no block height | error |
| a delegation output has an unreadable value | error |
| a history page with no transaction in a block | error |
| a payment to the staking address this wallet has not read yet | error |
| a spender not corroborated | error |
| a spent delegation output has an unreadable value | error |
| a transaction in a block with no height | error |
| a transaction in the history has no valid id | error |
| a transaction with no readable status | error |
| a waiting record the explorer does not hold | error |
| controller must be a 33-byte compressed public key | error |
| could not read the chain tip, and a staking transaction is signed for the height it enters at; try again in a moment | error |
| could not read which network the wallet is connected to; try again in a moment | error |
| explorer /delegation gave no response | error |
| explorer /delegation/…: HTTP … | error |
| explorer /scripthash/…/utxo: HTTP … | error |
| explorer /tx/…/hex: HTTP … | error |
| explorer /tx/…/outspend/…: HTTP … | error |
| explorer /tx/…: HTTP … | error |
| explorer …: HTTP … | error |
| history page anchor … changed block | error |
| history page anchor … moved out of its block | error |
| history page anchor … vanished | error |
| invalid transaction id | error |
| no answer for a UTXO this join spends | error |
| not a transaction | error |
| that is your own staking key; delegating to yourself is what already happens with no pool at all | error |
| the UTXO set aside for joining holds more than the record and its fee | error |
| the chain is crossing the height where staking signatures change; try again in a minute | error |
| the chain tip changed across history pages | error |
| the explorer named spender … for …:… but returned 404 | error |
| the explorer names no spender of …:… | error |
| the explorer’s UTXO list and its transaction disagree | error |
| the explorer’s UTXO list is not a list | error |
| the explorer’s answer for … is not that transaction | error |
| the explorer’s answer for …:… says nothing of its spender | error |
| the explorer’s delegation answer has an invalid signer key | error |
| the explorer’s delegation answer has an unreadable age | error |
| the explorer’s delegation answer has no signer field | error |
| the explorer’s delegation answer has no tip | error |
| the explorer’s delegation answer has no tip hash | error |
| the explorer’s delegation answer has no tip height | error |
| the explorer’s delegation answer is not an object | error |
| the explorer’s delegation answer is not for … | error |
| the explorer’s delegation map and its index disagree at block … | error |
| the explorer’s delegation map names a replaced block | error |
| the explorer’s history and its transaction disagree | error |
| the explorer’s history is not a list | error |
| the explorer’s spend chain loops at … | error |
| the explorer’s tip hash is invalid | error |
| the explorer’s tip height is invalid | error |
| the explorer’s tip height is not a number | error |
| the staking address has too many transactions waiting to read them all | error |
| the transaction named as the spender does not spend …:… | error |
| the wallet built a … signature where the chain wants …; refusing to broadcast it | error |
| the wallet is connected to a different network than the one it signs for; reload the page | error |
| this stake cannot be claimed yet | error |
| this stake cannot be unbonded yet | error |
| this wallet build cannot sign for staking pools any more; reload the page to update it | error |
| transaction ends early | error |
| transaction has trailing bytes | error |
| waiting history saturated | error |
| what this join would put with the pool could not pay for leaving it; nothing was sent | error |
| you are already delegating to that pool | error |
| your last delegation change has not confirmed yet; wait for it | error |

## stake-words.js

| Text | Kind |
|---|---|
| A join of this wallet is still waiting for the network: once you leave, it puts this wallet in …. | `STAKE_WORDS.leaveWaiting`, text |
| A join started by an earlier version of this wallet did not finish. Nothing more was sent, and your balance | text |
| A join started by an earlier version of this wallet did not finish. Nothing more was sent, and your balance shows what this wallet holds. | `STAKE_WORDS.noticeEarlier`, text |
| A leave waiting for the network can be sped up, not replaced. Nothing was done. | `STAKE_WORDS.leaveNoReplace`, text |
| A pool makes blocks with your stake, so a stake too small to make blocks often, or a wallet you would rather | text |
| A pool makes blocks with your stake, so a stake too small to make blocks often, or a wallet you would rather keep closed, still earns. Your stake never moves and the pool can never spend it: it may only make blocks with your | text |
| A pool makes blocks with your stake, so a stake too small to make blocks often, or a wallet you would rather keep closed, still earns. Your stake never moves and the pool can never spend it: it may only make blocks with your stake. Leaving the pool returns what the membership holds, less a network fee, and needs no one’s permission. | `STAKE_WORDS.poolCard`, text |
| A step with a pool, waiting for the network. Nothing here can change it: the Stake tab shows where it stands. | `STAKE_WORDS.rowStakeStep`, text |
| At today’s network fees, leaving this pool costs more than the membership holds. Your stake is not | text |
| At today’s network fees, leaving this pool costs more than the membership holds. Your stake is not affected and can still be taken back; the membership can be left once fees are lower. | `STAKE_WORDS.leaveUnaffordable`, text |
| Choose another pool | `STAKE_WORDS.chooseAnother`, text |
| Comes back to this wallet | `STAKE_WORDS.rowBack`, text |
| Could not check for joins waiting from another device: if one is waiting, it could still put this wallet in another pool once you leave. | `STAKE_WORDS.leaveWaitingUnchecked`, text |
| Could not read this wallet’s UTXOs just now, so nothing was opened. Try again in a moment. | `STAKE_WORDS.coinsNotRead`, text |
| Could not read where this wallet stands. | `STAKE_WORDS.couldNotRead`, text |
| Has promised to pay nothing: it keeps what its blocks earn. | text |
| In a pool: your stake makes blocks through the pool below. Your stake has not moved. | `STAKE_WORDS.inPool`, text |
| It stops counting as stake once this confirms, and is ready to return to this wallet about two weeks | text |
| It stops counting as stake once this confirms, and is ready to return to this wallet about two weeks (2,016 Bitcoin blocks) later. The network fee is taken from it. | `STAKE_WORDS.takeBackThen`, text |
| Its size | `STAKE_WORDS.rowPoolSize` |
| Join again | `STAKE_WORDS.joinAgain` |
| Join …? | `STAKE_WORDS.joinTitle` |
| Joining the pool: | `STAKE_WORDS.joiningToast`, text |
| Joining …: waiting for a block. | `STAKE_WORDS.joinHeld`, text |
| Kept with the pool | `STAKE_WORDS.rowKept`, text |
| Leave again | `STAKE_WORDS.leaveAgain` |
| Leave this pool? | `STAKE_WORDS.leaveTitle`, text |
| Leaving the pool: | `STAKE_WORDS.leaving`, text |
| Locks this tSEQ in a stake that only this wallet can spend. Once its lock has passed you can take it back, | text |
| Locks this tSEQ in a stake that only this wallet can spend. Once its lock has passed you can take it back, and about two weeks later return it to this wallet. | `STAKE_WORDS.stakeWhat`, text |
| Move again | `STAKE_WORDS.moveAgain` |
| Move to …? | `STAKE_WORDS.moveTitle`, text |
| Moving to the new pool: | `STAKE_WORDS.moving`, text |
| Network fee | `STAKE_WORDS.rowFee` |
| Network fees | `STAKE_WORDS.rowFees` |
| No answer came from the network, so this wallet cannot tell yet whether this step went out. | text |
| No answer came from the network, so this wallet cannot tell yet whether this step went out. This screen shows where you stand. | `STAKE_WORDS.noAnswer`, text |
| Not enough tSEQ for this join and its fee: at least … tSEQ short. | `STAKE_WORDS.joinShort`, text |
| Not ready yet: it can return to this wallet in a few minutes. Try again then. | `STAKE_WORDS.returnNotYet`, text |
| Pays a fixed address it chose; nothing obliges it to share with you. | text |
| Pays each member its share of every block, less …. | text |
| Pays one member per block, drawn by stake: your share over time, in occasional lumps, less …. | text |
| Reading today’s network fees. Joining, moving, leaving and taking back wait until they are read. | `STAKE_WORDS.ratesReading`, text |
| Return to wallet | `STAKE_WORDS.returnToWallet`, text |
| Return … to your wallet? | `STAKE_WORDS.returnTitle`, text |
| Returning to this wallet · waiting for the network to confirm it | `STAKE_WORDS.returning`, text |
| Returning to your wallet: | `STAKE_WORDS.returnSent`, text |
| Send all my tSEQ to myself | `STAKE_WORDS.sendAllToSelf`, text |
| Some of the tSEQ this join needs is in confidential UTXOs, which a join cannot spend. Send all of your | text |
| Some of the tSEQ this join needs is in confidential UTXOs, which a join cannot spend. Send all of your tSEQ to yourself, then try again once that payment is in a block. | `STAKE_WORDS.joinCoinsConfidential`, text |
| Some of the tSEQ this join needs is not in a block yet: try again once it is, in about a minute. | `STAKE_WORDS.joinCoinsArriving`, text |
| Something changed since this was shown, and that step cannot be offered now. Nothing was sent. | `STAKE_WORDS.stepGone`, text |
| Staked from this wallet. Once a stake’s lock has passed, Take back stops it counting as stake at once, | text |
| Staked from this wallet. Once a stake’s lock has passed, Take back stops it counting as stake at once, and about two weeks later (2,016 Bitcoin blocks) Return to wallet puts it back in your balance. | `STAKE_WORDS.note`, text |
| Staking is not available in this build of the wallet. Reload the page, or update this wallet. | `STAKE_WORDS.notInThisBuild`, text |
| Take back | `STAKE_WORDS.takeBack` |
| Take back …? | `STAKE_WORDS.takeBackTitle`, text |
| Taken back · ready to return to this wallet | `STAKE_WORDS.ready`, text |
| Taking back · ready to return to this wallet after Bitcoin block … | text |
| Taking back · ready to return to this wallet after Bitcoin block … (… blocks to go, about … days) | `STAKE_WORDS.takingBack`, text |
| Taking back · waiting for the network to confirm it | `STAKE_WORDS.takingBackSent`, text |
| Taking back: | `STAKE_WORDS.takeBackSent` |
| The network did not take this …: …. | `STAKE_WORDS.notTaken`, text |
| The network has not shown this join. You can join again: only one of the two can go through. | `STAKE_WORDS.joinUnseen`, text |
| The network has not shown this …. | `STAKE_WORDS.stepUnseen`, text |
| The network is already holding an earlier step from this wallet that uses these UTXOs. This screen shows | text |
| The network is already holding an earlier step from this wallet that uses these UTXOs. This screen shows where you stand once it reaches a block. | `STAKE_WORDS.earlierHeld`, text |
| The payment for this join is in a block, the join itself is not. You can join again: only one of the two can go through. | `STAKE_WORDS.joinPaid`, text |
| The payment for this join is waiting for a block, and the network has not shown the join itself. You can join again: | text |
| The payment for this join is waiting for a block, and the network has not shown the join itself. You can join again: only one of the two can go through. | `STAKE_WORDS.joinPayHeld`, text |
| Then taking it back | `STAKE_WORDS.thenRow`, text |
| This browser did not let the wallet save what it read about your pool steps. What you see is right; | text |
| This browser did not let the wallet save what it read about your pool steps. What you see is right; it is saved at the next reading. | `STAKE_WORDS.notSaved`, text |
| This join did not go through: its UTXOs were used by another payment from this wallet. | `STAKE_WORDS.joinUsed`, text |
| This join was not included in time. You can join again. | `STAKE_WORDS.joinLate`, text |
| This join would not spend the same UTXOs as the earlier one, so the earlier one could still go | text |
| This join would not spend the same UTXOs as the earlier one, so the earlier one could still go through later. Nothing was sent. | `STAKE_WORDS.joinNotFamily`, text |
| This needs its fee paid in tSEQ, which this wallet cannot do just now. Nothing was sent. | `STAKE_WORDS.sendAllNoFee`, text |
| This pool has announced a change to what it pays, from about … (in … blocks): | text |
| This pool has announced a change to what it pays, from about … (in … blocks): … If you do not accept it, leave the pool before then. | `STAKE_WORDS.policyChange`, text |
| This pool has made far fewer blocks than its stake is owed. While that lasts, your stake earns you little through it. | `STAKE_WORDS.lowReliability`, text |
| This pool is not on the pool list right now, so what it has committed to pay cannot be shown. | `STAKE_WORDS.notOnBoard`, text |
| This pool shares what it earns in a pot on the chain that anyone can pay out. If you leave before | text |
| This pool shares what it earns in a pot on the chain that anyone can pay out. If you leave before your share is paid out, you give it up: have it paid out first. | `STAKE_WORDS.potWarning`, text |
| This puts it back in your balance, where it can be spent. The network fee is taken from it. | `STAKE_WORDS.returnThen`, text |
| This screen shows where you stand. | text |
| This step could not be noted in this browser, so nothing was sent. | `STAKE_WORDS.noteFailed`, text |
| Today’s network fees could not be read, so joining, moving, leaving and taking back wait. Nothing was done. | `STAKE_WORDS.ratesFailed`, text |
| Try again | `STAKE_WORDS.tryAgain` |
| Two earlier joins of this wallet are still waiting, and a new join cannot be built from the UTXOs of | text |
| Two earlier joins of this wallet are still waiting, and a new join cannot be built from the UTXOs of both. Send all of your tSEQ to yourself: once that payment is in a block, neither can go through, and you can join. | `STAKE_WORDS.joinFamiliesApart`, text |
| Until it can be read again, your balance counts the pool membership as it was read at …. | `STAKE_WORDS.keptReading`, text |
| What was signed is not what this step was built as, so nothing was sent. | `STAKE_WORDS.signedDiffers`, text |
| With your stake in it, this pool holds … of all stake: a third or more. | `STAKE_WORDS.poolLargeNow`, text |
| With your stake in it, this pool would hold … of all stake: a third or more. | `STAKE_WORDS.poolLarge`, text |
| You are not in a pool. | `STAKE_WORDS.notInPool`, text |
| You can do it again: only one can go through. | `STAKE_WORDS.stepAgain`, text |
| You can leave without asking anyone. What you trust the pool with is paying you what it promised. | text |
| Your stake | `STAKE_WORDS.rowStake` |
| Your stake makes blocks through the new pool instead. Your stake does not move, and neither pool can spend it. | `STAKE_WORDS.moveBody`, text |
| Your stake makes blocks through this pool. Your stake does not move, and the pool can never spend it. | text |
| Your stake makes blocks through this pool. Your stake does not move, and the pool can never spend it. You can leave without asking anyone. What you trust the pool with is paying you what it promised. | `STAKE_WORDS.joinBody`, text |
| Your stake stops making blocks through this pool. This does not take your stake back: your tSEQ stays | text |
| Your stake stops making blocks through this pool. This does not take your stake back: your tSEQ stays staked, and you can join another pool. | `STAKE_WORDS.leaveBody`, text |
| a UTXO it spends is already spent, or not known to the network yet | `STAKE_WORDS.reasonSpent` |
| about two weeks (2,016 Bitcoin blocks) | `STAKE_WORDS.thenValue` |
| an amount in it is too small for the network to carry | `STAKE_WORDS.reasonDust` |
| at least … | `STAKE_WORDS.atLeast` |
| at most … | `STAKE_WORDS.atMost` |
| can be taken back from block … (… blocks, about … days) | `STAKE_WORDS.lockedUntilBlock` |
| can be taken back from … (about … days) | `STAKE_WORDS.lockedUntilDate` |
| does not move; the pool can never spend it | `STAKE_WORDS.rowStakeValue` |
| it breaks one of the network’s rules | `STAKE_WORDS.reasonRule` |
| its fee is less than the network asks for today | `STAKE_WORDS.reasonFee` |
| its lock has passed: Take back stops it counting as stake, and about two weeks later it can return to this wallet | `STAKE_WORDS.unlocked` |
| spent by another transaction; no longer staked | `STAKE_WORDS.spentElsewhere` |
| stays staked | `STAKE_WORDS.rowStakeStays` |
| taking back | `STAKE_WORDS.badge.unbonding` |
| the network already holds a membership of this wallet | `STAKE_WORDS.reasonMember` |
| the network could not read it | `STAKE_WORDS.reasonUnread` |
| … is kept with the pool while you are in it, and comes back when you leave, less the network fee of leaving | `STAKE_WORDS.joinKeeps` |
| … kept with the pool comes back to this wallet | `STAKE_WORDS.leaveBack` |
| … of all stake | `STAKE_WORDS.share` |
| … …: waiting for a block. | `STAKE_WORDS.stepHeld` |

## subswap.js

| Text | Kind |
|---|---|
| Sequentia tip is unreadable; deferring payment retry | text |
| This trade could not be placed right now - try again shortly. | error, text |
| asset leg + bolt11 required | told to the other side |
| bolt11 amount != the offer price | told to the other side |
| bolt11 min_final_cltv could let a hold settle past T_seq | told to the other side |
| bolt11 payment_hash != H | told to the other side |
| claimReverseSeqLeg: a Sequentia tip reader is required to gate the claim window (failing closed - will not reveal the secret) | error |
| claimReverseSeqLeg: need a persisted P + verified leg | error |
| claimReverseSeqLeg: seq_locktime … vs tip … leaves < …-block claim window - NOT claiming (revealing the secret now risks a refund-race loss) | error |
| claimReverseSeqLeg: the Sequentia tip is unreadable - failing closed on the claim window (never reveal the secret without time to claim) | error |
| claimReverseSeqLeg: the leg has no readable timeout - failing closed on the claim window (never reveal the secret without a known claim window) | error |
| claimReverseSeqLeg: the seq claim secret is required | error |
| normal submarine: a 33-byte seq refund key (public_key) is required | error |
| normal submarine: bad maker_seq_claim_pub | error |
| normal submarine: could not mint the BTC-LN invoice on your node | error |
| normal submarine: offer expectations (asset + atoms + msat) are required | error |
| normal submarine: randomSecret must return 32-byte hex | error |
| normal submarine: seq_amount … != offer … | error |
| normal submarine: seq_locktime … vs tip … (min window …) | error |
| normal submarine: sha256Hex must return 32-byte hex | error |
| payer bridge: a 33-byte seq claim key is required | error |
| payer bridge: btc_sats > 0 is required to bound the price the LSP funds | error |
| payer bridge: could not verify maker asset leg finality (NOT claiming; the hold expires no-loss): … | error |
| payer bridge: offer_id + maker_pubkey are required to lift the forward maker | error |
| payer bridge: randomSecret must return 32-byte hex | error |
| payer bridge: seq_locktime … vs tip … leaves < …-block claim window - NOT claiming (revealing P now risks a refund-race loss) | error |
| payer bridge: the LSP /swap returned no job handle | error |
| payer bridge: the LSP handshake bound a different H | error |
| payer bridge: the LSP hold payment_hash != our H — NOT paying | error |
| payer bridge: the LSP refused to issue the hold: unknown | error |
| payer bridge: the Sequentia tip is unreadable - failing closed on the claim window (NOT revealing P) | error |
| payer bridge: the claim window closed before the claim (seq_locktime … vs tip …) - NOT revealing P | error |
| payer bridge: the forward-maker handshake failed: unknown | error |
| payer bridge: the forward-maker terms never arrived (nothing committed) | error |
| payer bridge: the hold bolt11 payment_hash != our H - NOT paying (it would open nothing of ours) | error |
| payer bridge: the hold demands a min-final-CLTV … blocks > the safe maximum … for this trade - NOT paying (it would lock your Bitcoin far past the asset timeout; fail closed, zero exposure) | error |
| payer bridge: the hold demands … msat > the offer's … msat — NOT paying | error |
| payer bridge: the hold has no min-final-CLTV covering the asset timeout - NOT paying (fail closed, zero exposure) | error |
| payer bridge: the maker never locked the asset leg (the hold expires no-loss) | error |
| payer bridge: the swap failed before the asset leg locked: unknown | error |
| payer bridge: … (NOT claiming; the hold expires no-loss) | error |
| resumeReversePay: need a persisted leg + bolt11 + H | error |
| reverse submarine: a 33-byte seq claim key (public_key + secret_hex) is required | error |
| reverse submarine: could not read counterparty lock finality yet: … | error |
| reverse submarine: counterparty lock refused (finality check failed): … | error |
| reverse submarine: maker sent no asset leg / bolt11 | error |
| reverse submarine: offer expectations (asset + atoms) are required | error |
| reverse submarine: seq_locktime … vs tip … leaves < …-block claim window | error |
| reverse submarine: the BTC-LN payment returned no 32-byte preimage | error |
| reverse submarine: the Sequentia tip is unreadable (cannot gate the claim window; failing closed) | error |
| reverse submarine: the claim window closed before paying (seq_locktime … vs tip …) — NOT paying | error |
| reverse submarine: the invoice demands … msat != the offer's … msat | error |
| reverse submarine: the invoice payment_hash … != the asset HTLC hash H — NOT paying (it would open nothing) | error |
| reverse submarine: the learned preimage does not hash to H | error |
| reverse submarine: … | error |
| seq claim window closed before pay | told to the other side |
| seq tip | told to the other side |
| seq_amount != offer | told to the other side |
| seq_locktime leaves too small a claim window | told to the other side |
| seq_locktime leaves too small a refund window | told to the other side |
| submarine: the take amount does not fit the wire contract (must be a positive safe integer) | error |

## swap-lock-finality.js

| Text | Kind |
|---|---|
| PSET global version must be 2 | error, text |
| PSET has malformed PSBT_GLOBAL_FALLBACK_LOCKTIME (0x03) | error, text |
| PSET has … trailing byte(s) | error, text |
| PSET input … has malformed PSBT_IN_REQUIRED_HEIGHT_LOCKTIME (0x12) | error, text |
| PSET input … has malformed PSBT_IN_REQUIRED_TIME_LOCKTIME (0x11) | error, text |
| PSET input … has malformed PSBT_IN_SEQUENCE (0x10) | error, text |
| PSET is too short | error, text |
| PSET must be a base64 string or Uint8Array | error, text |
| PSETv2 missing PSBT_GLOBAL_INPUT_COUNT (0x04) | error, text |
| PSETv2 missing PSBT_GLOBAL_OUTPUT_COUNT (0x05) | error, text |
| duplicate key 0x… in PSET … map | error |
| finishNonReplaceablePset requires a TxBuilder | error |
| finishNonReplaceablePset requires the wasm Pset constructor | error |
| invalid PSET base64 | error |
| invalid PSET magic bytes | error |
| invalid compactSize value: … | error |
| makePsetNonReplaceable expects a base64 string or Uint8Array | error |
| non-canonical 2-byte compactSize in PSET | error |
| non-canonical 4-byte compactSize in PSET | error |
| non-canonical or unsafe 8-byte compactSize in PSET | error |
| refusing to rewrite PSET input … with non-zero PSBT_IN_REQUIRED_HEIGHT_LOCKTIME (…) | error |
| refusing to rewrite PSET input … with non-zero PSBT_IN_REQUIRED_TIME_LOCKTIME (…) | error |
| refusing to rewrite PSET with non-zero PSBT_GLOBAL_FALLBACK_LOCKTIME (…) | error |
| trailing bytes in PSET … | error |
| truncated 2-byte compactSize in PSET | error |
| truncated 4-byte compactSize in PSET | error |
| truncated 8-byte compactSize in PSET | error |
| truncated compactSize in PSET | error |
| truncated key in PSET … map | error |
| truncated u32 in PSET | error |
| truncated value in PSET … map | error |
| unterminated PSET … map | error |

## swap.js

| Text | Kind |
|---|---|
| 1 … = … … · order book | `#swRate.textContent` |
| A resting BID that stays live while you're offline · you post an offer others can take in the …/BTC market | text |
| A resting BTC bid — you sell … for BTC | text |
| A resting CROSS bid · you post an offer others can take in the …/BTC market | text |
| A resting CROSS offer · you post an offer others can take in the …/BTC market | text |
| A resting offer · you post an offer others can take in this market | text |
| A resting order (give … · want …) expires in ~… min. Re-post it to keep it live. | text |
| A sell of … for BTC needs your attention · reclaim it under Active trades. | text |
| A sell that never completed has expired · any Lightning payment has been returned. | notice, text |
| A swap is already in progress · finish or refund it first under Active trades. | notice, text |
| A … trade didn’t complete - you can reclaim your funds in Active trades. | text |
| About a minute | text |
| About … minutes | text |
| About … … fills now against the book; the remaining … … rests at your price until it's crossed. | text |
| Accepted for fees | `feeAssetSubline()`, text |
| Amount you asked for | text |
| An offer in this review could not be taken ( | text |
| An offer in this review could not be taken (… | text |
| An offer in this review could not be taken (…) | text |
| Appears immediately, confirmed in about a minute · …. | `tx.innerHTML`, text |
| Appears immediately, confirmed in the next Bitcoin block · about … . | text |
| Appears immediately, confirmed in the next Bitcoin block · about … . To receive instantly &amp; finally, switch Receive to Lightning . | `tx.innerHTML`, text |
| Arrives once your Bitcoin payment is in a block · about … . | text |
| BTC / Sequentia asset | text |
| BTC / … | text |
| BTC refunds itself at block | text |
| BTC refunds itself at block … | text |
| Balance … … | text |
| Balance … … on-chain | text |
| Balance: reading the chain… | text |
| Best resting offer at its posted price | text |
| Best resting offer · … … for … … | text |
| Blinded book · your offer rests and fills confidentially; amounts and assets are hidden on-chain. | text |
| Blinded book · your trade settles confidentially; amounts and assets are hidden on-chain. | text |
| Blinded book: both sides settle confidentially (amounts and assets hidden on-chain). Sequentia assets only. | `note.textContent`, text |
| Bought … with | text |
| Bought … with quote | text |
| Bought … with … | text |
| Browse markets | `b.textContent` |
| Buy refunded ( | text |
| Buy refunded (… | text |
| Buy refunded (…) | text |
| Buy with BTC - start this market | text |
| Buy with BTC — rest this bid offline | text |
| Buy … across several offers | text |
| Buy … with BTC | text |
| Buy … with BTC over Lightning · receive … on-chain | text |
| Buy … with Bitcoin | text |
| Buy … with Bitcoin over Lightning | text |
| Buy … with Bitcoin · parked | text |
| Buy … with … | text |
| Buy … with … on-chain · receive … over Lightning | text |
| Buy … with … over Lightning · receive … on-chain | text |
| Buying … over Lightning | text |
| Buying … with | text |
| Buying … with … | text |
| Cancel any time to take it off the book. The … stays locked on-chain until the order expires, … after it is placed; then Reclaim returns it. | text |
| Cancel anytime — your funds return to you as regular BTC. | text |
| Cancel failed: … | notice, text |
| Cancel the order | `ok.textContent`, text |
| Cancel this order? | text |
| Cancelling… | `b.textContent` |
| Carried over from a replaced trade · settles or refunds itself after block | text |
| Carried over from a replaced trade · settles or refunds itself after block … | text |
| Carried over from a replaced trade · settles or refunds itself after block …. | text |
| Checking the counterparty’s lock — retrying automatically. | text |
| Choose how you pay & receive to see the price. | `#swRate.textContent`, text |
| Choose how you pay and how you receive: on-chain, or over Lightning. | text |
| Choose what to receive. | `#swRate.textContent`, text |
| Choose what you pay and receive, then set Market or Limit. | `hint.textContent`, text |
| Choose what you pay and what you receive. | text |
| Cleared an order that never reached the chain. Nothing left this wallet. | notice, text |
| Completing your trade - your funds are safe. | text |
| Completing your trade · confirming on Bitcoin. | text |
| Completing your trade · re-checking your Lightning payment. | text |
| Completing your trade · waiting for the asset to appear on-chain. | text |
| Completing your trade … | status, text |
| Completing your trade… | text |
| Confirmed on Sequentia; … (a Bitcoin reorg drops the block, while valid transactions return to the mempool and can be mined again). | text |
| Confirms in about a minute · its block follows its Bitcoin anchor (valid transactions return to the mempool if reorganised). | text |
| Connecting your Lightning node … | status, text |
| Could not bring your Bitcoin Lightning node online · reopen the wallet and try again. | error, text |
| Could not bring your Lightning node signer online: | text |
| Could not bring your Lightning node signer online: … | `#swErr.textContent`, text |
| Could not complete · nothing was spent. | text |
| Could not complete · refund below to get your funds back. | text |
| Could not fill against the resting orders: | text |
| Could not fill against the resting orders: … | error, text |
| Could not fill: | text |
| Could not fill: … | `st.textContent`, text |
| Could not load the order book · retry. | `#swRate.textContent`, text |
| Could not load the order book: | text |
| Could not load the order book: … | `#swErr.textContent`, text |
| Could not look for the order: | text |
| Could not look for the order: … | `st.textContent`, text |
| Could not make room to receive this BTC: | text |
| Could not make room to receive this BTC: … | text |
| Could not make room to receive this BTC: … Nothing was traded. | text |
| Could not open your Lightning channel: | text |
| Could not open your Lightning channel: … | `#swErr.textContent`, text |
| Could not place order: | text |
| Could not place order: … | `st.textContent`, text |
| Could not place: | text |
| Could not place: … | `st.textContent`, text |
| Could not post: | text |
| Could not post: … | `st.textContent`, text |
| Could not reach Lightning right now · reopen the wallet and try again. | error, text |
| Could not reach the order book right now. Check your connection and try again (re-enter the amount to retry). | `#swErr.textContent`, text |
| Could not reach the order-book relay ( | text |
| Could not reach the order-book relay (… | text |
| Could not reach the order-book relay (…). Check your connection and try again (re-enter the amount to retry). | `#swErr.textContent`, text |
| Could not read the counterparty’s on-chain lock yet · retrying automatically. | error, text |
| Could not refund right now · please try again. | `st.textContent`, text |
| Cross offer posted - live in the order book. Keep this tab open to settle. | notice, text |
| Cross offer removed. | notice, text |
| Crossing the bid… | `st.innerHTML` |
| Done · you paid | text |
| Done · you paid … | text |
| Done · you paid … over Lightning and received your | text |
| Done · you paid … over Lightning and received your … | text |
| Done · you paid … over Lightning and received your … ( | text |
| Done · you paid … over Lightning and received your … (… | text |
| Done · you paid … over Lightning and received your … (……). | status, text |
| Done · your | text |
| Done · your … | text |
| Done · your … bought | text |
| Done · your … bought … | text |
| Done · your … bought …, received over Lightning. | status, text |
| Each fill confirms in about a minute · its block follows its Bitcoin anchor (valid transactions return to the mempool if reorganised). | text |
| Enter a larger amount: the smallest one is shown above. | text |
| Enter an amount above zero. | text |
| Enter an amount so the Lightning channel can be sized. | `#swErr.textContent`, error, text |
| Enter an amount to get a quote first. | `#swErr.textContent`, text |
| Enter at least the minimum | `ok.textContent`, text |
| Enter both amounts - the … and the BTC. | `#swErr.textContent`, text |
| Enter both amounts - what you give and what you want - to start a market. | `#swErr.textContent`, text |
| Enter both amounts. | error, text |
| Enter both amounts: what you pay and what you want to receive. Their ratio is your price, and the order rests until someone takes it. | text |
| Enter both the BTC and the …. | `#swErr.textContent`, text |
| Enter both the BTC you pay and the amount you want. | error, text |
| Enter both the … and the BTC. | `#swErr.textContent`, text |
| Enter how much you pay, or how much you want to receive; the other side fills in at the best price. | text |
| Enter the amount you asked for. | `st.textContent`, text |
| Export failed: … | notice, text |
| Failed: … | `st.textContent` |
| Failed: … · your Bitcoin is still locked; reopen the wallet to finish or refund it. | status, text |
| Failed: … · your funds are safe; reopen the wallet to complete this sell. | status, text |
| Fee paid in | text |
| Fill bid | `ok.textContent` |
| Fill could not settle: | text |
| Fill could not settle: … | notice, text |
| Fill settled. | notice |
| Filled across … resting offers, best price first. | text |
| Filled across … resting offers, best price first. … … cannot fill right now and will not be rested. | text |
| Filled part of the order · received … …. An offer it was counting on could not be taken, so it stopped rather than take worse ones; place the rest again to see the price now. | notice, text |
| Filled what the book had · received … …. The rest did not fill (thin book) and was NOT rested — switch to Limit to rest an order. | notice, text |
| Filling across … offers · follow it under Active trades. | notice, text |
| Filling against resting order …… | text |
| Filling ~… … now; the remaining ~… … can’t fill from the book and was NOT rested — a market order never rests (switch to Limit to rest an order). | notice, text |
| Fills against the best resting Lightning offer · any remainder stays on the book · the rate includes the spread (no separate network fee) | text |
| Fills against the order book now at your price or better. If your order is larger than what's resting, the filled part settles on-chain and the unfilled remainder keeps resting at the same price until it's crossed · even while this wallet is closed. | text |
| Find the order | `ok.textContent`, text |
| Finding another maker for this trade… | text |
| Finish typing the amount. | text |
| Found the order. Its lock has passed: Reclaim takes its … back now. | notice, text |
| Found the order. Its … come back with Reclaim once its lock opens, …. | notice, text |
| Fronting inbound … Lightning liquidity to your node… | `#swStatus.innerHTML` |
| Funding the order on-chain… | `st.innerHTML`, text |
| Getting a price for this amount… | text |
| Getting your Lightning ready to receive BTC… | status, text |
| Hidden. The swap keeps recovering in the background. | notice, text |
| Hide markets | `b.textContent` |
| How it fills | text |
| How it rests | text |
| How it works | text |
| How the room opens | text |
| If it cancels | text |
| If it does not fill | text |
| If it stalls | text |
| In 1 hour (re-post to refresh). | text |
| In BTC · the Bitcoin network fee. | text |
| In … · the asset you pay over Lightning. | text |
| Increase the amount to the minimum shown, then place the order. | `st.textContent`, text |
| Instant and final · pure Lightning, nothing on-chain to revert. | text |
| Instant over Lightning · non-custodial, your keys stay on this device | text |
| Instant. Your on-chain payment is fronted; you receive final … now. | `tx.innerHTML` |
| Instant. Your on-chain … payment is fronted; you receive … over Lightning now. | `tx.innerHTML` |
| Keep it | `back.textContent` |
| Keep this tab open | text |
| Keep this tab open to settle. | text |
| Lightning + on-chain | text |
| Lightning is not available on this server. | text |
| Lightning is set up for you when you place the order. | text |
| Lightning isn't available for … right now · use on-chain. | text |
| Lightning isn’t available in this build. | error, text |
| Lightning liquidity to your node… | text |
| Lightning swap settled and final: received …. | notice, text |
| Limit rests at your price only on-chain (the Lightning rail can’t rest while your wallet is closed) · set both sides on-chain to rest a durable limit. | `hint.textContent`, text |
| Limit · set both amounts; their ratio is your price. | `#swRate.textContent`, text |
| Limit · … | text |
| Loading markets… | `status.innerHTML` |
| Loading the order book… | `status.innerHTML` |
| Locking your Bitcoin … | status, text |
| Locking your … | text |
| Locking your … … | status, text |
| Looking for the order's terms at the market's prices when it was placed… | `st.innerHTML` |
| Looking for the order's terms… | `st.innerHTML` |
| Making room to receive BTC… | status, text |
| Making room to receive this BTC costs … BTC, paid from the BTC you receive. | text |
| Making room to receive this BTC would cost … BTC, as much as the trade pays you. | text |
| Making room to receive … … over Lightning… | `#swStatus.innerHTML` |
| Market order filled · received … …. | notice, text |
| Market orders fill at the best available price · switch to Limit to set your own. | `el.title`, text |
| Market · est. up to …% slippage (to …). | text |
| Market · fills at the best available price now. | text |
| Market · fills at the inside price. | text |
| Market · fills at … · set an amount. | `#swRate.textContent`, text |
| Market · sweeps the book; your size exceeds the resting depth (the remainder cancels). | text |
| Market · … | text |
| Market · … (best offer) | text |
| No Lightning offers for …/… yet · the orders in the book rest on-chain · trade them on-chain. | `lnEmptyWhy()`, text |
| No Lightning offers for …/… yet · the orders shown in the book rest on-chain · set both sides to On-chain to trade them. | `#swRate.textContent`, text |
| No asset this wallet holds can pay the network fee for taking …: receive a little of an asset the network accepts for fees, and Reclaim can take them back at once. The funds stay in the order until then. | error, text |
| No crossable offers yet · set both amounts to rest an order (their ratio is your price). | `#swRate.textContent`, text |
| No market between | text |
| No market between … | text |
| No market between … and | text |
| No market between … and … | text |
| No market between … and …. | `#swRate.textContent`, text |
| No markets trade against | text |
| No markets trade against … | text |
| No markets trade against … yet. | `#swRate.textContent`, text |
| No offer on …/… settles with one side over Lightning · … | text |
| No offer on …/… settles with … over Lightning and … on-chain right now · … | text |
| No offers resting here yet · set a price and Review to post your own. | `#swRate.textContent`, text |
| No offers resting here yet. | `#swErr.textContent`, `#swRate.textContent`, text |
| No order of this wallet asked for that in return for these …. Check the asset and the amount, or widen how far off it may be. | `st.textContent`, text |
| No resting offers - enter an amount and Review to start this market. | text |
| No resting offers for …/… yet - enter an amount to start this market. | `#swRate.textContent`, text |
| No resting offers yet · set both amounts (their ratio is your price) to post the first order. | `#swRate.textContent`, text |
| No resting offers yet. | text |
| No resting orders are on the book to fill right now. Switch to Limit to rest an order. | error, text |
| No resting orders yet · set both amounts to place the first order. | `#swRate.textContent`, text |
| No resting … | text |
| No resting … buy offer right now · try again shortly. | error, text |
| No trades to export yet. | notice, text |
| Not found among the amounts tried in two minutes. Narrow how far off it may be, or check the asset. | `st.textContent`, text |
| Nothing is resting that crosses your price for …/…. A market order only fills against resting orders · switch to Limit to rest an order at your price. | `#swErr.textContent`, text |
| Nothing moves · if it stalls, your funds are returned automatically. | text |
| Nothing on the book can fill this now. Try again in a minute, or switch to Limit to rest an order at your price. | `st.textContent`, text |
| Nothing on the book crossed your price. Switch to Limit to rest an order at your price. | error, text |
| Nothing was traded. | text |
| Now / resting | text |
| Offer posted - your market is live in the order book. | notice, text |
| Offers are resting, but the matching feed could not be reached | text |
| Offers are resting, but the matching feed could not be reached… | text |
| Offers are resting, but the matching feed could not be reached…. Check your connection and try again (re-enter the amount to retry). | `#swErr.textContent`, text |
| Offline-resting BTC orders aren’t available on this network. Turn off “keep resting while offline” to place this order. | error, text |
| Opening a channel is unavailable in this build · open one from the Balance tab first. | `#swErr.textContent`, text |
| Opening lift… | `st.innerHTML` |
| Order book | `#swRoute.textContent` |
| Order book No resting orders for this pair yet. | `host.innerHTML` |
| Order book unreachable - retry. | `#swRate.textContent`, text |
| Order book · be the first | `#swRoute.textContent`, text |
| Order book · place a resting order | `#swRoute.textContent`, text |
| Order book · post a limit order | `#swRoute.textContent`, text |
| Order book: … | `#swErr.textContent`, text |
| Order cancelled · reclaimed on-chain ( | text |
| Order cancelled · reclaimed on-chain (… | text |
| Order cancelled · reclaimed on-chain (……). | notice, text |
| Order delisted. The locked | text |
| Order delisted. The locked … | text |
| Order delisted. The locked … is reclaimable on-chain after | text |
| Order delisted. The locked … is reclaimable on-chain after … | text |
| Order delisted. The locked … is reclaimable on-chain after …. | notice, text |
| Order matched · settling the fill on-chain… | notice, text |
| Order placed · resting on-chain; it fills when matched, even offline. | notice, text |
| Order posted to cross the bid; settlement and BTC redemption happen automatically. | notice, text |
| Order re-posted · its listing is live again. | notice, text |
| Paid by the other side, in …: you receive the amount above in full. | text |
| Partial fill of a larger resting offer (…). | text |
| Pay the fee in any asset the network prices. | text |
| Pay …, receive | text |
| Pay …, receive … | text |
| Pay …, receive …. | text |
| Pay …, receive ….… | text |
| Paying Bitcoin on-chain · the fee is the Bitcoin network fee, payable only in BTC. | text |
| Paying or receiving … over Lightning on this pair is not settled by this build yet · put … on-chain (and … over Lightning), or … | text |
| Paying over Lightning · the fee is in …, the asset you pay. | text |
| Paying … over Lightning… | status, text |
| Payment received · completing your trade … | status, text |
| Pick a pair to set a price. | text |
| Pick two assets to see a rate. | `#swRate.textContent`, text |
| Pick two assets to see how long it takes. | `tx.innerHTML`, text |
| Place order | `cta.textContent` |
| Post an offer to buy … with Bitcoin | `#swRoute.textContent`, text |
| Post an offer to sell … for Bitcoin | `#swRoute.textContent`, text |
| Post cross bid | `ok.textContent`, text |
| Post cross offer | `ok.textContent`, text |
| Post offer | `ok.textContent` |
| Posting a …/BTC offer isn’t available in this build. | `#swRate.textContent`, text |
| Posting your order to cross the resting bid… | text |
| Posting your resting order… | text |
| Preparing Lightning to receive | text |
| Preparing Lightning to receive … | text |
| Preparing Lightning to receive … … | status, text |
| Preparing your buy… | status, text |
| Preparing your sell… | status, text |
| Re-checking the offer … | status, text |
| Re-post failed: … | notice, text |
| Re-posting… | `b.textContent` |
| Re-sending your order to the seller … | text |
| Re-sending your order to the seller … (attempt …) | status, text |
| Receive at a blinded address of this wallet Unticked, you receive at your usual address and the amount and asset are public on chain, like any transfer. Ticked, a maker who completes the swap blinds the output that pays you: on chain its amount and asset are hidden. The funds stay in this wallet: they count in your balance, spend like any other and come back with your recovery phrase, and you can bring them to your usual address at any time by sending them to yourself. What a blinded address means | `box.innerHTML` |
| Receiving … over Lightning isn’t available yet · for now, receive it on-chain. | text |
| Receiving … over Lightning while paying Bitcoin on-chain is not settled by this build yet · switch your receive leg to on-chain to take this offer now. | text |
| Reclaim your funds | text |
| Reclaim, in Your resting orders, returns it to you. | text |
| Recovered your buy · | text |
| Recovered your buy · … | text |
| Recovered your buy · … received over Lightning. | notice, text |
| Recovered your sell · you received your funds ( | text |
| Recovered your sell · you received your funds (… | text |
| Recovered your sell · you received your funds (……). | notice, text |
| Recovering an interrupted swap. It continues in the background; keep this tab open until it settles or refunds. | text |
| Recovering … interrupted trade | text |
| Recovering … interrupted trades | text |
| Recovering … interrupted trades - keep this tab open until it settles or refunds. | notice, text |
| Refund sent · your funds return once it confirms. | text |
| Refund your trade | text |
| Refunded - your BTC is back | text |
| Refunded - your asset is back | text |
| Refunded: …… | notice |
| Refunding your trade… | `st.innerHTML`, text |
| Registering your Lightning invoice … | status, text |
| Relay cancellation failed; the order may still be listed. Retry cancellation. | text |
| Relay cancellation failed; the order may still be listed. Retry cancellation. … | error, text |
| Rest this bid | `ok.textContent`, text |
| Resting - waiting to be filled | text |
| Resting your bid… | `st.innerHTML` |
| Resting your order… | text |
| Rests on-chain at your price and fills · fully or partially · whenever someone crosses it, even while this wallet is closed. A partial fill settles that part and leaves the rest resting. | text |
| Resuming an interrupted swap · you can refund it here if it stalls. | notice, text |
| Retrying… | `b.textContent` |
| Returning your BTC… | text |
| Returning your Bitcoin … | notice, text |
| Review Lightning swap | text |
| Review market order | text |
| Room for this BTC is already on its way and is ready after the next Bitcoin block. | text |
| Room to receive | text |
| Run in background | text |
| Sell for BTC - start this market | text |
| Sell … for | text |
| Sell … for BTC | text |
| Sell … for Bitcoin | text |
| Sell … for Bitcoin over Lightning | text |
| Sell … for … | text |
| Sell … on-chain · receive BTC over Lightning | text |
| Sell … on-chain · receive … over Lightning | text |
| Sell … over Lightning · receive … on-chain | text |
| Sell …, receive | text |
| Sell …, receive … | text |
| Sell …, receive …. | text |
| Sell …, receive ….… | text |
| Selling an asset for BTC is unavailable in this build. | `#swErr.textContent`, text |
| Selling … over Lightning | text |
| Sending your Bitcoin … | text |
| Sequentia (testnet) · a trade on the order book, not a Bitcoin payment | text |
| Sequentia fill finality | text |
| Set both amounts (the … and the Bitcoin) · their ratio is your price · then Post. | `#swRate.textContent`, text |
| Set both amounts · their ratio is your limit price · then Post a resting offer. | `#swRate.textContent`, text |
| Set it up now | text |
| Set up Lightning from the Balance tab. | notice, text |
| Set your price (or an amount) — the order fills what crosses now and rests the remainder at your price. Switch to Market to fill now. | `hint.textContent`, text |
| Setting up your order … | text |
| Settle both sides on-chain, or both over Lightning. | text |
| Settle instantly by paying from Lightning , or trade under …. | text |
| Settled - you bought the asset for BTC | text |
| Settled - you sold the asset for BTC | text |
| Settled · the on-chain block follows its Bitcoin anchor. | text |
| Settles at Sequentia speed · typically about a minute. | text |
| Settles in full or not at all. | text |
| Settling over Lightning… | `st.innerHTML` |
| Signing + posting… | `st.innerHTML` |
| Sold asset for BTC | text |
| Sold … for | text |
| Sold … for … | text |
| Sold … for … over Lightning | text |
| Someone can fill it from the other side. This needs your wallet open to complete; for now the offer rests publicly and you can cancel it anytime. | text |
| Someone is filling your order… | text |
| Start this market | text |
| Stays locked on-chain until | text |
| Stays locked on-chain until … | text |
| Stays locked on-chain until …, | text |
| Stays locked on-chain until …, … | text |
| Stays locked on-chain until …, … from now. The covenant has no earlier way back. | text |
| Swap refunded · your asset is back. | notice, text |
| Swap sent · confirms in about a minute, block follows its Bitcoin anchor: | notice, text |
| Swap settled · the asset is yours. | notice, text |
| Swap settled · you received Bitcoin over Lightning. | notice, text |
| Swap settled · your payment settled and the asset is yours. | notice, text |
| Swap settled. | notice |
| Swapped … for | text |
| Swapped … for … | text |
| Switch to Limit order type to set your own price | `hint.textContent`, text |
| Take back an order | text |
| Take back … | text |
| Take back … … | text |
| Take this offer receiving … on-chain instead, or take a smaller one. | text |
| That amount is below the smallest this offer can fill · increase it to the minimum shown. | notice, text |
| That amount is too small to fill from this offer · the … side would round to 0 · enter a larger amount. | `#swRate.textContent`, text |
| The Lightning route is unavailable in this build. | `#swErr.textContent`, text |
| The asset you’re paying with | `feeAssetSubline()`, text |
| The best offer here cannot be filled this way · try the other settlement option, or another offer. | text |
| The best offer here cannot be filled with what you pay leaving over Lightning · set "Pay from" On-chain to take it. | text |
| The best offer here cannot be filled with what you receive arriving over Lightning · set "Receive to" On-chain to take it. | text |
| The best … offer delivers over Lightning, and this wallet cannot turn that into an on-chain receipt. Switch Receive to Lightning to take it · trying again later will not change this. | `#swErr.textContent`, text |
| The best … offer settles over Lightning, and this wallet cannot pay it from your on-chain balance. Switch Pay to Lightning to take it · trying again later will not change this. | `#swErr.textContent`, text |
| The blinded book settles confidentially on-chain · Lightning cannot hide amounts, so switch to the Unblinded book to settle over Lightning. | `b.title`, text |
| The book holds only this much within reach of the best price now; the rest does not fill and is not rested. | `st.textContent`, text |
| The book moved since this review opened | text |
| The counterparty’s on-chain lock does not match this trade · not claiming. | error, text |
| The counterparty’s on-chain lock has the wrong amount · not claiming. | error, text |
| The counterparty’s on-chain lock is in the wrong asset · not claiming. | error, text |
| The fee asset is set by how this trade settles. | `#swFeePick.title`, text |
| The fee for room to receive is still owed: | text |
| The fee for room to receive is still owed: … | notice, text |
| The funds stay in this wallet: they count in your balance, spend like any other and come back with your recovery phrase, | text |
| The offer changed while you reviewed · re-quote and try again. | `OFFER_CHANGED_MSG`, text |
| The order leaves the order book: nobody can take it any more. | text |
| The order rests on-chain; when it fills you are credited to a payout address only this wallet controls. Reopen any time to see it. | text |
| The order was not at a price the market had then. What did you ask for in return? The amount as the order's review showed it; if you are not sure of it, say how far off it may be. | `ask.innerHTML` |
| The order's funds could not be read just now. Nothing was sent: they stay in the order, and Reclaim reads them afresh each time it is pressed. | error, text |
| The other side answered with a different swap from the one you reviewed, so this wallet signed nothing and nothing moved ( | text |
| The other side answered with a different swap from the one you reviewed, so this wallet signed nothing and nothing moved (… | text |
| The other side answered with a different swap from the one you reviewed, so this wallet signed nothing and nothing moved (…). | text |
| The other side of that offer signed with a UTXO that is already spent, usually because the offer is out of date. Nothing was sent; take another offer. | text |
| The room to receive this BTC did not open in time. Nothing was traded. | text |
| The room to receive this BTC opens after the next Bitcoin block. Nothing was traded. | text |
| The seller isn’t responding · | text |
| The seller isn’t responding · … | text |
| The seller isn’t responding · … · your funds returns automatically at block … if this doesn’t complete. | status, text |
| The service did not answer about room to receive this BTC. | text |
| The service makes room for at most … BTC at a time: take a smaller amount over Lightning. | text |
| The service opens a … BTC channel to your BTC node for … months, usable at once: until a Bitcoin block confirms it, you trust the service not to double-spend its funding. | text |
| The smallest amount you can buy here is … (…) · increase the amount to at least that. | `#swErr.textContent`, text |
| The smallest amount you can … here is … (…). | text |
| The smallest amount you can … here is … … (… …). | text |
| The trade did not start · nothing was funded, so there is nothing to get back. | text |
| These funds can only be refunded after block …. | `rb.title`, text |
| This BTC order can’t be filled safely · refusing to fill it (you could pay a real asset and receive nothing of value). | `#swErr.textContent`, text |
| This amount and price cannot be expressed as a covenant order — the on-chain fill arithmetic would overflow. Adjust the amount slightly (a rounder number needs a smaller rate) and try again. | error, text |
| This amount can be read in two ways. Write 1000 for one thousand, or use a comma for decimals. | text |
| This build cannot request inbound … Lightning liquidity, so the maker would have no route to pay you · set your receive leg to on-chain to take this offer. | `#swErr.textContent`, text |
| This build can’t refund from the wallet · your funds are refunded automatically after their timeout. | `st.textContent`, text |
| This combination isn't offered: with one side on-chain and the other over Lightning, | text |
| This combination isn't offered: with one side on-chain and the other over Lightning, a Bitcoin reorganisation could undo the on-chain side after the Lightning payment is made. | text |
| This combination isn't offered: with one side on-chain and the other over Lightning, a Bitcoin reorganisation could undo the on-chain side after the Lightning payment is made. Settle both sides on-chain, or both over Lightning. | text |
| This fills … (the resting offer's size), which differs from the … … you entered. | text |
| This is not an amount. Write a number, like …. | text |
| This needs a few Bitcoin confirmations before the bid goes live; you can close the wallet and it resumes. | text |
| This offer no longer has a size to receive · reload the book and take it again. | `#swErr.textContent`, text |
| This offer pays you … … in one Lightning payment, and your largest … channel can receive … · take a smaller offer, or receive … on-chain. | `#swErr.textContent`, text |
| This order could not be re-posted - its funded script does not match the current covenant format. | error, text |
| This order names no asset to pay for it. | error, text |
| This order uses the previous covenant format and cannot be re-listed; reclaim it once its lock opens. | error, text |
| This order was filled: nothing is left in it to take back. | notice, text |
| This resting BTC order can’t be filled safely · it does not lock what it should. Refusing to fill it. | `#swErr.textContent`, text |
| This sell could not be completed. | text |
| This sell has no resting offer to price against · refresh the order book and pick an offer, so what you will receive is known before you pay the asset. | error, text |
| This trade can’t be refunded yet · its timeout has not passed. | notice, text |
| This trade completes on its own · nothing for you to do here. | text |
| This trade could not be completed - your funds are safe. | error, text |
| This trade could not be completed - your funds are safe. (…) | text |
| This trade could not be placed right now - try again shortly. | `#swErr.textContent`, error, text |
| This trade could not be sized - nothing was placed. | notice, text |
| This trade could not be sized, so nothing was placed: … | `#swErr.textContent`, text |
| This trade didn’t complete in time · returning your Bitcoin … | status, text |
| This trade didn’t complete in time · your Bitcoin has been returned ( | text |
| This trade didn’t complete in time · your Bitcoin has been returned (… | text |
| This trade didn’t complete in time · your Bitcoin has been returned (……). | status, text |
| This trade is already resolved · your balance is up to date, and you can clear this. | text |
| This trade isn’t available in this build. | error, text |
| This trade isn’t available right now - try again shortly. | `#swErr.textContent`, text |
| This trade never got started · nothing of yours was committed. You can try again. | text |
| This trade stopped part-way · the part that filled is yours, and the rest was not started. | text |
| This trade stopped part-way · the part that filled is yours. | text |
| This trade’s price changed · reopen the order book and try again. | error, text |
| This wallet has no swap of its own to check the other side's answer against, so it signed nothing. | error, text |
| This wallet paid nothing to a script it holds no order for. | text |
| This wallet’s saved orders cannot be read, so a new order could not be saved. Nothing was sent: reload the page and try again. | error, text |
| This way of paying isn’t available for this pair yet. | text |
| This way of trading is unavailable in this build. | `#swErr.textContent`, text |
| Ticked, a maker who completes the swap blinds the output that pays you: on chain its amount and asset are hidden. | text |
| To keep an order resting at your price while your wallet is closed, set both sides on-chain. | `#swRate.textContent`, text |
| To keep this order working while you are offline, your Bitcoin is held as pegged Bitcoin by an operator group, which adds custody risk a normal order does not have. Continue? | text |
| To pay you BTC over Lightning, the service makes room for it when you confirm. The review shows what that costs. | text |
| To receive instantly &amp; finally, switch Receive to Lightning . | text |
| To receive … over Lightning you need a channel with room for it, and …. | text |
| To receive … over Lightning you need a channel with room for it, and …. Take this offer receiving … on-chain instead, or take a smaller one. | `inboundRefusal()`, text |
| Trade complete | text |
| Trade started · follow it under Active trades. | notice, text |
| Trade stopped part-way · see Active trades. | notice, text |
| Trade under … to be fronted instantly. | text |
| Trading fee set when the trade is placed · added to the Bitcoin you lock. | text |
| Trading fee, paid in Bitcoin. | text |
| Trading … with one leg over Lightning is not settled by this build yet · set both legs the same way to trade now. | `#swErr.textContent`, text |
| Unblinded book: transparent settlement, the default. Bitcoin pairs trade here. | `note.textContent`, text |
| Up to … … arrives instantly. | text |
| Waiting for the counterparty’s lock — retrying automatically. | text |
| Waiting for the funding to confirm (about a block) before the order is listed… | text |
| Waiting for your trade to settle … | status, text |
| Waiting for your trade to settle… | text |
| Walking the order book… | `st.innerHTML` |
| Walks the order book now and fills what crosses your price, best price first. Any part that can't fill is NOT rested — a market order never leaves a resting order behind (switch to Limit for that). Each fill is one transaction that pays you in full or not at all. | text |
| Warning: you are receiving only … …, less than the quoted … … · taking it anyway. | notice, text |
| Within ± % (0 if exact) | text |
| You already have a swap of this kind in progress. Finish or refund it first (open it under Active trades) before starting another. | `#swErr.textContent`, text |
| You already have a trade in progress. Finish or refund it first (open it under Active trades) before starting another. | `#swErr.textContent`, text |
| You already have … trades in progress · see Active trades | text |
| You can close the wallet | text |
| You fill this on-chain and receive Bitcoin. | text |
| You get back | text |
| You have no | text |
| You have no room to receive | text |
| You have no room to receive BTC over Lightning. Receive it on-chain. | text |
| You have no room to receive this BTC over Lightning, and the service is not making room right now. | text |
| You have no room to receive … | text |
| You have no room to receive … over Lightning. Buy room to receive from the | text |
| You have no room to receive … over Lightning. Buy room to receive from the … | text |
| You have no room to receive … over Lightning. Buy room to receive from the … row in Balance, or receive it on-chain. | text |
| You have no room to receive … over Lightning. Move some | text |
| You have no room to receive … over Lightning. Move some … | text |
| You have no room to receive … over Lightning. Move some … to Lightning from Balance and ask for room to receive in the same step, or receive it on-chain. | text |
| You have no room to receive … over Lightning: that takes a Lightning channel in | text |
| You have no room to receive … over Lightning: that takes a Lightning channel in … | text |
| You have no room to receive … over Lightning: that takes a Lightning channel in …, which you can open once you hold some. Receive it on-chain. | text |
| You have no … | text |
| You have no … on Lightning. Move some to Lightning from Balance to pay with it here, or pay on-chain. | text |
| You have no … on-chain: it is all on Lightning. Pay over Lightning, or move some on-chain from Balance. | text |
| You hold no | text |
| You hold no … | text |
| You hold no … to pay with: receive some first, or pay with another asset. | text |
| You need about … … for the fee, but hold …. | `#swErr.textContent`, text |
| You only hold … BTC. | error, text |
| You only hold … … · not enough for the amount plus the fee. | text |
| You only hold … …. | error, text |
| You only hold … …… · reduce the amount. | text |
| You take at ~… vs the … mid · better than resting at the mid price. | `el.title`, text |
| You take at ~… vs the … mid · the cost of filling now (your size walks the book past the best price) instead of resting at the mid. | `el.title`, text |
| You trade at the price shown · the rate already includes the fee. | text |
| You trade at the price shown · your funds stay in your control until it completes. | text |
| You will need Bitcoin in Lightning to pay this way · move it to Lightning first (Balance tab), then take this offer. | `#swErr.textContent`, text |
| Your BTC bid is resting — it stays live even if you close the wallet. | notice, text |
| Your BTC is in the Ark: choose Ark, or move it on-chain first. | text |
| Your Bitcoin is safe · we couldn't finish returning it just now, and we'll retry automatically next time you open the wallet. | notice, text |
| Your Bitcoin is safe; your balance will update shortly. Re-open the order once it does. | error, text |
| Your Bitcoin rests as an offer that stays live even while your wallet is closed. When it fills, you receive the …. | text |
| Your Lightning channel opened but is not ready to trade yet · please try again in a moment. | `#swErr.textContent`, text |
| Your buy timed out · Bitcoin refunded on-chain ( | text |
| Your buy timed out · Bitcoin refunded on-chain (… | text |
| Your buy timed out · Bitcoin refunded on-chain (……). | notice, text |
| Your funds are past their refund time (block …) · you can get them back now. | text |
| Your funds are refunded automatically after block … - nothing to do here. | `note.textContent`, text |
| Your funds can be refunded after block ……. | text |
| Your funds stay in your control until this completes. | text |
| Your price · … · Post to rest this offer. | `#swRate.textContent`, text |
| Your resting cross bid · buy … … for … BTC | text |
| Your resting cross offer · sell … … for … BTC | text |
| Your resting order filled · received … …. | text |
| Your trade ends here (refunded). | text |
| Your wallet is still reading the chain since you opened it; the swap is ready once it finishes (Balance shows your last known balance meanwhile). | `SYNC_TEXT`, text |
| Your wallet must stay open for this offer to stay active · closing it takes the offer down. Nothing is at risk (anything pending is returned automatically). | text |
| Your wallet must stay open for this offer to stay active · closing it takes the offer down. Nothing is at risk. | text |
| Your … … is locked in the order on-chain, but the order book does not list it yet because the funding has not confirmed. Nothing is lost: the wallet lists it each time it opens, and Your resting orders can list it now. | error, text |
| You’ll need this … on-chain to post this order · … … of yours is in Lightning and only … is on-chain. Move some … back on-chain to post it. | text |
| about … h … min | `lockLeftText()` |
| at the mid price | `el.textContent` |
| checking the asset is locked to your key | `subswapStatusLine()` |
| claiming your asset on-chain (automatic) | `subswapStatusLine()` |
| explorer … for … | error |
| filled … of … … across … offers | `walkStatusLine()` |
| funding your asset leg | `subswapStatusLine()` |
| no BTC address to redeem to | error |
| no funded record for this order | error |
| not a PSET | error |
| offer … of … · … … filled so far | `walkStatusLine()` |
| order-book relay unavailable | error |
| paying over Lightning | `subswapStatusLine()` |
| placed covenant record has no funded scriptPubKey (spkHex) | error |
| shown with a price | `#swFeeAmt.textContent` |
| starting · contacting the other side | `subswapStatusLine()` |
| stopped after … … | `walkStatusLine()` |
| the other side is locking your asset on-chain · this takes a block | `subswapStatusLine()` |
| the refund did not return a transaction id (nothing was broadcast) | error |
| this order is not funded on-chain | error |
| this order record is missing its funded script and cannot be re-posted | error |
| this trade could not be completed · your funds are safe | `subswapStatusLine()` |
| this trade could not be sized - nothing was placed | error |
| waiting for the asset leg to confirm on-chain | `subswapStatusLine()` |
| waiting for the asset lock to be confirmed and anchored in Bitcoin · your payment is held back until it is | `subswapStatusLine()` |
| waiting for the other side to pay you over Lightning | `subswapStatusLine()` |
| wallet not synced | error |
| your Bitcoin is committed over Lightning · waiting for the asset | `subswapStatusLine()` |
| · a better price rests on rails this selection cannot settle (switch the Lightning leg to take it) | text |
| · across … offers | text |
| · crosses now (best …) | text |
| · expiring soon | text |
| · fills ~… … now, ~… rests | text |
| · fills ~… … now, ~… won’t fill (not rested) | text |
| · fronted by the service — about a minute | text |
| · limited to that — it is all this offer has right now | text |
| · limited to … — that is all this offer has right now | text |
| · rests until crossed (best …) | text |
| · safe to leave, resumes + refunds automatically | text |
| · the best price on any rail; the rails you choose can change it | `#swRate.textContent`, text |
| · waits on a Bitcoin block — | text |
| · want … … | text |
| · your Bitcoin is still locked; reopen the wallet to finish or refund it. | text |
| · your funds are safe; reopen the wallet to complete this sell. | text |
| · your funds returns automatically at block | text |
| · your funds returns automatically at block … | text |
| · your funds returns automatically at block … if this doesn’t complete. | text |
| · ~…% filled | text |
| · … · a better price rests on rails this selection cannot settle (switch the Lightning leg to take it) | text |
| · … … of your order cannot fill right now | text |
| … / … mid … | `host.innerHTML` |
| … Go to Balance | `note.innerHTML` |
| … No markets are listed right now. | `host.innerHTML` |
| … Pair Last 24h Spread Depth … | `host.innerHTML` |
| … Receive it on-chain | `e.innerHTML` |
| … Use minimum | `#swRate.innerHTML` |
| … Your resting orders funded on-chain · fill whenever matched, even offline ………… | `host.innerHTML` |
| … resting offer… for … - enter an amount. | `#swRate.textContent` |
| … · fronted by the service — about a minute | `subswapStatusLine()` |
| … · take this offer with your … leg on-chain instead. | `#swErr.textContent` |
| … · waits on a Bitcoin block — … · safe to leave, resumes + refunds automatically · … | `subswapStatusLine()` |
| … … for … … · best resting offer · limited to that — it is all this offer has right now | `#swRate.innerHTML` |
| … … for … … · part of the best resting offer (… …) · the remainder stays on the book | `#swRate.innerHTML` |
| …. Nothing was filled and nothing left this wallet. Your order is still in the form: review it again in a moment to see what the book offers then. | notice |
| …: you would now pay only up to … …, and receive about … … (…% less). Nothing was filled. Confirm again to accept it. | `st.textContent` |
| …: your … payment confirms on Sequentia in about a minute; the … follows over Lightning … later, since a Lightning payment cannot be undone if Bitcoin reorgs. Up to … … arrives instantly. | `tx.innerHTML` |
| …Settle instantly by paying from Lightning , or trade under …. | `tx.innerHTML` |
| ≈ …% better than mid | `el.textContent` |

## trade-refusal.js

| Text | Kind |
|---|---|
| Someone else has just taken part of this offer, so less is left than you asked for. Check the amount still on offer and try again. | text |
| Someone else has just taken this offer. Choose another one. | text |
| The order book cannot be reached just now. Check your connection and try again. | text |
| The other side did not answer. Try again in a moment, or choose another offer. | text |
| The seller could not set the asset aside just now. Try again in a minute. | text |
| The service that keeps your asset safe did not answer, so the sale did not start. Try again in a minute. | text |
| The time to confirm ran out. Try again to get a fresh price. | text |
| The wallet cannot read the network just now. Check your connection and try again in a minute. | text |
| This amount is smaller than the offer accepts. Enter a larger one. | text |
| This offer is no longer there: someone else took it, or its price has changed. Look at what is on offer now and try again. | text |
| This offer is taken by another trade until it settles, usually after one Bitcoin block. Try again then. | text |

## user-onchain.js

| Text | Kind |
|---|---|
| explorer /tx/…: HTTP … | error |
| explorer /tx/…: malformed response | error |
| no fee rate for the asset paid | error |
| outspend unavailable | error |

## user-trade-btc.js

| Text | Kind |
|---|---|
| the receive changed since it was shown | error |

## user-trade.js

| Text | Kind |
|---|---|
| Asking for a firm price (this can take up to a minute) | `USER_WORDS.stepFirm`, text |
| Checking that your BTC was not paid before this trade comes back. Keep this page open a moment more. | `USER_WORDS.btcChecking`, text |
| Checking the price and the fees | `USER_WORDS.stepCheck`, text |
| Closing this stops nothing: the trade goes on, and Your trades follows it. | `USER_WORDS.closeHint`, text |
| Enter how much you pay. | `USER_WORDS.enter`, text |
| Fees at most | `USER_WORDS.feesAtMost`, text |
| Finishing the trade | `USER_WORDS.stepFinish`, text |
| Getting a price for … for …: it takes a moment. Nothing has moved. | `USER_WORDS.offeredAgain`, text |
| Getting ready to receive your BTC | `USER_WORDS.stepReadyBtc`, text |
| Getting ready to receive your … | `USER_WORDS.stepReadyAsset`, text |
| Getting the exact price… | `USER_WORDS.pricing`, text |
| Getting your price | `USER_WORDS.pricingTitle`, text |
| Getting your … ready for this trade: it is ready in a minute or two. Nothing has moved. | `USER_WORDS.readying`, text |
| Getting your … ready for this trade: it is ready once the next Bitcoin blocks settle it. Nothing has moved. | `USER_WORDS.readying`, text |
| Goes through by itself once what you pay is ready | `USER_WORDS.settling`, text |
| Goes through in about a minute | `USER_WORDS.bringIn`, `USER_WORDS.goesThrough`, text |
| Goes through within about … minutes | `USER_WORDS.bringIn`, `USER_WORDS.goesThrough`, text |
| Keep this page open: this is taking longer than usual. Your BTC is paid once what you buy is held for you, and nothing has left your wallet yet. If the page closes first, nothing is traded. | `USER_WORDS.waitingOtherLate`, text |
| Keep this page open: your BTC is paid once what you buy is held for you, within about … minute…. Nothing has left your wallet yet. If the page closes first, nothing is traded. | `USER_WORDS.waitingOther`, text |
| More of your BTC is being moved so it can be traded, ready after …. | `USER_WORDS.btcMore`, text |
| No fees | `USER_WORDS.noFees` |
| No market right now | `USER_WORDS.noMarketRow`, text |
| No one has confirmed a price for this yet. Your wallet asks again by itself while this is open. Nothing has moved. | `USER_WORDS.noFirmOffer`, text |
| Nobody offers to trade this … now. You can send it. | `USER_WORDS.chainStays`, text |
| Not offered right now: nobody offers anything for …. | `USER_WORDS.nothingOffered`, text |
| Not offered right now: nobody offers … for … in one step. | `USER_WORDS.notOffered`, text |
| Nothing has moved. | text |
| Nothing was traded: your … is back | `USER_WORDS.stepBack`, text |
| Paid. What you bought is arriving, and it comes to your wallet even if this page closes. | `USER_WORDS.btcCollecting`, text |
| Paid. Your BTC is on its way. | `USER_WORDS.btcOnItsWay`, text |
| Paying your BTC. Keep this page open a moment more. | `USER_WORDS.btcPaying`, text |
| Price now | `USER_WORDS.priceNow` |
| Price ready: check it and confirm | `USER_WORDS.stepPriced`, text |
| Received, and yours to use. Settling with the network is taking longer than usual. | `USER_WORDS.receivedSlow`, text |
| Received, settling | `USER_WORDS.received` |
| Received, settling (about to finish) | `USER_WORDS.receivedDue`, text |
| Received, settling (within about … min) | `USER_WORDS.receivedWithin`, text |
| Receiving your … | `USER_WORDS.stepTakeAsset`, text |
| Returned: nothing traded, and your money stays in your wallet. What was to be moved in is less than the fee to move it, so it is too small to move. | `USER_WORDS.returnedTooSmall`, text |
| Returned: nothing traded, and your money stays in your wallet. You can send it to an address. | `USER_WORDS.returnedRefused`, text |
| Returned: nothing traded. | `USER_WORDS.returned`, text |
| Returned: nothing traded. Fees of … were paid. | `USER_WORDS.returnedFees`, text |
| Returned: nothing traded. It took too long to get ready. | `USER_WORDS.returnedLate`, text |
| Returned: nothing traded. The other side's offer ran out while the trade waited. | `USER_WORDS.returnedLapsed`, text |
| Returned: nothing traded. The price moved while it waited. | `USER_WORDS.returnedMoved`, text |
| Returned: nothing traded. Your wallet no longer holds what it was to pay. | `USER_WORDS.returnedGone`, text |
| Sending your BTC | `USER_WORDS.stepSendBtc`, text |
| Sending your … | `USER_WORDS.stepSendAsset`, text |
| Sending… | `USER_WORDS.sending` |
| Sent, waiting for an answer: nothing more is needed from you | `USER_WORDS.sentAwaiting`, text |
| Still getting the exact price: this can take up to half a minute… | `USER_WORDS.pricingLong`, text |
| Swap You pay and You receive | `USER_WORDS.flip`, text |
| Taking longer than usual: this goes ahead by itself, or is returned with nothing traded | `USER_WORDS.goesThroughLate`, text |
| That amount is too small to trade. | `USER_WORDS.tooSmall`, text |
| That is more than your …. | `USER_WORDS.moreThanHeld`, text |
| The book can fill up to … now, and more in a few minutes. | `USER_WORDS.bookUpToSoon`, text |
| The book can fill up to … now. | `USER_WORDS.bookUpTo`, text |
| The price moved. Here is the new one. | `USER_WORDS.priceMoved`, text |
| The trade was not made: this browser has no room left to keep its record. Nothing was signed. | text |
| There is no market for … with … right now. | `USER_WORDS.noMarket`, text |
| This is taking longer than usual. Nothing has moved, and your money stays in your wallet. | `USER_WORDS.settleLate`, text |
| This trade could not be made. Nothing moved. | `USER_WORDS.failed`, text |
| This trade isn't available right now. It usually is again within a few minutes. Nothing moved. | `USER_WORDS.notYet`, text |
| This … arrived in too small an amount to trade yet. You can send it, and once more arrives you can trade it. | `USER_WORDS.chainDust`, text |
| Trade at the price now | `USER_WORDS.takeNewPrice`, text |
| Trade complete | `USER_WORDS.cardSettled` |
| Trade returned | `USER_WORDS.cardReturned` |
| Trade sent | `USER_WORDS.cardSent` |
| Transaction on … | `USER_WORDS.txOn`, text |
| Undone: this trade did not complete. What you paid came back to you. | `USER_WORDS.undoneBack`, text |
| Undone: this trade did not complete. What you paid is coming back to you, within about two days. | `USER_WORDS.undone`, text |
| Undone: this trade did not complete. What you paid is coming back to you, within about … hour…. | `USER_WORDS.undoneWithin`, text |
| Up to … can be traded now. | `USER_WORDS.upTo`, text |
| VTXO … is not live yet | text |
| View in history | `USER_WORDS.viewHistory`, text |
| Waiting for the other side to send your … | `USER_WORDS.stepWaitOther`, text |
| Waiting for your BTC | `USER_WORDS.stepWaitBtc`, text |
| Waiting for your … to be confirmed on the network | `USER_WORDS.stepFinal`, text |
| You can trade up to … now. | text |
| You can trade up to … now: the fees of this trade come out of what you hold. Nothing has moved. | `USER_WORDS.ownShort`, text |
| You have a purchase paid with BTC under way: this one can be priced once that one is paid. Nothing has moved. | `USER_WORDS.btcAhead`, text |
| You have no … to trade. | `USER_WORDS.noFunds`, text |
| You pay | `USER_WORDS.amountIn`, `USER_WORDS.pay` |
| You receive | `USER_WORDS.amountOut`, `USER_WORDS.get` |
| You receive at least … after fees, or the trade comes back and nothing is traded. | `USER_WORDS.atLeast`, text |
| Your BTC is being moved so it can be traded. It is ready after …. Nothing has moved yet. | `USER_WORDS.btcMoving`, text |
| Your BTC was not paid. This trade is coming back; keep this page open a moment more. | `USER_WORDS.btcReturning`, text |
| Your trade, step by step | `USER_WORDS.stepsTitle`, text |
| Your trades | `USER_WORDS.recent` |
| Your wallet is still being restored: this trade can be priced once that is done. Nothing has moved. | `USER_WORDS.restoring`, text |
| Your wallet is still finishing something it started. It asks for a price again by itself while this is open. Nothing has moved. | `USER_WORDS.walletBusy`, text |
| Your … is being made ready to trade: it is ready in a minute or two. Nothing has moved. | `USER_WORDS.freeing`, text |
| Your … is being made ready to trade: it is ready once the next Bitcoin blocks settle it. Nothing has moved. | `USER_WORDS.freeing`, text |
| Your … is being redone after a Bitcoin reorganisation: it is still yours, and ready to trade again once that settles. Nothing has moved. | `USER_WORDS.redoing`, text |
| Your … is held by an order you placed, and can be traded once it is filled or cancelled. Nothing has moved. | `USER_WORDS.busy`, text |
| Your … is not ready to trade yet: it is once the next Bitcoin blocks settle it. Nothing has moved. | `USER_WORDS.notReady`, text |
| Your … is on its way: it is ready to trade in a minute or two. Nothing has moved. | `USER_WORDS.notReady`, text |
| balance … | `USER_WORDS.balance` |
| included above | `USER_WORDS.included` |
| no such source | error |
| refused: offer reuses already-gone swap … | error |
| swap_accept returned swap …, expected … | error |
| … arriving, in about a minute | `USER_WORDS.arriving` |
| … for … can be traded again in a few minutes. | `USER_WORDS.notOfferedSoon` |
| … for … is not offered. | `USER_WORDS.notListed` |
| … is frozen by its issuer and stays where it is until the issuer lifts the freeze. You can trade up to … now. Nothing has moved. | `USER_WORDS.chainFrozen` |
| … stays in your wallet, to trade or send after this one. | `USER_WORDS.stays` |

## utxos.js

| Text | Kind |
|---|---|
| A UTXO is a piece of your balance: each payment you receive adds one, and so does the change of each payment you make. The more of them a payment uses, the higher its network fee, and a BTC swap on the chain can use at most 7. Consolidating joins them into one: your wallet sends them to itself in one transaction. | `UTXO_WORDS.why`, text |
| A swap is about to pay with your BTC. You can consolidate once its payment is sent. | `UTXO_WORDS.swap`, text |
| BTC in one UTXO | text |
| BTC in the Ark, as VTXOs. They are not listed here and need no consolidating. | text |
| Blinded address | `UTXO_WORDS.blinded` |
| Change address …… | `UTXO_WORDS.change`, text |
| Consolidate UTXOs | `UTXO_WORDS.button` |
| Consolidate … UTXOs into one | `UTXO_WORDS.review`, text |
| Left out | `UTXO_WORDS.leftOut` |
| Network fee | `UTXO_WORDS.fee` |
| None on the chain. | `UTXO_WORDS.none`, text |
| Not sent: … | `UTXO_WORDS.failed`, text |
| Nothing to consolidate: these UTXOs are worth less than the network fee to join them. | `UTXO_WORDS.small`, text |
| Nothing to consolidate: you need at least two confirmed UTXOs. | `UTXO_WORDS.one`, text |
| On the public Bitcoin chain, these addresses will be seen to belong to the same wallet. | `UTXO_WORDS.linked`, text |
| Reading your UTXOs… | `UTXO_WORDS.reading`, text |
| Receiving address …… | `UTXO_WORDS.receiving`, text |
| Sending… | `UTXO_WORDS.sending` |
| Sent. Your … | text |
| Sent. Your … UTXOs become one with the next Bitcoin confirmation. You can close this. | `UTXO_WORDS.sent`, text |
| Show my UTXOs | `UTXO_WORDS.open`, text |
| The BTC stays in your wallet: only the network fee is paid. You can use it after one Bitcoin confirmation, usually about ten minutes. | `UTXO_WORDS.stays`, text |
| To a new address of yours | `UTXO_WORDS.to`, text |
| UTXOs become one with the next Bitcoin confirmation. You can close this. | text |
| UTXOs into one | text |
| You also hold | text |
| You also hold … | text |
| You also hold … BTC in the Ark, as VTXOs. They are not listed here and need no consolidating. | `UTXO_WORDS.inArk`, text |
| You consolidate | `UTXO_WORDS.joined` |
| You will have | `UTXO_WORDS.after`, text |
| Your Bitcoin UTXOs could not be read just now. Check your connection and try again in a minute. | `UTXO_WORDS.notRead`, text |
| Your UTXOs | `UTXO_WORDS.card`, `UTXO_WORDS.title` |
| Your address | `UTXO_WORDS.own` |
| Your balance is made of separate pieces, called UTXOs: one for each payment you received, and one for the change of each payment you made. See them all, with their addresses, and join your BTC ones into one. | `UTXO_WORDS.cardText`, text |
| waiting for confirmation | `UTXO_WORDS.waiting` |
| … BTC in one UTXO | `UTXO_WORDS.afterOne` |
| … over the most one transaction joins: consolidate again afterwards | `UTXO_WORDS.leftMore` |
| … still waiting for confirmation | `UTXO_WORDS.leftWaiting` |
| … worth less than the network fee to spend | `UTXO_WORDS.leftSmall` |

## vault.js

| Text | Kind |
|---|---|
| An encrypted wallet already exists. | error, text |
| Choose a password of at least … characters. | error, text |
| Enter your password. | error, text |
| Invalid encrypted wallet key derivation parameters. | error, text |
| Invalid key derivation iteration count. | error, text |
| Invalid vault encoding. | error, text |
| No encrypted wallet is stored. | error, text |
| No recovery phrase is available to encrypt. | error, text |
| Recovery phrase is empty. | error, text |
| The active wallet does not match the stored encrypted wallet. | error, text |
| The stored encrypted wallet is corrupted. | error, text |
| The stored encrypted wallet is empty. | error, text |
| The stored encrypted wallet is incomplete. | error, text |
| The stored encrypted wallet is unreadable. | error, text |
| The stored encrypted wallet metadata does not match. | error, text |
| The stored encrypted wallet payload is unreadable. | error, text |
| Unsupported encrypted wallet key derivation. | error, text |
| Unsupported encrypted wallet version. | error, text |
| Vault verification failed; nothing was changed. | error, text |
| WebCrypto is not available in this context. | error, text |
| Wrong password. | error |

## wait-reason.js

| Text | Kind |
|---|---|
| Blocks are full, with about | text |
| Blocks are full, with about … | text |
| Blocks are full, with about … block | text |
| Blocks are full, with about … block of transactions waiting. Its sender can speed it up, and so can you, with Speed up. | text |
| It pays its fee in | text |
| It pays its fee in … | text |
| It pays its fee in …, which only | text |
| It pays its fee in …, which only … | text |
| It pays its fee in …, which only … of the | text |
| It pays its fee in …, which only … of the … | text |
| It pays its fee in …, which only … of the … nodes this wallet sends to accept, so it confirms only in a block one of them produces. Replace it and pay the fee in another asset to make it travel. | text |
| It pays … | text |
| It pays …, under the | text |
| It pays …, under the … | text |
| It pays …, under the … the mempool now requires, so nodes may drop it. Speed it up. | text |
| It pays …; blocks are full and the next one takes nothing below | text |
| It pays …; blocks are full and the next one takes nothing below … | text |
| It pays …; blocks are full and the next one takes nothing below …, with about | text |
| It pays …; blocks are full and the next one takes nothing below …, with about … | text |
| It pays …; blocks are full and the next one takes nothing below …, with about … block | text |
| It pays …; blocks are full and the next one takes nothing below …, with about … block of transactions waiting. Speed it up, or wait for the queue to clear. | text |
| Nothing is holding it back: its fee is enough for the next block and the nodes accept its fee asset. It should confirm within a block or two. | text |
| The block producer does not accept fees in | text |
| The block producer does not accept fees in … | text |
| The block producer does not accept fees in …. Replace it and pay the fee in an asset the producer accepts. | text |
| Waiting for a block. The explorer did not say how busy the network is, so the wallet cannot tell more. | text |

## wallet-api.js

| Text | Kind |
|---|---|
| A payment of a receive request from your leaves, out of round: no transaction, and nothing paid to the operator. The VTXOs spent keep a margin of the same asset for the fees of taking them on-chain. | text |
| A single-use receive request: a payer pays it out of round, with no transaction. The payment arrives in the wallet’s mailbox, which the wallet reads while it runs. | text |
| ALREADY_DELEGATED: this wallet is already delegated to pool | text |
| ALREADY_DELEGATED: this wallet is already delegated to pool … | error, text |
| An earlier delegation step has not confirmed yet; confirming this action may replace or abandon it (only one can go through). | text |
| An earlier delegation step is still pending or unseen by the network; only one can go through. | text |
| An earlier move or leave has not been shown by the network yet; confirming this leave may replace or abandon it (only one can go through). | text |
| An earlier move or leave has not been shown by the network yet; only one can go through. | text |
| Asked by | `PSET_WORDS.askedBy` |
| Board a UTXO into your leaves? | text |
| Fee for the move | `PSET_WORDS.moveFee`, text |
| Fees are each asset’s own atoms at the node’s floor now. The path is broadcast only on the fees shown; if they have changed, nothing is broadcast and the page hears why. | text |
| Get funds ready for | text |
| Get funds ready for … | text |
| Get funds ready for …? | `PSET_WORDS.moveTitle`, text |
| Hand out a receive request for leaves? | text |
| INVALID_PARAMS: signer must be a 66-hex compressed secp256k1 pubkey (02... or 03...) | error, text |
| Join staking pool for | text |
| Join staking pool for … | text |
| Join staking pool for …? | text |
| Leave staking pool for | text |
| Leave staking pool for … | text |
| Leave staking pool for …? | text |
| Leaving a pool forfeits any unclaimed proportional pot rewards (if the pool shares rewards via a split pot). Claim or have your share paid out before leaving. | text |
| Max network fee | text |
| One transaction from the leaf wallet’s on-chain UTXOs to the operator’s tree. The UTXO becomes a leaf once the transaction is final. | text |
| Pay from your leaves? | text |
| Receiver’s leaf key | text |
| Returned to wallet | text |
| SELF_DELEGATION: cannot delegate to your own staking key | error, text |
| STAKING_BUSY: another staking request is already in progress | error, text |
| Sign a message for | text |
| Sign a message for … | text |
| Sign a message for …? | text |
| Sign a transaction for | text |
| Sign a transaction for … | text |
| Sign a transaction for …? | `PSET_WORDS.title`, text |
| Switch staking pool for | text |
| Switch staking pool for … | text |
| Switch staking pool for …? | text |
| Switching pools forfeits any unclaimed proportional pot rewards from your current pool (if it shares rewards via a split pot). Claim or have your share paid out before switching. | text |
| Take a leaf home on-chain? | text |
| The board goes ahead only on the fee shown. If it has changed by the time the wallet signs, nothing is signed and the page hears why. | text |
| The leaf is taken home by this wallet alone, without the operator: the transactions of its path now, then, once its exit delay has run, the claim to one of this wallet’s addresses. The wallet carries the exit on by itself until the claim is final. | text |
| This proves the wallet is yours. It moves no funds. | text |
| You can leave without asking anyone. The delegation record returns to your wallet when you leave, less the network fee. | text |
| amount must be a positive number of atoms | error |
| asset must be a 64-hex asset id | error |
| coins must be a list of { asset, amount } | error |
| leaf_id is required | error |
| message is required | error |
| message must be one line of text of at most … characters | error |
| pset is required | error |
| pset or hex is required | error |
| request is required | error |
| the user rejected the request | error |
| the wallet is locked; unlock it in its own page first | error |
| this site is not connected; call connect first | error |
| this wallet cannot read that transaction, so it signs nothing | `PSET_WORDS.unreadable` |
| this wallet holds none of the inputs in that transaction | `PSET_WORDS.nothingOfYours` |
| this wallet is not currently delegated to a pool | error |
| this wallet page broadcasts Sequentia transactions only | error |
| this wallet page does not sign messages | error |
| this wallet page serves no site | error |
| unknown method: … | error |
| … built this transaction. This is what your signature commits you to; approve it only if it is what you asked for there. | `PSET_WORDS.text` |
| … must be a 64-hex asset id | error |
| … needs funds on the chain for what you asked there. The wallet moves them to your own address; they stay yours, and only the fee for the move is paid. | `PSET_WORDS.moveText` |

## xcourier.js

| Text | Kind |
|---|---|
| maker is settling another lift | told to the other side |
| no same-origin mount is configured for the relay holding this offer (…) — it cannot be lifted from a browser until one is added | error |
| offer missing maker_pubkey/offer_id | error |
| peer failed the lift: | error |
| reattach needs a session id | error |
| reattach needs the persisted session key | error |
| relay connection closed | error |
| relay did not accept the lift | error |
| relay returned a mismatched maker key (possible MITM); aborting | error |
| relay: … | error |
| the relay refused to reattach this session | error |
| timed out waiting for "…" — … | error |

## xmaker.js

| Text | Kind |
|---|---|
| BTC leg amount | text |
| Bitcoin reached block …, too close to the taker's BTC refund at … for us to claim afterwards; nothing was locked | text |
| PoS final=…, on active chain=… | text |
| btc leg amount != offer | told to the other side |
| btc redeem script mismatch | told to the other side |
| cross lifts are whole-HTLC | told to the other side |
| cross lifts are whole-HTLC (take the full offer) | told to the other side |
| esplora tip … | error |
| incomplete btc_leg_funded | told to the other side |
| our anchor has not reached your BTC leg; asset leg not funded | told to the other side |
| our asset leg confirmed under-anchored; do NOT claim it (we refund it after T_seq) - refund your BTC after T_btc | told to the other side |
| taker BTC leg did not confirm in time | told to the other side |
| taker locked less than agreed | told to the other side |
| taker locked the wrong asset | told to the other side |
| terms_request missing taker keys | told to the other side |
| the asset leg’s claim window has run down; asset leg not funded | told to the other side |
| your BTC leg moved to a different block; asset leg not funded | told to the other side |
| your BTC leg no longer verifies; asset leg not funded | told to the other side |
| … (… atoms) exceeds the cross-chain rail's safe amount limit (2^53-1); split the trade into smaller lifts | error |

## xrswap.js

| Text | Kind |
|---|---|
| Asset leg funded - waiting for the maker to reveal the secret. | notice, text |
| Asset leg refunded: …… | notice, text |
| Asset leg tx | text |
| BTC / Sequentia asset | text |
| BTC claim failed: | text |
| BTC claim failed: … | `#xrswapErr.textContent`, text |
| BTC claim retrying: | text |
| BTC claim retrying: … | `#xrswapErr.textContent`, text |
| BTC leg claimed - swap complete: | notice, text |
| BTC leg confirmed at parent height | text |
| BTC leg confirmed at parent height … | text |
| BTC leg confirmed at parent height …. | text |
| BTC lock confirms | text |
| Bitcoin has reached block …, too close to the maker's refund at … for you to claim the BTC afterwards - nothing was spent | text |
| Checking the refund timelock… | `rb.title`, text |
| Claim BTC now | text |
| Claim the maker’s BTC leg with the revealed secret, which completes the swap. | text |
| Claim your BTC | text |
| Contacting the buyer… | status, text |
| Cross-chain sell (asset → BTC) | text |
| Failed: … | `st.textContent` |
| Fund the asset leg | text |
| Fund your asset in an HTLC the maker can take only by revealing the secret - which lets you claim the BTC. | text |
| How it works | text |
| If the maker stalls | text |
| Maker BTC lock tx | text |
| Maker asset-claim tx | text |
| Maker locked the BTC leg - waiting for it to confirm. | notice, text |
| Maker locks BTC | text |
| Maker reveals the secret | text |
| No maker responded…. Nothing was spent - try again shortly. | text |
| No one is buying this asset for BTC right now. Try again later, or place a same-chain order. | error, text |
| Not yet · the refund unlocks at Sequentia block …, about … block(s) away. | `st.textContent`, text |
| Nothing was sold. | text |
| Only do this if the maker stalled and never took your asset leg (otherwise the secret is already out and you should claim the BTC instead). | text |
| Quote expired - get a fresh quote. | `el.textContent`, text |
| Quote valid for …s | `el.textContent`, text |
| Reclaim your locked asset (the refund timelock has matured). | `btn.title`, text |
| Refund asset leg | text |
| Refund the asset leg | text |
| Refund unlocks at Sequentia block …, about … more block… away (~… min). | `btn.title`, text |
| Refunded: your asset leg was refunded. | text |
| Refunding the asset leg… | `st.innerHTML` |
| Sell … for BTC | text |
| Sold … … | text |
| Sold … … for BTC (cross-chain) | text |
| Starting the swap… | `st.innerHTML` |
| Swap complete - you received BTC for your asset, linked by the secret. | text |
| Swap failed: … | `#xrswapErr.textContent`, text |
| T_btc=… · T_seq=… | text |
| That maker didn’t respond - showing the next best offer. | notice, text |
| That sell amount does not fit this offer - nothing was spent. | notice, text |
| That sell amount is too small to settle safely - nothing was spent. | notice, text |
| The buyer is finishing another trade. Trying again… | status, text |
| The maker locks BTC in an HTLC you can claim with the secret it will reveal, refundable by the maker only after T_btc. | text |
| The maker locks the BTC first. Once it confirms, your wallet locks the asset, the maker takes it by revealing a secret, and your wallet uses that secret to claim the BTC - automatically. | text |
| The maker runs the anchor-ordering gate, then takes your asset leg - revealing the secret on Sequentia. | text |
| The maker's BTC lock moved from block … to … (a Bitcoin fork resolution) - it still verifies, so waiting for the anchor to clear the new height… | text |
| The sale did not start: | text |
| The sale did not start: … | text |
| The sale did not start: … Nothing was sold. | text |
| Wait for the maker’s BTC lock to confirm so your Sequentia leg can anchor at or above it. | text |
| Waiting for 1 Bitcoin confirmation of the maker’s lock · usually ~20m on testnet4 · last block … min ago · … min elapsed | `el.innerHTML` |
| Waiting for the maker’s BTC lock to confirm: one Bitcoin testnet4 block, which can take from minutes to hours. | text |
| Waiting for the maker’s BTC lock to confirm: one Bitcoin testnet4 block, which can take from minutes to hours. … | text |
| Waiting for your Sequentia node to anchor at or above the maker's BTC lock (…)… nothing is spent while you wait; cancel the trade if it is taking too long. | text |
| Your BTC claim tx | text |
| Your asset may still be locked in this swap. Refund it (after the timeout) before clearing — otherwise the reclaim data is lost. | text |
| get a quote first | `#xrswapErr.textContent` |
| no asset leg to refund | `#xrswapErr.textContent` |
| no in-flight swap | error |
| nothing to resume: the asset leg was never broadcast | error |
| nothing to resume: the asset-leg script was not persisted | error |
| our asset leg confirmed under-anchored; do NOT claim it (we refund it after T_seq) - refund your BTC after T_btc | told to the other side |
| this amount leaves a …-atom asset leg, below the safe minimum … (dust + fee) - sell a larger amount | `minSafeAssetReason()` |
| this amount prices to a …-sat Bitcoin leg, below the safe minimum … (dust + fee) - sell a larger amount | `minSafeBtcReason()` |
| trading the hash-locked way | told to the other side |
| · last block … | text |
| · last block … min ago | text |
| · … min elapsed | text |
| … - nothing was spent. | `#xrswapErr.textContent` |

## xswap.js

| Text | Kind |
|---|---|
| Amount to buy | `lbl.textContent`, text |
| Amount to buy ( | text |
| Amount to buy (… | text |
| Amount to buy (…) | `lbl.textContent`, text |
| Anchor NOT verified: | text |
| Anchor NOT verified: ordering not satisfied | text |
| Anchor NOT verified: ordering not satisfied - do NOT claim; refund the BTC leg after T_btc instead. | text |
| Anchor check did not pass: | text |
| Anchor check did not pass: … | text |
| Anchor check did not pass: … Your secret was NOT revealed; refund your BTC after | text |
| Anchor check did not pass: … Your secret was NOT revealed; refund your BTC after … | text |
| Anchor check did not pass: … Your secret was NOT revealed; refund your BTC after …. | `#xswapErr.textContent`, text |
| Anchor did not confirm before your refund window: | text |
| Anchor did not confirm before your refund window: … | `#xswapErr.textContent`, text |
| Anchor verified. Claiming your …… | status, text |
| Anchor verified: anchor_height … ≥ your BTC-leg height … - the Sequentia block anchors at or after your BTC lock (lowering reorg mismatch risk; valid transactions still return to the mempool if a block is reorganised). | text |
| Asset claimed: | notice |
| BTC (minus the refund tx fee) | text |
| BTC / Sequentia asset | text |
| BTC / … | text |
| BTC claim tx (maker) | text |
| BTC leg funded, but the next step failed - resume or refund it under Active trades. | notice, text |
| BTC leg locked - propose the swap to the maker next. | notice, text |
| BTC leg refunded by the taker | text |
| BTC leg refunded: …… | notice, text |
| BTC leg unavailable in this build | `#xswapErr.textContent`, text |
| BTC leg unavailable in this build. | `#xswapErr.textContent`, text |
| BTC lock broadcast. Sending the leg to the maker… | status, text |
| BTC lock tx | text |
| BTC refund after | text |
| BTC refund unavailable in this build | `#xswapErr.textContent`, text |
| BTC refunded: … | text |
| Bitcoin (testnet4) block | text |
| Bitcoin (testnet4) block … | `btcRefundText()`, text |
| Bitcoin (testnet4) block … (testnet4 is at | text |
| Bitcoin (testnet4) block … (testnet4 is at … | text |
| Bitcoin (testnet4) block … (testnet4 is at …, | text |
| Bitcoin (testnet4) block … (testnet4 is at …, … | text |
| Bitcoin (testnet4) block … (testnet4 is at …, … blocks away: | text |
| Bitcoin (testnet4) block … (testnet4 is at …, … blocks away: … | text |
| Bitcoin (testnet4) block … (testnet4 is at …, … blocks away: … at ten minutes a block, though testnet4 blocks come irregularly) | `btcRefundText()`, text |
| Bitcoin (testnet4) block …, which testnet4 has reached | `btcRefundText()`, text |
| Bought … … | text |
| Bought … … with BTC (cross-chain) | text |
| Buy refunded (parked) | text |
| Checking the asset leg is anchored to a Bitcoin block at or above your lock… | status, text |
| Checking the refund timelock… | `rb.title`, text |
| Claim Sequentia leg | text |
| Claim the Sequentia leg | text |
| Claim the Sequentia leg with your secret. This reveals the secret on-chain so the maker can claim your BTC - completing the atomic swap. | text |
| Claim your asset | text |
| Claiming Sequentia leg… | `st.innerHTML` |
| Claiming is blocked until the anchor gate passes. | text |
| Click to copy | `v.title`, text |
| Confirm cross-chain swap | text |
| Confirmed at height | text |
| Connection to the maker was interrupted; retrying. Your BTC stays refundable at | text |
| Connection to the maker was interrupted; retrying. Your BTC stays refundable at … | text |
| Connection to the maker was interrupted; retrying. Your BTC stays refundable at … either way. | text |
| Contacting the maker over the order-book relay… | status, text |
| Contacting the seller… | text |
| Copy failed | `fb.textContent` |
| Could not load cross-chain markets: | text |
| Could not load cross-chain markets: … | `status.textContent`, text |
| Could not load the order book right now - nothing was spent. Try again shortly. | `e.textContent`, text |
| Could not park this trade safely - keeping it active. | notice, text |
| Could not reach the maker just now. The wallet keeps retrying in the background; your BTC is safe and refunds at | text |
| Could not reach the maker just now. The wallet keeps retrying in the background; your BTC is safe and refunds at … | text |
| Could not reach the maker just now. The wallet keeps retrying in the background; your BTC is safe and refunds at … if the swap cannot complete. | `#xswapErr.textContent`, text |
| Could not read the counterparty’s asset lock yet — retrying automatically… | status, text |
| Could not start the swap: | text |
| Could not start the swap: … | text |
| Could not start the swap: … - nothing was spent. | text |
| Cross-chain swap | text |
| Failed: … | `st.textContent` |
| Free the trade slot now; the BTC leg refunds automatically at | text |
| Free the trade slot now; the BTC leg refunds automatically at … | text |
| Free the trade slot now; the BTC leg refunds automatically at …. | `pk.title`, text |
| HTTP … | error |
| Interrupted after your Bitcoin was locked; the maker did not lock the asset. | text |
| Loading cross-chain markets… | `status.innerHTML` |
| Lock BTC & swap | `ok.textContent`, text |
| Lock BTC leg | text |
| Lock the BTC leg | text |
| Locking BTC leg… | `st.innerHTML` |
| Locking your … BTC… | status, text |
| Maker is locking | text |
| Maker is locking … | text |
| Maker is locking … … | text |
| Maker is locking … … on Sequentia… | text |
| Maker is locking … … on Sequentia… · your BTC lock is mined | text |
| Maker is locking … … on Sequentia… · your BTC lock is mined · last Bitcoin block … min ago | text |
| Maker is locking … … on Sequentia… · your BTC lock is mined · last Bitcoin block … min ago · … min elapsed | text |
| Maker is locking … … on Sequentia… · your BTC lock is mined · last Bitcoin block … min ago · … min elapsed · … | status, text |
| Maker locks the asset | text |
| Mandatory anchor gate (the Sequentia value-add): the Sequentia leg must be bound to a Bitcoin block at or after your BTC lock. | text |
| No cross-chain markets | `o.textContent`, text |
| No cross-chain markets on this provider. | text |
| No cross-chain offers to buy this asset yet. Check back, or post your own. | error, text |
| No usable cross-chain offer for this asset. | error, text |
| Not yet · the refund unlocks at Bitcoin block …, about … block(s) away. | `st.textContent`, text |
| Nothing was spent. | text |
| Only do this if the maker stalled / the quote expired and the Sequentia leg was never safely claimable. | text |
| Park · refund runs itself | text |
| Parked BTC leg refunded: | text |
| Parked BTC leg refunded: … | text |
| Parked BTC leg refunded: …… | notice, text |
| Parked. The BTC refunds itself at block | text |
| Parked. The BTC refunds itself at block … | text |
| Parked. The BTC refunds itself at block …; you can trade again now. | notice, text |
| Reclaim your locked BTC (the refund timelock has matured). | `btn.title`, text |
| Reclaim your locked BTC once the timelock (block | text |
| Reclaim your locked BTC once the timelock (block … | text |
| Reclaim your locked BTC once the timelock (block …) matures. | `btn.title`, text |
| Reconnected to the maker · waiting for it to lock the asset… | status, text |
| Refund BTC leg | text |
| Refund the BTC leg | text |
| Refund unlocks at Bitcoin block …, about … more block… away (~… min). | `btn.title`, text |
| Refunded: the BTC leg was refunded to you. | text |
| Refunding BTC leg… | `st.innerHTML` |
| Revealing the secret lets the maker claim your BTC, completing the atomic swap. | text |
| Sequentia (testnet): claiming the Sequentia leg reveals your secret on-chain | text |
| Sequentia anchor_height … ≥ your BTC-leg height … | text |
| Sequentia claim tx | text |
| Sequentia lock tx | text |
| Stopped before revealing your secret: | text |
| Stopped before revealing your secret: … | `#xswapErr.textContent`, text |
| Stopped before revealing your secret: … Your BTC is refundable after | text |
| Stopped before revealing your secret: … Your BTC is refundable after … | text |
| Stopped before revealing your secret: … Your BTC is refundable after …. | `#xswapErr.textContent`, text |
| Stopped before revealing your secret: …. Your BTC is refundable after | text |
| Stopped before revealing your secret: …. Your BTC is refundable after … | text |
| Stopped before revealing your secret: …. Your BTC is refundable after …. | `#xswapErr.textContent`, text |
| Swap complete - | text |
| Swap complete - asset claimed. | notice, text |
| Swap complete - both legs settled, linked by your secret. | text |
| Swap complete - your asset is claimed and settled. | text |
| Swap complete - … | text |
| Swap complete - … claimed. | notice, text |
| T_btc=… · T_seq=… | text |
| Terms didn’t match the offer: | text |
| Terms didn’t match the offer: … | text |
| Terms didn’t match the offer: … - nothing was spent. | text |
| That maker didn’t respond; trying the next resting offer (…/…)… | status, text |
| The BTC funding is still confirming · refund is available once it confirms. | `#xswapErr.textContent`, text |
| The BTC is claimable by the maker only with your secret; you can refund it after the timeout. | text |
| The Sequentia fee rate for … is unavailable right now, so the claim fee cannot be sized safely · your secret was NOT revealed. This retries automatically; your BTC stays refundable after …. | error, text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into competing chains from block | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into competing chains from block … | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into competing chains from block …, and Sequentia anchors no block another chain contests, so its anchor | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into competing chains from block …, and Sequentia anchors no block another chain contests, so its anchor stays at | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into competing chains from block …, and Sequentia anchors no block another chain contests, so its anchor stays at … | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock. Bitcoin testnet4 has split into competing chains from block …, and Sequentia anchors no block another chain contests, so its anchor stays at …. The swap goes on once one chain wins: the hold-up is testnet4, not the maker. | `anchorWaitText()`, text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock: Sequentia anchors block | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock: Sequentia anchors block … | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock: Sequentia anchors block …, your lock is at | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock: Sequentia anchors block …, your lock is at … | text |
| The maker locks the asset once Sequentia anchors a Bitcoin block after your lock: Sequentia anchors block …, your lock is at …. | `anchorWaitText()`, text |
| The maker uses your revealed secret to claim the BTC, and the swap is complete. | text |
| The maker verifies your BTC leg, then locks the Sequentia leg in an anchored Sequentia block. | text |
| The swap didn’t complete: | text |
| The swap didn’t complete: … | text |
| The trade did not start | text |
| The trade did not start… | text |
| The trade did not start…: | text |
| The trade did not start…: … | text |
| The trade did not start…: … Nothing was spent. | text |
| The wallet keeps checking; your BTC is safe and refunds at | text |
| This swap was interrupted after your Bitcoin lock and can no longer complete with the maker. | text |
| This swap was interrupted after your Bitcoin was locked and can no longer complete with the maker. Your BTC is safe and refunds at | text |
| This swap was interrupted after your Bitcoin was locked and can no longer complete with the maker. Your BTC is safe and refunds at … | text |
| This swap was interrupted after your Bitcoin was locked and can no longer complete with the maker. Your BTC is safe and refunds at …. | `#xswapErr.textContent`, text |
| This trade cannot be abandoned: the maker has locked the asset for you, and claiming it is what finishes the trade. If it cannot be claimed, your BTC refunds at | text |
| This trade cannot be abandoned: the maker has locked the asset for you, and claiming it is what finishes the trade. If it cannot be claimed, your BTC refunds at … | text |
| This trade cannot be abandoned: the maker has locked the asset for you, and claiming it is what finishes the trade. If it cannot be claimed, your BTC refunds at … with “Refund BTC leg”. | text |
| This trade cannot be abandoned: you have already received the asset, and it clears once the maker takes the BTC. | text |
| Verify anchor ordering | text |
| Waiting for the maker's asset block to confirm and anchor to Bitcoin (needs anchor ≥ your BTC height …)… | status, text |
| Waiting for the maker’s terms… | status, text |
| Waiting for the next maker’s terms… | status, text |
| Waiting for your BTC lock to mine (the anchor ordering is checked against its mined height)… | status, text |
| You have your asset. The maker uses your revealed secret to claim the BTC, which finishes their side. | text |
| You locked BTC in an HTLC claimable by the maker with your secret, refundable by you after T_btc. | text |
| You will receive | text |
| Your BTC is refundable after | text |
| Your BTC is refundable after … (use “Refund BTC leg”). | text |
| Your BTC is safe and refunds at | text |
| Your BTC is safe and refunds at … | text |
| Your BTC is safe and refunds at …. | text |
| Your BTC-leg height | text |
| Your secret was NOT revealed; refund your BTC after | text |
| amount differs from the taken slice | told to the other side |
| anchor gate not satisfied: … | error |
| cannot claim: … | `#xswapErr.textContent` |
| could not read the chain tips to check the maker’s timeouts | error |
| get a quote first | `#xswapErr.textContent` |
| leg mismatch: … | error |
| maker reserve … … · price … …-atoms per BTC-atom | text |
| no Sequentia leg to claim | error |
| not yet claimable: … (this clears once the maker’s asset block confirms · the wallet retries automatically). | `#xswapErr.textContent` |
| nothing to take (zero amount) | error |
| order-book relay … | error |
| taker cancelled before locking | told to the other side |
| the Bitcoin refund height | `btcRefundText()` |
| the maker fee … BTC is too high | error |
| the maker quoted … BTC, not the … BTC that slice prices to at the signed ratio | error |
| the maker quoted … …, not the … … we asked to take | error |
| the maker sent no Sequentia leg | error |
| the maker’s Bitcoin timeout (block …) is not within … blocks of the testnet4 tip … | error |
| the maker’s Sequentia timeout (block …) leaves less than … blocks after the tip … to claim in | error |
| the maker’s terms were missing a key | error |
| the offer is missing its advertised amounts | error |
| the slice prices to zero BTC (too small to take) | error |
| this amount leaves a …-atom asset leg, below the safe minimum … (dust + fee) - take a larger amount | `minSafeAssetReason()` |
| this amount prices to a …-sat Bitcoin leg, below the safe minimum … (dust + fee) - take a larger amount | `minSafeBtcReason()` |
| too close to the maker's Sequentia refund window (tip … ≥ T_seq … − …); do NOT reveal the secret · let your BTC refund after … | error |
| unexpected broadcast response: … | error |
| you asked for … …, more than the offer's … … | error |
| · last Bitcoin block | text |
| · last Bitcoin block … | text |
| · last Bitcoin block … min ago | text |
| · your BTC lock is broadcast (the maker sees it in the mempool) | text |
| · your BTC lock is mined | text |
| · … min elapsed | text |
| … - but your asset was already claimed. | `describeForwardFailure()` |
| … The wallet keeps checking; your BTC is safe and refunds at … if the swap cannot complete. | `#xswapErr.textContent` |
| … Your BTC is refundable after … (use “Refund BTC leg”). | `describeForwardFailure()` |

# What the wallet says, when and why

Every message a person can meet in the web wallet: errors, notices, questions, reminders and the
words of a review. For each: when it appears, why, where, for how long, and whether it asks for an
answer. `…` stands for an amount, a ticker, a date or a reason filled in at the time.

**Keep this page true.** Whoever adds, changes or removes something the wallet says updates this page
in the same pull request, person or AI ([AGENTS.md](../AGENTS.md)). `messages.test.mjs` fails when a
message quoted here is no longer in the code, or when [MESSAGES_INDEX.md](MESSAGES_INDEX.md), the
complete list read from the code, is out of date. How to do it is [at the end](#changing-a-message).

Contents: [Where messages appear](#where-messages-appear) · [Errors in two layers](#errors-in-two-layers) ·
[Questions and reminders the wallet raises by itself](#questions-and-reminders-the-wallet-raises-by-itself) ·
[Opening, importing, password](#opening-importing-password) · [Balance and sync](#balance-and-sync) ·
[Send](#send) · [Receive and names](#receive-and-names) · [Swap: the form](#swap-the-form) ·
[Swap: BTC on the chain](#swap-btc-on-the-chain) · [Swap: the older hash-locked way](#swap-the-older-hash-locked-way) ·
[Swap: orders on the book](#swap-orders-on-the-book) · [Swap in user mode](#swap-in-user-mode) ·
[Lightning](#lightning) · [Bitcoin ark](#bitcoin-ark) · [Stake](#stake) · [Restricted assets](#restricted-assets) ·
[Issuing assets](#issuing-assets) · [Faucet](#faucet) · [Sites](#sites-asking-the-wallet) ·
[Report a problem](#report-a-problem) · [Errors translated for the reader](#errors-translated-for-the-reader)

## Where messages appear

| Kind | What it looks like | How long | Asks for an answer |
|---|---|---|---|
| **Review** (popup) | A card over the darkened page: what is paid, what is received, the fee | Until a button is pressed. Clicking outside does nothing | Yes: a yellow button that signs, and Cancel. Nothing is signed before it |
| **Question** (popup) | The same card, raised by the wallet itself (an idle stake, a stake that unlocked) | Until answered | Yes |
| **Browser question** (popup) | The browser's own OK / Cancel box | Until answered | Yes |
| **Short notice** (toast) | A strip at the bottom of the screen, 90 characters or fewer | 9 seconds; a newer short notice replaces it | No |
| **Long notice** (toast) | The same strip, over 90 characters | Until OK is pressed; several stack up and none replaces another | Only OK, which closes it |
| **Error line** | Red text under the button that was pressed | Until the form is edited or the action is tried again | No |
| **Swap notice** | Red text above the Place order button, with × | Until × or until an amount is edited. The page scrolls to it | No |
| **Status line** | Grey text, often with a spinner | While the step lasts | No |
| **Card** | A box on a tab (a swap under way, a stake, the faucet) | While what it describes lasts; an ended swap stays until Dismiss | Dismiss, or the step's button |
| **Banner** | A yellow box under the header, or a strip at the bottom with ✕ | Until its button or ✕ is pressed | Optional |
| **Hint** | Small grey text beside a field | While it applies | No |

Phones show the same messages; notices span the width of the screen. **User mode** and **developer
mode** have words of their own where noted. User mode never names a rail, a maker or a contract
([DEFAULT_MODE.md](DEFAULT_MODE.md)).

## Errors in two layers

An error is one or two sentences for the person using the wallet: what happened, whether anything
moved, what to do. Under it, closed, is **Technical details**: what the code said, the time (UTC) and the page's
version, with a Copy button (`error-details.js`). It is scrubbed like a problem report: no key,
address or transaction id. When the sentence is all there is to know, there are no details.

The way from a failure to the screen:

1. Code throws a short message of its own (`max 8 decimals for this asset`).
2. `prettyErr` or `plainErr` (index.html) looks for its words, in this order: not enough balance,
   the Lightning limit, a refusal by the network (`node-reject.js`), something typed
   (`input-help.js`), an offer that cannot be traded (`trade-refusal.js`), then the causes listed
   under [Errors translated for the reader](#errors-translated-for-the-reader).
3. What none of them knows, and does not read as a sentence, becomes the last resort below. Its details say what it was.

| Message | When and why | What to do |
|---|---|---|
| “Something went wrong - please try again.” | An error nobody foresaw. It is shown instead of internals nobody could act on | Try again; if it repeats, Report a problem with the Technical details. For a developer: give this cause words of its own |
| “Technical details” | Under any error that hides more than it says | Open it to copy the cause into a bug report |

## Questions and reminders the wallet raises by itself

These appear without anybody pressing a button.

| Message | When and why | Where, how long | Answer |
|---|---|---|---|
| “Your recovery phrase is stored unencrypted in this browser. Set a password to encrypt it.” | Each time a wallet with no password is opened | Banner on every tab, until a button is pressed; back at the next opening | Encrypt wallet opens Settings; Later hides it for now |
| “Your stake is not making blocks” | See [the idle stake question](#the-idle-stake-question) | Question, until answered | Join, Take back, or Not now |
| “Your stake’s lock has passed.” | The owner chose “Take back when it unlocks” and the lock has now passed | Question, at most once per opening of the page | Take back now opens the review; Keep staked drops the reminder |
| “Your stake can return to your wallet.” | The two weeks after taking a stake back are over | Question, at most once per opening of the page | Return to wallet opens the review; Not now asks at the next opening |
| “The wallet is open in another tab” | A second tab of the same wallet. Two tabs could spend the same UTXO twice | Card in place of the wallet, until this tab is reloaded | Use the other tab, or close it and reload this one |
| “Opening your … Lightning channel in the background. We’ll let you know when it’s open.” | A move to Lightning was sent to the background | Strip at the bottom, until ✕ or until the channel opens | ✕ hides it; the opening goes on |
| “A payment of … … may have gone before the page closed: check Activity before sending it again.” | The page closed while a payment was being sent, and the wallet cannot tell whether it left | Long notice at the next opening | OK |
| “… … was not sent: nothing left your wallet.” | The same, and the wallet knows it did not leave | Notice at the next opening | No |
| “Your payment of … … to … did not arrive. Report a problem, so it can be put right.” | A payment was made and then undone before reaching the address | Long notice, and its row in History | OK |
| “The service that holds your funds for instant payments is not answering. Your funds are still yours: wait for it to come back, or take them home to your own address now.” | The Ark operator has been silent past the wallet's patience | Balance, while it lasts | Take my funds home prices it first and asks again |
| “Found a sale under way. It goes on by itself.” · “Found … sales under way. They go on by themselves.” | The wallet was opened from its phrase, or on another device, while a sale of BTC on the chain was open. It was rebuilt from the chain and from a sealed note left with the completion services | Short notice after the first sync, once per sale; its card on Swap says “Found again from your recovery phrase.” | No |
| Leave page? (the browser's own words) | Closing the page between confirming a BTC purchase and its payment being sent | Browser question | Stay: the swap needs the page for a minute or two |

### The idle stake question

**Why.** A stake earns only when a pool makes blocks with it: this wallet cannot make blocks itself.
A stake that is in no pool earns nothing, so its owner is asked once what to do.

**When.** After the Stake readings that follow each sync and each visit to the Stake tab, if all of these hold: the stake is
confirmed and still counts as stake; this wallet is in no pool and no join is under way; every stake
and the list of pools were read just now, completely; no other popup is open; and this stake was
never answered about before. That happens after staking without choosing a pool, after leaving one,
after a join that never finished, or after restoring the wallet on a new device (the answers are
kept in the browser, so a new one asks again).

**How long, how often.** It stays until answered. Each stake is asked about **once**, whatever the
answer; a stake made later is asked about on its own.

```mermaid
flowchart TD
  A[Stake confirmed, in no pool] --> B{Already answered about it?}
  B -- yes --> Z[Nothing is shown]
  B -- no --> C[Question: Your stake is not making blocks]
  C -- Join --> D[Review of the join] -- Confirm --> E[In a pool: earns]
  C -- Take back, lock passed --> F[Review] -- Confirm --> G[Stops counting. About two weeks]
  C -- Take back when it unlocks --> H[Reminder set] --> I[Lock passes: Your stake's lock has passed] --> F
  C -- Not now --> Z
  G --> J[Your stake can return to your wallet] --> K[Review] -- Confirm --> L[Back in the balance]
```

| Message | When and why |
|---|---|
| “Your … stake is in no pool, so it makes no blocks and earns nothing: this wallet cannot make blocks itself.” | The reason, one stake |
| “Your … stakes, … in all, are in no pool, so they make no blocks and earn nothing: this wallet cannot make blocks itself.” | The reason, several stakes |
| “What would you like to do with it?” | Above the two choices, Join a pool and Take it back |
| “No pool can be suggested right now: none of the pools making blocks meets everything this wallet asks of a pool it suggests. You can still choose one yourself on the Stake tab.” | Pools work but none passes: declared, producing, pays its members on the chain, no change announced, under a third of all stake |
| “No pool is making blocks right now, so there is none to join yet.” | No pool works |
| “It stops counting as stake once this confirms, and is ready to return to your wallet about two weeks later.” | Take back, lock already passed |
| “When its lock has passed, this wallet shows you that step to confirm.” | Short notice after choosing Take back when it unlocks |
| “Checking that this wallet is in no pool…” | After pressing Join: another device may have joined meanwhile |
| “This wallet is already in a pool, or joining one. Nothing was done.” | It had |
| “Could not check whether this wallet is in a pool. Nothing was done; try again in a moment.” | The network did not answer |

## Opening, importing, password

Error lines under the form, until the next try, unless noted.

| Message | When and why |
|---|---|
| “Failed to load:” | The page could not start: an old browser, or a file that did not download. In place of the wallet; reload |
| “Enter your recovery phrase” | Import pressed with the field empty |
| “Invalid phrase: …” | A word is misspelled, missing or out of order; the end says which check failed |
| “This phrase is valid both as a BIP39 recovery phrase and as an Electrum seed. OK: import it as an Electrum seed. Cancel: import it as a BIP39 phrase.” | Browser question. The two give different wallets: pick the program it came from |
| “We suggest creating a new wallet and moving your funds to it. OK: open this wallet anyway. Cancel: go back.” | Browser question after a warning about a weak phrase |
| “Choose a password of at least … characters.” | Too short |
| “Passwords do not match.” | The two fields differ |
| “New passwords do not match.” | The same, changing it |
| “Enter your current password.” | Changing it without the current one |
| “Enter your password.” | Unlock pressed with the field empty |
| “Wallet encrypted. Your recovery phrase is no longer stored in plain text.” | Done. Green line |
| “Password updated.” | Done. Green line |
| “Remove this encrypted wallet from the browser? Make sure you have your recovery phrase backed up.” | Browser question. Without the phrase, the money is lost |
| “You are buying with BTC right now. Wait until its payment is sent: from then on the swap goes on without this browser, and what you bought, or your BTC, comes to this same phrase.” | Browser question, removing a wallet during a purchase |
| “You have a sale under way. It goes on without this browser: import the same phrase again to follow it.” | Browser question, removing a wallet during a sale |

## Balance and sync

| Message | When and why | Where, how long |
|---|---|---|
| “Up to date.” | The last sync finished | Balance, until the next |
| “Syncing… finding everything this wallet holds.” | First opening in this browser. Figures would be wrong before it ends | In place of the date of the figures |
| “Syncing… this wallet has a long history, so finding everything it holds takes a few minutes. Nothing has moved, and it opens by itself once it has.” | The same, after two minutes | Same place |
| “Syncing… finding everything this wallet holds is taking far longer than it should. Nothing has moved, and your funds are still yours. Reload the page to start again.” | The same, after thirty minutes | Same place |
| “Your wallet is still reading the chain since you opened it. Try again once it finishes; Balance shows your last known balance meanwhile.” | A payment tried before the first sync ended | Error line |
| “… … arriving, in about a minute” | Money seen but not in a block: its sender can still replace it | Under the figure |
| “… … moved out of the Ark to keep it safe while you were away” | The wallet had to act on its own while closed | Under the figure |
| “… … being redone after a Bitcoin reorganisation” | Bitcoin replaced a block; the network repeats what was in it | Under the figure |
| “Not in the asset registry. Anyone can issue an asset with any ticker. Verify the issuer before trusting or trading it.” | An asset nobody has verified | Tooltip on its badge |
| “Supervised asset: its issuer can freeze holdings at ordinary addresses, by consensus rule.” | What the asset is, not a fault | Tooltip on its badge |
| “Price feed not reached this session; shown values use cached rates of unknown age.” | The values in dollars may be old; the balances are not | Tooltip |

## Your UTXOs and consolidating them

Settings, **Your UTXOs** (in developer mode also **UTXOs…** in the BTC row of Balance) lists what the
wallet holds on the chain, piece by piece with its address, and joins the BTC ones into one. The words
are `UTXO_WORDS` in `utxos.js`, the same in Ambra.

| Message | When | Where and how long |
|---|---|---|
| “Reading your UTXOs…” | The list is being read | In the window, until read |
| “Your Bitcoin UTXOs could not be read just now. Check your connection and try again in a minute.” | An explorer does not answer: the list would be short, so none is shown | In the window |
| “Nothing to consolidate: you need at least two confirmed UTXOs.” | None or one is confirmed | Under the list; the button is off |
| “Nothing to consolidate: these UTXOs are worth less than the network fee to join them.” | Too small to be worth it | The same |
| “A swap is about to pay with your BTC. You can consolidate once its payment is sent.” | A purchase with the payment lock is confirmed and its payment not sent yet: consolidating would take the UTXOs it pays with | The same, and again on the button of the review |
| “You also hold … BTC in the Ark, as VTXOs. They are not listed here and need no consolidating.” | BTC is in the Bitcoin ark | Under the list |
| “Consolidate … UTXOs into one” | The review: how many, the new address, the fee, what is left | Until confirmed or cancelled |
| “… still waiting for confirmation” · “… worth less than the network fee to spend” · “… over the most one transaction joins: consolidate again afterwards” | What the consolidation leaves out, and why | “Left out”, in the review |
| “Not sent: …” | The network refused it, with the reason | In the review; the button can be pressed again |
| “Sent. Your … UTXOs become one with the next Bitcoin confirmation. You can close this.” | Sent | In the review, until closed |

## Send

**Something typed wrong.** Error line under Review & send. Nothing is built or signed. The words are in `input-help.js`.

| Message | When and why |
|---|---|
| “Enter who to pay: an address, a payment name, a receive code or an invoice.” | The recipient is empty |
| “This address is not right: a character is missing or wrong. Copy it again from whoever gave it to you, and do not correct it by hand.” | The address fails its own check. The expected characters are never suggested: a corrected address can belong to nobody |
| “This address is on the real Bitcoin or Liquid network, and this wallet is on the testnet. Ask for a testnet address: it starts with tb1.” | bc1…, 1…, 3… or a Liquid address |
| “Enter an amount.” | The amount is empty |
| “This is not an amount. Write a number, like ….” | Letters, signs, two decimal marks. The example uses the decimal mark of the browser's language |
| “This amount can be read in two ways. Write 1000 for one thousand, or use a comma for decimals.” | `1.000` where the comma marks decimals |
| “This asset has at most … decimal places.” | More decimals than the asset has |
| “This asset is counted in whole units: enter no decimals.” | Decimals in an asset that has none |
| “Enter an amount above zero.” | Zero |
| “This is too little for Bitcoin to carry. Send at least … BTC to this address.” | Below what Bitcoin nodes relay |
| “This wallet has no confirmed BTC to send yet.” | No BTC, or it is still arriving |
| “You do not have enough BTC for this amount and its network fee. Enter less, or press Max to send everything.” | The amount alone may fit; with the fee it does not |
| “Not enough …: … … short, counting the network fee when it is paid in …. Lower the amount, or pay the fee in another asset.” | The same for an asset |
| “You need a little more … for the network fee: … … short. Receive a little more …, or pay the fee in another asset.” | The amount fits, its fee does not |
| “Bitcoin and other assets go in separate payments. Remove one of them and send it afterwards.” | They live on two chains |
| “A receive code is paid on its own: send it without other recipients.” | A code beside other recipients |
| “A receive code takes Sequentia assets. For BTC, use an address or an invoice.” | BTC to a code that cannot take it |
| “Bitcoin can only be sent to a non-confidential address (tb1…).” | BTC to a confidential Sequentia address |

**Then the review**: a popup with the recipient, the amount and the fee. Confirm & sign sends; Cancel closes it with nothing done.

| Message | When and why | Where, how long |
|---|---|---|
| “First payment to …. Its mark is …. Check it with the recipient.” | A payment name never paid from here | In the review |
| “This name was registered …. Confirm it with the recipient before sending.” | A very recent name can imitate a known one | In the review; Confirm stays off until the box “I checked this mark with the recipient” is ticked |
| “This name now belongs to another wallet than the one you paid before, so nothing was sent. Ask the recipient for their full code.” | The name changed hands | Error line |
| “The recipient's wallet is offline. Try again when it is open.” | The name is paid through an invoice only an open wallet makes | Error line |
| “This payment’s amount and asset can still be worked out by anyone reading the chain.” | User mode, to a confidential address: what it does not hide | In the review |
| “The fee went up, so nothing was sent. Here it is with the fee now.” | The fee changed between the review and Confirm | The review opens again: confirm again |
| “This review was open too long, so its figures may be old. Close it and start again.” | An old review | In the review |
| “The same payment is already on its way: sending this pays it twice.” | Same recipient and amount, moments ago | In the review |

**After Confirm.**

| Message | When and why | Where, how long |
|---|---|---|
| “Preparing…” | The payment is being built | On the button |
| “Sent … … (… s).” | It arrived in seconds | In the review, until closed |
| “Sent … …. It arrives after the next block, in about a minute.” | It went on the chain | In the review, until closed |
| “Sending … …. Keep this page open until it is sent.” | Money has to be moved first | In the review and in History |
| “Goes through in about a minute” | It waits for the operator's settlement | History, on its row |
| “Nothing was sent, and your money is still yours. It can go to an address: ask for one, or paste one.” | The instant way refused it | In the review |
| “The network refused this transaction, so nothing was sent.” | The node refused it; the details hold its reason | Error line |
| “This transaction conflicts with one already in the mempool or a block; it may have already confirmed.” | Sent twice, or replaced elsewhere | Error line: refresh first |
| “Taking longer than usual: the wallet paid a little more to speed it up.” | User mode raised the fee by itself, within its limit | History, on its row |
| “This transaction does not signal replace-by-fee; use Speed up (CPFP) instead.” | Replace pressed on a payment that cannot be replaced | Short notice |
| “Replace failed: …” · “Speed up failed: …” | It could not be sent; the first payment is unchanged | Notice, or in the review |

## Receive and names

| Message | When and why | Where, how long |
|---|---|---|
| “Scan or share to get paid in BTC or any asset.” | Always | Under the QR code |
| “Making your receive code…” | A new code is asked for | In place of the QR code |
| “Payment arriving…” | A payment to this code was seen | Under the QR code, until it counts |
| “Any Sequentia asset, any amount, paid to your confidential address.” | The confidential address is shown | Under the QR code |
| “Too many lookups from your network. Try again in a minute.” | The name service limits requests | Error line |
| “Too many names were made from your network just now. Try again in a few minutes.” | The same, making a name | Under the name |
| “No word name is free for this wallet now. Choose your own instead.” | Choosing a name | Under the name |
| “QR decoder is unavailable; paste or type the address instead.” · “No QR code found in that image. Try another.” · “Could not read that image.” | Scanning | In the scanner, until the next try |
| “Live camera needs a secure (https) connection. Upload or photograph the QR instead.” | The browser forbids the camera here | In the scanner |
| “Copy failed” | The browser refused the clipboard: select the text by hand | On the button, about a second |

## Swap: the form

One line under **Place order** always says what the form waits for. The button stays off until it is empty.

| Message | When and why |
|---|---|
| “Choose what you pay and what you receive.” | Step 1 |
| “Enter how much you pay, or how much you want to receive; the other side fills in at the best price.” | Step 2 |
| “Choose how you pay and how you receive: on-chain, or over Lightning.” | Step 3 |
| “Getting a price for this amount…” | Step 4, a second or two |
| “This is not an amount. Write a number, like ….” · “Enter an amount above zero.” · “Finish typing the amount.” | The amount cannot be read. The other side empties, so an old price is never shown beside it |
| “… has at most … decimal places.” · “… is counted in whole units: enter no decimals.” | Too many decimals |
| “Enter a larger amount: the smallest one is shown above.” | With the line below, beside the price |
| “The smallest amount you can … here is … … (… …).” | Under it, fees would eat the trade. Use minimum fills it in |
| “limited to … — that is all this offer has right now” | More was asked than is on offer. The figures and the review show what you would really get |

Red line under it (`swErr`), until the amount is edited:

| Message | When and why |
|---|---|
| “You only hold … …” | The balance does not cover it, or not the fee on top |
| “You need about … … for the fee, but hold ….” | The fee asset is short: pick another |
| “Could not reach the order book right now. Check your connection and try again (re-enter the amount to retry).” | The relay does not answer |
| “Offers are resting, but the matching feed could not be reached…. Check your connection and try again (re-enter the amount to retry).” | The book is visible, the service that prices it is not |
| “Nothing is resting that crosses your price for …/….” | Market order with nobody on the other side: switch to Limit |
| “This trade isn’t available right now - try again shortly.” · “This trade could not be placed right now - try again shortly.” | Neither the best offer nor the next can be settled the way chosen |
| “You already have a trade in progress. Finish or refund it first (open it under Active trades) before starting another.” | Some kinds run one at a time |
| “The offer changed while you reviewed · re-quote and try again.” | The price moved during the review |

**A trade that did not start** (`trade-refusal.js`). Swap notice, with ×; ends with “Nothing was spent.”, or “Nothing was sold.” when selling.

| Message | When and why |
|---|---|
| “Someone else has just taken part of this offer, so less is left than you asked for. Check the amount still on offer and try again.” | Several people trade with one offer at the same time, each on a part of it. Between the price and the click, others took some |
| “Someone else has just taken this offer. Choose another one.” | The same, and nothing is left |
| “This offer is no longer there: someone else took it, or its price has changed. Look at what is on offer now and try again.” | The offer left the book |
| “This offer is taken by another trade until it settles, usually after one Bitcoin block. Try again then.” | An older maker serves one trade at a time |
| “This amount is smaller than the offer accepts. Enter a larger one.” | Under the offer's minimum |
| “The time to confirm ran out. Try again to get a fresh price.” | The review stayed open past two and a half minutes |
| “Your confirmed BTC does not cover this amount and the network fee. Bitcoin you received a moment ago can be used after its first confirmation.” | Buying with BTC on the chain: checked before the seller is asked to lock anything |
| “Your BTC is split into too many pieces (UTXOs) for one swap. Swap a smaller amount, or join them first: open Settings, Your UTXOs, and press Consolidate UTXOs. You can swap after one Bitcoin confirmation.” | The same check: the payment would take more than seven UTXOs, and its proof would not fit the fee it was priced for |
| “The service that keeps your asset safe did not answer, so the sale did not start. Try again in a minute.” | Selling: the wallet leaves its way back with that service before it locks anything |
| “The seller could not set the asset aside just now. Try again in a minute.” | The maker's UTXOs were busy |
| “The order book cannot be reached just now. Check your connection and try again.” | The relay does not answer |
| “The wallet cannot read the network just now. Check your connection and try again in a minute.” | An explorer does not answer |
| “The other side did not answer. Try again in a moment, or choose another offer.” | The maker is offline or slow |

## Swap: BTC on the chain

The payment lock (`paylock.js`, `paylock-view.js`), where the page offers it. The seller locks the
asset for this buyer; the buyer makes an ordinary Bitcoin payment; the payment itself opens the lock.

```mermaid
sequenceDiagram
  participant B as Buyer
  participant S as Seller
  B->>S: Place order: Contacting the seller…
  S-->>B: Review, price held for 2:30
  Note over B: Confirm. From here the swap cannot be cancelled
  S->>S: Locks the asset
  B->>B: Checks the lock (about a minute). Keep the page open
  B->>S: Pays. The page can be closed
  Note over B,S: One Bitcoin block, about 10 minutes
  S-->>B: The asset arrives; the bitcoin reaches the seller
  Note over B,S: Not paid in time: the asset returns to the seller, about two hours in all
```

**The review** (popup).

| Message | When and why |
|---|---|
| “Contacting the seller…” · “Contacting the buyer…” | Before the review, a few seconds |
| “The buyer is finishing another trade. Trying again…” | The offer is held for an instant by someone else |
| “Once you confirm, the seller locks the asset for you and the swap can't be cancelled.” | Buying. The last moment to say no |
| “Once you confirm, your asset is locked for the buyer and the swap can't be cancelled.” | Selling |
| “This price is held for you for …:….” | Counts down from 2:30. At zero the review closes and nothing is spent |
| “If the buyer doesn't pay, your asset comes back in about two hours. Open the wallet then.” | Selling: the worst case |

Cancel, a reload or a closed tab at this point commit nothing. A double click confirms once.

**The card** at the top of Swap, one per swap, in both modes. It follows the swap to its end, also after a reload.

| Message | Who | When and why | May the page be closed? |
|---|---|---|---|
| “Waiting for the seller to lock the asset” | Buyer | After Confirm | No |
| “Looking for the seller's lock on the chain” | Buyer | The connection to the seller dropped: the wallet looks on the chain instead | No |
| “Checking the seller's lock. This takes about a minute” | Buyer | The lock must be in a certified block before any payment | No |
| “Preparing your payment: … Trying again” | Buyer | Something failed on the way (an explorer, funds still arriving); tried again while there is time | No |
| “Reaching the service that completes the swap” | Buyer | It does not answer: the wallet waits rather than pay | No |
| “Payment sent. Waiting for a Bitcoin block” | Buyer | About 10 minutes; blocks can be slower | Yes |
| “Paid. Collecting the asset” | Buyer | The payment is in a block | Yes |
| “The asset arrived. Waiting for it to be final” | Buyer | A minute or two | Yes |
| “The payment did not confirm in time. Taking it back” | Buyer | Two blocks from the deadline and still unconfirmed | Better not |
| “Locking your asset” | Seller | After Confirm | Yes |
| “Asset locked. Waiting for the buyer's payment to confirm” | Seller | One Bitcoin block after the buyer pays | Yes |
| “Paid. Moving the bitcoin to your wallet” | Seller | One more block | Yes, and open it again later |
| “The bitcoin is in your wallet” | Seller | Done but for a few more blocks | Yes |
| “Nobody paid. Your asset comes back about an hour after the deadline” | Seller | The buyer vanished | Yes, and open it again then |
| “The payment left Bitcoin's chain” | Seller | Bitcoin replaced the block: the buyer's claim is void too | Yes |

**How it ends.** A notice, and on the card until Dismiss.

| Message | Meaning |
|---|---|
| “Swap complete: the asset is in your wallet” · “Swap complete: the bitcoin is in your wallet” | Done |
| “Nobody paid: your asset is back in your wallet” | Nothing lost but the network fees |
| “The swap did not go through. Nothing was paid” | The seller never locked, or the time ran out before paying |
| “The payment did not confirm in time, so your wallet took it back. Only the network fee was spent” | The payment was replaced by a return to this wallet |
| “The payment confirmed after the deadline, so it did not buy the asset. Only the seller can return it” | Very rare: the return and the payment raced, and the payment won late. Report a problem |

## Swap: the older hash-locked way

Used with makers without the payment lock. Developer mode; a card with numbered steps, and one trade at a time.

| Message | When and why | Where, how long |
|---|---|---|
| “Confirm cross-chain swap” | Before any BTC is locked | Review |
| “Waiting for the maker’s terms…” · “That maker didn’t respond; trying the next resting offer (…/…)…” | Finding a maker | Step line |
| “Locking your … BTC…” | From here the BTC is committed until it is used or refunded | Step line |
| “Checking the asset leg is anchored to a Bitcoin block at or above your lock…” | The safety check before revealing the secret | Step line, up to a few blocks |
| “Swap complete - … claimed.” | Done | Short notice |
| “Could not reach the maker just now. The wallet keeps retrying in the background; your BTC is safe and refunds at … if the swap cannot complete” | The maker went quiet after the lock | Error line on the card |
| “This swap was interrupted after your Bitcoin was locked and can no longer complete with the maker. Your BTC is safe and refunds at ….” | It cannot finish: only the refund is left | Error line on the card |
| “Not yet · the refund unlocks at Bitcoin block …, about … block(s) away.” | Refund pressed too early | In the review |
| “Parked. The BTC refunds itself at block …; you can trade again now.” | Park pressed: the refund runs by itself while the wallet is open | Short notice |
| “BTC leg refunded: ……” · “Asset leg refunded: ……” | The money is back | Short notice |

## Swap: orders on the book

| Message | When and why | Where, how long |
|---|---|---|
| “Order placed · resting on-chain; it fills when matched, even offline.” | Limit order placed | Short notice |
| “Market order filled · received … ….” | Done | Short notice |
| “Filled what the book had · received … …. The rest did not fill (thin book) and was NOT rested — switch to Limit to rest an order.” | A market order never rests | Long notice |
| “Filled part of the order · received … …. An offer it was counting on could not be taken, so it stopped rather than take worse ones; place the rest again to see the price now.” | Another person took an offer midway | Long notice |
| “: you would now pay only up to … …, and receive about … … (…% less). Nothing was filled. Confirm again to accept it.” | The book moved during the review | In the review; asks again |
| “Order cancelled · reclaimed on-chain (……).” | Cancel done | Short notice |
| “This order was filled: nothing is left in it to take back.” | Cancel came too late, which is good news | Short notice |
| “Order delisted. The locked … is reclaimable on-chain after ….” | Off the book; the funds come back when the lock opens | Short or long notice |
| “Cancel failed: …” · “Re-post failed: …” | Nothing changed; try again | Notice |
| “Recovering … interrupted trades - keep this tab open until it settles or refunds.” | Opening the wallet with trades left halfway | Short notice |

## Swap in user mode

One form, and a card under **Your trades** for each trade. The words are `USER_WORDS` (`user-trade.js`).

| Message | When and why | Where, how long |
|---|---|---|
| “There is no market for … with … right now.” · “Not offered right now: nobody offers … for … in one step.” | Nobody on the other side | Under the form, while true |
| “The book can fill up to … now.” | More was asked than is on offer | Under the form |
| “That amount is too small to trade.” · “That is more than your ….” · “You have no … to trade.” | The amount | Under the form |
| “Your … is on its way: it is ready to trade in a minute or two. Nothing has moved.” | Just received | Under the form; clears by itself |
| “Getting the exact price…” | Up to a minute | In the review |
| “The price moved. Here is the new one.” | During the review | In the review; confirm again |
| “No one has confirmed a price for this yet. Your wallet asks again by itself while this is open. Nothing has moved.” | No maker answered | In the review |
| “Keep this page open: your BTC is paid once what you buy is held for you, within about … minute…. Nothing has left your wallet yet. If the page closes first, nothing is traded.” | Paying in BTC | Card |
| “Received, settling” | Yours to use already; the network is finishing | Card |
| “Returned: nothing traded.” | It could not complete and what was paid is back. Variants say why: the price moved, it took too long, the offer ran out | Card and notice |
| “Undone: this trade did not complete. What you paid is coming back to you, within about two days.” | It failed after paying: the slow, safe way back | Card |
| “This trade could not be made. Nothing moved.” | Refused before anything was signed | Card |

## Lightning

Developer mode, on Balance, Receive and Swap.

| Message | When and why | Where, how long |
|---|---|---|
| “⚡ Lightning offline” · “⚡ LN connecting…” · “⚡ LN ready” | State of the hosted node | Pill at the top, while true |
| “Your Lightning node is ready. Preparing the channel…” | Moving money to Lightning | In the popup; Continue in background hides it |
| “Setting up your … Lightning channel in the background. Keep the wallet open; we’ll let you know when it’s ready.” | After Continue in background | Long notice |
| “Moved … to Lightning” · “New Lightning channel open” | Done | Short notice |
| “Couldn’t finish moving … to Lightning: …” | It stopped; the money is on the chain or in the node's own address | Notice |
| “Amount exceeds your on-chain … balance.” · “Minimum channel is 546 sats (the dust limit).” | The amount | In the popup |
| “You can receive up to … … over Lightning now. More is ready to receive …: ask for less, or make the invoice then.” | An invoice larger than the room | Under the form |
| “This payment is over the daily limit your device sets for payments like it…. Nothing was sent.” | The limit in Settings | Error line |
| “Closing the channel (your device is co-signing)…” | Closing | In the popup, a minute or so |
| “The routing peer did not answer, so the channel closed unilaterally (transaction …).” | The money arrives after the channel's delay instead of at once | In the popup |

## Bitcoin ark

| Message | When and why | Where, how long |
|---|---|---|
| “… BTC arriving” | Seen, not final | Under the figure |
| “Sent … BTC (… s).” · “Sent … BTC. It arrives after a Bitcoin block.” | Paid | In the review |
| “On its way: waiting for the other side to accept it.” | An invoice being paid | Under the form |
| “Not paid: the payment came back, and the BTC is in your balance again.” | It was refused on the way | Under the form |
| “The service holding … BTC for instant payments stopped renewing it, so it is moving to your Bitcoin address. Bitcoin network fees: about … BTC, paid from your Bitcoin address.” | The wallet protects the money by itself | Long notice and Balance, until it arrives |
| “The service holding … BTC for instant payments stopped renewing it, and it needs renewing within a day.” | The same, with no BTC to pay the network: send the amount it names to the address shown | Balance, until done. **Act within a day** |
| “The service for instant payments asked … BTC to take in … BTC, more than the wallet pays by itself, so that BTC stays at your Bitcoin address.” | The fee is over the wallet's own limit | Balance |

## Stake

Every step opens a review; nothing is signed before Confirm.

| Message | When and why | Where, how long |
|---|---|---|
| “enter an amount to stake” · “stake is below the network minimum of … tSEQ” | The amount | Error line |
| “Not enough tSEQ for the stake and its fee: stake a little less, or hold an asset that can pay the fee.” | The fee does not fit | Error line |
| “Not in a pool: your stake makes no blocks and earns nothing, because this wallet cannot make blocks itself. Choose a pool below.” | Staked with no pool | On the card, while true |
| “In a pool: your stake makes blocks through the pool below. Your stake has not moved.” | All is well | On the card |
| “Reading today’s network fees. Joining, moving, leaving and taking back wait until they are read.” | A moment after opening | Line on the tab |
| “Today’s network fees could not be read, so joining, moving, leaving and taking back wait. Nothing was done.” | The network did not answer; Try again beside it | Line on the tab |
| “Joining …: waiting for a block.” | The step was sent | On the card, about a minute |
| “This join was not included in time. You can join again.” | It missed its blocks. Nothing is lost | On the card |
| “The network did not take this …: ….” | Refused, with the reason: the fee, a spent UTXO, a rule | In the review and on the card until the next block |
| “No answer came from the network, so this wallet cannot tell yet whether this step went out. This screen shows where you stand.” | The connection dropped at the wrong moment: wait, do not repeat | In the review |
| “With your stake in it, this pool would hold … of all stake: a third or more.” | A pool that large can stop the network | In the review, before joining |
| “This pool has announced a change to what it pays, from about … (in … blocks): … If you do not accept it, leave the pool before then.” | The pool changed its terms | On the card, until it takes effect |
| “This pool has made far fewer blocks than its stake is owed. While that lasts, your stake earns you little through it.” | The pool works badly | On the card, while true |
| “This pool shares what it earns in a pot on the chain that anyone can pay out. If you leave before your share is paid out, you give it up: have it paid out first.” | Leaving such a pool | In the review |
| “can be taken back from … (about … days)” | The lock | On the stake's line |
| “Taking back · ready to return to this wallet after Bitcoin block … (… blocks to go, about … days)” | The two weeks after taking back | On the stake's line |
| “Not ready yet: it can return to this wallet in a few minutes. Try again then.” | Return pressed a little early | In the review |
| “Converted … staking reward….” | Rewards were exchanged for the asset chosen | Short notice |

The question about a stake in no pool is [above](#the-idle-stake-question).

## Restricted assets

| Message | When and why | Where, how long |
|---|---|---|
| “Only holders approved by … can hold …. Ask them to approve this wallet, then come back to buy.” | The issuer decides who may hold it | In place of the trade |
| “This wallet is paused for this asset by its issuer.” · “This wallet is not yet approved for this asset.” | Why | Same place |
| “… cannot change hands yet: its issuer set a date from which it can.” · “That is more than this asset allows in one trade: try a smaller amount.” | The issuer's rules | Same place |
| “… is a supervised asset and cannot be sent to a confidential address or in the same payment as one.” | Its issuer must be able to read it | Error line on Send |
| “Restricted assets can't be sent together with on-chain assets” · “Send one restricted asset at a time” | One at a time | Error line on Send |

## Issuing assets

| Message | When and why | Where, how long |
|---|---|---|
| “This cannot be changed after issuing.” | The number of decimals | Under the field, while typing |
| “The amount you issue now is all there will ever be: nobody, you included, can issue more.” | No reissuance token chosen | Under the field |
| “This wallet receives one reissuance token (TICKER-RT), shown in your balance.” | One was chosen: losing it fixes the supply | Under the field |
| “Issued. It lists in the public registry once the issuance confirms on-chain.” | Done | Short notice |
| “Issued. Could not reach the asset registry (…).” · “Issued. Registry listing was declined: HTTP …” | The asset exists; its listing does not yet | Notice |

## Faucet

| Message | When and why | Where, how long |
|---|---|---|
| “The faucet pays each asset once per wallet.” | The rule | On the card |
| “Wallet is still opening. Please request from the faucet again shortly.” | Pressed too early | On the card |
| “Received … ✓ ·” | In the balance | On the card |
| “The faucet sent …. It shows in your balance as soon as your wallet has taken it in, usually within a few minutes.” | Sent, not taken in yet | On the card |
| “Faucet error: …” | Refused or unreachable | On the card, until the next try |

## Sites asking the wallet

A site can ask; only the owner answers. Always a review, until answered. Closing it answers no.

| Message | When and why |
|---|---|
| “Sign a transaction for …?” | The site built it: the review shows what this signature gives and gets |
| “this wallet cannot read that transaction, so it signs nothing” | Refused by the wallet itself |
| “Place an order?” | The site proposes an order |
| “The price moved before this was sent: it is now … for …. Nothing has moved.” | The figures shown are no longer true |
| “is requesting this signature. Review it below; nothing is sent until you press Send after signing.” | Signing a message for a site |

## Report a problem

More → Report a problem. It shows exactly what will be sent before sending it.

| Message | When and why |
|---|---|
| “Describe what happened.” | The text is empty |
| “This looks like your recovery phrase. Never share it with anyone: remove it, then send again.” | Three or more words of the phrase were typed. Nothing is sent |
| “Report sent. Its number is #…. Thank you.” | Done; keep the number |
| “This report was already sent.” · “Too many reports from here. Try again later.” · “This report is too long. Shorten it, then send again.” · “The report could not be sent. Check your connection and try again.” | Not sent, and why |

## Errors translated for the reader

What `prettyErr` makes of errors from outside the wallet, wherever they come up.

| Message | Cause |
|---|---|
| “The fee is too low for the network to accept; raise the fee rate and try again.” | The node's minimum went up |
| “The wallet cannot read the network just now, so nothing was sent. Check your connection and try again in a minute.” | An explorer is down, or the device is offline |
| “The wallet is locked. Unlock it with your password, then try again.” | Locked meanwhile |
| “The other side answered with a different swap from the one you reviewed (paying you less, paying elsewhere or changing how you are paid), so this wallet signed nothing and nothing moved. Take another offer.” | A faulty or dishonest maker, stopped before signing |
| “The other side of this trade changed before it completed, so it was refused rather than paid to the wrong party.” | The same, later in the trade |
| “The other side did not recognise this payment, so nothing was sent.” | The Lightning invoice expired |
| “No Lightning route to the other side had room for this amount, so nothing was sent. Try a smaller amount or a different offer.” | No route |
| “The other side of that offer has gone offline, so it can no longer be filled - reload the market and take a current one.” | The maker left |
| “There is not enough balance or Lightning capacity to complete this at the size requested. Try a smaller amount.” | Balance or room |
| “Your hosted Lightning node did not complete that request, so nothing was created.” | The node is starting, or refused |
| “Your Lightning node is not reachable right now, so nothing was sent. Reopen the wallet to reconnect it, then try again.” | The node is down |
| “This is taking longer than expected, so the wallet stopped waiting. It may still complete in the background - check your balance and Recent trades before trying again.” | A timeout. It never says nothing happened, because something may have |

## Changing a message

1. **Write it for two readers.** One or two sentences: what happened, whether anything moved, what to do now. No
   internal word (maker, HTLC, relay, txid), no code. Throw the technical cause as the error itself:
   `errDetails.note(words, error)` or `prettyErr(error)` keeps it under Technical details.
2. **Say who it is.** Do not blame the other side for this wallet's connection, nor the user for a price that moved.
3. **Pick the shortest-lived place that works**: a hint beside the field, then an error line, then a notice. A popup only for something to decide.
4. Words shared with the other wallets go in [DEFAULT_MODE.md](DEFAULT_MODE.md) first.
5. **Update this page**: the message between “ ”, when and why, where, how long, whether it asks. Describe the flow when one sentence does not explain it.
6. Run `node --expose-internals tooling/messages-index.mjs` to rewrite [MESSAGES_INDEX.md](MESSAGES_INDEX.md), then `node --test messages.test.mjs`.

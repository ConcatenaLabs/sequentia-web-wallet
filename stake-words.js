// What the Stake tab says about taking a stake back, about a pool and about its reviews, in one
// place so every string is checked against the words a default screen may not show
// (stake-words.test.mjs). The steps have Ambra for Android's names (app/lib/src/data/stake_words.dart),
// so the two wallets say the same thing: **Take back** (the stake stops counting and starts its
// wait) and **Return to wallet** (once the wait is over, it is spendable again). One word for one
// step, on the stake's line, its button, its review and the idle-stake question alike.

// A pool by name, as Ambra names it: never its full key on a default screen.
export const poolName = (signer) => 'Pool ' + String(signer || '').slice(0, 8);

// A date as every staking screen writes it: "1 Jan 2027", never in a locale's numbers.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatDate(when) {
  const d = when instanceof Date ? when : new Date(when);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

// What a pool pays, in Ambra's words, from the board's description of its payout policy
// (app/lib/src/data/stake_words.dart poolPayout).
function pct(v) { return v === Math.round(v) ? `${v}%` : `${v.toFixed(2).replace(/0$/, '')}%`; }
// Given a pool from the board, its policy in force decides (`mode`, `commission_bp`); a pool with
// none has promised nothing. Given the board's sentence alone, it is read as Ambra reads it.
export function poolPayout(board) {
  if (board && typeof board === 'object') {
    const f = board.policy_in_force;
    if (!f || typeof f !== 'object' || typeof f.mode !== 'string') return 'Has promised to pay nothing: it keeps what its blocks earn.';
    const bp = Number(f.commission_bp);
    const commission = Number.isFinite(bp) ? `a ${pct(bp / 100)} commission` : 'its commission';
    if (f.mode === 'split') return `Pays each member its share of every block, less ${commission}.`;
    if (f.mode === 'lottery') return `Pays one member per block, drawn by stake: your share over time, in occasional lumps, less ${commission}.`;
    if (f.mode === 'direct') return 'Pays a fixed address it chose; nothing obliges it to share with you.';
    return poolPayout(board.payout);
  }
  const line = String(board || '');
  const m = line.match(/commission ([0-9.]+)%/);
  const n = m ? Number(m[1]) : NaN;
  const commission = Number.isFinite(n) ? `a ${pct(n)} commission` : 'its commission';
  if (line.includes('no policy committed')) return 'Has promised to pay nothing: it keeps what its blocks earn.';
  if (line.includes('(split)') || line.startsWith('pays every delegator')) return `Pays each member its share of every block, less ${commission}.`;
  if (line.includes('lottery')) return `Pays one member per block, drawn by stake: your share over time, in occasional lumps, less ${commission}.`;
  if (line.startsWith('pays a committed address')) return 'Pays a fixed address it chose; nothing obliges it to share with you.';
  return 'Has promised to pay nothing: it keeps what its blocks earn.';
}

export const STAKE_WORDS = Object.freeze({
  // The two steps.
  takeBack: 'Take back',
  returnToWallet: 'Return to wallet',

  // A stake's line, by state.
  lockedUntilBlock: (block, blocks, days) => `can be taken back from block ${block} (${blocks} blocks, about ${days} days)`,
  lockedUntilDate: (date, days) => `can be taken back from ${date} (about ${days} days)`,
  unlocked: 'its lock has passed: Take back stops it counting as stake, and about two weeks later it can return to this wallet',
  takingBackSent: 'Taking back · waiting for the network to confirm it',
  takingBack: (block, blocks, days) => `Taking back · ready to return to this wallet after Bitcoin block ${block}`
    + (blocks != null ? ` (${blocks} blocks to go, about ${days} days)` : ''),
  ready: 'Taken back · ready to return to this wallet',
  returning: 'Returning to this wallet · waiting for the network to confirm it',
  spentElsewhere: 'spent by another transaction; no longer staked',
  badge: { unbonding: 'taking back', claimable: 'ready', claiming: 'returning', left: 'spent', pending: 'pending' },

  // The Stake card's own sentences.
  thenRow: 'Then taking it back',
  thenValue: 'about two weeks (2,016 Bitcoin blocks)',
  note: 'Staked from this wallet. Once a stake’s lock has passed, Take back stops it counting as stake at once, '
    + 'and about two weeks later (2,016 Bitcoin blocks) Return to wallet puts it back in your balance.',
  stakeWhat: 'Locks this tSEQ in a stake that only this wallet can spend. Once its lock has passed you can take it back, '
    + 'and about two weeks later return it to this wallet.',

  // Take back: its review.
  takeBackTitle: (amount) => `Take back ${amount}?`,
  takeBackThen: 'It stops counting as stake once this confirms, and is ready to return to this wallet about two weeks '
    + '(2,016 Bitcoin blocks) later. The network fee is taken from it.',
  takeBackSent: 'Taking back:',

  // Return to wallet: its review.
  returnTitle: (amount) => `Return ${amount} to your wallet?`,
  returnThen: 'This puts it back in your balance, where it can be spent. The network fee is taken from it.',
  returnSent: 'Returning to your wallet:',
  returnNotYet: 'Not ready yet: it can return to this wallet in a few minutes. Try again then.',

  // Moving to another pool, and leaving one: their reviews.
  moveTitle: (pool) => `Move to ${pool}?`,
  moveBody: 'Your stake makes blocks through the new pool instead. Your stake does not move, and neither pool can spend it.',
  leaveTitle: 'Leave this pool?',
  leaveBody: 'Your stake stops making blocks through this pool. This does not take your stake back: your tSEQ stays '
    + 'staked, and you can join another pool.',
  leaveBack: (amount) => `${amount} kept with the pool comes back to this wallet`,
  moving: 'Moving to the new pool:',
  leaving: 'Leaving the pool:',

  // A join's review.
  joinTitle: (pool) => `Join ${pool}?`,
  joinBody: 'Your stake makes blocks through this pool. Your stake does not move, and the pool can never spend it. '
    + 'You can leave without asking anyone. What you trust the pool with is paying you what it promised.',
  joinKeeps: (amount) => `${amount} is kept with the pool while you are in it, and comes back when you leave, less the network fee of leaving`,

  // Rows of these reviews.
  rowPool: 'Pool',
  rowFee: 'Network fee',
  rowFees: 'Network fees',
  rowStake: 'Your stake',
  rowStakeValue: 'does not move; the pool can never spend it',
  rowKept: 'Kept with the pool',
  rowBack: 'Comes back to this wallet',
  rowAmount: 'Amount',
  // A fee shown at the size every wallet prices that step at, the most it can be: Confirm pays the
  // fee for the size actually built, never more.
  atMost: (amount) => `at most ${amount}`,
  atLeast: (amount) => `at least ${amount}`,
  // Before this session has read the network's fees, nothing is built.
  ratesReading: 'Reading today\u2019s network fees. Joining, moving, leaving and taking back wait until they are read.',
  ratesFailed: 'Today\u2019s network fees could not be read, so joining, moving, leaving and taking back wait. Nothing was done.',
  tryAgain: 'Try again',

  // A pool that shares its earnings in a pot anyone can pay out.
  potWarning: 'This pool shares what it earns in a pot on the chain that anyone can pay out. If you leave before '
    + 'your share is paid out, you give it up: have it paid out first.',

  // Leaving when what the membership holds cannot pay even the network's minimum fee (Ambra's words).
  leaveUnaffordable: 'At today\u2019s network fees, leaving this pool costs more than the membership holds. Your stake is not '
    + 'affected and can still be taken back; the membership can be left once fees are lower.',
  // A join of this wallet still waiting for the network when it leaves a pool.
  leaveWaiting: (pool) => `A join of this wallet is still waiting for the network: once you leave, it puts this wallet in ${pool}.`,
  leaveWaitingUnchecked: 'Could not check for joins waiting from another device: if one is waiting, it could still put this wallet in another pool once you leave.',
  rowWaiting: 'Then',
  rowStakeStays: 'stays staked',
  joiningToast: 'Joining the pool:',
  // The pool card.
  inPool: 'In a pool: your stake makes blocks through the pool below. Your stake has not moved.',
  // The way out (the rule's R6): all of the wallet's tSEQ to its own address in the clear, through the
  // Send tab's ordinary review (index.html sendAllTseqToSelf), under joinCoinsConfidential and as the
  // quiet third choice wherever a join can be made again.
  sendAllToSelf: 'Send all my tSEQ to myself',
  sendAllNoFee: 'This needs its fee paid in tSEQ, which this wallet cannot do just now. Nothing was sent.',
  stepGone: 'Something changed since this was shown, and that step cannot be offered now. Nothing was sent.',
  // Said once (stake-records.js takeNotice): a join started by an earlier version of the wallet.
  noticeEarlier: 'A join started by an earlier version of this wallet did not finish. Nothing more was sent, and your balance '
    + 'shows what this wallet holds.',
  // Where this wallet stands with pools: the rule's R4, one row, the first that fits
  // (stake-records.js stakingState `row`), word for word. POOL is the pool by name (poolName).
  couldNotRead: 'Could not read where this wallet stands.',
  stepHeld: (kind, pool) => `${kind === 'leave' ? 'Leaving' : 'Moving to'} ${pool}: waiting for a block.`,
  stepUnseen: (kind) => `The network has not shown this ${kind === 'leave' ? 'leave' : 'move'}.`,
  stepAgain: 'You can do it again: only one can go through.',
  inPoolRow: (pool) => `In ${pool}.`,
  joinHeld: (pool) => `Joining ${pool}: waiting for a block.`,
  joinLate: 'This join was not included in time. You can join again.',
  joinPaid: 'The payment for this join is in a block, the join itself is not. You can join again: only one of the two can go through.',
  joinPayHeld: 'The payment for this join is waiting for a block, and the network has not shown the join itself. You can join again: '
    + 'only one of the two can go through.',
  joinUnseen: 'The network has not shown this join. You can join again: only one of the two can go through.',
  notInPool: 'You are not in a pool.',
  // The rows' buttons.
  reload: 'Reload',
  moveButton: 'Move',
  leaveButton: 'Leave',
  moveAgain: 'Move again',
  leaveAgain: 'Leave again',
  joinAgain: 'Join again',
  chooseAnother: 'Choose another pool',
  joinButton: 'Join',
  // Right after a send the node refused, until a reading at a later block (stake-records.js
  // answerSentence); the reason in plain words, never the node's own.
  notTaken: (kind, reason) => `The network did not take this ${kind === 'leave' ? 'leave' : kind === 'move' ? 'move' : 'join'}: ${reason}.`,
  reasonFee: 'its fee is less than the network asks for today',
  reasonDust: 'an amount in it is too small for the network to carry',
  reasonSpent: 'a coin it spends is already spent, or not known to the network yet',
  reasonMember: 'the network already holds a membership of this wallet',
  reasonUnread: 'the network could not read it',
  reasonRule: 'it breaks one of the network’s rules',
  // A family ended because its coins went to another transaction of this wallet: said once.
  joinUsed: 'This join did not go through: its coins were used by another payment from this wallet.',
  // The rule's R5: a step refused because the network holds an earlier one that uses the same coins.
  earlierHeld: 'The network is already holding an earlier step from this wallet that uses these coins. This screen shows '
    + 'where you stand once it reaches a block.',
  // A step not sent, before anything left the wallet (stake-records.js sendJoin, sendMove, sendLeave):
  // its note could not be kept in this browser (R1); what was signed is not what the kit said; a join
  // that would not spend the coins of the earlier one it is made again from (R3).
  noteFailed: 'This step could not be noted in this browser, so nothing was sent.',
  // Two earlier joins still waiting that share no coin, whose coins this wallet cannot spend in one
  // payment: the way out, with its button under it (stake-records.js planJoin, 'families-apart').
  joinFamiliesApart: 'Two earlier joins of this wallet are still waiting, and a new join cannot be built from the coins of '
    + 'both. Send all of your tSEQ to yourself: once that payment is in a block, neither can go through, and you can join.',
  // A reading whose own notes this browser would not save: what the card shows is right, and is saved
  // at the next reading (stake-records.js stakingState `unsaved`).
  notSaved: 'This browser did not let the wallet save what it read about your pool steps. What you see is right; '
    + 'it is saved at the next reading.',
  signedDiffers: 'What was signed is not what this step was built as, so nothing was sent.',
  joinNotFamily: 'This join would not spend the same coins as the earlier one, so the earlier one could still go '
    + 'through later. Nothing was sent.',
  // A send no answer came back for: this wallet cannot tell yet whether it went out.
  noAnswer: 'No answer came from the network, so this wallet cannot tell yet whether this step went out. '
    + 'This screen shows where you stand.',
  // A History row of a pool step waiting for the network offers nothing: it says where the step
  // stands in the Stake tab's own words (the row above), or this when the Stake tab has not read it.
  rowStakeStep: 'A step with a pool, waiting for the network. Nothing here can change it: the Stake tab shows where it stands.',
  // A join's payment spends confirmed, explicit tSEQ only: when the wallet holds the rest on the
  // chain but not yet in such coins, where it is, and what to do.
  joinCoinsArriving: 'Some of the tSEQ this join needs is not in a block yet: try again once it is, in about a minute.',
  // The way out, with its button under it (sendAllToSelf): all of the tSEQ in one coin in the clear.
  joinCoinsConfidential: 'Some of the tSEQ this join needs is in confidential coins, which a join cannot spend. Send all of your '
    + 'tSEQ to yourself, then try again once that payment is in a block.',
  // The wallet does not hold what the join and its fee need, on the chain or anywhere it can move it
  // from. The figure is the kit's, which leaves out the payment's own fee while the coins do not
  // cover what it pays: a floor, so "at least".
  joinShort: (amount) => `Not enough tSEQ for this join and its fee: at least ${amount} tSEQ short.`,
  // While readings fail, the figures count the last one made, for ten minutes at most.
  keptReading: (time) => `Until it can be read again, your balance counts the pool membership as it was read at ${time}.`,
  // A waiting leave can be sped up, never replaced.
  leaveNoReplace: 'A leave waiting for the network can be sped up, not replaced. Nothing was done.',
  // A join's review that could not read the wallet's coins.
  coinsNotRead: 'Could not read this wallet\u2019s coins just now, so nothing was opened. Try again in a moment.',
  // A wallet build whose kit does not hold the coins at the staking address.
  notInThisBuild: 'Staking is not available in this build of the wallet. Reload the page, or update this wallet.',
  poolCard: 'A pool makes blocks with your stake, so a stake too small to make blocks often, or a wallet you would rather '
    + 'keep closed, still earns. Your stake never moves and the pool can never spend it: it may only make blocks with your '
    + 'stake. Leaving the pool returns what the membership holds, less a network fee, and needs no one\u2019s permission.',
  // The pool list, in the forms the reviews and the question use.
  share: (pct) => `${pct} of all stake`,
  members: (n) => (Number(n) === 1 ? '1 member' : `${n} members`),
  poolLine: (amount, share, members, verdict) => `${amount} · ${share} · ${members} · ${verdict}`,

  // A pool that would hold a third or more of all stake with this wallet's stake in it (idle-stake.js
  // shareWith): on its line in the list, and as a row of a join's or a move's review. It says the
  // share and nothing about what a pool of that size can do.
  poolLarge: (pct) => `With your stake in it, this pool would hold ${pct} of all stake: a third or more.`,
  poolLargeNow: (pct) => `With your stake in it, this pool holds ${pct} of all stake: a third or more.`,
  rowPoolSize: 'Its size',

  // The pool card's warnings.
  notOnBoard: 'This pool is not on the pool list right now, so what it has committed to pay cannot be shown.',
  policyChange: (payout, date, blocks) => `This pool has announced a change to what it pays, from about ${date} (in ${blocks} blocks): `
    + `${payout} If you do not accept it, leave the pool before then.`,
  lowReliability: 'This pool has made far fewer blocks than its stake is owed. While that lasts, your stake earns you little through it.',

});

// Every string, for the word check.
export function allStakeWords() {
  const W = STAKE_WORDS, out = [];
  for (const v of Object.values(W)) {
    if (typeof v === 'string') out.push(v);
    else if (typeof v === 'function') out.push(v('1 tSEQ', '10', '2'));
    else if (v && typeof v === 'object') out.push(...Object.values(v));
  }
  out.push(poolName('03be464a71ba13c5'), formatDate(Date.UTC(2027, 0, 1, 12)));
  for (const line of ['pays every delegator its exact proportional share (split): ... operator commission 10.00%',
    'pays one delegator per block ... (lottery), operator commission 5.00%', 'pays a committed address on every block (direct)',
    'no policy committed: this pool keeps everything the blocks it produces earn']) out.push(poolPayout(line));
  return out;
}

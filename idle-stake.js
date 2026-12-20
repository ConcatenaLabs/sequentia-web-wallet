// AN IDLE STAKE: a stake of this wallet's key that nothing makes blocks with.
//
// This wallet bonds a stake with no committee signing key (SWK's
// `addStakeOutput` carries none) and makes no blocks itself, so a stake of its
// key earns only while a pool makes blocks with its weight. Without one (staked
// before joining a pool, after leaving one, after a join that never finished,
// after a restore) the stake is idle. The wallet asks its owner once per stake,
// in plain words, whether to join a pool with it or take it back, and carries
// the answer out through that step's own review. It never signs anything by
// itself: taking back a stake that is still locked sets a reminder, and when
// the lock has passed the wallet shows that step's review for the owner to
// confirm. It does not offer to sign with the stake itself: it can neither
// register a signing key nor make blocks.
//
// No DOM here: index.html shows the question (askIfIdle) and the reminders
// (offerWithdrawStep); idle-stake.test.mjs holds the rules and the words.

// What the wallet remembers per staking key: { answers: { <bond txid>: answer },
// time }. A stake once answered is not asked about or acted on again, whatever
// the answer ("Not now" included); a stake bonded later is. An answer is kept
// only once it is carried out: its step signed, or "Not now" or "Take back when
// it unlocks" pressed.
export const ASKED_PREFIX = 'swk.sequentia.idleAsked.';
export const askedKey = (stakerPub) => ASKED_PREFIX + stakerPub;

// The stakes already answered (an older store kept { txids, answer }).
export function answered(asked) {
  const out = new Set(Object.keys((asked && asked.answers) || {}));
  for (const t of (asked && asked.txids) || []) out.add(t);
  return out;
}
// `asked` with `answer` kept for `txids`, and nothing else changed.
export function recordAnswer(asked, txids, answer, time = Date.now()) {
  const answers = { ...((asked && asked.answers) || {}) };
  for (const t of (asked && asked.txids) || []) if (!(t in answers)) answers[t] = asked.answer || 'later';
  for (const t of txids) answers[t] = answer;
  return { answers, time };
}

// The states (stake-records.js stakeState) in which a stake counts as stake.
const COUNTING = new Set(['bonded', 'unbondable']);

// The stakes that are idle: confirmed and still counting as stake, not set to
// be taken back, while no delegation is live and no join is in flight.
// `delegation` must be a fresh, complete reading (null: none); an unread one is
// never taken for "none".
export function idleStakes({ stakes, states, delegation, joinInFlight }) {
  if (delegation || joinInFlight) return [];
  return (stakes || []).filter((s) => {
    const st = states && states.get(s.txid);
    return st && COUNTING.has(st.state) && !s.withdraw;
  });
}

// The idle stakes to ask about: those not answered before. The question is
// about these alone, and its answer is carried out on these alone.
export function toAsk(idle, asked) {
  const seen = answered(asked);
  return idle.filter((s) => !seen.has(s.txid));
}
export const shouldAsk = (idle, asked) => toAsk(idle, asked).length > 0;
// The atoms of every stake of this key still counting: what a join lends the pool.
export function countingAtoms({ stakes, states }) {
  let n = 0n;
  for (const s of stakes || []){
    const st = states && states.get(s.txid);
    if (st && COUNTING.has(st.state)) n += BigInt((st.stake && st.stake.value) ?? s.atoms ?? 0);
  }
  return n;
}

// Whether a pool's payout policy is in force: the board (the node's listpools)
// carries it as an object, { activation, mode, ... }, and leaves it out while a
// policy is only announced (policy_pending) or was never committed.
export function policyInForce(p) {
  const f = p && p.policy_in_force;
  return !!f && typeof f === 'object' && typeof f.mode === 'string';
}

// What a pool would hold of all stake after this key's stake (`stake`: every stake of the key still
// counting) is with it, as the node counts weight: a signer counts only at the minimum stake or more
// (pos.cpp PosTotalWeight, weight >= max(min_stake, 1)), and delegation moves a key's weight to its
// pool (Weights()). With `min` the minimum, `total0` all stake now and [x] = 1 if x holds:
//   a join of m to pool P (weight p): total0 - [m>=min]m - [p>=min]p + [p+m>=min](p+m)
//   a move of m from pool F (weight f, `from`) to P: total0 - [f>=min]f + [f-m>=min](f-m)
//                                                         - [p>=min]p + [p+m>=min](p+m)
// The pool's share is (p+m) over that; `eligible` says whether p+m reaches the minimum (a pool still
// under it after the step is not producing). In the pool already (`from` is this pool): as it is.
// With no minimum on the board, every weight counts (min 1). A pool left that is not on the board is
// taken to hold this stake alone (f = m). Answers { after, all, overThird, eligible, pct }.
export function shareWith(board, pool, { stake = 0n, from = null } = {}) {
  const pools = (board && Array.isArray(board.pools)) ? board.pools : [];
  const w = (p) => BigInt(Math.trunc(Number(p && p.weight) || 0));
  const total0 = BigInt(Math.trunc(Number(board && board.network_weight) || 0)) || pools.reduce((t, p) => t + w(p), 0n);
  const minRaw = Number(board && board.min_stake);
  const min = Number.isFinite(minRaw) && minRaw > 1 ? BigInt(Math.trunc(minRaw)) : 1n;
  const counted = (x) => (x >= min ? x : 0n);
  const m = BigInt(stake || 0n), p = w(pool);
  let after, all;
  if (from && from === pool.signer) { after = p; all = total0; }
  else if (from) {
    const left = pools.find((x) => x.signer === from);
    const f = left ? w(left) : m;
    after = p + m;
    all = total0 - counted(f) + counted(f - m > 0n ? f - m : 0n) - counted(p) + counted(after);
  } else {
    after = p + m;
    all = total0 - counted(m) - counted(p) + counted(after);
  }
  const overThird = all <= 0n || after * 3n >= all;
  const pct = all > 0n ? `${(Number(after * 10000n / all) / 100).toFixed(1)}%` : '100.0%';
  return { after, all, overThird, eligible: after >= min, pct };
}

// Every pool, in the one order the Stake page's list and the question's suggestions share: those
// that stay under a third of all stake with this key's stake (shareWith) before those that do
// not; within each, those producing their share (0.9 or more) first, then the others; the
// smallest first within each. Answers [{ pool, share }].
export const RELIABLE = 0.9;
export const MAX_SHARE = 1 / 3;
export function rankPools(board, { stake = 0n, from = null } = {}) {
  const pools = (board && Array.isArray(board.pools)) ? board.pools : [];
  const w = (p) => BigInt(Math.trunc(Number(p.weight) || 0));
  const tier = (p) => (p.reliability >= RELIABLE ? 0 : 1);
  return pools.map((pool) => ({ pool, share: shareWith(board, pool, { stake, from }) }))
    .sort((a, b) => (Number(a.share.overThird) - Number(b.share.overThird)) || (tier(a.pool) - tier(b.pool))
      || (w(a.pool) < w(b.pool) ? -1 : w(a.pool) > w(b.pool) ? 1 : 0));
}

// The pools to offer, from the board's answer (`/pools`: { network_weight, min_stake, pools }),
// by one rule for every wallet: declared, eligible, producing (the board rates it above 0); its
// payout policy in force pays its members on the chain (`split` or `lottery`; a `direct` pool pays
// an address of its own choosing), keeps less than all of it (commission under 100%), and no change
// to it is announced (`policy_pending` empty); never a pool that would hold a third or more of all
// stake once this wallet's stake joins it (shareWith). In rankPools' order; at most `n`.
const PAYS_MEMBERS = new Set(['split', 'lottery']);
export function poolsToOffer(board, n = 3, { stake = 0n } = {}) {
  return rankPools(board, { stake })
    .filter(({ pool: p, share }) => p.declared !== false && p.eligible !== false && policyInForce(p)
      && PAYS_MEMBERS.has(p.policy_in_force.mode)
      && Number(p.policy_in_force.commission_bp) < 10000
      && Array.isArray(p.policy_pending) && p.policy_pending.length === 0
      && producing(p)
      && !share.overThird)
    .map(({ pool }) => pool)
    .slice(0, n);
}
// Whether the board rates a pool as making blocks at all.
export const producing = (p) => typeof p.reliability === 'number' && p.reliability > 0;
// Why none is offered: some pool is making blocks but none passes the rule
// ('none-fits'), or no pool is making blocks at all ('none-producing').
export function whyNoPool(board) {
  const pools = (board && Array.isArray(board.pools)) ? board.pools : [];
  return pools.some(producing) ? 'none-fits' : 'none-producing';
}

// What taking back each asked stake does now: its review at once where the
// lock has passed, else a reminder for when it does.
export function withdrawPlan(idle, states) {
  const now = [], later = [];
  for (const s of idle) (states.get(s.txid).state === 'unbondable' ? now : later).push(s);
  return { now, later };
}

// A step of taking back that was sent is not offered again for this long: the
// explorer may still show the stake as it was before.
export const STEP_SENT_MS = 10 * 60 * 1000;

// The reminders due for stakes set to be taken back (`withdraw: true`):
//   due:  [{ txid, step: 'unbond' | 'claim' }], each shown as that step's review
//   drop: the stakes whose reminder is dropped silently: no longer idle (a
//         delegation is live while it still counts), or already back or gone.
// A step sent less than STEP_SENT_MS ago is never due, whatever the explorer says.
export function withdrawDue({ stakes, states, delegation, now = Date.now() }) {
  const due = [], drop = [];
  const sent = (x) => x && now - (x.time || 0) < STEP_SENT_MS;
  for (const s of stakes || []) {
    if (!s.withdraw) continue;
    const st = states && states.get(s.txid);
    if (!st) continue;
    if (COUNTING.has(st.state) && delegation) { drop.push(s.txid); continue; }
    if (['claimed', 'left', 'unknown'].includes(st.state)) { drop.push(s.txid); continue; }
    if (st.state === 'unbondable' && !sent(s.unbond)) due.push({ txid: s.txid, step: 'unbond' });
    else if (st.state === 'claimable' && !sent(s.claim)) due.push({ txid: s.txid, step: 'claim' });
  }
  return { due, drop };
}

// The board's verdict on a pool, in Ambra's words (app/lib/src/data/stake_words.dart poolVerdict).
export function poolVerdict(p) {
  if (p.eligible === false) return 'Too small to make blocks yet';
  const r = p.reliability;
  if (typeof r !== 'number' || r <= 0) return 'Not producing yet';
  if (r >= RELIABLE) return 'Producing its share';
  if (r >= 0.6) return 'Missing some blocks';
  return 'Mostly offline';
}

// The words. Plain verbs, one balance; none of USER_MODE_FORBIDDEN_WORDS. The
// steps have the names the Stake tab gives them (stake-words.js) and Ambra
// gives them: Join, Take back, Return to wallet.
export const IDLE_WORDS = Object.freeze({
  title: 'Your stake is not making blocks',
  why: (amount) => `Your ${amount} stake is in no pool, so it makes no blocks and earns nothing: this wallet cannot make blocks itself.`,
  // With several stakes in no pool.
  whyMany: (count, amount) => `Your ${count} stakes, ${amount} in all, are in no pool, so they make no blocks and earn nothing: this wallet cannot make blocks itself.`,
  ask: 'What would you like to do with it?',
  joinHead: 'Join a pool',
  joinNote: 'The pool makes blocks with your stake. Your stake does not move, the pool can never spend it, and you can leave '
    + 'without asking anyone. Pools producing their share come first, then the smallest; none holding a third of all stake is offered.',
  joinButton: 'Join',
  // True whichever rule left each pool out (too large, not committed to paying its members, a change announced,
  // all of it kept as commission, not eligible, no record yet): one sentence, not a list.
  noPoolFits: 'No pool can be suggested right now: none of the pools making blocks meets everything this wallet asks of a pool '
    + 'it suggests. You can still choose one yourself on the Stake tab.',
  noPoolProducing: 'No pool is making blocks right now, so there is none to join yet.',
  poolLine: (name, share, verdict) => `${name} · ${share} of all stake · ${verdict}`,
  takeBackHead: 'Take it back',
  takeBackNow: 'It stops counting as stake once this confirms, and is ready to return to your wallet about two weeks later.',
  takeBackLater: (date) => `It is locked until about ${date}. When the lock has passed, this wallet shows you that step to `
    + 'confirm, the next time you open it. About two weeks after that, it can return to your wallet: that is a step you confirm too.',
  // With several stakes in no pool, the answer handles one, named; the others stay as they are.
  takeBackWhich: (amount) => `This takes back your ${amount} stake. Your other stakes stay as they are, and are asked about next time.`,
  takeBackButton: 'Take back',
  takeBackLaterButton: 'Take back when it unlocks',
  notNow: 'Not now',
  set: 'When its lock has passed, this wallet shows you that step to confirm.',
  checking: 'Checking that this wallet is in no pool…',
  alreadyInPool: 'This wallet is already in a pool, or joining one. Nothing was done.',
  readFailed: 'Could not check whether this wallet is in a pool. Nothing was done; try again in a moment.',
  statusIdle: 'Not in a pool: your stake makes no blocks and earns nothing, because this wallet cannot make blocks itself. Choose a pool below.',
  statusNone: 'Not in a pool.',
  // A stake set to be taken back, on its line.
  reminderSet: 'you chose to take it back: when its lock has passed, you are asked to confirm',
  reminderDue: 'its lock has passed, and you chose to take it back',
  takeBackNowButton: 'Take back now',
  // The notice a due reminder shows (it builds and signs nothing; its button does, then a review).
  dueTitle: 'Your stake\u2019s lock has passed.',
  dueBody: (amount) => `You chose to take back your ${amount} stake once it unlocked. Take it back now, or keep it staked.`,
  returnDueTitle: 'Your stake can return to your wallet.',
  returnDueBody: (amount) => `Your ${amount} stake has been taken back and can now return to your balance.`,
  keepStaked: 'Keep staked',
  boardStale: (time) => `This list could not be refreshed: it is from ${time}.`,
});

// stake-words.js: every string the Stake tab shows about its steps passes the default screens'
// word list, and the page shows none of the words it replaced.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { STAKE_WORDS, allStakeWords, poolName } from './stake-words.js'
import * as SR from './stake-records.js'
import { forbiddenIn } from './user-trade.js'

test('no word a default screen may not show', () => {
  for (const t of allStakeWords()) assert.deepEqual(forbiddenIn(t), [], t)
  assert.ok(!allStakeWords().some((t) => /\b(unbond\w*|claim\w*|record|delegation|signer|atoms?)\b/i.test(t)), 'no protocol names')
})

test('a pool is named as Ambra names it, never by its full key', () => {
  assert.equal(poolName('03be464a71ba13c5c70cdc0f9d089a8c1327a1e52479258f8d32e5e699268b89c6'), 'Pool 03be464a')
})

test('the two steps keep one name each, the names Ambra uses', () => {
  assert.equal(STAKE_WORDS.takeBack, 'Take back')
  assert.equal(STAKE_WORDS.returnToWallet, 'Return to wallet')
})

// index.html is a static page with no build step: these read its source.
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const fn = (name) => { const a = html.indexOf(name); assert.ok(a >= 0, name); return html.slice(a, html.indexOf('\n}\n', a)) }

test('the Stake tab and its reviews say none of the replaced words', () => {
  const stake = [fn('function stakeLine('), fn('function renderStake('), fn('async function reviewUnbond('), fn('async function reviewClaim('),
    fn('async function reviewJoin('), fn('async function reviewMove('), fn('async function reviewLeave('), fn('function renderDelegation(')].join('\n')
  // Quoted text only: what is shown, not identifiers (a step's name passed to broadcastStep is not shown).
  const shown = (stake.replace(/broadcastStep\([^)]*\)/g, '').match(/'[^'\n]*'|`[^`\n]*`/g) || []).join('\n')
  assert.doesNotMatch(shown, /\b(claim|claims|forfeit|forfeits|unbond|Unbond|Unbonding|Unbonded)\b/)
  const panel = html.slice(html.indexOf('data-panel="stake"'), html.indexOf('data-panel="stake"') + 8000)
  assert.doesNotMatch(panel.replace(/<!--[\s\S]*?-->/g, ''), />[^<]*\b(claim\w*|unbond\w*|forfeit\w*)\b[^<]*</i)
})

test('moving and leaving each show a review with their fee before anything is sent', () => {
  const click = html.slice(html.indexOf("$('btnDelegate').onclick"), html.indexOf("$('btnUndelegate').onclick"))
  assert.match(click, /await reviewMove\(target\)/)
  assert.doesNotMatch(click, /broadcastSeqRaw/)
  const leave = html.slice(html.indexOf("$('btnUndelegate').onclick"), html.indexOf("$('btnUndelegate').onclick") + 600)
  assert.match(leave, /await reviewLeave\(\)/)
  assert.doesNotMatch(leave, /broadcastSeqRaw/)
  for (const f of ['async function reviewMove(', 'async function reviewLeave(']) {
    const body = fn(f)
    assert.match(body, /modalRows\(/)
    assert.match(body, /\bW\.rowFee\b/)
    assert.ok(/stakeRecords\.send(Move|Leave)\(/.test(body) && body.search(/stakeRecords\.send(Move|Leave)\(/) > body.indexOf('ok.onclick'), 'sent only once confirmed, through the state check')
    assert.doesNotMatch(body, /broadcastSeqRaw/)
  }
  // No full pool key, and no "delegation record", on these reviews.
  for (const f of ['async function reviewJoin(', 'async function reviewMove(', 'async function reviewLeave('])
    assert.doesNotMatch(fn(f), /'Pool signer'|delegation record/)
})

// ------------------------------------------------------------------ fees a step pays

import { formatDate, poolPayout } from './stake-words.js'

test('dates are written "1 Jan 2027"', () => {
  assert.equal(formatDate(new Date(2027, 0, 1, 12)), '1 Jan 2027')
  assert.equal(formatDate(new Date(2026, 11, 2, 9).getTime()), '2 Dec 2026')
  for (const f of ['function stakeLine(', 'function showIdleQuestion(', 'function renderStake(', 'function renderDelegation(', 'async function refreshAcStatus('])
    assert.doesNotMatch(fn(f), /toLocaleDateString|\.toLocaleString\(\)\)|when\.toLocaleString/, f)
})

test('a pool\'s payout in Ambra\'s words (stake_words.dart poolPayout)', () => {
  assert.equal(poolPayout('pays every delegator its exact proportional share (split): rewards pool up on-chain and anyone may trigger the payout, operator commission 10.00%. The'),
    'Pays each member its share of every block, less a 10% commission.')
  assert.equal(poolPayout('pays one delegator per block, drawn by stake weight from Bitcoin\'s proof of work (lottery), operator commission 5.00%. Each'),
    'Pays one member per block, drawn by stake: your share over time, in occasional lumps, less a 5% commission.')
  assert.equal(poolPayout('pays a committed address on every block (direct). The chain stops'), 'Pays a fixed address it chose; nothing obliges it to share with you.')
  assert.equal(poolPayout('no policy committed: this pool keeps everything the blocks it produces earn'), 'Has promised to pay nothing: it keeps what its blocks earn.')
  assert.equal(poolPayout('pays every delegator its exact proportional share (split): ... operator commission 2.50%. The'), 'Pays each member its share of every block, less a 2.5% commission.')
})

test('the Stake tab speaks as its reviews do: joining, leaving a pool, all stake, members, the short name', () => {
  // Quoted text only, not the ids of the page's own elements ($('btnDelegate')).
  const shown = (src) => (src.replace(/\$\('[^']*'\)/g, '').match(/'[^'\n]*'|`[^`\n]*`/g) || []).join('\n')
  for (const f of ['async function reviewJoin(', 'function renderDelegation(', 'function renderPools('])
    assert.doesNotMatch(shown(fn(f)), /Delegat|delegating|of the network|blocks it was due|slice\(0,1[26]\)/, f)
  assert.doesNotMatch(fn('function renderPools('), /p\.signer\.slice\(0,12\)/)
  assert.match(fn('function renderPools('), /poolName\(p\.signer\)/)
  assert.match(html, /id="poolCardNote">[^<]*Leaving the pool returns what the membership holds, less a network fee, and needs no one’s permission\.</)
  assert.doesNotMatch(html, /You can take that back at any moment/)
  // Titles that name an amount or a pool keep their case.
  for (const f of ['async function reviewJoin(', 'async function reviewMove(', 'async function reviewLeave(', 'async function reviewUnbond(', 'async function reviewClaim('])
    assert.match(fn(f), /modalRows\(\{plain: true, title:/, f)
  assert.match(fn('function modalRows('), /if\(rows\.plain\)\{ t\.style\.textTransform='none'/)
  // The second tab's card keeps the page's side gutter.
  assert.match(html, /The wallet is open in another tab/)
  assert.match(fn('async function boot('), /width:calc\(100% - 32px\)/)
})

test('a leave says before it is signed when a join of this wallet is waiting, and names its pool', () => {
  const lv = fn('async function reviewLeave(')
  assert.ok(lv.indexOf('waitingRecords(ctx, { except: DELEG.txid })') < lv.indexOf('planLeave('), 'read before the review')
  assert.match(lv, /W\.leaveWaiting\(poolName\(waiting\[0\]\.signer\)\)/)
  assert.match(STAKE_WORDS.leaveWaiting('Pool 03b01673'), /once you leave, it puts this wallet in Pool 03b01673\./)
})

test('a pool\'s payout is read from its policy in force, as the board carries it', async () => {
  const { BOARD, poolLike } = await import('./tooling/pool-board-fixture.mjs')
  assert.equal(poolPayout(BOARD.pools[0]), 'Pays one member per block, drawn by stake: your share over time, in occasional lumps, less a 5% commission.')
  assert.equal(poolPayout(BOARD.pools[1]), 'Has promised to pay nothing: it keeps what its blocks earn.')
  assert.equal(poolPayout(poolLike({ policy_in_force: { activation: 1, mode: 'split', commission_bp: 250 } })), 'Pays each member its share of every block, less a 2.5% commission.')
  assert.equal(poolPayout(poolLike({ policy_in_force: undefined })), 'Has promised to pay nothing: it keeps what its blocks earn.')
})

test('no promise that leaving is possible at any time, at any moment or always', async () => {
  const { IDLE_WORDS } = await import('./idle-stake.js')
  const words = [...allStakeWords(), ...Object.values(IDLE_WORDS).map((v) => (typeof v === 'function' ? v('1', '2', '3') : v))]
  for (const t of words) assert.doesNotMatch(t, /at any (time|moment)|always works|leaving is immediate|nobody's permission/i, t)
  const panel = html.slice(html.indexOf('data-panel="stake"'), html.indexOf('data-panel="stake"') + 12000)
  assert.doesNotMatch(panel, /at any (time|moment)/)
  const card = fn('function renderDelegation(')
  assert.doesNotMatch(card, /Leaving always works|NEW payout policy|delegated weight|immediate and needs/)
  assert.match(card, /STAKE_WORDS\.policyChange\(poolPayout\(\{ policy_in_force: q \}\), formatDate\(when\)/)
  assert.match(STAKE_WORDS.policyChange('Pays each member its share of every block, less a 10% commission.', '4 Dec 2026', '3,000'),
    /^This pool has announced a change to what it pays, from about 4 Dec 2026 \(in 3,000 blocks\): Pays each member/)
})

test('the payment to the staking key pays the rate in force, as every staking transaction does', () => {
  const a = fn('function buildPayment(')
  assert.match(a, /\.feeRate\(policyFeeRate\(\)\)/)
  assert.match(fn('async function signAuthorization('), /buildPayment\(pubkey, atoms\)/)
  assert.doesNotMatch(a, /DEFAULT_FEERATE/)
})


test('every staking review is planned without signing, and signs only in its Confirm, after reading the rates again', () => {
  const kinds = { 'async function reviewJoin(': ['planJoin', 'executeJoin'], 'async function reviewMove(': ['planMove', 'executeMove'],
    'async function reviewLeave(': ['planLeave', 'executeLeave'], 'async function reviewUnbond(': ['planUnbond', 'executeUnbond'],
    'async function reviewClaim(': ['planClaim', 'executeClaim'] }
  for (const [f, [plan, exec]] of Object.entries(kinds)) {
    const body = fn(f)
    const confirm = body.indexOf('ok.onclick')
    assert.ok(body.indexOf('stakeRecords.' + plan + '(') >= 0 && body.indexOf('stakeRecords.' + plan + '(') < body.indexOf('modalRows('), f + ' plans before its review')
    assert.ok(body.indexOf('stakeRecords.' + exec + '(') > confirm, f + ' signs in its Confirm only')
    assert.doesNotMatch(body, /stakeRecords\.(prepareJoin|buildMove|buildLeave|buildUnbond|buildClaim)\(/, f + ' never builds and signs before Confirm')
    assert.match(body, /confirmStakeStep\(/, f)
  }
  const confirm = fn('async function confirmStakeStep(')
  assert.ok(confirm.indexOf('await fetchFeeRates()') >= 0 && confirm.indexOf('await fetchFeeRates()') < confirm.indexOf('await run()'), 'the rates are read again before signing')
  assert.match(confirm, /e\.code==='step-changed'.*reopen\(stakeRecords\.STEP_CHANGED\)/s, 'a changed step opens its review again')
  // The node's words never reach a staking review.
  assert.match(fn('function stakeFailure('), /stakeRecords\.refusalWords\(e\)/)
  // The pool list says an announced change in the card's words; a key's format is for developers.
  assert.match(fn('function renderPools('), /STAKE_WORDS\.policyChange\(/)
  assert.doesNotMatch(fn('function renderPools('), /announced a payout change that binds/)
  assert.match(fn('function renderPools('), /placeholder = devMode\(\) \? '66 hex characters' : ''/)
  assert.match(html, /Or paste a pool’s key/)
  assert.doesNotMatch(html, /placeholder="66 hex characters"/)
})

test('the two wallets say the same about a stake that does not move, and a move\'s reserve', () => {
  for (const w of [STAKE_WORDS.joinBody, STAKE_WORDS.moveBody, STAKE_WORDS.inPool, STAKE_WORDS.poolCard]) {
    assert.doesNotMatch(w, /tSEQ (does not|never|has not) move/)
  }
  assert.strictEqual(STAKE_WORDS.joinBody, 'Your stake makes blocks through this pool. Your stake does not move, and the pool can never spend it. You can leave without asking anyone. What you trust the pool with is paying you what it promised.')
  assert.strictEqual(STAKE_WORDS.moveBody, 'Your stake makes blocks through the new pool instead. Your stake does not move, and neither pool can spend it.')
  assert.strictEqual(SR.MOVE_UNAFFORDABLE, 'Moving now would leave too little with this pool to pay for a move after it. Leave this pool, then join the other one.')
  assert.doesNotMatch(html, /Your tSEQ never moves/)
})

test('a new stake is bonded with the network\'s minimum lock in time; stakes under either lock are shown with their own', () => {
  assert.match(html, /const STAKE_CSV = stakeRecords\.TIME_CSV;/)
  assert.strictEqual(SR.TIME_CSV, (1 << 22) | 2532)
  assert.ok(2532 * 512 >= 43200 * 30 && 2531 * 512 < 43200 * 30, 'the shortest time lock consensus counts')
  assert.match(fn("$('btnStake').onclick"), /const csv=STAKE_CSV;/)
  assert.match(fn("$('btnStake').onclick"), /\['Lock', STAKE_PERIOD_LABEL\]/)
  assert.match(html, /id="stPeriod">about 15 days \(the network minimum\)</)
  assert.doesNotMatch(html, /about 30 days \(43,200 blocks, the network minimum\)/)
  // The page's own words for a lock, run as the page runs them.
  const src = html.slice(html.indexOf('const STAKE_CSV = '), html.indexOf('\n}\n', html.indexOf('function stakePeriod(')) + 3)
  const sb = { stakeRecords: SR }
  vm.createContext(sb)
  vm.runInContext(src + '\nthis.stakePeriod = stakePeriod;', sb)
  assert.strictEqual(sb.stakePeriod(SR.TIME_CSV), 'about 15 days (the network minimum)')
  assert.strictEqual(sb.stakePeriod(SR.HEIGHT_CSV), 'about 30 days (43,200 blocks)')
  assert.strictEqual(sb.stakePeriod(5), '5-block lock')
})


test('the pool card shows the row read (R4), never a stored join; pool steps only in the rows that allow them', () => {
  const d = fn('function renderDelegation(')
  for (const w of ['couldNotRead', 'stepHeld(', 'stepUnseen(', 'stepAgain', 'inPoolRow(', 'joinHeld(', 'notInPool', 'joinAgain', 'chooseAnother',
    'moveAgain', 'leaveAgain', 'reload', 'joinUsed', 'noticeEarlier']) assert.ok(d.includes('W.' + w), w)
  assert.match(fn('function stakeRowWords('), /const REJOIN_WORDS|REJOIN_WORDS\[S\.row\]/)
  assert.doesNotMatch(html, /waitingCoin|cosignedCoin|keptKeyCoins|joinableKeyCoin|resumeJoin|commitJoinOnce|PENDING_JOIN_KEY|RETIRED_JOIN_KEY|rowReplaces|joinUses/)
  const allowed = fn('function poolStepAllowed(')
  assert.match(allowed, /id==='btnDelegate'\) return \[3, 4, 6, 7, 8, 9, 10\]\.includes\(r\);/)
  assert.match(allowed, /id==='btnUndelegate'\) return r===3 \|\| r===4;/)
  // Taking a stake back and returning it stay in every state: their buttons wait only for the rates.
  const gate = fn('function renderStakingGate(')
  assert.match(gate, /#stakeList button\[data-step\]'\)\) b\.disabled = !ready;/)
  assert.match(gate, /#delegNext button\[data-pool-step="1"\]'\)\) b\.disabled = !ready \|\| !built;/)
  // Said once, then kept on the card for the page's life (a redraw does not lose it), for its key.
  assert.match(d, /if\(STAKE_NOTICES\.key !== key\)\{ STAKE_NOTICES\.key = key; STAKE_NOTICES\.list = \[\]; \}/)
  assert.match(fn('async function readStaking('), /stakeRecords\.dropLegacyJoin\(ctx\)/)
  // The stake bond's review waits for this session's first rate read too, and for a kit
  // that holds the staking address's coins.
  assert.match(gate, /\$\('btnStake'\); if\(b\) b\.disabled = !ready \|\| !built;/)
  assert.match(fn("$('btnStake').onclick"), /if\(!stakeRecords\.delegationSupported\(lwk\)\) throw new Error\(STAKE_WORDS\.notInThisBuild\);/)
  assert.match(html, /id="btnStake"[^>]*disabled/)
  assert.match(fn("$('btnStake').onclick"), /if\(!FEE_RATES_READ\) throw new Error\(stakeRecords\.RATES_NOT_READ\);/)
  // A changed step that cannot be opened again says why; the review never closes without a word.
  assert.match(fn('async function reopenPoolStep('), /STAKE_WORDS\.stepGone/)
  assert.doesNotMatch(html, /if\(DELEG\) await review(Move|Leave)\(/)
  // The testnet's height of the statements rule, set in one place.
  assert.match(html, /const STAKE_AUTH_HEIGHT = 265500;/)
})

test('with the staking key in the wallet, what the kit signs reads its spendable coins; what the page signs itself stays on the descriptor\'s', () => {
  // The constructor: the staking key, at every place the wallet is built.
  assert.strictEqual((html.match(/new Wollet\(network, signer\.wpkhSlip77Descriptor\(\)\)/g) || []).length, 0)
  assert.strictEqual((html.match(/new Wollet\(network, signer\.wpkhSlip77Descriptor\(\), signer\.stakerPublicKey\(\)\)/g) || []).length, 1)
  assert.strictEqual((html.match(/= stakingWollet\(\);/g) || []).length, 3, 'every place the wallet is built')
  assert.match(fn('function stakingWollet('), /w\.checkStakingKey\(signer\)/)
  // The join's payment may spend a coin at the staking address: its Confirm checks the coins balance() counts.
  assert.match(fn('async function signPlannedAuthorization('), /spendableCoins\(\)/)
  // Beside a balance figure, and in payments the kit signs: the spendable list.
  assert.match(fn('function chainDeposits('), /spendableCoins\(\)/)
  assert.match(fn('function otherConfidentialCoins('), /spendableCoins\(\)/)
  // Signed by the page itself from a coin's derivation: the descriptor's coins only.
  assert.match(fn('function siteUtxos('), /wollet\.utxos\(\)/)
  assert.match(fn('function cjUtxos('), /wollet\.utxos\(\)/)
  assert.match(fn('function restrictedHost('), /wollet\.utxos\(\)/)
  // The coin a join uses is chosen after a fresh scan; a join again's coins are freed from the
  // page's replay only inside its build (withFamilyFreed).
  const rj = fn('async function reviewJoin(')
  assert.ok(rj.indexOf('await sync()') < rj.indexOf('stakeRecords.keyCoinFor(ctx)'))
  assert.doesNotMatch(rj, /forgetOwnTx/)
  assert.ok(fn('async function reviewJoin(').indexOf('await sync()') >= 0)
  // Nothing adds the staking address's coins a second time.
  assert.doesNotMatch(fn('function stakedAtoms('), /KEY_COINS|stakingKeyCoins|keyCoins/)
})

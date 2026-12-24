// A wallet's payment name: `name@sequentiatestnet.com`, a Lightning address (LNURL-pay, LUD-06 and
// LUD-16) that any Lightning wallet pays in an amount it chooses, and that a Sequentia wallet pays
// in any asset.
//
// Lightning wallets such as Phoenix can't pay a receive code over Lightning: the code names no
// amount, and the Bitcoin ark only makes invoices with one. A Lightning address turns the order
// round: the payer picks the amount first, then the service (tooling/lsp/lnaddr.mjs) asks the
// recipient's open wallet for a Bitcoin ark invoice of that amount and hands it back. A Sequentia
// wallet asks the service for the name's receive code instead (`GET /lnaddr/<name>`) and pays it
// as it pays any code (pay-code.js): an asset at its Sequentia part, BTC at its Ark part.
//
// The wallet holds its name with a key of its own phrase (`NAME_KEY_PATH`, BIP340), which the
// service stores beside the name, first come first served. Everything the wallet tells the
// service is signed with it (`signedDigest`): registering, releasing, waiting for requests, and
// each answer, so nobody else can take a name over, nor slip their own invoice into a payment to
// it. Each message names the service's domain, so a signature given to one service means nothing
// to another, and an answer names the request it answers, so it can't be replayed onto another.
//
// The page keeps one link with the service while it holds a name (`mountLnAddress`): a request the
// service holds open until a payer asks something, about every 25 seconds. A wallet that is not
// open has no link: a Lightning payer is told it is offline.
//
// A Sequentia wallet paying the name is never stuck on that: the wallet leaves a stock of receive
// codes with the service (name-stock.js), each at an address of its own within what a restore
// finds, each signed by the name's key (`signCode`). The service hands each out once; the payer's
// wallet checks the signature against the key published beside the name, and refuses a code that
// fails, so a service that is broken into can withhold codes but never hand out an address of its
// own. The payer's wallet also keeps the key it paid a name at (`pins`). That key is written when
// the payment is confirmed, not when the name is looked up, and a code under another key is
// refused, which catches a service that publishes a key of its own for a name already paid. A
// store that cannot be read, or that holds a value that is not a key, stops the payment. The first
// payment shows the key's mark, so it can be checked before anything is sent. When the stock runs
// out, the service hands out the most recent code again (`reused`); the payer then pays it without
// its single-use Sequentia part, at its address or its ark address.
//
// No DOM: it runs under Node (lnaddr.test.mjs), and tooling/lsp/lnaddr.mjs imports it.
import { HDKey, mnemonicToSeedSync, schnorr, sha256 } from './btc.js';
import { readPayCode, buildPayCode, readShortRequest, libraryRequest } from './pay-code.js';
import { STOCK_SIZE, pickStockIndices, planTopUp, HANDED_KEEP } from './name-stock.js';
import { wordNameCandidates, displayName, isWordName } from './word-name.js';
export { wordNameCandidates, displayName, isWordName };

// The name key's path, beside the Lightning keys' branches (seqln-keys.js uses m/1017'/0' to 3').
export const NAME_KEY_PATH = "m/1017'/16'/0'";
export const NAME_RE = /^[a-z0-9_-]{3,32}$/;
// What a signed message's time may differ from the service's clock by.
export const SKEW_S = 600;

const enc = (s) => new TextEncoder().encode(s);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => {
  if (typeof h !== 'string' || !/^([0-9a-f]{2})*$/i.test(h)) throw new Error('not hex');
  return Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));
};

// What the page says about the name. Default mode's words never name the protocol
// (docs/DEFAULT_MODE.md; lnaddr.test.mjs checks them against USER_MODE_FORBIDDEN_WORDS); developer
// mode's `dev*` lines do.
export const NAME_WORDS = Object.freeze({
  label: 'Your payment name',
  // Said beside the name, since every wallet holds one: who can pay it, and what they see.
  tip: 'Anyone can look this name up and pay you at it, in any amount they choose, and see the address each payment goes to. A Sequentia wallet can pay it while this wallet is closed; other wallets, while it is open.',
  none: 'Get a name other wallets can pay you at, in any amount they choose.',
  choose: 'Choose your own',
  change: 'Change name',
  getName: 'Get a name',
  getting: 'Getting a name…',
  useWords: 'Use a word name instead',
  noWordName: 'No word name is free for this wallet now. Choose your own instead.',
  hint: 'yourname',
  save: 'Save',
  cancel: 'Cancel',
  saving: 'Saving…',
  copy: 'Copy',
  copied: 'Copied',
  remove: 'Remove name',
  removing: 'Removing…',
  showFull: 'Show full code',
  showName: 'Show name',
  // Receive's More options, with a name: where it is changed.
  settingsLine: (name) => `Your payment name is ${name}. You can change or remove it in Settings.`,
  fullTip: 'For a wallet that can\'t look names up, or to pay without a connection. Each code is paid once; a new one shows when it is.',
  // What Send says when a name's code does not check out. Nothing is sent.
  unsigned: 'This name gave a receive code its wallet did not sign, so nothing was sent. Ask the recipient for their full code.',
  changed: 'This name now belongs to another wallet than the one you paid before, so nothing was sent. Ask the recipient for their full code.',
  pinsUnreadable: 'The names you have paid could not be read, so nothing was sent.',
  // A name this wallet has not paid before: the key's first four bytes, so the payer can check
  // which wallet is behind the name before sending. `yourMark` is what that wallet shows of itself.
  firstPay: (address, mark) => mark
    ? `First payment to ${address}. Its mark is ${mark}. Check it with the recipient.`
    : `First payment to ${address}. Check it with the recipient.`,
  registeredRecent: (when) => `This name was registered ${when}. Confirm it with the recipient before sending.`,
  registeredSince: (date) => `This name has been registered since ${date}.`,
  confirmRecent: 'I checked this mark with the recipient',
  recentNotConfirmed: 'Confirm that you checked the mark with the recipient before sending.',
  yourMark: (mark) => /^[0-9a-f]{8}$/.test(String(mark || ''))
    ? `Your mark is ${mark}. Someone paying you at this name for the first time can check it.`
    : 'Someone paying you at this name for the first time can check your mark with you.',
  busy: 'Too many lookups from your network. Try again in a minute.',
  newBusy: 'Too many names were made from your network just now. Try again in a few minutes.',
  devLabel: 'Lightning address',
  devTip: 'LNURL-pay (LUD-06, LUD-16) at this service: a payer picks the amount and this page makes the invoice on the Bitcoin ark while it is open. A Sequentia wallet paying it is given one of the signed receive codes this page leaves with the service.',
});

// Why `name` can't be a name, or null. Names are written in lower case.
export function nameProblem (name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return 'A name has 3 to 32 characters: lowercase letters, digits, - and _.';
  return null;
}

// The digest a message to the service signs: its action, the service's domain, the name and the
// action's own fields, each on its own line.
export function signedDigest (action, domain, name, ...fields) {
  const parts = ['sequentia-lnaddr/1', action, domain, name, ...fields.map((f) => String(f ?? ''))];
  for (const p of parts) if (/[\n\r]/.test(p)) throw new Error('a signed field holds a line break');
  return sha256(enc(parts.join('\n')));
}

// The name key of a phrase: { priv, pub } (pub is the 32-byte BIP340 key, in hex).
export function nameKey (phrase) {
  const words = String(phrase || '').trim().toLowerCase().split(/\s+/).join(' ');
  if (!words) throw new Error('no phrase');
  const k = HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive(NAME_KEY_PATH);
  return { priv: k.privateKey, pub: hex(schnorr.getPublicKey(k.privateKey)) };
}

export function signWith (priv, digest) { return hex(schnorr.sign(digest, priv)); }

export function verifySig (pubHex, digest, sigHex) {
  try {
    const pub = unhex(pubHex), sig = unhex(sigHex);
    if (pub.length !== 32 || sig.length !== 64) return false;
    return schnorr.verify(sig, digest, pub);
  } catch { return false; }
}

// `name@domain` as LUD-16 writes it -> { name, domain }, or null for anything else. The user part
// of LUD-16 also takes `.` and `+`; another service's names are read with them.
// BIP353's spelling (`₿name@domain`) is read too.
export function parseLnAddress (text) {
  const m = /^\s*(?:lightning:|\u20bf)?([a-z0-9._+-]+)@([a-z0-9.-]+\.[a-z]{2,})\s*$/i.exec(String(text || ''));
  if (!m) return null;
  return { name: m[1].toLowerCase(), domain: m[2].toLowerCase() };
}

// What Receive's QR code holds for a name: `name@domain` as it is written, in lower case. Of the
// spellings a payer's wallet may scan, it is the one the most read as a payment name: LUD-16 gives
// the name in lower case, `lightning:` in front of it is refused by some wallets' scanners (and in
// upper case by more), and BIP353's `₿name@domain` needs a DNS record most wallets would look for
// first. Our wallets read all three.
export function nameQrText (address) { return String(address || '').trim().toLowerCase(); }

// A code's id: the first 16 bytes of its SHA-256, in hex. The stock names codes by it.
export function codeId (code) { return hex(sha256(enc(String(code)))).slice(0, 32); }

// A receive code signed for `name@domain` by the name's key: { id, code, sig }. The signature says
// only "this is a receive code of this name at this service"; the same digest signs a code the open
// wallet gives for one request (`id` the request's), so a payer checks both alike.
export function signCode (priv, domain, name, code, id = codeId(code)) {
  return { id, code, sig: signWith(priv, signedDigest('code', domain, name, id, code)) };
}
export function verifyCode (pubHex, domain, name, { id, code, sig } = {}) {
  if (typeof code !== 'string' || !code || typeof id !== 'string' || !id) return false;
  return verifySig(pubHex, signedDigest('code', domain, name, id, code), sig);
}

// When a code's single-use Sequentia part lapses (seconds), or null when it has none or says none.
export function requestUntil (code) {
  let c = null; try { c = readPayCode(code); } catch {}
  if (!c || !c.sequentia) return null;
  const s = readShortRequest(c.sequentia);
  const u = s ? s.request.until : (libraryRequest(c.sequentia) || {}).until;
  return Number.isFinite(Number(u)) ? Number(u) : null;
}
// How long before its Sequentia part lapses a payer still pays it there.
export const PAY_MARGIN_S = 600;
// A name registered within this window is flagged as recent on a wallet's first payment to it
// and requires active confirmation before sending.
export const RECENT_NAME_S = 30 * 86400;

// Describe when a payment name was registered and whether that is recent enough to warrant extra
// confirmation on a first payment. Returns null when `registeredAt` is absent or invalid.
export function nameRegistrationInfo (registeredAt, nowS = () => Math.floor(Date.now() / 1000)) {
  if (!Number.isSafeInteger(registeredAt) || registeredAt <= 0) return null;
  const now = typeof nowS === 'function' ? Math.floor(nowS()) : Math.floor(Number(nowS));
  if (!Number.isFinite(now)) return null;
  const age = Math.max(0, now - registeredAt);
  if (age <= RECENT_NAME_S) {
    let when;
    if (age < 3600) when = 'less than an hour ago';
    else if (age < 86400) {
      const h = Math.max(1, Math.floor(age / 3600));
      when = `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
    } else {
      const d = Math.max(1, Math.floor(age / 86400));
      when = `${d} ${d === 1 ? 'day' : 'days'} ago`;
    }
    return { recent: true, text: NAME_WORDS.registeredRecent(when) };
  }
  const date = new Date(registeredAt * 1000).toISOString().slice(0, 10);
  return { recent: false, text: NAME_WORDS.registeredSince(date) };
}

// The LUD-06 metadata of a name: what the payer's wallet shows, as the raw string the payRequest
// carries.
export function lnurlMetadata (name, domain) {
  return JSON.stringify([['text/plain', `Payment to ${name}@${domain}`], ['text/identifier', `${name}@${domain}`]]);
}

// The SHA-256 of a metadata string, as lowercase hex: what an invoice for it commits to in its `h`
// field, which payers that check an LNURL-pay invoice's description hash compare (LUD-06 as first
// written; its current text no longer asks for the check). Over the UTF-8 bytes of exactly the string served, never of a re-serialisation.
export function metadataHash (metadata) {
  return Array.from(sha256(new TextEncoder().encode(String(metadata))), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Payers accept memo-only invoices; any supplied hash must match the exact metadata.
// Our service requires the hash commitment on invoices it serves.
export function invoiceFitsMetadata (d, metadata, { requireHash = false } = {}) {
  return !!d && (d.descriptionHash == null ? !requireHash : typeof metadata === 'string' && d.descriptionHash === metadataHash(metadata));
}

const OFFLINE_WORDS = "The recipient's wallet is offline. Try again when it is open.";

async function getJson (fetchFn, url, timeoutMs, statusOnError = false) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  let r;
  try { r = await fetchFn(url, { signal: ctl ? ctl.signal : undefined, headers: { accept: 'application/json' } }); }
  catch { throw new Error('The address could not be reached. Check your connection and try again.'); }
  finally { if (t) clearTimeout(t); }
  let j = null; try { j = await r.json(); } catch {}
  if (j && String(j.status || '').toUpperCase() === 'ERROR') { const e = new Error(String(j.reason || 'The address refused the payment.')); if (statusOnError) e.status = r.status; throw e; }
  if (!r.ok || !j) throw new Error('The address could not be reached. Check your connection and try again.');
  return j;
}

// What a payment to a Lightning address pays.
//   our domain: the name's receive code (`{ code }`), paid as any receive code, any asset, once its
//     signature checks out against the name's key (and the key the payer paid it at before, `pins`);
//   another domain: BTC only, over LNURL-pay, an invoice of exactly `msat` (`{ invoice }`).
// `decode` is bolt11.js's decodeBolt11: the invoice must be for Bitcoin and for the amount asked.
// `pins` is { get(address) -> key hex | null, set(address, key hex) }, kept by the payer's wallet.
// A read that throws, or a saved value that is not a key, is a failure: the name is not treated
// as unpaid. The key is not written here.
// When the name is not pinned yet, the answer carries `pin` ({ address, key }) for the payer to
// commit once the payment is confirmed (`commitNamePin`). The review shows that key's mark.
// A code handed out before (`reused`), or whose Sequentia part lapses within PAY_MARGIN_S, comes back
// without that single-use part: it is paid at its address or its ark address.
// -> { code, fresh, reused, pin? } | { invoice }, or throws a sentence the page shows.
export async function resolveLnAddress ({ text, asset, msat = null, domain, base, decode, pins = null, fetch: fetchFn = (...a) => fetch(...a), timeoutMs = 20_000, nowS = () => Date.now() / 1000 }) {
  const a = parseLnAddress(text);
  if (!a) throw new Error('not a payment name');
  if (domain && a.domain === String(domain).toLowerCase()) {
    if (nameProblem(a.name)) throw new Error('No wallet goes by that name.');
    let j;
    try { j = await getJson(fetchFn, `${base}/lnaddr/${a.name}`, timeoutMs, true); } catch (e) { if (e.status === 429) throw new Error(NAME_WORDS.busy); throw e; }
    if (typeof j.code !== 'string' || !j.code) throw new Error('No wallet goes by that name.');
    const addr = `${a.name}@${a.domain}`;
    const pub = String(j.pubkey || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(pub) || !verifyCode(pub, a.domain, a.name, j)) throw new Error(NAME_WORDS.unsigned);
    let pinned = null;
    if (pins) {
      try { pinned = readStoredPin(pins.get(addr)); }
      catch { throw new Error(NAME_WORDS.pinsUnreadable); }
    }
    if (pinned && pinned !== pub) throw new Error(NAME_WORDS.changed);
    let c; try { c = readPayCode(j.code); } catch { c = null; }
    if (!c || !(c.address || c.ark || c.sequentia)) throw new Error(NAME_WORDS.unsigned);
    const until = requestUntil(j.code);
    const stale = c.sequentia && (j.reused || (until != null && until - nowS() < PAY_MARGIN_S));
    // Without its single-use part: what is left of the signed code, rebuilt from its own parts.
    if (stale && !c.address) throw new Error(OFFLINE_WORDS);
    const code = stale ? buildPayCode({ address: c.address, ark: c.ark || undefined }) : j.code;
    const out = { code, fresh: !!j.fresh && !j.reused, reused: !!j.reused };
    const regAt = Number.isSafeInteger(j.registered_at) && j.registered_at > 0 ? j.registered_at : null;
    if (!pinned && pins) out.pin = regAt ? { address: addr, key: pub, registeredAt: regAt } : { address: addr, key: pub };
    return out;
  }
  if (asset !== 'BTC') throw new Error('This address takes BTC only.');
  if (msat == null || BigInt(msat) <= 0n) throw new Error('Enter an amount.');
  const want = BigInt(msat);
  const p = await getJson(fetchFn, `https://${a.domain}/.well-known/lnurlp/${encodeURIComponent(a.name)}`, timeoutMs);
  if (p.tag !== 'payRequest' || typeof p.callback !== 'string') throw new Error('This address does not take payments.');
  let cb; try { cb = new URL(p.callback); } catch { throw new Error('This address does not take payments.'); }
  if (cb.protocol !== 'https:') throw new Error('This address does not take payments.');
  const min = BigInt(p.minSendable ?? 1), max = BigInt(p.maxSendable ?? 0);
  if (want < min || (max > 0n && want > max)) {
    const btc = (msat) => { const v = msat / 1000n; return `${v / 100_000_000n}.${String(v % 100_000_000n).padStart(8, '0')}`.replace(/\.?0+$/, ''); };
    throw new Error(`This address takes between ${btc(min + 999n)} and ${btc(max)} BTC.`);
  }
  cb.searchParams.set('amount', String(want));
  const r = await getJson(fetchFn, cb.toString(), timeoutMs);
  const pr = String(r.pr || '');
  const d = decode ? decode(pr) : null;
  if (!d || !d.ok) throw new Error('The address answered with an invoice that does not read.');
  if (d.chain !== 'btc') throw new Error('The address answered with an invoice that is not for BTC.');
  if (d.amountMsat == null || BigInt(d.amountMsat) !== want) throw new Error('The address answered with an invoice for another amount.');
  if (!invoiceFitsMetadata(d, p.metadata, { requireHash: false })) throw new Error('The address answered with an invoice for something other than this payment.');
  return { invoice: pr };
}

// The 32-byte key in hex, spacing and case aside. A blank, a number, or any other value cannot
// be read.
export function storedNamePin (value) {
  if (typeof value !== 'string') throw new Error(NAME_WORDS.pinsUnreadable);
  const key = value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error(NAME_WORDS.pinsUnreadable);
  return key;
}
// What `pins.get` returns: null or undefined when nothing is stored, otherwise `storedNamePin`.
export function readStoredPin (value) {
  if (value == null) return null;
  return storedNamePin(value);
}
// The pin map as the page stores it (one JSON object, address to key). Nothing stored yet is an
// empty map. JSON that does not read, or that is not an object, cannot be read.
export function readNamePinStore (raw) {
  if (raw == null) return {};
  if (typeof raw !== 'string') throw new Error(NAME_WORDS.pinsUnreadable);
  let m;
  try { m = JSON.parse(raw); }
  catch { throw new Error(NAME_WORDS.pinsUnreadable); }
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error(NAME_WORDS.pinsUnreadable);
  return m;
}
// The key kept for `address`, or null when that address is not in the map. A value that is present
// and is not a key throws: the address is not treated as unpaid.
export function namePinOf (map, address) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error(NAME_WORDS.pinsUnreadable);
  if (!Object.prototype.hasOwnProperty.call(map, address)) return null;
  return storedNamePin(map[address]);
}
// The first four bytes of a name's key, in hex. A first payment shows it before anything is sent.
export function namePinMark (key) { return storedNamePin(key).slice(0, 8); }

// Write the key a confirmed payment went to. A read that throws, or a saved value that is not a
// key, stops the write. A different key already stored is left as it is. The same key already
// stored is left as it is. A missing key is written. Safe to call twice for one confirmation.
export function commitNamePin (pins, pin) {
  if (!pins || !pin || !pin.address || !pin.key) return;
  const addr = String(pin.address);
  const key = storedNamePin(pin.key);
  let pinned;
  try { pinned = readStoredPin(pins.get(addr)); }
  catch { throw new Error(NAME_WORDS.pinsUnreadable); }
  if (pinned && pinned !== key) throw new Error(NAME_WORDS.changed);
  if (pinned === key) return;
  pins.set(addr, key);
}

// Store every pin of the payment about to be signed, on the store the lookup used.
// No pin: nothing is written. A store that cannot be read, or a key another
// confirmation already stored, throws, and no later pin is written.
export function commitPaymentPins (hold) {
  if (!hold || !hold.pins || !hold.pins.length) return
  if (!hold.store || typeof hold.store.get !== 'function') throw new Error(NAME_WORDS.pinsUnreadable)
  for (const p of hold.pins) commitNamePin(hold.store, p)
}

// The confirm click. If an active recent-registration check has not been confirmed, or if storing
// the pins fails, stops the click and shows the reason; the payment does not go on.
export function namePinClick (hold, ev, show, opts = null) {
  if (opts && opts.recentConfirmed !== undefined) {
    const ok = typeof opts.recentConfirmed === 'function' ? !!opts.recentConfirmed() : !!opts.recentConfirmed
    if (!ok) {
      if (ev && ev.stopImmediatePropagation) ev.stopImmediatePropagation()
      if (ev && ev.preventDefault) ev.preventDefault()
      if (show) show(NAME_WORDS.recentNotConfirmed)
      return false
    }
  }
  try { commitPaymentPins(hold) }
  catch (e) {
    if (ev && ev.stopImmediatePropagation) ev.stopImmediatePropagation()
    if (ev && ev.preventDefault) ev.preventDefault()
    if (show) show(e && e.message ? e.message : String(e))
    return false
  }
  return true
}

// The page's side: registering and releasing its name, and while it holds one, the link that
// answers the service's requests.
//   base       the service's root (window.SEQ_LSP_URL)
//   domain     the names' domain (window.SEQ_LNADDR_DOMAIN)
//   key        () -> nameKey(phrase), or null while the wallet is locked
//   invoice    async (msat, metadata) -> a Bitcoin invoice of exactly that amount (the Bitcoin ark's)
//              that commits to metadataHash(metadata): the LNURL-pay metadata the service served the
//              payer, which is lnurlMetadata(name, domain), the same string byte for byte
//   code       async () -> a receive code of the wallet's own, new for the payer
//   limits     () -> { min_sat, max_sat } the wallet takes now, or null while it can't take any
//   store      { get(k), set(k, v|null) } for the name, per wallet
// The stock (name-stock.js), left out by a wallet that keeps none:
//   stockCode  async (index) -> a receive code of the wallet's own at address `index`, with a new
//              Sequentia part and ark address, and no amount
//   nextUnused () -> the first address index neither chain has seen paid
//   shownIndex () -> the index of the address Receive shows, or null
// With a stock, a code the service asks for while the wallet is open is made the same way.
export function mountLnAddress ({ base, domain, key, invoice, code, limits = () => null, store, fetch: fetchFn = (...a) => fetch(...a), log = () => {}, now = () => Date.now(), onChange = () => {}, retryMs = 5_000,
  stockCode = null, nextUnused = () => 0, shownIndex = () => null, stockSize = STOCK_SIZE, topUpEveryMs = 15_000,
  lookUpTimeoutMs = 8_000, recheckMs = 30_000 }) {
  let name = null; try { name = store.get('lnaddr.name') || null; } catch {}
  // Whether the service said, since this page opened, that this key holds `name`. A name kept from
  // before is not shown to payers until it has (`verified()`): it may have been released or moved
  // on another device meanwhile.
  let verified = false, lookedOkAt = 0;
  let running = false, stopped = true, ctl = null;
  let stopGen = 0;
  const lookCtls = new Set(), sleepers = new Set();
  function sleep (ms) {
    return new Promise((ok) => {
      const entry = { ok, t: null };
      entry.t = setTimeout(() => { sleepers.delete(entry); ok(); }, ms);
      sleepers.add(entry);
    });
  }
  let topping = null, toppedAt = 0;
  // Whether the service failed to answer the last time it was asked (cleared by its next answer),
  // and the one run of `ensure` under way.
  let unreachable = false, ensuring = null;
  // Whether the service holds this key as one whose person removed its name (`lookUp`).
  let declinedThere = false;
  // Why `ensure` has no name yet while it asks again: 'busy' while the service limits new names
  // from this network (`refused()`), else null.
  let refusal = null;
  function refuse (why) { if (refusal === why) return; refusal = why; try { onChange(name) } catch {} }
  function reach (ok) { if (unreachable === !ok) return; unreachable = !ok; try { onChange(name) } catch {} }
  const ts = () => Math.floor(now() / 1000);
  const keyOrThrow = () => { const k = key(); if (!k) throw new Error('Your wallet is locked; unlock it and try again.'); return k; };

  async function post (path, body, { signal } = {}) {
    let r;
    try { r = await fetchFn(`${base}/lnaddr/-/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }); }
    catch (e) { if (e && e.name === 'AbortError') throw e; throw new Error('The name could not be saved. Check your connection and try again.'); }
    let j = null; try { j = await r.json(); } catch {}
    if (!r.ok || !j || j.ok === false) { const e = new Error((j && j.error) || 'The name could not be saved. Check your connection and try again.'); e.status = r.status; e.code = j && j.code; throw e; }
    return j;
  }
  function keep (n, ok = !!n) { name = n; verified = ok; try { store.set('lnaddr.name', n); } catch {} try { onChange(n); } catch {} }

  // The stock this wallet made for its name: { name, mine: id -> { index, until }, handed: [index] }.
  function stockRec () {
    let r = null; try { r = JSON.parse(store.get('lnaddr.stock') || 'null'); } catch {}
    if (!r || r.name !== name || typeof r.mine !== 'object' || !Array.isArray(r.handed)) r = { name, mine: {}, handed: [] };
    return r;
  }
  function keepStock (r) { r.handed = r.handed.slice(-HANDED_KEEP); try { store.set('lnaddr.stock', JSON.stringify(r)); } catch {} }
  // One new code at an address the stock may use, signed; its index is remembered as handed out
  // when `handed` is set (a code given at once, not left in the stock).
  async function makeCodes (count, rec, k, n) {
    const held = [...Object.values(rec.mine).map((c) => c.index), shownIndex()].filter((i) => Number.isInteger(i));
    const out = [];
    for (const index of pickStockIndices(count, { nextUnused: nextUnused(), held, handed: rec.handed })) {
      const c = await stockCode(index);
      if (!c) continue;
      out.push({ index, until: requestUntil(c), signed: signCode(k.priv, domain, n, c) });
    }
    return out;
  }
  async function stockPost (k, n, add, drop) {
    const t = ts();
    return post('stock', { name: n, ts: t, add, drop,
      sig: signWith(k.priv, signedDigest('stock', domain, n, t, add.map((a) => a.id).join(','), drop.join(','))) });
  }
  // Fill the stock up to `stockSize`, replacing codes near their lapse. `held`: the ids the service
  // holds, when the caller has them already. -> the number held after, or null when not run.
  async function topUp (held = null) {
    if (!stockCode || !name) return null;
    if (topping) return topping;
    topping = (async () => {
      const k = key(); if (!k) return null;
      const n = name, rec = stockRec();
      if (!held) held = (await stockPost(k, n, [], [])).held || [];
      const plan = planTopUp({ mine: rec.mine, held, nowS: now() / 1000, size: stockSize });
      for (const id of plan.served) { rec.handed.push(rec.mine[id].index); delete rec.mine[id]; }
      for (const id of plan.drop) delete rec.mine[id];
      const made = plan.make ? await makeCodes(plan.make, rec, k, n) : [];
      if (n !== name) return null;
      keepStock(rec);
      if (!made.length && !plan.drop.length) return held.length;
      const j = await stockPost(k, n, made.map((m) => m.signed), plan.drop);
      for (const m of made) rec.mine[m.signed.id] = { index: m.index, until: m.until };
      keepStock(rec);
      toppedAt = now();
      return (j.held || []).length;
    })().catch((e) => { log('[lnaddr] stock:', e && e.message); return null; }).finally(() => { topping = null; });
    return topping;
  }

  // The name this wallet's key holds at the service, if any (a wallet restored elsewhere finds it),
  // and whether its person removed it on any device (`declined`), which this device then keeps too.
  // Bounded by `lookUpTimeoutMs`: a name is never shown on the strength of a request that hangs.
  // Signed by the wallet's key, so the service counts it against that key and not against the
  // lookups of payers on the same network. A refusal for too many requests (429) is not the service
  // being unreachable: what is shown stays as it is, and the next check asks again.
  async function lookUp () {
    const k = key(); if (!k) return false;
    const myGen = stopGen;
    const ctl2 = typeof AbortController === 'function' ? new AbortController() : null;
    if (ctl2) lookCtls.add(ctl2);
    const t = ctl2 ? setTimeout(() => ctl2.abort(), lookUpTimeoutMs) : null;
    try {
      const ts0 = ts(), sig = signWith(k.priv, signedDigest('mine', domain, '-', k.pub, ts0));
      const r = await fetchFn(`${base}/lnaddr/-/mine?pubkey=${k.pub}&ts=${ts0}&sig=${sig}`, ctl2 ? { signal: ctl2.signal } : undefined);
      if (stopGen !== myGen) return false;
      if (r.status === 429) return false;
      const j = await r.json();
      if (stopGen !== myGen) return false;
      if (r.ok && j && j.ok) {
        reach(true);
        if (!j.name && j.declined) { try { store.set('lnaddr.removed', '1'); } catch {} }
        declinedThere = !!j.declined;
        lookedOkAt = now();
        if ((j.name || null) !== name) keep(j.name || null);
        else if (name && !verified) { verified = true; try { onChange(name) } catch {} }
        return true;
      }
    } catch {} finally { if (t) clearTimeout(t); if (ctl2) lookCtls.delete(ctl2); }
    if (stopGen !== myGen) return false;
    reach(false);
    return false;
  }
  async function recover () { await lookUp(); return name; }
  // Every wallet holds a name by default: the name its key holds at the service (a wallet restored
  // from its phrase gets its name back), else its word name, registered with nothing asked. Not
  // while `want()` says no (developer mode), not for a key whose person removed its name on any
  // device (the service keeps that per key; a removal only this device knows of is told to the
  // service first), and never when the service is full or holds no word name free for this key. While the service does not
  // answer it asks again, at `retryMs` growing to a minute, until it does: the name then shows
  // without a reload (`onChange`). -> the name, or null.
  function ensure ({ want = () => true } = {}) {
    if (ensuring) return ensuring;
    const myGen = stopGen;
    const p = (async () => {
      for (let wait = retryMs; ; wait = Math.min(wait * 2, 60_000)) {
        if (stopGen !== myGen || !key()) return name;
        // The page's start asks once (`recover`); a fresh answer is not asked for again.
        const ok = ((verified || !name) && lookedOkAt && now() - lookedOkAt < 5_000) || await lookUp();
        if (stopGen !== myGen) return name;
        if (ok) {
          if (name) return name;
          if (removed()) { if (!declinedThere) await decline().catch((e) => log('[lnaddr] decline:', e && e.message)); return name; }
          if (!want()) return name;
          try { const n = await claimWordName(); refuse(null); return n; } catch (e) {
            if (stopGen !== myGen) return name;
            if (e && (e.code === 'full' || e.code === 'taken' || e.code === 'reserved' || e.message === NAME_WORDS.noWordName || e.status === 400 || e.status === 403)) { log('[lnaddr] no default name:', e.message); return name; }
            // Too many new names from this network just now: asked again, and said meanwhile.
            if (e && e.code === 'busy') refuse('busy'); else reach(false);
          }
        }
        if (stopGen !== myGen) return name;
        await sleep(wait);
      }
    })().finally(() => { if (ensuring === p) ensuring = null; });
    ensuring = p;
    return p;
  }
  // Whether the person removed this wallet's name: it is then not given one again by itself.
  function removed () { try { return store.get('lnaddr.removed') === '1'; } catch { return false; } }

  // Tell the service this key wants no name made by itself, for a removal it never saw.
  async function decline () {
    const k = keyOrThrow(), t = ts();
    await post('decline', { pubkey: k.pub, ts: t, sig: signWith(k.priv, signedDigest('decline', domain, '-', k.pub, t)) });
    declinedThere = true;
  }

  async function register (wanted) {
    const n = String(wanted || '').trim().toLowerCase();
    const p = nameProblem(n); if (p) throw new Error(p);
    const k = keyOrThrow(), t = ts(), myGen = stopGen;
    await post('register', { name: n, pubkey: k.pub, ts: t, sig: signWith(k.priv, signedDigest('register', domain, n, k.pub, t)) });
    try { store.set('lnaddr.removed', null); } catch {}
    declinedThere = false;
    reach(true); lookedOkAt = now(); keep(n);
    if (stopGen === myGen) { start(); topUp(); }
    return n;
  }
  // The wallet's word name (word-name.js): the first of its key's candidates the service does not
  // hold already. Registering it releases any other name the key holds.
  async function claimWordName () {
    const k = keyOrThrow();
    for (const c of wordNameCandidates(k.pub)) {
      try { return await register(c.name); } catch (e) { if (e && (e.code === 'taken' || e.code === 'reserved')) continue; throw e; }
    }
    throw new Error(NAME_WORDS.noWordName);
  }
  // The name as shown: a word name with each word's capital (AmberFalcon@domain), any other as it is.
  function display () {
    if (!name) return null;
    let pub = null; try { const k = key(); pub = k && k.pub; } catch {}
    return `${displayName(name, pub)}@${domain}`;
  }
  // Whether the name held is one of this key's word names.
  function isWordName () {
    if (!name) return false;
    try { const k = key(); return !!k && wordNameCandidates(k.pub).some((c) => c.name === name); } catch { return false; }
  }
  async function release () {
    if (!name) return;
    const k = keyOrThrow(), t = ts(), n = name;
    await post('release', { name: n, ts: t, sig: signWith(k.priv, signedDigest('release', domain, n, t)) });
    try { store.set('lnaddr.removed', '1'); } catch {}
    declinedThere = true;
    keep(null); stop();
  }

  async function answer (n, k, req) {
    let body;
    try {
      if (req.kind === 'invoice') {
        // The metadata the payer was served: the name's own, never another string the service names.
        const metadata = lnurlMetadata(n, domain);
        if (req.metadata != null && req.metadata !== metadata) throw new Error('the request names metadata of another name');
        const pr = await invoice(BigInt(req.msat), metadata);
        body = { name: n, id: req.id, pr, sig: signWith(k.priv, signedDigest('invoice', domain, n, req.id, pr)) };
      } else if (req.kind === 'code') {
        let c;
        if (stockCode) {
          const rec = stockRec(), [m] = await makeCodes(1, rec, k, n);
          if (!m) throw new Error('no code');
          c = m.signed.code; rec.handed.push(m.index); keepStock(rec);
        } else c = await code();
        body = { name: n, id: req.id, code: c, sig: signWith(k.priv, signedDigest('code', domain, n, req.id, c)) };
      } else return;
    } catch (e) {
      log('[lnaddr] request', req.kind, 'not answered:', e && e.message);
      body = { name: n, id: req.id, refused: true, sig: signWith(k.priv, signedDigest('refuse', domain, n, req.id)) };
    }
    await post('answer', body).catch((e) => log('[lnaddr] answer:', e && e.message));
  }

  async function loop () {
    running = true;
    const seen = new Set();
    try {
      let checkedAt = now();
    while (!stopped && name) {
        const k = key(), lim = limits();
        // Not waiting for payers: the name is checked with the service every `recheckMs` instead,
        // so a release or a move on another device still shows here.
        if (!k || !lim) {
          if (now() - checkedAt >= recheckMs) { checkedAt = now(); await lookUp(); }
          if (stopped) break;
          await sleep(retryMs); continue;
        }
        const n = name, t = ts();
        ctl = typeof AbortController === 'function' ? new AbortController() : null;
        let j;
        try {
          j = await post('wait', { name: n, ts: t, min_sat: String(lim.min_sat), max_sat: String(lim.max_sat),
            sig: signWith(k.priv, signedDigest('wait', domain, n, t, lim.min_sat, lim.max_sat)) }, { signal: ctl ? ctl.signal : undefined });
        } catch (e) {
          if (stopped) break;
          // The service no longer knows the name under this key: it was released or moved
          // elsewhere. Not shown from now on; the name the key holds now, if any, is asked for.
          if (e && (e.status === 404 || e.status === 403)) { keep(null); lookUp().then(() => { if (!stopped && name) start(); }); break; }
          if (!e || e.status == null || e.status >= 500) reach(false);
          log('[lnaddr] wait:', e && e.message);
          await sleep(retryMs);
          continue;
        }
        reach(true);
        for (const req of (j && j.requests) || []) {
          if (seen.has(req.id)) continue;
          seen.add(req.id); if (seen.size > 200) seen.delete(seen.values().next().value);
          answer(n, k, req);
        }
        // The stock, topped up while the wallet is open: at most every `topUpEveryMs`.
        if (j && Array.isArray(j.held) && stockCode && now() - toppedAt >= topUpEveryMs) {
          const rec = stockRec(), plan = planTopUp({ mine: rec.mine, held: j.held, nowS: now() / 1000, size: stockSize });
          if (plan.make || plan.drop.length || plan.served.length) { toppedAt = now(); topUp(j.held); }
        }
      }
    } finally { running = false; ctl = null; }
  }
  function start () { stopped = false; if (!running && name) { loop(); topUp(); } }
  function stop () {
    stopGen++;
    stopped = true;
    ensuring = null;
    try { if (ctl) ctl.abort(); } catch {}
    for (const c of [...lookCtls]) { lookCtls.delete(c); try { c.abort(); } catch {} }
    for (const s of [...sleepers]) { sleepers.delete(s); clearTimeout(s.t); s.ok(); }
  }

  return { name: () => name, verified: () => !!name && verified, address: () => (name ? `${name}@${domain}` : null), display, isWordName, register, claimWordName, release, recover, ensure, removed, unreachable: () => unreachable, refused: () => refusal, start, stop, topUp, stock: () => stockRec(), running: () => running };
}

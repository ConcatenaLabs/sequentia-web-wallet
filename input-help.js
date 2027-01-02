// What the wallet says when something typed cannot be used: which field, what is wrong with it and
// what to do. The code throws short messages of its own (left); they stay readable under
// "Technical details" (error-details.js). docs/MESSAGES.md lists them.
export const INPUT_WORDS = Object.freeze({
  noRecipient: 'Enter who to pay: an address, a payment name, a receive code or an invoice.',
  badAddress: 'This address is not right: a character is missing or wrong. Copy it again from whoever gave it to you, and do not correct it by hand.',
  mainnet: 'This address is on the real Bitcoin or Liquid network, and this wallet is on the testnet. Ask for a testnet address: it starts with tb1.',
  noAmount: 'Enter an amount.',
  notNumber: (example) => `This is not an amount. Write a number, like ${example}.`,
  twoWays: 'This amount can be read in two ways. Write 1000 for one thousand, or use a comma for decimals.',
  decimals: (n) => n === '0' ? 'This asset is counted in whole units: enter no decimals.' : `This asset has at most ${n} decimal places.`,
  zero: 'Enter an amount above zero.',
  noBtc: 'This wallet has no confirmed BTC to send yet.',
  shortBtc: 'You do not have enough BTC for this amount and its network fee. Enter less, or press Max to send everything.',
  dust: (least) => `This is too little for Bitcoin to carry. Send at least ${least} BTC to this address.`,
  notTogether: 'Bitcoin and other assets go in separate payments. Remove one of them and send it afterwards.',
  explorer: 'The wallet cannot read the network just now, so nothing was sent. Check your connection and try again in a minute.',
  locked: 'The wallet is locked. Unlock it with your password, then try again.',
  expired: 'This review was open too long, so its figures may be old. Close it and start again.',
});

const RULES = [
  [/^add at least one recipient$|^enter a recipient address$/i, () => INPUT_WORDS.noRecipient],
  [/^ambiguous amount/i, () => INPUT_WORDS.twoWays],
  [/^enter a valid amount$/i, (_m, example) => INPUT_WORDS.notNumber(example)],
  [/^max (\d+) decimals for this asset$/i, (m) => INPUT_WORDS.decimals(m[1])],
  [/^(?:issue )?amount must be greater than zero$/i, () => INPUT_WORDS.zero],
  [/looks like a mainnet address/i, () => INPUT_WORDS.mainnet],
  [/^invalid address|invalid checksum|^unknown letter|invalid prefix|unknown witness|must be lowercase or uppercase|bech32|base58|blech32|address.*(?:parse|network|invalid)/i, () => INPUT_WORDS.badAddress],
  [/^no spendable BTC/i, () => INPUT_WORDS.noBtc],
  [/^insufficient BTC for amount/i, () => INPUT_WORDS.shortBtc],
  [/^Bitcoin and Sequentia assets can't be sent/i, () => INPUT_WORDS.notTogether],
  [/explorer answered|^esplora |tip height|failed to fetch|networkerror|load failed/i, () => INPUT_WORDS.explorer],
  [/^the wallet is locked/i, () => INPUT_WORDS.locked],
  [/^this review (?:has expired|no longer matches)/i, () => INPUT_WORDS.expired],
];
export function inputText(message, example = (1.5).toLocaleString()){
  const m = String(message || '').trim();
  for (const [re, say] of RULES){ const hit = re.exec(m); if (hit) return say(hit, example); }
  return null;
}

// Before anything is built: an address nobody could be paid at from here, in words.
export function addressProblem(address){
  const a = String(address || '').trim();
  if (!a) return INPUT_WORDS.noRecipient;
  if (/^(?:bc1|ex1|lq1)[a-z0-9]{8,}$/i.test(a) || /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) return INPUT_WORDS.mainnet;
  return null;
}
// The least a Bitcoin output of this address may hold (the node's dust threshold).
export function btcDustOf(address){
  const a = String(address || '').toLowerCase();
  if (/^(?:tb|bcrt|ert)1/.test(a)) return a.split('1')[1].length <= 39 ? 294n : 330n;
  return 546n;
}

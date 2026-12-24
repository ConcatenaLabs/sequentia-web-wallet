// Encrypted seed vault + migration + CSP hardening tests.
//   node --test test/vault.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createVault,
  encryptPhrase,
  decryptVaultRecord,
  parseVaultRecord,
  VAULT_KEY,
  LEGACY_MNEMONIC_KEY,
  SEED_KIND_KEY,
  ELECTRUM_SEGWIT,
  PBKDF2_ITER,
  MAX_PBKDF2_ITER,
  MIN_PASSWORD_LEN,
} from '../vault.js';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';

function memStorage (initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    keys: () => [...m.keys()],
  };
}

test('AES-256-GCM + PBKDF2-SHA256 encrypt/decrypt round-trip uses fresh salt and IV and authenticates seed kind', async () => {
  const a = await encryptPhrase('  ' + PHRASE + '  ', 'correct-horse-battery', { kind: ELECTRUM_SEGWIT });
  const b = await encryptPhrase(PHRASE, 'correct-horse-battery', { kind: ELECTRUM_SEGWIT });
  assert.equal(a.v, 1);
  assert.equal(a.kdf, 'PBKDF2-SHA256');
  assert.equal(a.iter, PBKDF2_ITER);
  assert.equal(a.kind, undefined, 'seed kind is authenticated inside the ciphertext, not exposed outside');
  assert.notEqual(a.salt, b.salt, 'fresh random salt each encryption');
  assert.notEqual(a.iv, b.iv, 'fresh random IV each encryption');
  assert.notEqual(a.ct, b.ct, 'distinct ciphertext for identical plaintext');
  assert.ok(!JSON.stringify(a).includes('abandon'), 'plaintext phrase never appears in vault JSON');
  assert.ok(!JSON.stringify(a).includes(ELECTRUM_SEGWIT), 'seed kind never appears unencrypted in vault JSON');

  const dec = await decryptVaultRecord(a, 'correct-horse-battery');
  assert.deepEqual(dec, { phrase: PHRASE, kind: ELECTRUM_SEGWIT });

  // Injecting a conflicting outer `kind` field fails closed.
  await assert.rejects(
    decryptVaultRecord({ ...a, kind: 'bip39' }, 'correct-horse-battery'),
    /metadata does not match/,
  );

  await assert.rejects(
    decryptVaultRecord(a, 'wrong-password-123'),
    (e) => e.message === 'Wrong password.',
  );
});

test('decryptVaultRecord remains backwards-compatible with plain-string AES-GCM payloads', async () => {
  const te = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', te.encode('extension-password'), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(PHRASE));
  const legacyObj = {
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITER,
    salt: Buffer.from(salt).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
    ct: Buffer.from(ct).toString('base64'),
  };
  const dec = await decryptVaultRecord(legacyObj, 'extension-password');
  assert.deepEqual(dec, { phrase: PHRASE, kind: 'bip39' });
});

test('password validation and tampered vault fail closed', async () => {
  await assert.rejects(
    encryptPhrase(PHRASE, 'short'),
    new RegExp(`at least ${MIN_PASSWORD_LEN} characters`),
  );
  await assert.rejects(encryptPhrase('   ', 'valid-password'), /empty/);

  const good = await encryptPhrase(PHRASE, 'strong-pass-1234');
  // Tampered ciphertext must fail authentication.
  const badCt = { ...good, ct: Buffer.from(Buffer.from(good.ct, 'base64').map((x, i) => (i === 0 ? x ^ 0xff : x))).toString('base64') };
  await assert.rejects(decryptVaultRecord(badCt, 'strong-pass-1234'), /Wrong password/);

  // Downgraded or excessive KDF iterations must be refused.
  const weakIter = { ...good, iter: 1000 };
  assert.throws(() => parseVaultRecord(JSON.stringify(weakIter)), /key derivation parameters/);
  const hugeIter = { ...good, iter: MAX_PBKDF2_ITER + 1 };
  assert.throws(() => parseVaultRecord(JSON.stringify(hugeIter)), /key derivation parameters/);
  await assert.rejects(encryptPhrase(PHRASE, 'strong-pass-1234', { iterations: MAX_PBKDF2_ITER + 1 }), /iteration count/);

  // Malformed JSON / wrong version / wrong KDF must throw.
  for (const bad of ['', '{', '[]', JSON.stringify({ ...good, v: 2 }), JSON.stringify({ ...good, kdf: 'none' }), JSON.stringify({ ...good, iv: 'AAAA' })]) {
    assert.throws(() => parseVaultRecord(bad));
  }
});

test('seamless backwards-compatible migration from legacy plaintext localStorage and kind tamper protection', async () => {
  const storage = memStorage({
    [LEGACY_MNEMONIC_KEY]: PHRASE,
    [SEED_KIND_KEY]: ELECTRUM_SEGWIT,
  });

  // Boot with legacy plaintext: readable immediately without blocking.
  const v1 = createVault(storage);
  assert.equal(v1.status(), 'plaintext');
  assert.equal(v1.hasVault(), false);
  assert.equal(v1.hasPlaintext(), true);
  assert.equal(v1.activePhrase(), PHRASE);
  assert.equal(v1.seedKind(), ELECTRUM_SEGWIT);

  // Migrate to encrypted vault with a password.
  const migrated = await v1.migratePlaintext('my-secret-password');
  assert.deepEqual(migrated, { phrase: PHRASE, kind: ELECTRUM_SEGWIT });
  assert.equal(storage.getItem(LEGACY_MNEMONIC_KEY), null, 'plaintext key removed after verified encryption');
  assert.ok(storage.getItem(VAULT_KEY), 'encrypted vault persisted');
  assert.equal(v1.status(), 'encrypted-unlocked');
  assert.equal(v1.activePhrase(), PHRASE);

  // Simulate page reload and tamper with SEED_KIND_KEY in localStorage before unlocking.
  storage.removeItem(SEED_KIND_KEY);
  const v2 = createVault(storage);
  assert.equal(v2.status(), 'encrypted-locked');
  assert.equal(v2.hasVault(), true);
  assert.equal(v2.hasPlaintext(), false);
  assert.equal(v2.activePhrase(), '');

  // Even if a stale plaintext key somehow reappeared alongside the vault, locked vault never reads it.
  // Unlock only deletes a stale plaintext copy when it matches the unlocked wallet's own phrase.
  storage.setItem(LEGACY_MNEMONIC_KEY, OTHER);
  assert.equal(v2.activePhrase(), '', 'locked vault refuses stale plaintext fallback');

  // Wrong password keeps it locked.
  await assert.rejects(v2.unlock('not-the-password'), /Wrong password/);
  assert.equal(v2.activePhrase(), '');

  // Correct password decrypts into memory, restores authenticated seedKind, and leaves a different wallet's plaintext untouched.
  const unlocked = await v2.unlock('my-secret-password');
  assert.deepEqual(unlocked, { phrase: PHRASE, kind: ELECTRUM_SEGWIT });
  assert.equal(v2.status(), 'encrypted-unlocked');
  assert.equal(v2.activePhrase(), PHRASE);
  assert.equal(v2.seedKind(), ELECTRUM_SEGWIT);
  assert.equal(storage.getItem(SEED_KIND_KEY), ELECTRUM_SEGWIT, 'authenticated kind restored');
  assert.equal(storage.getItem(LEGACY_MNEMONIC_KEY), OTHER, 'non-matching legacy plaintext is not silently deleted');

  // When legacy plaintext matches the unlocked wallet's phrase, unlock cleans it up.
  storage.setItem(LEGACY_MNEMONIC_KEY, PHRASE);
  await v2.unlock('my-secret-password');
  assert.equal(storage.getItem(LEGACY_MNEMONIC_KEY), null, 'matching legacy plaintext cleaned up on unlock');

  // migratePlaintext refuses when an encrypted vault already exists.
  await assert.rejects(v2.migratePlaintext('another-password'), /already exists/);

  // verifyPassword gates sensitive actions like revealing the phrase.
  await assert.rejects(v2.verifyPassword('wrong-password'), /Wrong password/);
  const verified = await v2.verifyPassword('my-secret-password');
  assert.equal(verified.phrase, PHRASE);

  // Lock clears memory immediately.
  v2.lock();
  assert.equal(v2.status(), 'encrypted-locked');
  assert.equal(v2.activePhrase(), '');
});

test('password change re-encrypts with new credentials and remove clears all keys', async () => {
  const storage = memStorage();
  const v = createVault(storage);
  await v.create(PHRASE, 'first-password');
  const firstRaw = storage.getItem(VAULT_KEY);

  // Wrong current password fails without modifying stored vault.
  await assert.rejects(v.changePassword('wrong-current', 'second-password'), /Wrong password/);
  assert.equal(storage.getItem(VAULT_KEY), firstRaw);

  // If storage was swapped to another wallet's vault, changePassword refuses rather than re-encrypting the wrong wallet.
  const otherStorage = memStorage();
  const otherVault = createVault(otherStorage);
  await otherVault.create(OTHER, 'other-password');
  storage.setItem(VAULT_KEY, otherStorage.getItem(VAULT_KEY));
  await assert.rejects(v.changePassword('other-password', 'second-password'), /does not match/);
  storage.setItem(VAULT_KEY, firstRaw);

  // Valid current password rotates vault to new password.
  await v.changePassword('first-password', 'second-password');
  assert.notEqual(storage.getItem(VAULT_KEY), firstRaw);

  const reloaded = createVault(storage);
  await assert.rejects(reloaded.unlock('first-password'), /Wrong password/);
  const ok = await reloaded.unlock('second-password');
  assert.equal(ok.phrase, PHRASE);

  reloaded.remove();
  assert.equal(reloaded.status(), 'empty');
  assert.equal(storage.getItem(VAULT_KEY), null);
  assert.equal(storage.getItem(LEGACY_MNEMONIC_KEY), null);
  assert.equal(storage.getItem(SEED_KIND_KEY), null);
});

test('index.html routes mnemonic storage through vault.js, guards unlock/import/reveal, and enforces CSP', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

  // CSP meta tag present and hardened without breaking inline scripts or WASM.
  const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, 'Content-Security-Policy meta tag present');
  const csp = cspMatch[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src[^;]*'self'/);
  assert.match(csp, /script-src[^;]*'wasm-unsafe-eval'/);
  assert.doesNotMatch(csp, /'unsafe-eval'/, 'must not allow JS unsafe-eval');
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /worker-src[^;]*'self'/);
  assert.match(csp, /connect-src[^;]*'self'/);
  assert.doesNotMatch(csp, /frame-ancestors/, 'frame-ancestors is ignored in meta CSP');

  // Vault integration: no direct localStorage reads/writes or unused KEY/SEED_KIND_KEY constants.
  assert.match(html, /from '\.\/vault\.js'/);
  assert.doesNotMatch(html, /localStorage\.(getItem|setItem|removeItem)\(KEY/);
  assert.doesNotMatch(html, /const KEY\s*=/);
  assert.doesNotMatch(html, /\bSEED_KIND_KEY\b/);
  assert.match(html, /id="unlockView"/);
  assert.match(html, /id="vaultUpgradeBanner"/);
  assert.match(html, /id="vaultCard"/);

  // Password-gated reveal when encrypted, and recovery note for forgotten password.
  assert.match(html, /id="revealPassBox"/);
  assert.match(html, /vault\.verifyPassword\(/);
  assert.match(html, /remove the wallet and restore it from your recovery phrase/i);

  // In-flight guards prevent double openWallet / double unlock / double import.
  assert.match(html, /if\(_openingWallet \|\| walletReady\) return;/);
  assert.match(html, /if\(_unlocking \|\| _openingWallet\) return;/);
  assert.match(html, /if\(_importing \|\| _openingWallet\) return;/);

  // Import separates phrase errors from vault/WebCrypto errors.
  const imp = html.slice(html.indexOf("$('btnDoImport').onclick"), html.indexOf('let _unlocking'));
  assert.match(imp, /btn\.disabled=true/);
  assert.match(imp, /finally\{\s*_importing=false;\s*btn\.disabled=false;\s*\}/);
  assert.match(imp, /'Invalid phrase: '\+\(e\?\.message\?\?e\);\s*return;/);
});

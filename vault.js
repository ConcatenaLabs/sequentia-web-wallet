// Encrypted mnemonic vault for the web wallet.
//
// Mirrors sequentia-extension/src/vault.js: encrypts the recovery phrase and
// its seed kind with AES-256-GCM under a key derived from the user's password
// via PBKDF2-SHA256 (310,000 iterations, random 16-byte salt, random 12-byte IV).
//
// While unlocked, the plaintext recovery phrase lives strictly in JS memory and
// is never written to localStorage or sessionStorage. Locking or reloading the
// page clears the in-memory phrase and requires the password again.
//
// Backwards compatibility: existing wallets that stored a plaintext phrase
// under `swk.sequentia.mnemonic` remain readable until migrated with a password
// via `migratePlaintext()`, which encrypts, verifies decryption, writes
// `swk.sequentia.vault`, and removes the plaintext key.
//
// No DOM: runs in both browsers and Node (test/vault.test.mjs).

export const VAULT_KEY = 'swk.sequentia.vault';
export const LEGACY_MNEMONIC_KEY = 'swk.sequentia.mnemonic';
export const SEED_KIND_KEY = 'swk.sequentia.seedKind';
export const ELECTRUM_SEGWIT = 'electrum-segwit';

export const VAULT_VERSION = 1;
export const VAULT_KDF = 'PBKDF2-SHA256';
export const PBKDF2_ITER = 310000;
export const MIN_PBKDF2_ITER = 100000;
export const MAX_PBKDF2_ITER = 10_000_000;
export const MIN_PASSWORD_LEN = 8;

const te = new TextEncoder();
const td = new TextDecoder();

function toBase64 (bytes) {
  const u8 = new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin);
}

function fromBase64 (str) {
  if (typeof str !== 'string' || !str) throw new Error('Invalid vault encoding.');
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function normalizePhrase (phrase) {
  return String(phrase || '').trim().replace(/\s+/g, ' ');
}

export function normalizeSeedKind (kind) {
  return kind === ELECTRUM_SEGWIT ? ELECTRUM_SEGWIT : 'bip39';
}

export function validatePassword (password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LEN) {
    throw new Error(`Choose a password of at least ${MIN_PASSWORD_LEN} characters.`);
  }
}

async function deriveKey (cryptoObj, password, salt, iterations) {
  const subtle = cryptoObj && cryptoObj.subtle;
  if (!subtle) throw new Error('WebCrypto is not available in this context.');
  const base = await subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// Parse and validate a serialized vault record. Throws if malformed.
export function parseVaultRecord (raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('No encrypted wallet is stored.');
  let v;
  try { v = JSON.parse(raw); } catch { throw new Error('The stored encrypted wallet is unreadable.'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('The stored encrypted wallet is unreadable.');
  if (v.v !== VAULT_VERSION) throw new Error('Unsupported encrypted wallet version.');
  if (v.kdf !== VAULT_KDF) throw new Error('Unsupported encrypted wallet key derivation.');
  if (!Number.isSafeInteger(v.iter) || v.iter < MIN_PBKDF2_ITER || v.iter > MAX_PBKDF2_ITER) {
    throw new Error('Invalid encrypted wallet key derivation parameters.');
  }
  if (typeof v.salt !== 'string' || typeof v.iv !== 'string' || typeof v.ct !== 'string') {
    throw new Error('The stored encrypted wallet is incomplete.');
  }
  const salt = fromBase64(v.salt);
  const iv = fromBase64(v.iv);
  const ct = fromBase64(v.ct);
  if (salt.length < 16 || iv.length !== 12 || ct.length < 16) {
    throw new Error('The stored encrypted wallet is corrupted.');
  }
  return {
    v: v.v,
    kdf: v.kdf,
    iter: v.iter,
    salt,
    iv,
    ct,
    outerKind: v.kind === undefined ? null : normalizeSeedKind(v.kind),
  };
}

// Encrypt a recovery phrase and its seed kind inside AES-256-GCM.
export async function encryptPhrase (phrase, password, { kind = 'bip39', iterations = PBKDF2_ITER, cryptoObj = globalThis.crypto } = {}) {
  validatePassword(password);
  if (!Number.isSafeInteger(iterations) || iterations < MIN_PBKDF2_ITER || iterations > MAX_PBKDF2_ITER) {
    throw new Error('Invalid key derivation iteration count.');
  }
  const clean = normalizePhrase(phrase);
  if (!clean) throw new Error('Recovery phrase is empty.');
  const k = normalizeSeedKind(kind);
  const salt = cryptoObj.getRandomValues(new Uint8Array(16));
  const iv = cryptoObj.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(cryptoObj, password, salt, iterations);
  const payload = JSON.stringify({ mnemonic: clean, kind: k });
  const ct = await cryptoObj.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(payload));
  return {
    v: VAULT_VERSION,
    kdf: VAULT_KDF,
    iter: iterations,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(ct),
  };
}

// Parse decrypted plaintext: supports authenticated JSON `{ mnemonic, kind }` as well as legacy
// plain-string payloads (e.g. sequentia-extension vaults).
function decodePayload (text, outerKind) {
  const trimmed = String(text || '').trim();
  if (trimmed.startsWith('{')) {
    let obj;
    try { obj = JSON.parse(trimmed); } catch { throw new Error('The stored encrypted wallet payload is unreadable.'); }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || typeof obj.mnemonic !== 'string') {
      throw new Error('The stored encrypted wallet payload is unreadable.');
    }
    const phrase = normalizePhrase(obj.mnemonic);
    if (!phrase) throw new Error('The stored encrypted wallet is empty.');
    const kind = normalizeSeedKind(obj.kind);
    if (outerKind !== null && outerKind !== kind) {
      throw new Error('The stored encrypted wallet metadata does not match.');
    }
    return { phrase, kind };
  }
  const phrase = normalizePhrase(trimmed);
  if (!phrase) throw new Error('The stored encrypted wallet is empty.');
  return { phrase, kind: outerKind === null ? 'bip39' : outerKind };
}

// Decrypt a parsed or serialized vault record. Throws 'Wrong password.' on auth failure.
export async function decryptVaultRecord (rawOrObj, password, { cryptoObj = globalThis.crypto } = {}) {
  if (typeof password !== 'string' || !password) throw new Error('Enter your password.');
  const raw = typeof rawOrObj === 'string' ? rawOrObj : JSON.stringify(rawOrObj);
  const rec = parseVaultRecord(raw);
  const key = await deriveKey(cryptoObj, password, rec.salt, rec.iter);
  let pt;
  try {
    pt = await cryptoObj.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, key, rec.ct);
  } catch {
    throw new Error('Wrong password.');
  }
  return decodePayload(td.decode(pt), rec.outerKind);
}

function readStorage (storage, key) {
  try { return storage.getItem(key); } catch { return null; }
}

// Stateful session wrapper backed by a Storage-like object (localStorage).
export function createVault (storage, { cryptoObj = globalThis.crypto, iterations = PBKDF2_ITER } = {}) {
  let _phrase = '';
  let _kind = 'bip39';

  function hasVault () {
    const raw = readStorage(storage, VAULT_KEY);
    return typeof raw === 'string' && raw.trim().length > 0;
  }

  function storedPlaintext () {
    const raw = readStorage(storage, LEGACY_MNEMONIC_KEY);
    return normalizePhrase(raw);
  }

  function hasPlaintext () {
    return !hasVault() && storedPlaintext().length > 0;
  }

  function seedKind () {
    if (_phrase) return _kind;
    if (hasVault()) return 'bip39';
    return normalizeSeedKind(readStorage(storage, SEED_KIND_KEY));
  }

  function status () {
    if (hasVault()) return _phrase ? 'encrypted-unlocked' : 'encrypted-locked';
    if (storedPlaintext()) return 'plaintext';
    if (_phrase) return 'memory-only';
    return 'empty';
  }

  function activePhrase () {
    if (_phrase) return _phrase;
    if (hasVault()) return '';
    return storedPlaintext();
  }

  function setPlaintext (phrase, kind = 'bip39') {
    const clean = normalizePhrase(phrase);
    const k = normalizeSeedKind(kind);
    _phrase = clean;
    _kind = k;
    if (!hasVault()) {
      if (clean) storage.setItem(LEGACY_MNEMONIC_KEY, clean);
      else storage.removeItem(LEGACY_MNEMONIC_KEY);
    } else {
      try { storage.removeItem(LEGACY_MNEMONIC_KEY); } catch {}
    }
    if (k === ELECTRUM_SEGWIT) storage.setItem(SEED_KIND_KEY, ELECTRUM_SEGWIT);
    else storage.removeItem(SEED_KIND_KEY);
    return { phrase: clean, kind: k };
  }

  function removeMatchingPlaintext (phrase) {
    if (storedPlaintext() === phrase) {
      try { storage.removeItem(LEGACY_MNEMONIC_KEY); } catch {}
    }
  }

  async function create (phrase, password, kind = 'bip39') {
    const clean = normalizePhrase(phrase);
    const k = normalizeSeedKind(kind);
    const rec = await encryptPhrase(clean, password, { kind: k, iterations, cryptoObj });
    const serialized = JSON.stringify(rec);
    // Verify decryption round-trip before overwriting storage or deleting legacy plaintext.
    const check = await decryptVaultRecord(serialized, password, { cryptoObj });
    if (check.phrase !== clean || check.kind !== k) {
      throw new Error('Vault verification failed; nothing was changed.');
    }
    storage.setItem(VAULT_KEY, serialized);
    if (k === ELECTRUM_SEGWIT) storage.setItem(SEED_KIND_KEY, ELECTRUM_SEGWIT);
    else storage.removeItem(SEED_KIND_KEY);
    removeMatchingPlaintext(clean);
    _phrase = clean;
    _kind = k;
    return { phrase: clean, kind: k };
  }

  async function migratePlaintext (password) {
    if (hasVault()) throw new Error('An encrypted wallet already exists.');
    const phrase = _phrase || storedPlaintext();
    if (!phrase) throw new Error('No recovery phrase is available to encrypt.');
    const kind = normalizeSeedKind(_phrase ? _kind : readStorage(storage, SEED_KIND_KEY));
    return create(phrase, password, kind);
  }

  async function unlock (password) {
    const raw = readStorage(storage, VAULT_KEY);
    const res = await decryptVaultRecord(raw, password, { cryptoObj });
    _phrase = res.phrase;
    _kind = res.kind;
    // Remove any stale plaintext copy only when it matches the unlocked wallet's phrase.
    removeMatchingPlaintext(res.phrase);
    // Restore SEED_KIND_KEY from the authenticated encrypted payload.
    if (_kind === ELECTRUM_SEGWIT) storage.setItem(SEED_KIND_KEY, ELECTRUM_SEGWIT);
    else storage.removeItem(SEED_KIND_KEY);
    return res;
  }

  async function verifyPassword (password) {
    const raw = readStorage(storage, VAULT_KEY);
    const res = await decryptVaultRecord(raw, password, { cryptoObj });
    if (_phrase && res.phrase !== _phrase) throw new Error('The active wallet does not match the stored encrypted wallet.');
    return res;
  }

  async function changePassword (currentPassword, newPassword) {
    const unlocked = await verifyPassword(currentPassword);
    validatePassword(newPassword);
    return create(unlocked.phrase, newPassword, unlocked.kind);
  }

  function lock () {
    _phrase = '';
    _kind = 'bip39';
  }

  function remove () {
    _phrase = '';
    _kind = 'bip39';
    try { storage.removeItem(VAULT_KEY); } catch {}
    try { storage.removeItem(LEGACY_MNEMONIC_KEY); } catch {}
    try { storage.removeItem(SEED_KIND_KEY); } catch {}
  }

  return {
    hasVault,
    hasPlaintext,
    seedKind,
    status,
    activePhrase,
    setPlaintext,
    create,
    migratePlaintext,
    unlock,
    verifyPassword,
    changePassword,
    lock,
    remove,
  };
}

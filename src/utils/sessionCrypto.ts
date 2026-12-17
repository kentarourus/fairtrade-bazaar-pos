/**
 * 4-digit numeric session code + password hashing + AES-GCM encryption
 * for secure multi-device pairing, relay traffic encryption & spreadsheet link handoff.
 */

export function generatePin4(): string {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return String(arr[0] % 10000).padStart(4, '0');
  }
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
}

export function generateChannelId(): string {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 12);
}

export function normalizePin4(input = ''): string {
  const half = String(input ?? '').replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  return half.replace(/\D/g, '').slice(0, 4);
}

export function isValidPin4(code: string): boolean {
  return /^\d{4}$/.test(code);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Computes a deterministic salted SHA-256 hex digest for (code4, password, purpose).
 */
export async function computeSessionPassHash(
  code4: string,
  password: string,
  purpose: 'join' | 'admin' = 'join'
): Promise<string> {
  const normalizedCode = normalizePin4(code4) || code4.trim().toUpperCase();
  const prefix = purpose === 'admin' ? 'ftbpos-admin-v1' : 'ftbpos-v1';
  const input = `${prefix}:${normalizedCode}:${password}`;
  const data = new TextEncoder().encode(input);

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(data));
    return bytesToHex(new Uint8Array(digest));
  }

  // Fallback for non-secure HTTP test environments without crypto.subtle
  let h1 = 0xdeadbeef ^ data.length;
  let h2 = 0x41c6ce57 ^ data.length;
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `fb-${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Derives a stable, collision-resistant relay topic suffix from (code4, passHash).
 * Two different venues using the same 4-digit code with different passwords get different topics!
 */
export function deriveRelayTopicNamespace(code4: string, passHash?: string, channelId?: string): string {
  const cleanCode = normalizePin4(code4) || code4.trim().toLowerCase();
  if (channelId && /^[a-z0-9_-]{6,24}$/i.test(channelId)) {
    return `${cleanCode}-${channelId.toLowerCase()}`;
  }
  if (passHash && passHash.length >= 12) {
    return `${cleanCode}-${passHash.slice(0, 12).toLowerCase()}`;
  }
  return cleanCode;
}

async function deriveAesKey(code4: string, secret: string, salt = 'ftbpos-aes-key-v1'): Promise<CryptoKey | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const raw = new TextEncoder().encode(`${salt}:${code4}:${secret}`);
  const hash = await crypto.subtle.digest('SHA-256', toArrayBuffer(raw));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export interface EncryptedBlob {
  alg: 'AES-GCM';
  iv: string;
  ct: string;
}

/**
 * Encrypts a JSON-serializable payload with a key derived from (code4, password)
 * so spreadsheet URLs, write keys, and relay checkout data never travel in plaintext.
 */
export async function encryptSessionPayload(
  code4: string,
  password: string,
  payload: unknown
): Promise<EncryptedBlob | null> {
  const key = await deriveAesKey(code4, password);
  if (!key) return null;
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(plain)
  );
  return {
    alg: 'AES-GCM',
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipher)),
  };
}

export async function decryptSessionPayload<T>(
  code4: string,
  password: string,
  blob: EncryptedBlob
): Promise<T | null> {
  const key = await deriveAesKey(code4, password);
  if (!key || blob.alg !== 'AES-GCM') return null;
  try {
    const iv = base64ToBytes(blob.iv);
    const ct = base64ToBytes(blob.ct);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ct)
    );
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return null;
  }
}

// Ephemeral in-tab password & admin elevation storage (sessionStorage only)
const SESSION_PASS_STORAGE_KEY = 'ftbpos.session.activePassword';
const ADMIN_ELEVATED_KEY = 'ftbpos.session.adminElevated';

export function getActiveSessionPassword(): string {
  try {
    return sessionStorage.getItem(SESSION_PASS_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setActiveSessionPassword(password: string): void {
  try {
    if (password) sessionStorage.setItem(SESSION_PASS_STORAGE_KEY, password);
    else sessionStorage.removeItem(SESSION_PASS_STORAGE_KEY);
  } catch {
    // ignore storage restrictions
  }
}

export function getAdminElevatedFlag(): boolean {
  try {
    return sessionStorage.getItem(ADMIN_ELEVATED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAdminElevatedFlag(elevated: boolean): void {
  try {
    if (elevated) sessionStorage.setItem(ADMIN_ELEVATED_KEY, '1');
    else sessionStorage.removeItem(ADMIN_ELEVATED_KEY);
  } catch {
    // ignore
  }
}

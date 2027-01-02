/*
 * Keeps a short text, such as a UPI ID, unreadable for anyone who only has the database. The key
 * comes from the store's own secret. `about` is the row it belongs to, so a text copied to another
 * row does not open there.
 */
const encode = (text: string) => new TextEncoder().encode(text);

async function keyFrom(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', encode(secret), 'HKDF', false, ['deriveKey']);
  const how = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encode('zuno locked text') };
  return crypto.subtle.deriveKey(how, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function lock(text: string, secret: string, about: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const how = { name: 'AES-GCM', iv, additionalData: encode(about) };
  const bytes = await crypto.subtle.encrypt(how, await keyFrom(secret), encode(text));
  return `1.${Buffer.from(iv).toString('base64url')}.${Buffer.from(bytes).toString('base64url')}`;
}

/** Null when it was changed, belongs to another row, or the store's secret is a new one. */
export async function unlock(locked: string, secret: string, about: string): Promise<string | null> {
  const [version, iv, bytes] = locked.split('.');
  if (version !== '1' || !iv || !bytes) return null;
  const how = {
    name: 'AES-GCM',
    iv: new Uint8Array(Buffer.from(iv, 'base64url')),
    additionalData: encode(about),
  };
  try {
    const key = await keyFrom(secret);
    const text = await crypto.subtle.decrypt(how, key, new Uint8Array(Buffer.from(bytes, 'base64url')));
    return new TextDecoder().decode(text);
  } catch {
    return null;
  }
}

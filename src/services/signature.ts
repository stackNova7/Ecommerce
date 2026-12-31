/** Proves that a text was written by someone who knows the secret. */
const keyFor = (secret: string, use: 'sign' | 'verify') =>
  crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    use,
  ]);

export async function sign(text: string, secret: string): Promise<string> {
  const bytes = await crypto.subtle.sign(
    'HMAC',
    await keyFor(secret, 'sign'),
    new TextEncoder().encode(text),
  );
  return Buffer.from(bytes).toString('hex');
}

export async function isSigned(text: string, signature: string, secret: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(signature)) return false;
  // Takes the same time whether the first or the last letter is wrong.
  const key = await keyFor(secret, 'verify');
  return crypto.subtle.verify('HMAC', key, Buffer.from(signature, 'hex'), new TextEncoder().encode(text));
}

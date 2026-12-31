import type { Settings } from '../settings.ts';

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** Cloudinary's signature: the fields in order of name, then the secret, hashed. */
export async function signFields(fields: Record<string, string>, secret: string): Promise<string> {
  const text = Object.keys(fields)
    .sort()
    .map((name) => `${name}=${fields[name]}`)
    .join('&');
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text + secret)));
}

export type UploadPlan = { url: string; fields: Record<string, string> | null };

/**
 * Where the browser should send a photo. With Cloudinary the photo goes there directly, and the
 * signature allows exactly this one picture, for up to an hour.
 */
export async function planUpload(settings: Settings, now = Date.now()): Promise<UploadPlan | null> {
  if (settings.APP_ENV === 'local') return { url: '/api/admin/photos/laptop', fields: null };
  const { CLOUDINARY_CLOUD, CLOUDINARY_KEY, CLOUDINARY_SECRET } = settings;
  if (!CLOUDINARY_CLOUD || !CLOUDINARY_KEY || !CLOUDINARY_SECRET) return null;
  const signed = {
    allowed_formats: 'jpg,png,webp',
    public_id: `zuno/${crypto.randomUUID()}`,
    timestamp: String(Math.floor(now / 1000)),
  };
  return {
    url: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD}/image/upload`,
    fields: { ...signed, api_key: CLOUDINARY_KEY, signature: await signFields(signed, CLOUDINARY_SECRET) },
  };
}

/** What a picture really is, from its first bytes. A name or label can be wrong. */
export function pictureType(content: Uint8Array): string | null {
  const starts = (at: number, ...bytes: number[]) =>
    bytes.every((byte, index) => content[at + index] === byte);
  if (starts(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

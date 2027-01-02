import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { devPhotos, packingPhotos } from '../db/schema.ts';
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
 * signature allows exactly this one picture, for up to an hour. A private one, such as a packing
 * photo, cannot be opened by its address.
 */
export async function planUpload(
  settings: Settings,
  { isPrivate = false, now = Date.now() } = {},
): Promise<UploadPlan | null> {
  if (settings.APP_ENV === 'local') {
    return { url: `/api/admin/${isPrivate ? 'orders/' : ''}photos/laptop`, fields: null };
  }
  const { CLOUDINARY_CLOUD, CLOUDINARY_KEY, CLOUDINARY_SECRET } = settings;
  if (!CLOUDINARY_CLOUD || !CLOUDINARY_KEY || !CLOUDINARY_SECRET) return null;
  const signed = {
    allowed_formats: 'jpg,png,webp',
    public_id: `zuno/${isPrivate ? 'packing/' : ''}${crypto.randomUUID()}`,
    timestamp: String(Math.floor(now / 1000)),
    ...(isPrivate && { type: 'authenticated' }),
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

/** How long an address for a private photo works, in seconds. */
const openFor = 600;

/** The address of a private photo at Cloudinary. Anyone can open it, but only for ten minutes. */
export async function privatePhotoUrl(
  { CLOUDINARY_CLOUD, CLOUDINARY_KEY, CLOUDINARY_SECRET }: Settings,
  source: string,
  now = Date.now(),
): Promise<string | null> {
  if (!CLOUDINARY_CLOUD || !CLOUDINARY_KEY || !CLOUDINARY_SECRET) return null;
  const seconds = Math.floor(now / 1000);
  const fields = {
    expires_at: String(seconds + openFor),
    format: 'jpg',
    public_id: source,
    timestamp: String(seconds),
    type: 'authenticated',
  };
  const signature = await signFields(fields, CLOUDINARY_SECRET);
  const query = new URLSearchParams({ ...fields, signature, api_key: CLOUDINARY_KEY });
  return `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD}/image/download?${query}`;
}

/**
 * A packing photo, for someone who may see its order. That has to be checked before. Null when
 * the order has no such photo.
 */
export async function openPackingPhoto(
  db: Db,
  settings: Settings,
  orderId: string,
  photoId: string,
): Promise<Response | null> {
  const [photo] = await db
    .select({ source: packingPhotos.source })
    .from(packingPhotos)
    .where(and(eq(packingPhotos.id, photoId), eq(packingPhotos.orderId, orderId)));
  if (!photo) return null;
  // The browser may keep it for a little less time than the address works.
  const headers = { 'cache-control': `private, max-age=${openFor / 2}` };
  if (settings.APP_ENV !== 'local') {
    const location = await privatePhotoUrl(settings, photo.source);
    return location ? new Response(null, { status: 302, headers: { ...headers, location } }) : null;
  }
  const kept = eq(devPhotos.id, photo.source.split('/').at(-1)!);
  const [file] = await db.select().from(devPhotos).where(kept);
  return file
    ? new Response(new Uint8Array(file.content), { headers: { ...headers, 'content-type': file.type } })
    : null;
}

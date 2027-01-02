import type { UploadPlan } from '../services/photos.ts';
import { t } from '../i18n/index.ts';
import { post, type Answer } from './api.ts';

const longestSide = 2000;

/**
 * Makes a phone photo small enough to send quickly. Drawing it again also leaves out the place
 * and time that phones write into a photo.
 */
async function shrink(file: File): Promise<Blob | null> {
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return null;
  }
  const scale = Math.min(1, longestSide / Math.max(picture.width, picture.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  const pen = canvas.getContext('2d')!;
  pen.fillStyle = '#ffffff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.88));
}

/**
 * Sends one photo to where photos are kept and answers with the name to store. `plans` is the
 * route that says where that is.
 */
export async function uploadPhoto(
  file: File,
  plans = '/api/admin/photos',
): Promise<Answer<{ source: string }>> {
  const photo = await shrink(file);
  if (!photo) return { ok: false, status: 0, message: t('error.photo') };
  const plan = await post<UploadPlan>(plans);
  if (!plan.ok) return plan;

  const { url, fields } = plan.data;
  try {
    if (!fields) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': photo.type },
        body: photo,
      });
      if (!response.ok) return { ok: false, status: response.status, message: t('error.photo') };
      return { ok: true, data: (await response.json()) as { source: string } };
    }
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    form.append('file', photo);
    const response = await fetch(url, { method: 'POST', body: form });
    if (!response.ok) return { ok: false, status: response.status, message: t('error.photo') };
    return { ok: true, data: { source: ((await response.json()) as { public_id: string }).public_id } };
  } catch {
    return { ok: false, status: 0, message: t('error.network') };
  }
}

import { apiUrl, authHeaders } from '../config/server';

export const ALLOWED_IMAGE_TYPES = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

const ALLOWED_IMAGE_TYPE_SET = new Set(ALLOWED_IMAGE_TYPES);

/**
 * Mengunggah gambar raster (PNG, JPEG, WebP, GIF; maks 2 MB) ke `POST /api/uploads`.
 * Menolak SVG dan format non-raster di sisi client sebelum mengirim FormData.
 */
export async function uploadMediaFile(file, { kind = 'item', hostKey = '' } = {}) {
  if (!file) {
    throw new Error('Pilih file gambar terlebih dahulu.');
  }

  const mime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (!ALLOWED_IMAGE_TYPE_SET.has(mime)) {
    throw new Error(
      'Format file tidak didukung. Gunakan PNG, JPEG, WebP, atau GIF (SVG tidak diizinkan).',
    );
  }

  if (typeof file.size !== 'number' || file.size <= 0) {
    throw new Error('File gambar kosong atau tidak valid.');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Ukuran file melebihi batas maksimal 2 MB.');
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('kind', kind === 'currency' ? 'currency' : 'item');

  const response = await fetch(apiUrl('/api/uploads'), {
    method: 'POST',
    headers: authHeaders(hostKey),
    body: formData,
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const serverMessage =
      data &&
      data.error &&
      typeof data.error.message === 'string' &&
      data.error.message.trim() !== ''
        ? data.error.message.trim()
        : `Upload gagal (HTTP ${response.status})`;
    throw new Error(serverMessage);
  }

  if (!data || typeof data.url !== 'string' || data.url.trim() === '') {
    throw new Error('Respons upload tidak menyertakan URL gambar.');
  }

  return {
    url: data.url.trim(),
    mimeType: typeof data.mimeType === 'string' ? data.mimeType : mime,
    size: typeof data.size === 'number' ? data.size : file.size,
  };
}

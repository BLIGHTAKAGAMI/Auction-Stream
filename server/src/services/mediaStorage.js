import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_IMAGE_TYPES = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

const ALLOWED_IMAGE_TYPE_SET = new Set(ALLOWED_IMAGE_TYPES);
const MIME_TO_EXT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
});
const DEFAULT_SUPABASE_BUCKET = 'multibid-media';
const DEFAULT_LOCAL_UPLOAD_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../data/uploads',
);

export class MediaStorageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MediaStorageError';
    this.code = code;
  }
}

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

/**
 * Mendeteksi MIME gambar raster dari magic bytes awal buffer.
 * Mengembalikan null untuk SVG, teks, atau format di luar PNG/JPEG/WebP/GIF.
 */
export function detectImageMimeFromMagicBytes(buffer) {
  const buf = toBuffer(buffer);
  if (!buf || buf.length < 3) return null;

  if (
    buf.length >= 4 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    buf.length >= 4 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    return 'image/gif';
  }

  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Membuat adapter penyimpanan media upload: mode Supabase Storage jika
 * `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` tersedia, selain itu fallback lokal.
 */
export function createMediaStorage({
  env = process.env,
  fetchImpl = fetch,
  localUploadDir = DEFAULT_LOCAL_UPLOAD_DIR,
} = {}) {
  const supabaseUrl =
    typeof env?.SUPABASE_URL === 'string'
      ? env.SUPABASE_URL.trim().replace(/\/+$/, '')
      : '';
  const supabaseServiceKey =
    typeof env?.SUPABASE_SERVICE_ROLE_KEY === 'string'
      ? env.SUPABASE_SERVICE_ROLE_KEY.trim()
      : '';
  const supabaseBucket =
    typeof env?.SUPABASE_STORAGE_BUCKET === 'string' && env.SUPABASE_STORAGE_BUCKET.trim() !== ''
      ? env.SUPABASE_STORAGE_BUCKET.trim()
      : DEFAULT_SUPABASE_BUCKET;
  const resolvedLocalDir =
    typeof localUploadDir === 'string' && localUploadDir.trim() !== ''
      ? path.resolve(localUploadDir)
      : DEFAULT_LOCAL_UPLOAD_DIR;

  const mode = supabaseUrl && supabaseServiceKey ? 'supabase' : 'local';

  async function save({ buffer, declaredMime, kind = 'item' } = {}) {
    const buf = toBuffer(buffer);
    if (!buf || buf.length === 0) {
      throw new MediaStorageError('INVALID_PAYLOAD', 'File gambar kosong atau tidak valid');
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      throw new MediaStorageError(
        'INVALID_PAYLOAD',
        'Ukuran file melebihi batas maksimal 2 MB',
      );
    }

    const normalizedMime =
      typeof declaredMime === 'string' ? declaredMime.trim().toLowerCase() : '';
    if (!ALLOWED_IMAGE_TYPE_SET.has(normalizedMime)) {
      throw new MediaStorageError(
        'INVALID_PAYLOAD',
        `Tipe file tidak didukung: ${normalizedMime || 'kosong'}`,
      );
    }

    const detectedMime = detectImageMimeFromMagicBytes(buf);
    if (!detectedMime) {
      throw new MediaStorageError(
        'INVALID_PAYLOAD',
        'Konten file bukan gambar raster valid (PNG, JPEG, WebP, atau GIF)',
      );
    }
    if (detectedMime !== normalizedMime) {
      throw new MediaStorageError(
        'INVALID_PAYLOAD',
        `Tipe file (${normalizedMime}) tidak cocok dengan konten sebenarnya (${detectedMime})`,
      );
    }

    const safeKind = kind === 'currency' ? 'currency' : 'item';
    const filename = `${crypto.randomUUID()}.${MIME_TO_EXT[detectedMime]}`;

    if (mode === 'supabase') {
      const encodedBucket = encodeURIComponent(supabaseBucket);
      const objectPath = `${encodedBucket}/${safeKind}/${filename}`;
      const uploadUrl = `${supabaseUrl}/storage/v1/object/${objectPath}`;
      const response = await fetchImpl(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${supabaseServiceKey}`,
          apikey: supabaseServiceKey,
          'Content-Type': detectedMime,
        },
        body: buf,
      });
      if (!response || !response.ok) {
        throw new MediaStorageError(
          'STORAGE_ERROR',
          `Gagal mengunggah media ke Supabase (HTTP ${response?.status ?? 'unknown'})`,
        );
      }
      return {
        url: `${supabaseUrl}/storage/v1/object/public/${objectPath}`,
        mimeType: detectedMime,
        size: buf.length,
      };
    }

    const targetDir = path.join(resolvedLocalDir, safeKind);
    await fs.mkdir(targetDir, { recursive: true });
    await fs.writeFile(path.join(targetDir, filename), buf);

    return {
      url: `/uploads/${safeKind}/${filename}`,
      mimeType: detectedMime,
      size: buf.length,
    };
  }

  return { mode, save };
}

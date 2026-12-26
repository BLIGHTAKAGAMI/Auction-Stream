import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_IMAGE_TYPES,
  MAX_UPLOAD_BYTES,
  createMediaStorage,
  detectImageMimeFromMagicBytes,
} from '../src/services/mediaStorage.js';

const PNG_BUF = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPEG_BUF = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const GIF_BUF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
const WEBP_BUF = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
]);
const SVG_BUF = Buffer.from('<svg><script>alert(1)</script></svg>', 'utf8');

describe('mediaStorage', () => {
  let tempDir;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'multibid-media-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('exposes exact allowed types and 2 MB limit', () => {
    expect(ALLOWED_IMAGE_TYPES).toEqual([
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif',
    ]);
    expect(MAX_UPLOAD_BYTES).toBe(2 * 1024 * 1024);
  });

  describe('detectImageMimeFromMagicBytes', () => {
    it('detects PNG, JPEG, GIF, and WebP signatures', () => {
      expect(detectImageMimeFromMagicBytes(PNG_BUF)).toBe('image/png');
      expect(detectImageMimeFromMagicBytes(JPEG_BUF)).toBe('image/jpeg');
      expect(detectImageMimeFromMagicBytes(GIF_BUF)).toBe('image/gif');
      expect(detectImageMimeFromMagicBytes(WEBP_BUF)).toBe('image/webp');
    });

    it('returns null for SVG, text, truncated, or invalid buffers', () => {
      expect(detectImageMimeFromMagicBytes(SVG_BUF)).toBeNull();
      expect(detectImageMimeFromMagicBytes(Buffer.from('not an image'))).toBeNull();
      expect(detectImageMimeFromMagicBytes(Buffer.from([0x89, 0x50]))).toBeNull();
      expect(detectImageMimeFromMagicBytes(Buffer.alloc(0))).toBeNull();
      expect(detectImageMimeFromMagicBytes(null)).toBeNull();
      expect(detectImageMimeFromMagicBytes('RIFF1234WEBP')).toBeNull();
      // RIFF without WEBP at offset 8..11 (e.g., WAV)
      const wavBuf = Buffer.concat([
        Buffer.from('RIFF', 'ascii'),
        Buffer.from([0x24, 0x00, 0x00, 0x00]),
        Buffer.from('WAVE', 'ascii'),
      ]);
      expect(detectImageMimeFromMagicBytes(wavBuf)).toBeNull();
    });

    it('rejects spoofed WebP signature bytes with bit 7 set', async () => {
      const bit7WebpBuf = Buffer.from([
        0xd2, 0xc9, 0xc6, 0xc6,
        0x24, 0x00, 0x00, 0x00,
        0xd7, 0xc5, 0xc2, 0xd0,
      ]);
      expect(detectImageMimeFromMagicBytes(bit7WebpBuf)).toBeNull();

      const storage = createMediaStorage({ env: {}, localUploadDir: tempDir });
      await expect(
        storage.save({ buffer: bit7WebpBuf, declaredMime: 'image/webp' }),
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });
    });
  });

  describe('local mode', () => {
    it('writes valid raster images to disk and returns /uploads/<kind>/<uuid>.<ext>', async () => {
      const storage = createMediaStorage({ env: {}, localUploadDir: tempDir });
      expect(storage.mode).toBe('local');

      const cases = [
        { buf: PNG_BUF, mime: 'image/png', ext: 'png', kind: 'item' },
        { buf: JPEG_BUF, mime: 'image/jpeg', ext: 'jpg', kind: 'currency' },
        { buf: WEBP_BUF, mime: 'image/webp', ext: 'webp', kind: 'item' },
        { buf: GIF_BUF, mime: 'image/gif', ext: 'gif', kind: '../evil' },
      ];

      for (const c of cases) {
        const result = await storage.save({
          buffer: c.buf,
          declaredMime: c.mime,
          kind: c.kind,
        });
        const expectedKind = c.kind === 'currency' ? 'currency' : 'item';
        expect(result.mimeType).toBe(c.mime);
        expect(result.size).toBe(c.buf.length);
        expect(result.url).toMatch(
          new RegExp(`^/uploads/${expectedKind}/[0-9a-f-]{36}\\.${c.ext}$`),
        );

        const relPath = result.url.replace(/^\/uploads\//, '');
        const diskContent = await fs.readFile(path.join(tempDir, relPath));
        expect(diskContent.equals(c.buf)).toBe(true);
      }
    });

    it('rejects SVG disguised as PNG, disallowed MIME, MIME mismatch, empty, and > 2 MB buffers', async () => {
      const storage = createMediaStorage({ env: {}, localUploadDir: tempDir });

      await expect(
        storage.save({ buffer: SVG_BUF, declaredMime: 'image/png' }),
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });

      await expect(
        storage.save({ buffer: SVG_BUF, declaredMime: 'image/svg+xml' }),
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });

      await expect(
        storage.save({ buffer: PNG_BUF, declaredMime: 'image/jpeg' }),
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });

      await expect(
        storage.save({ buffer: Buffer.alloc(0), declaredMime: 'image/png' }),
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });

      const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
      PNG_BUF.copy(oversized);
      await expect(
        storage.save({ buffer: oversized, declaredMime: 'image/png' }),
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });
    });
  });

  describe('supabase mode', () => {
    it('uploads to Supabase Storage REST endpoint and returns public URL', async () => {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => '',
      });
      const storage = createMediaStorage({
        env: {
          SUPABASE_URL: 'https://proj.supabase.co/',
          SUPABASE_SERVICE_ROLE_KEY: 'srv-key-123',
        },
        fetchImpl,
        localUploadDir: tempDir,
      });
      expect(storage.mode).toBe('supabase');

      const result = await storage.save({
        buffer: PNG_BUF,
        declaredMime: 'image/png',
        kind: 'currency',
      });

      expect(result.mimeType).toBe('image/png');
      expect(result.size).toBe(PNG_BUF.length);
      expect(result.url).toMatch(
        /^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/public\/multibid-media\/currency\/[0-9a-f-]{36}\.png$/,
      );

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchImpl.mock.calls[0];
      const expectedUploadUrl = result.url.replace('/object/public/', '/object/');
      expect(calledUrl).toBe(expectedUploadUrl);
      expect(calledInit.method).toBe('POST');
      expect(calledInit.headers).toEqual({
        Authorization: 'Bearer srv-key-123',
        apikey: 'srv-key-123',
        'Content-Type': 'image/png',
      });
      expect(calledInit.body).toBe(PNG_BUF);
    });

    it('uses custom SUPABASE_STORAGE_BUCKET and throws on non-ok response', async () => {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        text: async () => 'forbidden',
      });
      const storage = createMediaStorage({
        env: {
          SUPABASE_URL: 'https://proj.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
          SUPABASE_STORAGE_BUCKET: 'custom-bucket',
        },
        fetchImpl,
        localUploadDir: tempDir,
      });

      await expect(
        storage.save({ buffer: JPEG_BUF, declaredMime: 'image/jpeg', kind: 'item' }),
      ).rejects.toThrow(/403/);
      expect(fetchImpl.mock.calls[0][0]).toContain(
        'https://proj.supabase.co/storage/v1/object/custom-bucket/item/',
      );
    });
  });
});

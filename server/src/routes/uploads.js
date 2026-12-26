import { Router } from 'express';
import multer from 'multer';
import { MAX_UPLOAD_BYTES } from '../services/mediaStorage.js';

/**
 * Router upload media gambar raster (`POST /`).
 * File diproses di memori agar magic bytes dapat diverifikasi sebelum disimpan.
 */
export function createUploadsRouter({ mediaStorage } = {}) {
  if (!mediaStorage || typeof mediaStorage.save !== 'function') {
    throw new Error('createUploadsRouter membutuhkan mediaStorage');
  }

  const router = Router();
  const uploadSingle = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES },
  }).single('file');

  router.post('/', (req, res, next) => {
    uploadSingle(req, res, async (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(400).json({
            error: {
              code: 'INVALID_PAYLOAD',
              message: 'Ukuran file melebihi batas maksimal 2 MB',
            },
          });
          return;
        }
        if (err.name === 'MulterError') {
          res.status(400).json({
            error: {
              code: 'INVALID_PAYLOAD',
              message: err.message || 'Upload file tidak valid',
            },
          });
          return;
        }
        next(err);
        return;
      }

      if (!req.file || !req.file.buffer) {
        res.status(400).json({
          error: {
            code: 'INVALID_PAYLOAD',
            message: 'File gambar wajib diunggah pada field "file"',
          },
        });
        return;
      }

      try {
        const kind = req.body?.kind ?? req.query?.kind ?? 'item';
        const result = await mediaStorage.save({
          buffer: req.file.buffer,
          declaredMime: req.file.mimetype,
          kind,
        });
        res.status(201).json(result);
      } catch (saveError) {
        next(saveError);
      }
    });
  });

  return router;
}

export default createUploadsRouter;

import crypto from 'node:crypto';

/**
 * Membandingkan host key secara constant-time menggunakan UTF-8 buffer.
 * Mengembalikan false jika tipe tidak valid, expected kosong, atau panjang berbeda.
 */
export function verifyHostKey(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const trimmedExpected = expected.trim();
  if (!trimmedExpected) return false;

  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(trimmedExpected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/** True jika HOST_KEY di environment memiliki nilai non-kosong setelah trim. */
export function isAuthRequired(env = process.env) {
  return Boolean(env && typeof env.HOST_KEY === 'string' && env.HOST_KEY.trim() !== '');
}

/**
 * Middleware Express untuk memproteksi endpoint host saat `hostKey` dikonfigurasi.
 * Memeriksa header `x-host-key`, serta query `?hostKey=` hanya bila `allowQueryParam` true.
 */
export function createRequireHostKey({ hostKey = '', allowQueryParam = false } = {}) {
  const expected = typeof hostKey === 'string' ? hostKey.trim() : '';

  return function requireHostKey(req, res, next) {
    if (!expected) {
      next();
      return;
    }

    const headerKey = req.get('x-host-key');
    let provided = '';
    if (headerKey !== undefined && headerKey !== '') {
      provided = headerKey;
    } else if (allowQueryParam && typeof req.query?.hostKey === 'string') {
      provided = req.query.hostKey;
    }

    if (!verifyHostKey(provided, expected)) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Host key tidak valid atau tidak diberikan',
        },
      });
      return;
    }

    next();
  };
}

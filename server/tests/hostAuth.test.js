import express from 'express';
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRequireHostKey,
  isAuthRequired,
  verifyHostKey,
} from '../src/middleware/hostAuth.js';

describe('hostAuth', () => {
  describe('verifyHostKey', () => {
    it('returns true only when provided matches expected UTF-8 string', () => {
      expect(verifyHostKey('rahasia-123', 'rahasia-123')).toBe(true);
      expect(verifyHostKey('kunci-é-🔑', 'kunci-é-🔑')).toBe(true);
    });

    it('returns false on wrong keys, mismatched lengths, non-strings, or empty expected', () => {
      expect(verifyHostKey('rahasia-124', 'rahasia-123')).toBe(false);
      expect(verifyHostKey('short', 'much-longer-secret')).toBe(false);
      expect(verifyHostKey('rahasia-1234', 'rahasia-123')).toBe(false);
      expect(verifyHostKey('rahasia-é', 'rahasia-e')).toBe(false);
      expect(verifyHostKey('', 'secret')).toBe(false);
      expect(verifyHostKey('secret', '')).toBe(false);
      expect(verifyHostKey('   ', '   ')).toBe(false);
      expect(verifyHostKey(undefined, 'secret')).toBe(false);
      expect(verifyHostKey(null, 'secret')).toBe(false);
      expect(verifyHostKey(12345, '12345')).toBe(false);
      expect(verifyHostKey('secret', undefined)).toBe(false);
    });
  });

  describe('isAuthRequired', () => {
    it('returns false when HOST_KEY is unset, empty, or whitespace-only', () => {
      expect(isAuthRequired({})).toBe(false);
      expect(isAuthRequired({ HOST_KEY: '' })).toBe(false);
      expect(isAuthRequired({ HOST_KEY: '   \t\n  ' })).toBe(false);
      expect(isAuthRequired({ HOST_KEY: undefined })).toBe(false);
    });

    it('returns true when trimmed HOST_KEY is non-empty', () => {
      expect(isAuthRequired({ HOST_KEY: 'secret' })).toBe(true);
      expect(isAuthRequired({ HOST_KEY: '  secret  ' })).toBe(true);
    });
  });

  describe('createRequireHostKey middleware', () => {
    let server;

    afterEach(async () => {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
        server = null;
      }
    });

    async function mountAndFetch(middlewareOptions, path, headers = {}) {
      const app = express();
      app.get('/protected', createRequireHostKey(middlewareOptions), (_req, res) => {
        res.json({ ok: true });
      });
      server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const res = await fetch(`${baseUrl}${path}`, { headers });
      const body = await res.json();
      return { status: res.status, body };
    }

    it('passes through when hostKey is empty or whitespace', async () => {
      const res1 = await mountAndFetch({ hostKey: '' }, '/protected');
      expect(res1).toEqual({ status: 200, body: { ok: true } });
      await new Promise((resolve) => server.close(resolve));
      server = null;

      const res2 = await mountAndFetch({ hostKey: '   ' }, '/protected');
      expect(res2).toEqual({ status: 200, body: { ok: true } });
    });

    it('rejects missing, wrong, or mismatched-length header with 401 UNAUTHORIZED', async () => {
      const missing = await mountAndFetch({ hostKey: 'super-secret' }, '/protected');
      expect(missing).toEqual({
        status: 401,
        body: { error: { code: 'UNAUTHORIZED', message: expect.any(String) } },
      });
      await new Promise((resolve) => server.close(resolve));
      server = null;

      const wrong = await mountAndFetch(
        { hostKey: 'super-secret' },
        '/protected',
        { 'x-host-key': 'super-secrex' },
      );
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('UNAUTHORIZED');
      await new Promise((resolve) => server.close(resolve));
      server = null;

      const shortLen = await mountAndFetch(
        { hostKey: 'super-secret' },
        '/protected',
        { 'x-host-key': 'short' },
      );
      expect(shortLen.status).toBe(401);
      expect(shortLen.body.error.code).toBe('UNAUTHORIZED');
    });

    it('allows matching x-host-key header (including trimmed expected hostKey)', async () => {
      const res = await mountAndFetch(
        { hostKey: '  super-secret  ' },
        '/protected',
        { 'x-host-key': 'super-secret' },
      );
      expect(res).toEqual({ status: 200, body: { ok: true } });
    });

    it('rejects ?hostKey= by default and allows it only when allowQueryParam is true', async () => {
      const denied = await mountAndFetch(
        { hostKey: 'super-secret' },
        '/protected?hostKey=super-secret',
      );
      expect(denied.status).toBe(401);
      expect(denied.body.error.code).toBe('UNAUTHORIZED');
      await new Promise((resolve) => server.close(resolve));
      server = null;

      const allowed = await mountAndFetch(
        { hostKey: 'super-secret', allowQueryParam: true },
        '/protected?hostKey=super-secret',
      );
      expect(allowed).toEqual({ status: 200, body: { ok: true } });
      await new Promise((resolve) => server.close(resolve));
      server = null;

      const wrongQuery = await mountAndFetch(
        { hostKey: 'super-secret', allowQueryParam: true },
        '/protected?hostKey=wrong',
      );
      expect(wrongQuery.status).toBe(401);
      await new Promise((resolve) => server.close(resolve));
      server = null;

      // Explicit wrong header must not fall back to valid query param.
      const wrongHeaderWithValidQuery = await mountAndFetch(
        { hostKey: 'super-secret', allowQueryParam: true },
        '/protected?hostKey=super-secret',
        { 'x-host-key': 'wrong' },
      );
      expect(wrongHeaderWithValidQuery.status).toBe(401);
    });
  });
});

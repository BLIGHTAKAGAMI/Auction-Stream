import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/db/index.js';
import { createRepository, RepositoryError } from '../src/db/repository.js';

const BASE_AUCTION = {
  itemName: 'Mechanical Keyboard Custom 65%',
  openBid: 100000,
  bidIncrement: 10000,
  durationSeconds: 180,
  binPrice: 500000,
};

describe('repository layer (SQLite async)', () => {
  let db;
  let repo;

  beforeEach(() => {
    db = createDatabase({ dbPath: ':memory:' });
    repo = createRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  async function expectCode(fn, code) {
    try {
      await fn();
    } catch (error) {
      expect(error).toBeInstanceOf(RepositoryError);
      expect(error.code).toBe(code);
      return;
    }
    throw new Error(`Expected RepositoryError with code ${code}`);
  }

  describe('auctions', () => {
    it('membuat lelang LIVE dengan pengaturan default dan kustom', async () => {
      const created = await repo.createAuction({ ...BASE_AUCTION, startedAt: 1000 });

      expect(created).toMatchObject({
        id: 1,
        itemName: BASE_AUCTION.itemName,
        itemDisplayMode: 'text',
        itemImageUrl: null,
        currency: {
          type: 'text',
          value: 'Rp',
          position: 'prefix',
          thousandSeparator: '.',
        },
        openBid: 100000,
        bidIncrement: 10000,
        binPrice: 500000,
        durationSeconds: 180,
        allowPlainNumber: true,
        plainNumberMultiplier: 1000,
        antiTypoCapMultiplier: 10,
        antiSnipeThresholdSec: 10,
        antiSnipeExtendSec: 15,
        status: 'LIVE',
        finalPrice: null,
        winnerUsername: null,
        winnerDisplayName: null,
        winnerPlatform: null,
        endReason: null,
        startedAt: 1000,
        endedAt: null,
        bidCount: 0,
      });

      const custom = await repo.createAuction({
        ...BASE_AUCTION,
        itemName: '  Mouse Wireless  ',
        binPrice: null,
        allowPlainNumber: false,
        plainNumberMultiplier: 1,
        antiTypoCapMultiplier: 0,
        antiSnipeThresholdSec: 0,
        antiSnipeExtendSec: 0,
      });
      expect(custom).toMatchObject({
        itemName: 'Mouse Wireless',
        binPrice: null,
        allowPlainNumber: false,
        plainNumberMultiplier: 1,
        antiTypoCapMultiplier: 0,
        antiSnipeThresholdSec: 0,
        antiSnipeExtendSec: 0,
      });
      expect(await repo.countAuctions()).toBe(2);
    });

    it('stores itemDisplayMode, itemImageUrl, and currency snapshot on createAuction', async () => {
      const created = await repo.createAuction({
        ...BASE_AUCTION,
        itemDisplayMode: 'image_text',
        itemImageUrl: '/uploads/keyboard-123.png',
        currency: {
          type: 'emoji',
          value: '💎',
          position: 'suffix',
          thousandSeparator: ',',
        },
        startedAt: 2000,
      });

      expect(created).toMatchObject({
        itemDisplayMode: 'image_text',
        itemImageUrl: '/uploads/keyboard-123.png',
        currency: {
          type: 'emoji',
          value: '💎',
          position: 'suffix',
          thousandSeparator: ',',
        },
      });

      const fetched = await repo.getAuctionById(created.id);
      expect(fetched).toMatchObject({
        itemDisplayMode: 'image_text',
        itemImageUrl: '/uploads/keyboard-123.png',
        currency: {
          type: 'emoji',
          value: '💎',
          position: 'suffix',
          thousandSeparator: ',',
        },
      });
    });

    it('updateAuctionCurrency updates only the target auction and preserves past auctions', async () => {
      const pastAuction = await repo.createAuction({
        ...BASE_AUCTION,
        itemName: 'Past Item',
        currency: { type: 'text', value: 'Rp', position: 'prefix', thousandSeparator: '.' },
        startedAt: 1000,
      });
      await repo.finalizeAuction(pastAuction.id, {
        status: 'SOLD',
        finalPrice: 120000,
        winnerUsername: 'budi',
        winnerDisplayName: 'Budi',
        winnerPlatform: 'tiktok',
        endReason: 'TIMER',
        endedAt: 1500,
      });

      const liveAuction = await repo.createAuction({
        ...BASE_AUCTION,
        itemName: 'Live Item',
        currency: { type: 'text', value: 'Rp', position: 'prefix', thousandSeparator: '.' },
        startedAt: 2000,
      });

      const updated = await repo.updateAuctionCurrency(liveAuction.id, {
        type: 'text',
        value: 'USD',
        position: 'prefix',
        thousandSeparator: ',',
      });

      expect(updated.currency).toEqual({
        type: 'text',
        value: 'USD',
        position: 'prefix',
        thousandSeparator: ',',
      });

      const refetchedPast = await repo.getAuctionById(pastAuction.id);
      expect(refetchedPast.currency).toEqual({
        type: 'text',
        value: 'Rp',
        position: 'prefix',
        thousandSeparator: '.',
      });

      await expectCode(
        () => repo.updateAuctionCurrency(999, { type: 'text', value: 'USD', position: 'prefix', thousandSeparator: ',' }),
        'AUCTION_NOT_FOUND',
      );
      await expectCode(
        () => repo.updateAuctionCurrency(liveAuction.id, { type: 'image', value: 'javascript:alert(1)' }),
        'INVALID_INPUT',
      );
    });

    it('rejects unsafe itemImageUrl (javascript:, data:) and missing URL for image_text/image_only', async () => {
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_text', itemImageUrl: 'javascript:alert(1)' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_only', itemImageUrl: 'data:image/png;base64,abc' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'text', itemImageUrl: 'javascript:alert(1)' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'text', itemImageUrl: 'file:///etc/passwd' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_text', itemImageUrl: '/uploads/%2e%2e/secret' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_text', itemImageUrl: '/uploads/..%2fetc/passwd' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_text', itemImageUrl: '/uploads/?x=1' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_text', itemImageUrl: '/uploads/#a' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_text', itemImageUrl: '/uploads/%ZZ' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_text', itemImageUrl: null }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.createAuction({ ...BASE_AUCTION, itemDisplayMode: 'image_only' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () =>
          repo.createAuction({
            ...BASE_AUCTION,
            itemDisplayMode: 'image_only',
            itemImageUrl: `https://example.com/${'a'.repeat(1000)}`,
          }),
        'INVALID_INPUT',
      );

      const okHttp = await repo.createAuction({
        ...BASE_AUCTION,
        itemDisplayMode: 'image_only',
        itemImageUrl: 'https://cdn.example.com/item.webp',
      });
      expect(okHttp.itemImageUrl).toBe('https://cdn.example.com/item.webp');
    });

    it('menolak input lelang yang tidak valid', async () => {
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, itemName: '   ' }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, openBid: 0 }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, bidIncrement: 1.5 }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, durationSeconds: 0 }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, durationSeconds: 86401 }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, binPrice: 100000 }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, allowPlainNumber: 'ya' }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, plainNumberMultiplier: 500 }), 'INVALID_INPUT');
      await expectCode(() => repo.createAuction({ ...BASE_AUCTION, antiTypoCapMultiplier: -1 }), 'INVALID_INPUT');
    });

    it('mengubah status PAUSED/LIVE dan memfinalisasi SOLD/CANCELLED', async () => {
      const auction = await repo.createAuction(BASE_AUCTION);

      expect((await repo.updateAuctionStatus(auction.id, 'PAUSED')).status).toBe('PAUSED');
      expect((await repo.updateAuctionStatus(auction.id, 'LIVE')).status).toBe('LIVE');
      await expectCode(() => repo.updateAuctionStatus(auction.id, 'SOLD'), 'INVALID_STATUS');
      await expectCode(() => repo.updateAuctionStatus(999, 'PAUSED'), 'AUCTION_NOT_FOUND');

      const sold = await repo.finalizeAuction(auction.id, {
        status: 'SOLD',
        finalPrice: 160000,
        winnerUsername: 'Budi_Santoso',
        winnerDisplayName: 'Budi Santoso',
        winnerPlatform: 'TikTok',
        endReason: 'FALLBACK',
        endedAt: 5000,
      });
      expect(sold).toMatchObject({
        status: 'SOLD',
        finalPrice: 160000,
        winnerUsername: 'budi_santoso',
        winnerDisplayName: 'Budi Santoso',
        winnerPlatform: 'tiktok',
        endReason: 'FALLBACK',
        endedAt: 5000,
      });

      const cancelled = await repo.finalizeAuction(auction.id, {
        status: 'CANCELLED',
        finalPrice: 999,
        winnerUsername: 'should_be_cleared',
        endReason: 'FALLBACK_EXHAUSTED',
        endedAt: 6000,
      });
      expect(cancelled).toMatchObject({
        status: 'CANCELLED',
        finalPrice: null,
        winnerUsername: null,
        winnerDisplayName: null,
        winnerPlatform: null,
        endReason: 'FALLBACK_EXHAUSTED',
        endedAt: 6000,
      });

      await expectCode(() => repo.finalizeAuction(auction.id, { status: 'LIVE' }), 'INVALID_STATUS');
      await expectCode(() => repo.finalizeAuction(auction.id, { status: 'SOLD', finalPrice: null }), 'INVALID_INPUT');
      await expectCode(() => repo.finalizeAuction(999, { status: 'CANCELLED' }), 'AUCTION_NOT_FOUND');
    });
  });

  describe('bids', () => {
    let auctionId;

    beforeEach(async () => {
      auctionId = (await repo.createAuction(BASE_AUCTION)).id;
    });

    it('menyimpan bid ternormalisasi dan mengurutkan bid valid tertinggi lebih dulu', async () => {
      const first = await repo.insertBid({
        auctionId,
        platform: 'YouTube',
        username: '@Andi_YT',
        displayName: '  Andi YT ',
        amount: 120000,
        rawMessage: '!bid 120k',
        serverTimestamp: 10,
      });
      const second = await repo.insertBid({
        auctionId,
        platform: 'tiktok',
        username: 'Budi_Santoso',
        displayName: 'Budi Santoso',
        amount: 150000,
        rawMessage: '!bid 150k',
        serverTimestamp: 20,
      });

      expect(first).toMatchObject({
        id: 1,
        auctionId,
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
        amount: 120000,
        rawMessage: '!bid 120k',
        isValid: true,
        serverTimestamp: 10,
      });

      expect((await repo.getValidBids(auctionId)).map((bid) => bid.id)).toEqual([second.id, first.id]);
      expect((await repo.getAuctionById(auctionId)).bidCount).toBe(2);
    });

    it('membatalkan bid tunggal maupun seluruh bid satu penawar', async () => {
      const bidInputs = [
        { platform: 'tiktok', username: 'budi', amount: 110000 },
        { platform: 'tiktok', username: 'budi', amount: 130000 },
        { platform: 'twitch', username: 'citra', amount: 150000 },
      ];
      const bids = [];
      for (const [index, bid] of bidInputs.entries()) {
        bids.push(
          await repo.insertBid({
            auctionId,
            ...bid,
            displayName: bid.username,
            rawMessage: `!bid ${bid.amount}`,
            serverTimestamp: 100 + index,
          }),
        );
      }

      expect(await repo.invalidateBid(bids[2].id)).toBe(true);
      expect(await repo.invalidateBid(bids[2].id)).toBe(false);
      expect((await repo.getValidBids(auctionId)).map((bid) => bid.amount)).toEqual([130000, 110000]);
      expect((await repo.getAuctionById(auctionId)).bidCount).toBe(2);

      const removed = await repo.invalidateBidsByBidder(auctionId, 'TikTok', '@Budi');
      expect(removed).toBe(2);
      expect(await repo.getValidBids(auctionId)).toEqual([]);
      expect(await repo.invalidateBidsByBidder(auctionId, 'tiktok', 'budi')).toBe(0);
      expect((await repo.getBidById(bids[2].id)).isValid).toBe(false);
    });

    it('menolak bid dengan platform/amount tidak valid atau lelang tidak ada', async () => {
      await expectCode(
        () => repo.insertBid({ auctionId: 999, platform: 'tiktok', username: 'a', displayName: 'A', amount: 1, rawMessage: 'x' }),
        'AUCTION_NOT_FOUND',
      );
      await expectCode(
        () => repo.insertBid({ auctionId, platform: 'simulator', username: 'a', displayName: 'A', amount: 1, rawMessage: 'x' }),
        'INVALID_PLATFORM',
      );
      await expectCode(
        () => repo.insertBid({ auctionId, platform: 'tiktok', username: '  ', displayName: 'A', amount: 1, rawMessage: 'x' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.insertBid({ auctionId, platform: 'tiktok', username: 'a', displayName: 'A', amount: 0, rawMessage: 'x' }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.insertBid({ auctionId, platform: 'tiktok', username: 'a', displayName: 'A', amount: 1, rawMessage: null }),
        'INVALID_INPUT',
      );
    });

    it('menghitung bidCount hanya dari bid valid pada riwayat', async () => {
      const bid = await repo.insertBid({
        auctionId,
        platform: 'manual',
        username: 'host',
        displayName: 'Host',
        amount: 100000,
        rawMessage: 'manual:100000',
      });
      await repo.insertBid({
        auctionId,
        platform: 'manual',
        username: 'host',
        displayName: 'Host',
        amount: 110000,
        rawMessage: 'manual:110000',
      });
      await repo.invalidateBid(bid.id);

      const history = await repo.getHistory();
      expect(history).toHaveLength(1);
      expect(history[0].bidCount).toBe(1);
    });
  });

  describe('history & recovery', () => {
    it('mengurutkan riwayat terbaru dulu, mendukung pagination dan limit null', async () => {
      const a = await repo.createAuction({ ...BASE_AUCTION, itemName: 'A', startedAt: 1000 });
      await repo.createAuction({ ...BASE_AUCTION, itemName: 'B', startedAt: 3000 });
      const c = await repo.createAuction({ ...BASE_AUCTION, itemName: 'C', startedAt: 2000 });

      expect((await repo.getHistory()).map((row) => row.itemName)).toEqual(['B', 'C', 'A']);
      expect((await repo.getHistory({ limit: 2, offset: 1 })).map((row) => row.id)).toEqual([c.id, a.id]);
      expect(await repo.getHistory({ limit: null })).toHaveLength(3);

      await expectCode(() => repo.getHistory({ limit: 0 }), 'INVALID_INPUT');
      await expectCode(() => repo.getHistory({ limit: 201 }), 'INVALID_INPUT');
      await expectCode(() => repo.getHistory({ offset: -1 }), 'INVALID_INPUT');
    });

    it('memulihkan lelang LIVE/PAUSED yang tertinggal menjadi CANCELLED SERVER_RESTART', async () => {
      const live = await repo.createAuction({ ...BASE_AUCTION, itemName: 'Live' });
      const paused = await repo.createAuction({ ...BASE_AUCTION, itemName: 'Paused' });
      const sold = await repo.createAuction({ ...BASE_AUCTION, itemName: 'Sold' });
      await repo.updateAuctionStatus(paused.id, 'PAUSED');
      await repo.finalizeAuction(sold.id, {
        status: 'SOLD',
        finalPrice: 150000,
        winnerUsername: 'budi',
        winnerDisplayName: 'Budi',
        winnerPlatform: 'tiktok',
        endReason: 'TIMER',
        endedAt: 4000,
      });

      expect(await repo.recoverStaleAuctions(9000)).toBe(2);
      expect(await repo.getAuctionById(live.id)).toMatchObject({
        status: 'CANCELLED',
        endReason: 'SERVER_RESTART',
        endedAt: 9000,
        finalPrice: null,
        winnerUsername: null,
      });
      expect(await repo.getAuctionById(paused.id)).toMatchObject({ status: 'CANCELLED', endReason: 'SERVER_RESTART' });
      expect(await repo.getAuctionById(sold.id)).toMatchObject({ status: 'SOLD', winnerUsername: 'budi', endedAt: 4000 });
      expect(await repo.recoverStaleAuctions(10000)).toBe(0);
    });
  });

  describe('blacklist', () => {
    it('menambah, mencari, dan menghapus dengan normalisasi username', async () => {
      const entry = await repo.addBlacklist({
        platform: 'TikTok',
        username: '@Budi_Santoso',
        reason: '  hit and run  ',
        createdAt: 100,
      });
      expect(entry).toEqual({
        id: 1,
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'hit and run',
        createdAt: 100,
      });
      expect(await repo.isBlacklisted('tiktok', 'BUDI_SANTOSO')).toBe(true);
      expect(await repo.isBlacklisted('youtube', 'budi_santoso')).toBe(false);
      expect(await repo.findBlacklistEntry('tiktok', 'budi_santoso')).toEqual(entry);
      await expectCode(() => repo.addBlacklist({ platform: 'tiktok', username: 'budi_santoso' }), 'BLACKLIST_DUPLICATE');
      await expectCode(() => repo.addBlacklist({ platform: 'simulator', username: 'x' }), 'INVALID_PLATFORM');
      await expectCode(() => repo.addBlacklist({ platform: 'tiktok', username: '  ' }), 'INVALID_INPUT');

      const other = await repo.addBlacklist({ platform: 'youtube', username: 'budi_santoso', createdAt: 200 });
      expect((await repo.listBlacklist()).map((row) => row.id)).toEqual([other.id, entry.id]);

      expect(await repo.removeBlacklist('tiktok', '@Budi_Santoso')).toBe(true);
      expect(await repo.removeBlacklist('tiktok', 'budi_santoso')).toBe(false);
      expect(await repo.isBlacklisted('tiktok', 'budi_santoso')).toBe(false);
    });

    it('upsert memperbarui alasan tanpa mengganti createdAt dan mempertahankan alasan lama bila null', async () => {
      const first = await repo.upsertBlacklist({ platform: 'twitch', username: 'Citra', reason: 'spam', createdAt: 100 });
      expect(first).toMatchObject({ username: 'citra', reason: 'spam', createdAt: 100 });

      const second = await repo.upsertBlacklist({ platform: 'twitch', username: 'citra', reason: null, createdAt: 200 });
      expect(second).toMatchObject({ id: first.id, username: 'citra', reason: 'spam', createdAt: 100 });

      const third = await repo.upsertBlacklist({ platform: 'twitch', username: 'citra', reason: 'kick', createdAt: 300 });
      expect(third).toMatchObject({ id: first.id, reason: 'kick', createdAt: 100 });
      expect(await repo.listBlacklist()).toHaveLength(1);
    });
  });

  describe('settings', () => {
    it('getSettings returns defaults and updateSettings persists partial patches', async () => {
      const initial = await repo.getSettings();
      expect(initial).toMatchObject({
        language: 'id',
        currency: {
          type: 'text',
          value: 'Rp',
          position: 'prefix',
          thousandSeparator: '.',
        },
        overlay: {
          position: 'bottom',
          compact: false,
        },
      });
      expect(typeof initial.updatedAt).toBe('number');

      const afterLang = await repo.updateSettings({ language: 'en' }, 5000);
      expect(afterLang).toEqual({
        language: 'en',
        currency: {
          type: 'text',
          value: 'Rp',
          position: 'prefix',
          thousandSeparator: '.',
        },
        overlay: {
          position: 'bottom',
          compact: false,
        },
        updatedAt: 5000,
      });

      const afterNested = await repo.updateSettings(
        {
          currency: { position: 'suffix', thousandSeparator: ',' },
          overlay: { compact: true },
        },
        6000,
      );
      expect(afterNested).toEqual({
        language: 'en',
        currency: {
          type: 'text',
          value: 'Rp',
          position: 'suffix',
          thousandSeparator: ',',
        },
        overlay: {
          position: 'bottom',
          compact: true,
        },
        updatedAt: 6000,
      });

      expect(await repo.getSettings()).toEqual(afterNested);
    });

    it('updateSettings validates currency text length <= 12, emoji length <= 16, and image URL safety', async () => {
      await expectCode(
        () => repo.updateSettings({ currency: { type: 'text', value: 'A'.repeat(13) } }),
        'INVALID_INPUT',
      );
      const okText = await repo.updateSettings({ currency: { type: 'text', value: 'A'.repeat(12) } }, 100);
      expect(okText.currency.value).toBe('A'.repeat(12));

      await expectCode(
        () => repo.updateSettings({ currency: { type: 'emoji', value: '⭐'.repeat(17) } }),
        'INVALID_INPUT',
      );
      const okEmoji = await repo.updateSettings({ currency: { type: 'emoji', value: '💎' } }, 200);
      expect(okEmoji.currency).toMatchObject({ type: 'emoji', value: '💎' });

      await expectCode(
        () => repo.updateSettings({ currency: { type: 'image', value: 'javascript:alert(1)' } }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.updateSettings({ currency: { type: 'image', value: 'data:image/png;base64,abc' } }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.updateSettings({ currency: { type: 'image', value: 'file:///etc/passwd' } }),
        'INVALID_INPUT',
      );
      await expectCode(
        () => repo.updateSettings({ currency: { type: 'image', value: `https://example.com/${'x'.repeat(1000)}` } }),
        'INVALID_INPUT',
      );

      const okImage = await repo.updateSettings(
        { currency: { type: 'image', value: '/uploads/coin.png' } },
        300,
      );
      expect(okImage.currency).toMatchObject({ type: 'image', value: '/uploads/coin.png' });

      // Partial value update while active currency type is 'image' must still enforce image URL safety.
      await expectCode(
        () => repo.updateSettings({ currency: { value: 'javascript:void(0)' } }),
        'INVALID_INPUT',
      );
    });
  });

  describe('persistensi file', () => {
    it('data tetap ada setelah koneksi ditutup dan dibuka kembali', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibid-db-'));
      const dbPath = path.join(dir, 'nested', 'test.db');
      try {
        const firstDb = createDatabase({ dbPath });
        const firstRepo = createRepository(firstDb);
        const auction = await firstRepo.createAuction({ ...BASE_AUCTION, startedAt: 1234 });
        await firstRepo.insertBid({
          auctionId: auction.id,
          platform: 'tiktok',
          username: 'budi',
          displayName: 'Budi',
          amount: 100000,
          rawMessage: '!bid 100k',
          serverTimestamp: 1300,
        });
        firstDb.close();

        const secondDb = createDatabase({ dbPath });
        const secondRepo = createRepository(secondDb);
        const history = await secondRepo.getHistory();
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({ id: auction.id, bidCount: 1, startedAt: 1234 });
        expect(await secondRepo.getValidBids(auction.id)).toHaveLength(1);
        secondDb.close();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

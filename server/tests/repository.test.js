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

describe('repository layer (SQLite)', () => {
  let db;
  let repo;

  beforeEach(() => {
    db = createDatabase({ dbPath: ':memory:' });
    repo = createRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  function expectCode(fn, code) {
    try {
      fn();
    } catch (error) {
      expect(error).toBeInstanceOf(RepositoryError);
      expect(error.code).toBe(code);
      return;
    }
    throw new Error(`Expected RepositoryError with code ${code}`);
  }

  describe('auctions', () => {
    it('membuat lelang LIVE dengan pengaturan default dan kustom', () => {
      const created = repo.createAuction({ ...BASE_AUCTION, startedAt: 1000 });

      expect(created).toMatchObject({
        id: 1,
        itemName: BASE_AUCTION.itemName,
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

      const custom = repo.createAuction({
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
      expect(repo.countAuctions()).toBe(2);
    });

    it('menolak input lelang yang tidak valid', () => {
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, itemName: '   ' }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, openBid: 0 }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, bidIncrement: 1.5 }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, durationSeconds: 0 }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, durationSeconds: 86401 }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, binPrice: 100000 }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, allowPlainNumber: 'ya' }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, plainNumberMultiplier: 500 }), 'INVALID_INPUT');
      expectCode(() => repo.createAuction({ ...BASE_AUCTION, antiTypoCapMultiplier: -1 }), 'INVALID_INPUT');
    });

    it('mengubah status PAUSED/LIVE dan memfinalisasi SOLD/CANCELLED', () => {
      const auction = repo.createAuction(BASE_AUCTION);

      expect(repo.updateAuctionStatus(auction.id, 'PAUSED').status).toBe('PAUSED');
      expect(repo.updateAuctionStatus(auction.id, 'LIVE').status).toBe('LIVE');
      expectCode(() => repo.updateAuctionStatus(auction.id, 'SOLD'), 'INVALID_STATUS');
      expectCode(() => repo.updateAuctionStatus(999, 'PAUSED'), 'AUCTION_NOT_FOUND');

      const sold = repo.finalizeAuction(auction.id, {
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

      const cancelled = repo.finalizeAuction(auction.id, {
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

      expectCode(() => repo.finalizeAuction(auction.id, { status: 'LIVE' }), 'INVALID_STATUS');
      expectCode(() => repo.finalizeAuction(auction.id, { status: 'SOLD', finalPrice: null }), 'INVALID_INPUT');
      expectCode(() => repo.finalizeAuction(999, { status: 'CANCELLED' }), 'AUCTION_NOT_FOUND');
    });
  });

  describe('bids', () => {
    let auctionId;

    beforeEach(() => {
      auctionId = repo.createAuction(BASE_AUCTION).id;
    });

    it('menyimpan bid ternormalisasi dan mengurutkan bid valid tertinggi lebih dulu', () => {
      const first = repo.insertBid({
        auctionId,
        platform: 'YouTube',
        username: '@Andi_YT',
        displayName: '  Andi YT ',
        amount: 120000,
        rawMessage: '!bid 120k',
        serverTimestamp: 10,
      });
      const second = repo.insertBid({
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

      expect(repo.getValidBids(auctionId).map((bid) => bid.id)).toEqual([second.id, first.id]);
      expect(repo.getAuctionById(auctionId).bidCount).toBe(2);
    });

    it('membatalkan bid tunggal maupun seluruh bid satu penawar', () => {
      const bids = [
        { platform: 'tiktok', username: 'budi', amount: 110000 },
        { platform: 'tiktok', username: 'budi', amount: 130000 },
        { platform: 'twitch', username: 'citra', amount: 150000 },
      ].map((bid, index) =>
        repo.insertBid({
          auctionId,
          ...bid,
          displayName: bid.username,
          rawMessage: `!bid ${bid.amount}`,
          serverTimestamp: 100 + index,
        }),
      );

      expect(repo.invalidateBid(bids[2].id)).toBe(true);
      expect(repo.invalidateBid(bids[2].id)).toBe(false);
      expect(repo.getValidBids(auctionId).map((bid) => bid.amount)).toEqual([130000, 110000]);
      expect(repo.getAuctionById(auctionId).bidCount).toBe(2);

      const removed = repo.invalidateBidsByBidder(auctionId, 'TikTok', '@Budi');
      expect(removed).toBe(2);
      expect(repo.getValidBids(auctionId)).toEqual([]);
      expect(repo.invalidateBidsByBidder(auctionId, 'tiktok', 'budi')).toBe(0);
      expect(repo.getBidById(bids[2].id).isValid).toBe(false);
    });

    it('menolak bid dengan platform/amount tidak valid atau lelang tidak ada', () => {
      expectCode(
        () => repo.insertBid({ auctionId: 999, platform: 'tiktok', username: 'a', displayName: 'A', amount: 1, rawMessage: 'x' }),
        'AUCTION_NOT_FOUND',
      );
      expectCode(
        () => repo.insertBid({ auctionId, platform: 'simulator', username: 'a', displayName: 'A', amount: 1, rawMessage: 'x' }),
        'INVALID_PLATFORM',
      );
      expectCode(
        () => repo.insertBid({ auctionId, platform: 'tiktok', username: '  ', displayName: 'A', amount: 1, rawMessage: 'x' }),
        'INVALID_INPUT',
      );
      expectCode(
        () => repo.insertBid({ auctionId, platform: 'tiktok', username: 'a', displayName: 'A', amount: 0, rawMessage: 'x' }),
        'INVALID_INPUT',
      );
      expectCode(
        () => repo.insertBid({ auctionId, platform: 'tiktok', username: 'a', displayName: 'A', amount: 1, rawMessage: null }),
        'INVALID_INPUT',
      );
    });

    it('menghitung bidCount hanya dari bid valid pada riwayat', () => {
      const bid = repo.insertBid({
        auctionId, platform: 'manual', username: 'host', displayName: 'Host', amount: 100000, rawMessage: 'manual:100000',
      });
      repo.insertBid({
        auctionId, platform: 'manual', username: 'host', displayName: 'Host', amount: 110000, rawMessage: 'manual:110000',
      });
      repo.invalidateBid(bid.id);

      expect(repo.getHistory()).toHaveLength(1);
      expect(repo.getHistory()[0].bidCount).toBe(1);
    });
  });

  describe('history & recovery', () => {
    it('mengurutkan riwayat terbaru dulu, mendukung pagination dan limit null', () => {
      const a = repo.createAuction({ ...BASE_AUCTION, itemName: 'A', startedAt: 1000 });
      const b = repo.createAuction({ ...BASE_AUCTION, itemName: 'B', startedAt: 3000 });
      const c = repo.createAuction({ ...BASE_AUCTION, itemName: 'C', startedAt: 2000 });

      expect(repo.getHistory().map((row) => row.itemName)).toEqual(['B', 'C', 'A']);
      expect(repo.getHistory({ limit: 2, offset: 1 }).map((row) => row.id)).toEqual([c.id, a.id]);
      expect(repo.getHistory({ limit: null })).toHaveLength(3);

      expectCode(() => repo.getHistory({ limit: 0 }), 'INVALID_INPUT');
      expectCode(() => repo.getHistory({ limit: 201 }), 'INVALID_INPUT');
      expectCode(() => repo.getHistory({ offset: -1 }), 'INVALID_INPUT');
    });

    it('memulihkan lelang LIVE/PAUSED yang tertinggal menjadi CANCELLED SERVER_RESTART', () => {
      const live = repo.createAuction({ ...BASE_AUCTION, itemName: 'Live' });
      const paused = repo.createAuction({ ...BASE_AUCTION, itemName: 'Paused' });
      const sold = repo.createAuction({ ...BASE_AUCTION, itemName: 'Sold' });
      repo.updateAuctionStatus(paused.id, 'PAUSED');
      repo.finalizeAuction(sold.id, {
        status: 'SOLD', finalPrice: 150000, winnerUsername: 'budi', winnerDisplayName: 'Budi', winnerPlatform: 'tiktok',
        endReason: 'TIMER', endedAt: 4000,
      });

      expect(repo.recoverStaleAuctions(9000)).toBe(2);
      expect(repo.getAuctionById(live.id)).toMatchObject({
        status: 'CANCELLED', endReason: 'SERVER_RESTART', endedAt: 9000,
        finalPrice: null, winnerUsername: null,
      });
      expect(repo.getAuctionById(paused.id)).toMatchObject({ status: 'CANCELLED', endReason: 'SERVER_RESTART' });
      expect(repo.getAuctionById(sold.id)).toMatchObject({ status: 'SOLD', winnerUsername: 'budi', endedAt: 4000 });
      expect(repo.recoverStaleAuctions(10000)).toBe(0);
    });
  });

  describe('blacklist', () => {
    it('menambah, mencari, dan menghapus dengan normalisasi username', () => {
      const entry = repo.addBlacklist({ platform: 'TikTok', username: '@Budi_Santoso', reason: '  hit and run  ', createdAt: 100 });
      expect(entry).toEqual({
        id: 1, platform: 'tiktok', username: 'budi_santoso', reason: 'hit and run', createdAt: 100,
      });
      expect(repo.isBlacklisted('tiktok', 'BUDI_SANTOSO')).toBe(true);
      expect(repo.isBlacklisted('youtube', 'budi_santoso')).toBe(false);
      expect(repo.findBlacklistEntry('tiktok', 'budi_santoso')).toEqual(entry);
      expectCode(() => repo.addBlacklist({ platform: 'tiktok', username: 'budi_santoso' }), 'BLACKLIST_DUPLICATE');
      expectCode(() => repo.addBlacklist({ platform: 'simulator', username: 'x' }), 'INVALID_PLATFORM');
      expectCode(() => repo.addBlacklist({ platform: 'tiktok', username: '  ' }), 'INVALID_INPUT');

      const other = repo.addBlacklist({ platform: 'youtube', username: 'budi_santoso', createdAt: 200 });
      expect(repo.listBlacklist().map((row) => row.id)).toEqual([other.id, entry.id]);

      expect(repo.removeBlacklist('tiktok', '@Budi_Santoso')).toBe(true);
      expect(repo.removeBlacklist('tiktok', 'budi_santoso')).toBe(false);
      expect(repo.isBlacklisted('tiktok', 'budi_santoso')).toBe(false);
    });

    it('upsert memperbarui alasan tanpa mengganti createdAt dan mempertahankan alasan lama bila null', () => {
      const first = repo.upsertBlacklist({ platform: 'twitch', username: 'Citra', reason: 'spam', createdAt: 100 });
      expect(first).toMatchObject({ username: 'citra', reason: 'spam', createdAt: 100 });

      const second = repo.upsertBlacklist({ platform: 'twitch', username: 'citra', reason: null, createdAt: 200 });
      expect(second).toMatchObject({ id: first.id, username: 'citra', reason: 'spam', createdAt: 100 });

      const third = repo.upsertBlacklist({ platform: 'twitch', username: 'citra', reason: 'kick', createdAt: 300 });
      expect(third).toMatchObject({ id: first.id, reason: 'kick', createdAt: 100 });
      expect(repo.listBlacklist()).toHaveLength(1);
    });
  });

  describe('persistensi file', () => {
    it('data tetap ada setelah koneksi ditutup dan dibuka kembali', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibid-db-'));
      const dbPath = path.join(dir, 'nested', 'test.db');
      try {
        const firstDb = createDatabase({ dbPath });
        const firstRepo = createRepository(firstDb);
        const auction = firstRepo.createAuction({ ...BASE_AUCTION, startedAt: 1234 });
        firstRepo.insertBid({
          auctionId: auction.id, platform: 'tiktok', username: 'budi', displayName: 'Budi',
          amount: 100000, rawMessage: '!bid 100k', serverTimestamp: 1300,
        });
        firstDb.close();

        const secondDb = createDatabase({ dbPath });
        const secondRepo = createRepository(secondDb);
        expect(secondRepo.getHistory()).toHaveLength(1);
        expect(secondRepo.getHistory()[0]).toMatchObject({ id: auction.id, bidCount: 1, startedAt: 1234 });
        expect(secondRepo.getValidBids(auction.id)).toHaveLength(1);
        secondDb.close();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

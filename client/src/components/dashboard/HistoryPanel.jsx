import { useCallback, useEffect, useRef, useState } from 'react';
import PlatformBadge from '../PlatformBadge';
import StatusBadge from '../StatusBadge';
import {
  formatDateTime,
  formatRupiah,
  getEndReasonLabel,
} from '../../utils/format';

const HISTORY_LIMIT = 50;

function HistorySkeleton() {
  return (
    <div className="space-y-2.5 p-4" aria-hidden="true">
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-12 animate-pulse rounded-xl bg-white/[0.045]" />
      ))}
    </div>
  );
}

/**
 * Tabel riwayat lelang (REST `/api/auctions/history`) + tombol Export CSV.
 * Riwayat dimuat ulang otomatis setiap lelang selesai (SOLD/CANCELLED),
 * termasuk saat pemenang fallback berubah.
 */
export default function HistoryPanel({
  status = 'IDLE',
  auctionId = null,
  endedAt = null,
}) {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const loadHistory = useCallback(async () => {
    const requestId = ++requestSeqRef.current;
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const response = await fetch(`/api/auctions/history?limit=${HISTORY_LIMIT}&offset=0`);
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          data && data.error && typeof data.error.message === 'string'
            ? data.error.message
            : `Gagal memuat riwayat lelang (HTTP ${response.status})`;
        throw new Error(message);
      }
      if (requestId === requestSeqRef.current && mountedRef.current) {
        setHistory(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      if (requestId === requestSeqRef.current && mountedRef.current) {
        setError(err?.message || 'Gagal memuat riwayat lelang');
      }
    } finally {
      if (requestId === requestSeqRef.current && mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadHistory();
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, [loadHistory]);

  // Muat ulang saat lelang selesai (termasuk fallback yang mengubah endedAt).
  useEffect(() => {
    if ((status === 'SOLD' || status === 'CANCELLED') && endedAt !== null && endedAt !== undefined) {
      loadHistory();
    }
  }, [status, auctionId, endedAt, loadHistory]);

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="history-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">Arsip Lelang</p>
          <h2 id="history-title" className="mt-1 text-lg font-bold text-slate-50">
            Riwayat Lelang
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Tersimpan otomatis di SQLite. Menampilkan hingga {HISTORY_LIMIT} lelang terbaru.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={loadHistory}
            disabled={loading}
            className="btn-secondary"
            aria-label="Muat ulang riwayat lelang"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
            >
              <path d="M20 11a8 8 0 1 0-2.3 5.7" />
              <path d="M20 4v7h-7" />
            </svg>
            Muat Ulang
          </button>
          <a
            href="/api/auctions/export"
            download
            className="btn-primary"
            aria-label="Export riwayat lelang ke CSV"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-4 w-4"
            >
              <path d="M12 3v12" />
              <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
              <path d="M4 20h16" />
            </svg>
            Export CSV
          </a>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-3 text-sm text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadHistory}
            className="rounded-lg border border-rose-400/40 px-2.5 py-1 text-xs font-semibold hover:bg-rose-500/20"
          >
            Coba lagi
          </button>
        </div>
      ) : null}

      <div className="mt-5 overflow-hidden rounded-xl border border-white/10">
        {loading && history.length === 0 ? (
          <HistorySkeleton />
        ) : history.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
            <span className="text-2xl" aria-hidden="true">
              🗂️
            </span>
            <p className="mt-2 text-sm font-medium text-slate-300">Belum ada riwayat lelang</p>
            <p className="mt-1 max-w-sm text-xs text-slate-500">
              Riwayat akan muncul di sini setelah lelang selesai (SOLD atau CANCELLED).
            </p>
          </div>
        ) : (
          <div className="scroll-slim overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.035] text-[11px] uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-4 py-3 font-semibold">
                    ID
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Nama Item
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Pemenang
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-semibold">
                    Harga Awal
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-semibold">
                    Harga Akhir
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Alasan Selesai
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Waktu Selesai
                  </th>
                </tr>
              </thead>
              <tbody className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
                {history.map((auction) => (
                  <tr
                    key={auction.id}
                    className="border-b border-white/[0.06] align-top last:border-b-0 hover:bg-white/[0.025]"
                  >
                    <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs text-slate-400">
                      #{auction.id}
                    </td>
                    <td className="max-w-[260px] px-4 py-3.5">
                      <p className="font-medium text-slate-100">{auction.itemName}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Mulai {formatDateTime(auction.startedAt)}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <StatusBadge status={auction.status} size="sm" />
                    </td>
                    <td className="px-4 py-3.5">
                      {auction.winnerUsername ? (
                        <div className="space-y-1">
                          <p className="font-medium text-slate-100">
                            {auction.winnerDisplayName || auction.winnerUsername}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <PlatformBadge platform={auction.winnerPlatform} size="sm" />
                            <span className="text-[11px] text-slate-500">
                              @{auction.winnerUsername}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono text-xs text-slate-300">
                      {formatRupiah(auction.openBid)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono text-sm font-bold text-gold-300">
                      {formatRupiah(auction.finalPrice)}
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="text-xs text-slate-300">{getEndReasonLabel(auction.endReason)}</p>
                      {auction.endReason ? (
                        <code className="mt-1 inline-block rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
                          {auction.endReason}
                        </code>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs text-slate-400">
                      {formatDateTime(auction.endedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

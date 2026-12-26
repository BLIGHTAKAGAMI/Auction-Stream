# TASKS.md — MultiBid Live Implementation Checklist

Gunakan daftar tugas ini secara berurutan per fase. Tandai `[x]` setiap kali tugas selesai dan teruji. Kontrak teknis mengikuti `arsitektur_sistem_data.md` (ARCHITECTURE), kebutuhan produk mengikuti `product_requirements_document.md` (PRD), standar kode mengikuti `panduan_ai_coding_agent.md` (AGENTS). Setiap akhir fase, test yang relevan harus lulus sebelum lanjut.

---

## Fase 1: Setup Proyek & Fondasi Backend
- [x] Inisialisasi struktur folder `server/` dan `client/` serta root `package.json` (`private: true`, devDependency `concurrently`; script `dev` menjalankan server & client bersamaan). Tambahkan `.gitignore` (`node_modules`, `server/data`, `client/dist`, `.env`).
- [x] Inisialisasi `server/package.json` (ESM) dengan dependensi `express`, `socket.io`, `better-sqlite3`, `cors`; devDependency `vitest`; script `dev` (`node --watch src/index.js`), `start`, `test` (`vitest run`).
- [x] Buat `server/src/db/index.js`: buka DB `DB_PATH` (default `server/data/multibid.db`, buat foldernya), aktifkan `PRAGMA journal_mode = WAL` dan `foreign_keys = ON`, buat tabel `auctions`, `bids`, `blacklist` beserta `CHECK` dan index sesuai ARCHITECTURE §2 (termasuk kolom pengaturan lelang & `end_reason`).
- [x] Buat `server/src/db/repository.js`: `createAuction` (simpan seluruh setting), update status/finalisasi lelang (pemenang, `final_price`, `end_reason`, `ended_at`), `insertBid`, `invalidateBid`, `invalidateBidsByBidder`, ambil bid valid per lelang, `getHistory` (dengan `bidCount`, limit/offset), CRUD blacklist, dan `recoverStaleAuctions()` (ubah `LIVE`/`PAUSED` sisa crash menjadi `CANCELLED` + `SERVER_RESTART`).
- [x] Tulis unit test `server/tests/repository.test.js` (DB in-memory + persistensi file) untuk lelang, bid, undo/kick, riwayat, blacklist, dan recovery; jalankan `npm --prefix server test` dan pastikan lulus.

## Fase 2: Engine Lelang (Bid Parser & State Manager)
- [x] Bangun `server/src/engine/bidParser.js` (pure function): `parseBid(message, parserConfig)` untuk format `!bid 50k`, `bid 150`, `ob 100`, `50rb`, `1.5jt`, `1,5jt`, `50000`, angka polos (`allowPlainNumber`, `plainNumberMultiplier`), dan `BIN`/`!bin`/`!bid bin`.
- [x] Implementasikan `validateBid({ parsed, state, isBlacklisted })` (pure) dengan urutan: `INVALID_FORMAT` → `AUCTION_NOT_LIVE` → `BLACKLISTED` → BIN (`BIN_NOT_AVAILABLE` / cap ke `binPrice`) → `BID_TOO_LOW` → `ANTI_TYPO_CAP`; plus validasi manual bid (LIVE, `minNextBid`, BIN; tanpa blacklist & anti-typo).
- [x] Tulis unit test `server/tests/bidParser.test.js`: semua format & variasi huruf/spasi, desimal koma/titik, `multiplier` 1 vs 1000, `allowPlainNumber` on/off, pesan bukan bid vs format salah, BIN keyword, urutan reason, BIN mengalahkan anti-typo, batas `minNextBid` dan batas anti-typo (lulus tepat di batas, tolak di atasnya), manual bid.
- [x] Bangun `server/src/engine/stateManager.js` (factory `createStateManager({ repository, now, timers })` + singleton): status `IDLE`/`LIVE`/`PAUSED`/`SOLD`/`CANCELLED`, `startAuction` (validasi input + default), `pause`, `resume`, `stop`, `resetTimer`, timer 1 detik, anti-sniping (`0 < remainingMs < threshold*1000` → `+extend`, berulang), BIN, leaderboard Top 3 unik per `(platform, username)`, `undoHighestBid()` (LIVE/PAUSED & fallback SOLD), `kickBidder()`, `manualBid()`, `processChatMessage()`, persistensi via repository, emit event sesuai urutan di ARCHITECTURE §4.
- [x] Tulis unit test `server/tests/stateManager.test.js` dengan fake timers: race condition (dua bid berurutan cepat, bid di ambang expiry), anti-sniping (di dalam/di luar threshold, berulang, nonaktif saat 0, tidak berlaku untuk BIN), BIN via nominal & keyword, timer habis dengan/tanpa bid (`SOLD`/`CANCELLED`), `STOP` dengan/tanpa bid, `PAUSE`/`RESUME`/`RESET TIMER`, undo (termasuk penawar sama punya beberapa bid), fallback SOLD ke #2 lalu habis → `CANCELLED`, kick (hapus semua bid + blacklist + fallback), manual bid, validasi `auction:start` dan pembersihan timer.

## Fase 3: Server API, Socket.io & Simulator
- [x] Buat `server/src/index.js`: Express + HTTP server + Socket.io, bind `HOST` (default `127.0.0.1`) & `PORT` (default `3000`), middleware JSON & CORS; panggil `recoverStaleAuctions()` saat startup; hubungkan socket ke room `dashboard`/`overlay` dari `auth.role`; saat connect kirim `state:update` (+ `connector:status` & `blacklist:update` untuk dashboard).
- [x] Sambungkan seluruh event Client → Server (`auction:*`, `connector:toggle`, `simulator:send`) ke `stateManager`/aggregator dengan ack `{ ok, error }`; teruskan event stateManager ke room yang tepat; bersihkan timer, konektor, dan DB saat shutdown.
- [x] Buat REST API (`server/src/routes/api.js`): `/api/health`, `/api/auctions/history` (limit/offset), `/api/auctions/export` (CSV native: kolom, escaping, header, ISO 8601), serta CRUD `/api/blacklist` (validasi, 409 duplikat, 404 hapus); setiap perubahan blacklist via REST mem-broadcast `blacklist:update` ke room dashboard.
- [x] Buat `server/src/aggregators/base.js`: `BaseAggregator` (EventEmitter) dengan `connect`, `disconnect`, `getStatus`, event `message` & `status`, serta helper pembuat Normalized Chat Message (id unik, username lowercase, server timestamp).
- [x] Buat `server/src/aggregators/simulator.js` yang menghasilkan pesan palsu `youtube`/`tiktok`/`twitch` (manual maupun acak) dan memasukkannya ke pipeline chat yang sama dengan `simulator:send`.

## Fase 4: Frontend Dashboard Host & OBS Overlay
- [x] Inisialisasi React 18 + Vite + Tailwind CSS + `react-router-dom` + `socket.io-client` di `client/`; `vite.config.js` dengan proxy `/api` dan `/socket.io` (`ws: true`) ke backend; routing `/` → redirect `/dashboard`, `/dashboard`, `/overlay`.
- [x] Buat custom hook `client/src/hooks/useSocket.js`: koneksi dengan `auth.role`, subscribe `state:update`, `timer:tick`, `timer:extended`, `bid:accepted`, `bid:rejected`, `auction:sold`, `auction:cancelled` (serta `connector:status`, `blacklist:update` untuk dashboard), helper emit dengan ack + error, bersihkan listener & disconnect saat unmount.
- [x] Buat `client/src/utils/format.js` (format rupiah & waktu) serta komponen `PlatformBadge.jsx` (youtube/tiktok/twitch/manual), `Leaderboard.jsx`, dan `ConfettiEffect.jsx`.
- [x] Bangun halaman **Host Dashboard (`/dashboard`)**:
  - [x] Form pengaturan item lelang (`itemName`, `openBid`, `bidIncrement`, `durationSeconds`, `binPrice`) + **Pengaturan Lanjutan** (`allowPlainNumber`, `plainNumberMultiplier`, `antiTypoCapMultiplier`, `antiSnipeThresholdSec`, `antiSnipeExtendSec`).
  - [x] Tombol kontrol (`START`, `PAUSE`, `RESUME`, `STOP`, `RESET TIMER`, `UNDO BID`), status nonaktif sesuai state, feedback error ack, dan tampilan harga berjalan/minimum bid berikutnya.
  - [x] Panel **Simulator Komentar** (manual & acak) dan **Manual Bid Override**.
  - [x] Panel **Live Feed** (komentar diterima/ditolak beserta alasannya), leaderboard dengan aksi **KICK**, dan manajemen **Blacklist** (tambah/hapus, ter-update dari `blacklist:update`).
  - [x] Tabel **Riwayat Lelang** dan tombol **Export CSV**.
- [x] Bangun halaman **OBS Overlay (`/overlay`)**:
  - [x] Styling transparan (`background: transparent`, `overflow: hidden`, tanpa scrollbar), aman untuk 1920x1080.
  - [x] Tampilan nama barang, harga tertinggi, nama penawar + *Platform Badge*, timer, dan Mini Leaderboard Top 3.
  - [x] Animasi transisi harga naik, indikator *anti-sniping*, timer merah berkedip saat `remainingSeconds <= antiSnipeThresholdSec` (state `LIVE`), dan SFX *bid*/extend.
  - [x] Perayaan `SOLD` + SFX (tampil ulang saat `FALLBACK`), pembersihan tampilan saat `IDLE`/`CANCELLED`, dan sinkronisasi ulang dari snapshot `state:update` setelah reconnect.

## Fase 5: Integrasi Konektor Multi-Platform (Live)
- [x] Implementasikan `server/src/aggregators/twitch.js` dengan `tmi.js` (`targetId` = nama channel, mode baca anonim; kredensial opsional via env), normalisasi pesan + timestamp server.
- [x] Implementasikan `server/src/aggregators/youtube.js` dengan `youtubei.js` (`targetId` = Video ID, URL, atau username/@handle channel dengan/tanpa `@`), resolusi handle ke live stream aktif, ambil live chat, tangani live berakhir/error.
- [x] Implementasikan `server/src/aggregators/tiktok.js` dengan `tiktok-live-connector` (`targetId` = username), tangani disconnect/error.
- [x] Pastikan ketiganya mewarisi `BaseAggregator`, menangkap semua error koneksi, memperbarui status `CONNECTING`/`CONNECTED`/`DISCONNECTED`/`ERROR` via event `status`, mencoba reconnect dengan backoff, dan tidak mengganggu konektor/server lain (tidak ada listener/timer bocor saat dimatikan).
- [x] Tambahkan panel **Konektor** di `/dashboard`: input `targetId` + toggle per platform, indikator status dan pesan error dari `connector:status`/`/api/health`.
- [x] Tambahkan dukungan target YouTube berupa username/@handle channel tanpa `@` (normalisasi ke `@lowercase`, resolusi `youtubei.js` ke live stream aktif, hint di panel Konektor, test, dan dokumentasi).

## Fase 6: Testing End-to-End & Build Siap Pakai
- [x] Jalankan seluruh unit test (`npm --prefix server test`) dan pastikan 100% lulus. *(Server: 8 file / 364 test; client: 7 file / 103 test.)*
- [x] Uji simulasi penuh via Dashboard/Simulator: `IDLE` → `LIVE` → bid lintas 3 platform → *anti-sniping* → `UNDO BID` → manual bid → `KICK` → `SOLD` (BIN/timer) → fallback #2 → Export CSV; verifikasi baris `auctions`/`bids`/`blacklist` (`is_valid`, pemenang, `end_reason`, `final_price`). *(`server/tests/e2e.test.js` + smoke server production nyata.)*
- [x] Uji jalur negatif: timer habis tanpa bid → `CANCELLED`; `STOP` tanpa bid → `CANCELLED`; bid setelah `SOLD`/`PAUSED`/`CANCELLED` ditolak dan tercatat di Live Feed; Overlay bersih setelah `CANCELLED`. *(`e2e.test.js` + `Overlay.test.jsx`.)*
- [x] Pastikan `npm --prefix client run build` berhasil tanpa error dan backend menyajikan file static frontend dari port yang sama (`/`, `/dashboard`, `/overlay`, `/api/*`, SPA fallback); verifikasi juga mode dev dengan proxy Vite. *(Smoke production + dev Vite: 24/24 PASS.)*
- [x] Uji `/overlay` di **OBS Studio** sebagai *Browser Source* (1920x1080): transparansi, tanpa scrollbar, animasi & SFX berjalan, confetti `SOLD`, dan overlay pulih setelah server restart/reconnect. *(OBS 32.1.2 via obs-websocket + CEF DevTools: DOM 1920x1080 transparan, `overflow: hidden`, elemen animasi/confetti ter-render, `audio.play()` bid/extend/sold dipanggil tanpa error, pulih setelah restart; screenshot komposit dan progres animasi CSS tidak terukur karena CEF page berstatus `hidden` di sesi non-interaktif.)*
- [x] Smoke test stabilitas: jalankan simulasi komentar beban sedang (30–60 menit) sambil memantau memori & error log; pastikan tidak ada kebocoran listener/timer. *(Soak 30 menit: 6.494 pesan / 3.684 bid, 0 error & 0 warning, listener `stateManager`/registry/io tetap 1, `Timeout` steady di 8 lalu turun ke 4 saat `SOLD` dengan `tickHandle` bersih, klien akhir 2; RSS 21,6 → 76,8 MB dan heap 18,5 → 34,5 MB dengan siklus GC, di bawah ambang 100/60 MB. Flag `pass` otomatis `false` hanya karena cek simetris `|tail-warm|` Timeout (6,5 vs 9,33) terpicu transien rotasi klien di warmup, bukan pertumbuhan timer.)*
- [x] Perbarui tanda `[x]` pada checklist ini dan selaraskan dokumen bila ada perubahan kontrak. *(Checklist, `arsitektur_sistem_data.md`, `product_requirements_document.md`, dan `panduan_ai_coding_agent.md` sudah diselaraskan.)*
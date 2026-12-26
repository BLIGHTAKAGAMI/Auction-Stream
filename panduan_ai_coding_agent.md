# AGENTS.md — MultiBid Live Development Guide

Dokumen ini adalah panduan utama bagi AI coding agent saat membangun, menguji, dan memelihara proyek **MultiBid Live** (sistem lelang *real-time* multi-platform berbasis lokal untuk *live streaming*).

---

## 1. Peta Dokumen & Urutan Rujukan

| Dokumen | Peran |
| :--- | :--- |
| `product_requirements_document.md` (PRD) | Kebutuhan produk, user flow, kriteria penerimaan. |
| `arsitektur_sistem_data.md` (ARCHITECTURE) | **Kontrak teknis**: skema DB, state, REST, event Socket.io, aturan parser/validasi/transisi, port. |
| `checklist_pengerjaan_proyek.md` (TASKS) | Urutan implementasi per fase; tandai `[x]` setelah selesai & teruji. |
| `panduan_ai_coding_agent.md` (AGENTS) | Standar penulisan kode, arsitektur folder, perintah, definition of done. |

Jika ada perbedaan: perilaku produk mengikuti PRD, kontrak teknis mengikuti ARCHITECTURE. Jangan menambah/mengubah nama event, endpoint, kolom DB, atau reason code tanpa memperbarui ARCHITECTURE dan test terlebih dahulu.

---

## 2. Tech Stack

* **Runtime & Backend:** Node.js (v20+ LTS, ESM) + Express.js
* **Real-Time:** Socket.io (client memakai `socket.io-client`; role via `auth.role`)
* **Database Lokal:** SQLite via `better-sqlite3` (sinkron, file `server/data/multibid.db`)
* **In-Memory State:** State Manager (`createStateManager` factory + singleton) — semua mutasi sinkron di single event loop
* **Platform Connectors:**
  * TikTok Live: `tiktok-live-connector`
  * YouTube Live: `youtubei.js` (Innertube)
  * Twitch: `tmi.js`
  * Simulator: internal, memalsukan pesan youtube/tiktok/twitch
* **Frontend (Dashboard & OBS Overlay):** React 18 + Vite + Tailwind CSS + React Router
* **Testing:** Vitest (unit test `bidParser` & `stateManager` dengan fake timers, test React/jsdom, integrasi HTTP/Socket.io, dan E2E simulasi lelang)
* **Export:** generator CSV native Node.js (tanpa dependensi tambahan)

---

## 3. Arsitektur Folder

```text
Auction/
├── server/
│   ├── src/
│   │   ├── aggregators/
│   │   │   ├── base.js         # BaseAggregator (interface + helper)
│   │   │   ├── connectorUtils.js # Normalisasi target, ReconnectBackoff, cleanup
│   │   │   ├── youtube.js      # YouTube Live Chat (youtubei.js)
│   │   │   ├── tiktok.js       # TikTok Live Chat (tiktok-live-connector)
│   │   │   ├── twitch.js       # Twitch IRC (tmi.js)
│   │   │   ├── simulator.js    # Simulator komentar multi-platform
│   │   │   └── index.js        # createDefaultConnectors() untuk runtime
│   │   ├── engine/
│   │   │   ├── bidParser.js    # parseBid, validateBid (pure functions)
│   │   │   └── stateManager.js # State tunggal, timer, anti-sniping, undo/kick
│   │   ├── db/
│   │   │   ├── index.js        # Koneksi SQLite, PRAGMA, inisialisasi tabel
│   │   │   └── repository.js   # CRUD lelang, bid, blacklist, recovery
│   │   ├── routes/
│   │   │   └── api.js          # REST: health, history, export CSV, blacklist
│   │   └── index.js            # Entry point Express + Socket.io + wiring + static frontend production
│   ├── tests/
│   │   ├── aggregators.test.js # BaseAggregator + Simulator (unit, tanpa port)
│   │   ├── connectors.test.js  # Konektor Twitch/YouTube/TikTok + runtime (fake client & timer)
│   │   ├── e2e.test.js         # E2E simulasi penuh + jalur negatif (Socket.io nyata, DB temp, manual clock)
│   │   ├── api.test.js         # REST API + CSV (HTTP loopback ephemeral)
│   │   ├── bidParser.test.js
│   │   ├── server.test.js      # Socket.io + REST + runtime (loopback ephemeral)
│   │   ├── stateManager.test.js
│   │   └── repository.test.js  # DB in-memory + persistensi file
│   ├── data/                   # multibid.db (gitignored)
│   └── package.json
├── client/
│   ├── public/sounds/          # Aset SFX WAV (bid.wav, extend.wav, sold.wav)
│   ├── src/
│   │   ├── pages/
│   │   │   ├── Dashboard.jsx   # Panel kendali Host
│   │   │   ├── Dashboard.test.jsx
│   │   │   ├── Overlay.jsx     # Tampilan transparan untuk OBS Browser Source
│   │   │   └── Overlay.test.jsx
│   │   ├── components/
│   │   │   ├── PlatformBadge.jsx
│   │   │   ├── StatusBadge.jsx
│   │   │   ├── Leaderboard.jsx
│   │   │   ├── ConfettiEffect.jsx
│   │   │   ├── components.test.jsx
│   │   │   └── dashboard/
│   │   │       ├── AuctionSetupForm.jsx  # Form item + Pengaturan Lanjutan
│   │   │       ├── SimulatorPanel.jsx    # Komentar manual & acak
│   │   │       ├── ManualBidPanel.jsx    # Manual Bid Override
│   │   │       ├── LiveFeed.jsx          # Feed bid diterima/ditolak
│   │   │       ├── BlacklistPanel.jsx    # CRUD blacklist via REST
│   │   │       ├── KickBidderModal.jsx   # Konfirmasi KICK + alasan
│   │   │       ├── ConnectorPanel.jsx    # Target + toggle + status konektor platform
│   │   │       ├── ConnectorPanel.test.jsx
│   │   │       └── HistoryPanel.jsx      # Riwayat lelang + Export CSV
│   │   ├── hooks/
│   │   │   ├── useSocket.js    # Koneksi Socket.io + state lelang + emitAction
│   │   │   └── useSocket.test.jsx
│   │   ├── utils/
│   │   │   ├── constants.js    # Status, platform, empty snapshot, quick messages
│   │   │   ├── format.js       # Format rupiah, waktu, timer, label domain
│   │   │   ├── format.test.js
│   │   │   ├── auctionForm.js  # Default form, buildStartPayload, buildManualBidPayload
│   │   │   ├── auctionForm.test.js
│   │   │   └── sound.js        # playSound('bid'|'extend'|'sold')
│   │   ├── test/setup.js       # Setup Vitest + Testing Library (jsdom)
│   │   ├── App.jsx             # Routing (/ → /dashboard, /dashboard, /overlay)
│   │   ├── main.jsx
│   │   └── index.css           # Tailwind + kelas panel/tombol + overlay transparan
│   ├── index.html
│   ├── vite.config.js          # Proxy /api & /socket.io + konfigurasi Vitest jsdom
│   ├── tailwind.config.js      # Tailwind v3 (palet ink/gold, font, shadow)
│   ├── postcss.config.js
│   └── package.json
├── arsitektur_sistem_data.md
├── checklist_pengerjaan_proyek.md
├── panduan_ai_coding_agent.md
├── product_requirements_document.md
└── package.json                # Root script (concurrently)
```

---

## 4. Standar Penulisan Kode

1. **Bahasa & Penamaan:**
   * Gunakan **Bahasa Inggris** untuk nama variabel, fungsi, class, event WebSocket, reason code, dan endpoint API (`camelCase` JS, `PascalCase` React Component, `UPPER_SNAKE_CASE` konstanta).
   * Gunakan **Bahasa Indonesia** untuk teks UI (Dashboard/Overlay), pesan error yang tampil ke host, dan komentar penjelasan bisnis bila perlu.
2. **Modularitas & Single Responsibility:**
   * `bidParser.js` wajib *pure*: `parseBid(message, parserConfig)` dan `validateBid({ parsed, state, isBlacklisted })` tanpa efek samping (tanpa DB, socket, timer, atau `Date.now()`).
   * Semua konektor (`youtube.js`, `tiktok.js`, `twitch.js`) mewarisi `BaseAggregator`, memakai helper bersama `connectorUtils.js` (normalisasi target, `ReconnectBackoff`, pembersihan listener/client), dan hanya mengeluarkan event `message` (payload Normalized Chat Message) dan `status`.
   * `server/src/index.js` mengekspor factory `createMultiBidServer`, `createRuntime`, dan `startServer` agar dapat diuji; blok `main()` hanya berjalan saat file dieksekusi langsung. `createRuntime` mendaftarkan tiga konektor asli ke `ConnectorRegistry` secara default melalui `createDefaultConnectors` (`aggregators/index.js`); test dapat menginjeksi `connectors` palsu atau `{}` untuk menonaktifkan konektor platform. `createRuntime` juga menyajikan build frontend dari `staticDir` (default `DEFAULT_STATIC_DIR = client/dist`); static serving hanya aktif bila folder tersebut berisi `index.html`, dan test dapat menonaktifkannya dengan `staticDir: null` atau mengarahkannya ke folder fixture sementara.
   * REST route tidak mengubah state lelang; ia hanya membaca atau mengubah blacklist melalui repository lalu broadcast `blacklist:update`.
3. **Zero-Race Condition & Persistensi:**
   * Seluruh mutasi harga tertinggi, undo, kick, BIN, timer, dan anti-sniping **hanya** melalui method `stateManager.js`.
   * Di dalam satu method state manager: baca state → validasi → ubah state → persist ke SQLite → emit event, semuanya sinkron tanpa `await` di tengah proses.
   * Timer hanya satu per lelang; `clearInterval` wajib saat pause, terminal, start baru, dan shutdown.
4. **Kontrak Event & Error:**
   * Gunakan nama event, payload, reason code, dan ack (`{ ok: true }` / `{ ok: false, error: { code, message } }`) persis seperti ARCHITECTURE §4.
   * Urutan emit harus deterministik (`state:update` → event turunan) agar mudah diuji.
5. **Error Handling & Memory Safety:**
   * Tangkap semua error koneksi platform pihak ketiga di dalam aggregator (status `ERROR`, konektor lain tetap jalan, server tidak crash).
   * Bersihkan semua `setInterval`, `setTimeout`, dan listener socket saat komponen unmount, konektor dimatikan, atau server shutdown.
6. **OBS Overlay Compliance:**
   * `/overlay` wajib `background: transparent` dan `overflow: hidden` tanpa scrollbar; jangan menampilkan elemen dashboard-only.
   * Overlay harus pulih dari snapshot `state:update` saat connect/reconnect dan mengabaikan event milik dashboard.

---

## 5. Strategi Testing

* Unit test untuk logika murni, state manager, repository, dan aggregator/simulator; tidak boleh membuka port jaringan. Test repository memakai `createDatabase({ dbPath: ':memory:' })` (kecuali test persistensi file yang memakai folder temp dan wajib dibersihkan); test state manager memakai repository palsu/in-memory.
* Test integrasi HTTP/Socket.io (`api.test.js`, `server.test.js`, `e2e.test.js`) boleh membuka port loopback ephemeral (`127.0.0.1:0`) dan wajib menutup server, klien Socket.io, serta DB/temp file di cleanup. Gunakan factory `createMultiBidServer`/`createRuntime`/`startServer` dari `server/src/index.js`; jangan mengimpor `index.js` dengan asumsi server auto-start (auto-start hanya saat file dieksekusi langsung).
* `e2e.test.js` menguji simulasi penuh lintas platform (`IDLE` → `LIVE` → bid → anti-sniping → `UNDO` → manual bid → `KICK` → `SOLD` BIN → fallback #2 → Export CSV + verifikasi baris `auctions`/`bids`/`blacklist`) dan jalur negatif (timer habis/`STOP` tanpa bid → `CANCELLED`, bid setelah `SOLD`/`PAUSED`/`CANCELLED` ditolak + `bid:rejected` ke dashboard, Overlay bersih) memakai runtime nyata dengan SQLite file temp, klien Socket.io nyata, dan manual clock untuk timer deterministik.
* `server.test.js` juga menguji static serving production dengan folder fixture sementara: `/` → `302 /dashboard`, `/dashboard`/`/overlay`/SPA fallback → `index.html`, aset statis, `/api/*` & aset hilang → `404` JSON, serta `staticDir: null`/tanpa `index.html` → static nonaktif.
* `stateManager.test.js` memakai fake timers (`vi.useFakeTimers()`) dan factory `createStateManager({ repository, now, timers })` agar setiap test terisolasi; jangan bergantung pada singleton untuk test.
* Test konektor (`connectors.test.js`) tidak boleh memanggil jaringan atau library asli: suntikkan factory palsu (`createClient`, `createInnertube`, `createConnection`), `timers` manual untuk backoff, `now` tetap, dan klien EventEmitter palsu. Verifikasi transisi `CONNECTING`/`CONNECTED`/`DISCONNECTED`/`ERROR`, normalisasi pesan + timestamp server, retry backoff (termasuk batas maksimum), isolasi error, serta pelepasan listener/timer saat `disconnect()`/ganti target.
* Wajib ada test untuk batas (*boundary*): `remainingMs` tepat di threshold anti-sniping, `amount` tepat di `minNextBid`, tepat di batas anti-typo, dan BIN yang melewati anti-typo.
* Skenario wajib: dua bid berurutan cepat (tidak ada race), BIN via nominal & keyword, undo beberapa kali termasuk penawar yang sama, fallback `SOLD` → #2 → `CANCELLED`, kick menghapus semua bid + blacklist, `PAUSE`/`RESUME`/`RESET TIMER`, timer habis tanpa bid → `CANCELLED`.
* Test frontend (`npm --prefix client test`, Vitest + jsdom + Testing Library) tidak membuka koneksi jaringan: mock hook `useSocket` atau suntikkan `socketFactory` palsu, dan stub `fetch` untuk REST `/api/blacklist`, `/api/auctions/history`, & `/api/health`. Gunakan fake timers untuk timer transien Overlay (toast bid, indikator anti-sniping) dan pastikan cleanup timer/listener diuji.
* Setiap bug yang diperbaiki harus disertai test regresi.

---

## 6. Perintah Terminal (Build, Dev, Test)

```bash
# 1. Instalasi dependensi (root, server, dan client)
npm install
npm --prefix server install
npm --prefix client install

# 2. Menjalankan mode development (backend :3000 + Vite :5173 bersamaan)
npm run dev
# atau terpisah:
npm --prefix server run dev
npm --prefix client run dev

# 3. Menjalankan unit test (Vitest pada backend & frontend)
npm --prefix server test
npm --prefix client test

# 4. Menjalankan build production frontend
npm --prefix client run build

# 5. Menjalankan server production (API + static build React di http://localhost:3000 — static serving Fase 6)
npm --prefix server start
```

* Mode dev: buka `http://localhost:5173/dashboard` dan `http://localhost:5173/overlay` (Vite mem-proxy `/api` & `/socket.io` ke `:3000`).
* Mode production: buka `http://localhost:3000/dashboard` dan `http://localhost:3000/overlay`.

---

## 7. Konfigurasi Environment (opsional)

| Variabel | Default | Keterangan |
| :--- | :--- | :--- |
| `PORT` | `3000` | Port backend. |
| `HOST` | `127.0.0.1` | Bind address; pertahankan localhost untuk MVP. |
| `DB_PATH` | `server/data/multibid.db` | Lokasi file SQLite. |
| `TWITCH_USERNAME` / `TWITCH_OAUTH` | – | Kredensial opsional `tmi.js` (dibaca `createRuntime`/`createDefaultConnectors`). Bila salah satu kosong, konektor Twitch membaca chat secara anonim (`justinfan*`). |

---

## 8. Definition of Done

Sebuah tugas boleh ditandai `[x]` di TASKS hanya jika:
- [ ] Perilaku & nama kontrak (event, payload, endpoint, kolom DB, reason code) sesuai ARCHITECTURE dan PRD.
- [ ] Test relevan ditambahkan/diperbarui dan `npm --prefix server test` lulus 100%.
- [ ] Tidak ada `setInterval`, timer, listener socket, atau konektor yang bocor saat unmount/stop/shutdown.
- [ ] `npm --prefix client run build` sukses bila menyentuh frontend.
- [ ] Tidak ada error di console browser/server saat alur utama dijalankan.
- [ ] Dokumen (ARCHITECTURE/PRD/TASKS) diperbarui bila ada perubahan kontrak, dan checklist ditandai.
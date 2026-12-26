# ARCHITECTURE.md — MultiBid Live System Architecture

Dokumen ini adalah **kontrak teknis** MultiBid Live. Kebutuhan produk di `product_requirements_document.md` (PRD), urutan pengerjaan di `checklist_pengerjaan_proyek.md` (TASKS). Jika kontrak berubah, perbarui dokumen ini beserta test-nya.

---

## 1. Diagram Alur Data (High-Level)

```text
[YouTube]   [TikTok]   [Twitch]   [Simulator]
    │          │          │            │
    └──────────┴────┬─────┴────────────┘
                    ▼
          [Chat Aggregator]
     (Normalisasi + Server Timestamp)
                    │
                    ▼
             [Bid Parser]
   (parseBid → validateBid, pure function)
                    │
                    ▼
            [State Manager] ◄────── [Host Dashboard]
     (Atomic Update, Timer, Anti-Sniping)   (Kontrol via REST/WS)
                    │
          ┌─────────┴──────────┐
          ▼                    ▼
   [SQLite Repository]   [Socket.io Broadcast]
   (auctions, bids,        ├── room dashboard → /dashboard
    blacklist)             └── room overlay   → /overlay (OBS)
```

**Prinsip utama:**
- Semua mutasi state lelang (bid, undo, kick, timer, anti-sniping, transisi status) **hanya** lewat `stateManager.js`, sinkron dalam single event loop Node.js.
- `bidParser.js` *pure*: tanpa akses database, socket, atau timer.
- Komentar simulator masuk pipeline yang sama dengan komentar asli (dipalsukan sebagai `youtube`, `tiktok`, atau `twitch`).
- REST API hanya untuk health, riwayat/export, dan blacklist; aksi lelang sepenuhnya via Socket.io.

---

## 2. Desain Skema Database (SQLite)

Default file: `server/data/multibid.db` (env `DB_PATH`). Koneksi `better-sqlite3` dengan `PRAGMA journal_mode = WAL` dan `PRAGMA foreign_keys = ON`. Semua nominal uang `INTEGER` rupiah; semua timestamp Unix ms.

```sql
CREATE TABLE IF NOT EXISTS auctions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_name TEXT NOT NULL,
    open_bid INTEGER NOT NULL,
    bid_increment INTEGER NOT NULL,
    bin_price INTEGER NULL,
    duration_seconds INTEGER NOT NULL,
    allow_plain_number INTEGER NOT NULL DEFAULT 1,       -- 1 = angka polos diterima
    plain_number_multiplier INTEGER NOT NULL DEFAULT 1000, -- 1 | 1000
    anti_typo_cap_multiplier INTEGER NOT NULL DEFAULT 10,  -- 0 = nonaktif
    anti_snipe_threshold_sec INTEGER NOT NULL DEFAULT 10,  -- 0 = nonaktif
    anti_snipe_extend_sec INTEGER NOT NULL DEFAULT 15,
    status TEXT NOT NULL DEFAULT 'IDLE'
        CHECK (status IN ('IDLE','LIVE','PAUSED','SOLD','CANCELLED')),
    final_price INTEGER NULL,
    winner_username TEXT NULL,
    winner_display_name TEXT NULL,
    winner_platform TEXT NULL,
    end_reason TEXT NULL, -- SOLD: TIMER|BIN|HOST_STOP|FALLBACK
                          -- CANCELLED: NO_BIDS|HOST_STOP|FALLBACK_EXHAUSTED|SERVER_RESTART
    started_at INTEGER NULL,
    ended_at INTEGER NULL
);

CREATE TABLE IF NOT EXISTS bids (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    auction_id INTEGER NOT NULL,
    platform TEXT NOT NULL
        CHECK (platform IN ('youtube','tiktok','twitch','manual')),
    username TEXT NOT NULL,              -- lowercase, tanpa '@'
    display_name TEXT NOT NULL,
    amount INTEGER NOT NULL,
    raw_message TEXT NOT NULL,
    is_valid INTEGER NOT NULL DEFAULT 1
        CHECK (is_valid IN (0,1)),       -- 0 = dibatalkan (undo/kick/fallback)
    server_timestamp INTEGER NOT NULL,
    FOREIGN KEY (auction_id) REFERENCES auctions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bids_auction_valid
    ON bids(auction_id, is_valid, amount DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_auctions_started_at
    ON auctions(started_at DESC);

CREATE TABLE IF NOT EXISTS blacklist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL
        CHECK (platform IN ('youtube','tiktok','twitch','manual')),
    username TEXT NOT NULL,
    reason TEXT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(platform, username)
);
```

**Catatan persistensi:**
- Baris `auctions` dibuat saat `auction:start` dengan status `LIVE`; status `IDLE` hanya ada di memori (belum ada baris DB).
- Setiap transisi status dan hasil akhir (`status`, `final_price`, `winner_*`, `end_reason`, `started_at`, `ended_at`) langsung di-update ke DB.
- `is_valid = 0` dipakai untuk undo, kick, dan fallback pemenang. Bid valid tertinggi = `amount` terbesar dengan `is_valid = 1` (karena setiap bid valid selalu strictly increasing).
- Saat startup, baris yang masih `LIVE`/`PAUSED` (sisa crash) diubah menjadi `CANCELLED` dengan `end_reason = 'SERVER_RESTART'` dan `ended_at = now`.
- Identitas penawar = pasangan `(platform, username)`.

---

## 3. Struktur State & Payload Data

### A. Normalized Chat Message (output `aggregators/*`)
```json
{
  "id": "msg_1734812760000_abc12",
  "platform": "tiktok",
  "username": "budi_santoso",
  "displayName": "Budi Santoso",
  "message": "!bid 150k",
  "timestamp": 1734812760000
}
```
`id` unik (`msg_<ms>_<acak>`), `username` lowercase tanpa `@`, `timestamp` = server timestamp saat pesan diterima, `message` = teks asli.

### B. Active Auction State (`state:update`, objek lengkap setiap saat)
```json
{
  "auctionId": 12,
  "status": "LIVE",
  "itemName": "Mechanical Keyboard Custom 65%",
  "openBid": 100000,
  "bidIncrement": 10000,
  "binPrice": 500000,
  "durationSeconds": 180,
  "allowPlainNumber": true,
  "plainNumberMultiplier": 1000,
  "antiTypoCapMultiplier": 10,
  "antiSnipeThresholdSec": 10,
  "antiSnipeExtendSec": 15,
  "currentHighestBid": 150000,
  "minNextBid": 160000,
  "highestBidder": {
    "username": "budi_santoso",
    "displayName": "Budi Santoso",
    "platform": "tiktok"
  },
  "topBidders": [
    { "username": "budi_santoso", "displayName": "Budi Santoso", "platform": "tiktok", "amount": 150000 },
    { "username": "andi_yt", "displayName": "Andi YT", "platform": "youtube", "amount": 140000 },
    { "username": "citra_tw", "displayName": "Citra", "platform": "twitch", "amount": 120000 }
  ],
  "remainingSeconds": 42,
  "lastExtendedAt": null,
  "startedAt": 1734812700000,
  "endedAt": null
}
```
- Saat `IDLE`: `auctionId` dan seluruh field lelang bernilai `null`/`[]`/`0`; `remainingSeconds = 0`.
- `currentHighestBid` & `highestBidder`: `null` sebelum ada bid valid; saat `SOLD` keduanya = harga akhir & pemenang.
- `minNextBid` = `highest + bidIncrement` (atau `openBid` jika belum ada bid); hanya terisi saat `LIVE`/`PAUSED`, selain itu `null`.
- `topBidders`: maksimal 3 penawar unik per `(platform, username)`, diambil dari bid valid tertinggi masing-masing, urut `amount DESC`.
- `remainingSeconds` = `Math.ceil(remainingMs / 1000)`, dibekukan saat `PAUSED`, `0` saat terminal.

---

## 4. Kontrak REST API & WebSocket

### A. REST API (`/api/*`)
Format error seragam: `{ "error": { "code": "KODE", "message": "penjelasan" } }` dengan HTTP status sesuai (400/404/409/500). Kode error REST: `INVALID_PAYLOAD` (400, termasuk JSON rusak), `NOT_FOUND` (404), `BLACKLIST_DUPLICATE` (409), `INTERNAL_ERROR` (500).

| Method | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Status server, uptime, dan snapshot konektor. |
| `GET` | `/api/auctions/history` | Riwayat lelang (terbaru dulu). Query opsional `?limit=50&offset=0`; `limit` integer 1–200, `offset` integer ≥ 0; query tidak valid → 400 `INVALID_PAYLOAD`. |
| `GET` | `/api/auctions/export` | Download seluruh riwayat lelang sebagai CSV. |
| `GET` | `/api/blacklist` | Daftar blacklist → `{ "blacklist": [ { id, platform, username, reason, createdAt } ] }`. |
| `POST` | `/api/blacklist` | Tambah blacklist `{ platform, username, reason? }` → 201 objek entri `{ id, platform, username, reason, createdAt }`; 400 `INVALID_PAYLOAD`; 409 `BLACKLIST_DUPLICATE` jika duplikat. |
| `DELETE` | `/api/blacklist/:platform/:username` | Hapus blacklist → 200 `{ "ok": true }`; 400 `INVALID_PAYLOAD`; 404 `NOT_FOUND` jika tidak ada. |

**`GET /api/health`**
```json
{
  "status": "ok",
  "timestamp": 1734812760000,
  "uptimeSeconds": 3600,
  "connectors": {
    "youtube": { "enabled": true, "status": "CONNECTED", "targetId": "dQw4w9WgXcQ", "error": null },
    "tiktok": { "enabled": false, "status": "DISCONNECTED", "targetId": null, "error": null },
    "twitch": { "enabled": true, "status": "ERROR", "targetId": "channel", "error": "Timeout" }
  }
}
```
`status` konektor: `CONNECTED | CONNECTING | DISCONNECTED | ERROR`.

**`GET /api/auctions/history`** → array objek (terbaru dulu berdasarkan `startedAt DESC, id DESC`):
```json
{
  "id": 12, "itemName": "Mechanical Keyboard Custom 65%", "status": "SOLD",
  "openBid": 100000, "bidIncrement": 10000, "binPrice": 500000, "durationSeconds": 180,
  "finalPrice": 150000, "winnerUsername": "budi_santoso",
  "winnerDisplayName": "Budi Santoso", "winnerPlatform": "tiktok",
  "endReason": "TIMER", "startedAt": 1734812700000, "endedAt": 1734812760000, "bidCount": 4
}
```
`bidCount` = jumlah bid dengan `is_valid = 1` saat ini.

**`GET /api/auctions/export`** → `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="multibid-history-<YYYYMMDD-HHmmss>.csv"`. Satu baris per lelang, urutan sama dengan history, kolom:
`ID,Nama Item,Status,Pemenang,Username Pemenang,Platform,Harga Awal,Harga Akhir,Alasan Selesai,Waktu Mulai,Waktu Selesai`.
Nilai kosong untuk field `null`; waktu format ISO 8601 (`new Date(ms).toISOString()`); escaping kutip ganda/komma/baris baru sesuai standar CSV. Generator CSV native Node.js. Setiap perubahan blacklist via REST (`POST`/`DELETE`) mem-broadcast `blacklist:update` ke room `dashboard`.

### B. WebSocket (Socket.io)

**Koneksi & room:** client mengirim `auth: { role: 'dashboard' | 'overlay' }` (default `dashboard`). Server memasukkan socket ke room sesuai role. Saat connect, server langsung mengirim `state:update`; khusus `dashboard` juga mengirim `connector:status` untuk tiap platform dan `blacklist:update`.

**Acknowledgement:** setiap event Client → Server memakai ack callback: `{ ok: true, ... }` atau `{ ok: false, error: { code, message } }`. Kode error: `INVALID_PAYLOAD`, `INVALID_STATE`, `NO_BID_TO_UNDO`, `CONNECTOR_ERROR`, `INTERNAL_ERROR`.

**Client → Server (aksi Host Dashboard):**

| Event | Payload | Aturan |
| :--- | :--- | :--- |
| `auction:start` | `{ itemName, openBid, bidIncrement, durationSeconds, binPrice?, allowPlainNumber?, plainNumberMultiplier?, antiTypoCapMultiplier?, antiSnipeThresholdSec?, antiSnipeExtendSec? }` | Hanya dari status `IDLE`/`SOLD`/`CANCELLED`. Field opsional memakai default (lihat §5.1). |
| `auction:pause` | – | Hanya `LIVE`. Timer dibekukan. |
| `auction:resume` | – | Hanya `PAUSED`. |
| `auction:stop` | – | Hanya `LIVE`/`PAUSED`. Ada bid → `SOLD` (`HOST_STOP`); tanpa bid → `CANCELLED` (`HOST_STOP`). |
| `auction:reset_timer` | `{ durationSeconds? }` | Hanya `LIVE`/`PAUSED`. Default = `durationSeconds` lelang; integer 1–86400. |
| `auction:undo_bid` | – | Hanya `LIVE`/`PAUSED`/`SOLD`. Batalkan bid valid tertinggi; error `NO_BID_TO_UNDO` jika tidak ada. |
| `auction:kick_bidder` | `{ platform, username, reason? }` | Hanya `LIVE`/`PAUSED`/`SOLD`. Tambah ke blacklist + batalkan **semua** bid valid user tsb di lelang aktif, lalu hitung ulang pemenang/leaderboard. |
| `auction:manual_bid` | `{ displayName, amount, username? }` | Hanya `LIVE`. `platform = 'manual'`; `username` default = `displayName` lowercase, spasi → `_`. |
| `connector:toggle` | `{ platform, targetId, enabled }` | `platform ∈ youtube|tiktok|twitch`; `enabled` boolean; `targetId` wajib (string non-kosong) saat `enabled: true`. Konektor belum tersedia → `CONNECTOR_ERROR`. Status dikirim via `connector:status`. |
| `simulator:send` | `{ message, platform?, username?, displayName? }` | `message` wajib. Field lain diacak jika kosong; `platform` default acak dari youtube/tiktok/twitch. |

**Server → Client (broadcast):**

| Event | Room | Payload & efek |
| :--- | :--- | :--- |
| `state:update` | semua | Objek *Active Auction State* lengkap. Dikirim saat connect dan setiap mutasi state. |
| `bid:accepted` | semua | `{ auctionId, bid: { id, platform, username, displayName, amount, rawMessage, serverTimestamp }, isBin, currentHighestBid, remainingSeconds }`. Trigger animasi harga naik & SFX. |
| `bid:rejected` | dashboard | `{ platform, username, displayName, message, reason, serverTimestamp }`. `reason ∈ INVALID_FORMAT | AUCTION_NOT_LIVE | BLACKLISTED | BIN_NOT_AVAILABLE | BID_TOO_LOW | ANTI_TYPO_CAP`. |
| `timer:tick` | semua | `{ auctionId, remainingSeconds, status: 'LIVE' }`, tiap 1 detik selama `LIVE` (tidak dikirim saat `PAUSED`). |
| `timer:extended` | semua | `{ auctionId, addedSeconds, remainingSeconds, lastExtendedAt }`. Trigger animasi anti-sniping. |
| `auction:sold` | semua | `{ auctionId, itemName, winner: { username, displayName, platform }, finalPrice, reason: 'TIMER'|'BIN'|'HOST_STOP'|'FALLBACK', endedAt }`. Trigger layar pemenang, confetti, SFX. |
| `auction:cancelled` | semua | `{ auctionId, reason: 'NO_BIDS'|'HOST_STOP'|'FALLBACK_EXHAUSTED', endedAt }`. Overlay menghapus layar pemenang. |
| `connector:status` | dashboard | `{ platform, enabled, status: 'CONNECTED'|'CONNECTING'|'DISCONNECTED'|'ERROR', targetId, error }`. |
| `blacklist:update` | dashboard | `{ blacklist: [ { id, platform, username, reason, createdAt } ] }`. Dikirim setelah perubahan via REST maupun `auction:kick_bidder`. |

**Urutan emit yang deterministik:**
- Bid valid: `state:update` → `bid:accepted` → (`timer:extended` bila terkena anti-sniping) → `auction:sold` (bila BIN). BIN tidak memicu anti-sniping.
- Timer habis: `state:update` → `auction:sold` (`TIMER`) atau `auction:cancelled` (`NO_BIDS`).
- Undo/kick saat `SOLD`: `state:update` → `auction:sold` (`FALLBACK`) atau `auction:cancelled` (`FALLBACK_EXHAUSTED`).

---

## 5. Aturan Engine Lelang

### 5.1 Konfigurasi Lelang & Validasi `auction:start`

| Field | Default | Nilai valid |
| :--- | :--- | :--- |
| `itemName` | – | string non-kosong (setelah trim), maks. 120 karakter |
| `openBid` | – | integer ≥ 1 |
| `bidIncrement` | – | integer ≥ 1 |
| `durationSeconds` | – | integer 1–86400 |
| `binPrice` | `null` | `null` atau integer > `openBid` |
| `allowPlainNumber` | `true` | boolean |
| `plainNumberMultiplier` | `1000` | `1` atau `1000` |
| `antiTypoCapMultiplier` | `10` | integer ≥ 0 (0 = nonaktif) |
| `antiSnipeThresholdSec` | `10` | integer ≥ 0 (0 = nonaktif) |
| `antiSnipeExtendSec` | `15` | integer ≥ 0 |

### 5.2 Parsing (`parseBid(message, parserConfig)` — pure)
```js
// Output:
{ isBid: false }
// atau
{ isBid: true, kind: 'AMOUNT' | 'BIN', amount: number | null, error: 'INVALID_FORMAT' | null }
```
- Input di-trim; perintah dan suffix **case-insensitive**. Seluruh pesan harus cocok dengan pola (tidak ada token tambahan).
- Prefix perintah: `!bid`, `bid`, `ob` (wajib diikuti spasi). Tanpa prefix hanya diproses bila `allowPlainNumber = true`.
- Kata kunci BIN: `BIN` atau `!bin` (seluruh pesan), atau token nilai `bin` setelah prefix perintah. `amount = null`.
- Token angka: `^(\d+(?:[.,]\d+)?)\s*(k|rb|ribu|jt|juta)?$`.
  - Dengan suffix: `k`/`rb`/`ribu` = ×1.000; `jt`/`juta` = ×1.000.000; desimal boleh `.` atau `,`; hasil dibulatkan `Math.round`.
  - Tanpa suffix: hanya digit (`^\d+$`). Jika `plainNumberMultiplier = 1000` dan nilai < 1000 → ×1000; jika ≥ 1000 → nominal apa adanya. Dengan `plainNumberMultiplier = 1` → selalu nominal apa adanya.
  - Hasil wajib integer positif yang aman (`Number.isSafeInteger`), jika tidak → `INVALID_FORMAT`.
- Pesan yang bukan niat bid (mis. `"mantap bos"`, atau angka polos saat `allowPlainNumber = false`) → `{ isBid: false }` dan **tidak** masuk log rejected. Pesan berprefix tapi salah format (mis. `"!bid abc"`) → `{ isBid: true, kind: 'AMOUNT', amount: null, error: 'INVALID_FORMAT' }`.

| Contoh input | Hasil (default: multiplier 1000, allowPlainNumber true) |
| :--- | :--- |
| `!bid 50k` | AMOUNT 50000 |
| `50rb`, `50 ribu` | AMOUNT 50000 |
| `1.5jt`, `1,5jt` | AMOUNT 1500000 |
| `!bid 50000` | AMOUNT 50000 |
| `150`, `bid 150`, `ob 100` | AMOUNT 150000 / 150000 / 100000 |
| `BIN`, `!bin`, `!bid bin` | BIN (`amount: null`) |
| `"!bid abc"`, `"!bid 1.5"` | `error: 'INVALID_FORMAT'` |
| `"mantap bos"` | `isBid: false` |

### 5.3 Validasi (`validateBid({ parsed, state, isBlacklisted })` — pure)
Dievaluasi berurutan; reason pertama yang gagal dipakai:

1. `parsed.error` → `INVALID_FORMAT`.
2. `state.status !== 'LIVE'` (termasuk `PAUSED`) → `AUCTION_NOT_LIVE`.
3. `isBlacklisted` → `BLACKLISTED`.
4. **BIN:** jika `parsed.kind === 'BIN'`: `state.binPrice == null` → `BIN_NOT_AVAILABLE`; selain itu accept sebagai BIN dengan `effectiveAmount = state.binPrice`. Jika `parsed.kind === 'AMOUNT'` dan `state.binPrice != null` dan `amount >= state.binPrice` → accept sebagai BIN dengan `effectiveAmount = state.binPrice`. Pemeriksaan BIN dilakukan **sebelum** minimum bid & anti-typo cap.
5. **Minimum bid:** `minNextBid = highest ? highest + bidIncrement : openBid`. `amount < minNextBid` → `BID_TOO_LOW`.
6. **Anti-typo cap:** `reference = highest ?? openBid`; jika `antiTypoCapMultiplier > 0` dan `amount > reference + antiTypoCapMultiplier * bidIncrement` → `ANTI_TYPO_CAP`.
7. Accept sebagai AMOUNT dengan `effectiveAmount = amount`.

Bid yang disimpan ke DB dan dikirim di `bid:accepted.bid.amount` selalu memakai `effectiveAmount` (untuk BIN = `binPrice`), sedangkan `rawMessage` menyimpan teks asli.

**Manual bid** (`auction:manual_bid`) memakai validasi terpisah: status harus `LIVE`, `amount` integer ≥ 1, harus memenuhi `minNextBid`, dan `amount >= binPrice` memicu BIN. Manual bid **melewati** cek blacklist dan anti-typo cap; anti-sniping tetap berlaku bila bukan BIN. `raw_message = "manual:<amount>"`.

### 5.4 Anti-Sniping
Setelah bid non-BIN diterima: jika `antiSnipeThresholdSec > 0`, `antiSnipeExtendSec > 0`, dan `0 < remainingMs < antiSnipeThresholdSec * 1000`, maka `remainingMs += antiSnipeExtendSec * 1000`, `lastExtendedAt = now`, emit `timer:extended`. Perpanjangan dapat terjadi berulang pada setiap bid valid di dalam jendela. Undo/kick tidak membatalkan perpanjangan yang sudah terjadi.

### 5.5 Transisi Status

```text
IDLE ──start──► LIVE ◄──resume── PAUSED
                 │  └──pause──►  │
                 │               │
                 ├── timer habis / BIN / stop (ada bid) / undo habis ──► SOLD
                 └── timer habis / stop (tanpa bid) ───────────────────► CANCELLED

SOLD ──undo/kick pemenang (masih ada bid lain)──► SOLD (fallback ke #2)
SOLD ──undo/kick pemenang (tidak ada bid lain)──► CANCELLED
IDLE / SOLD / CANCELLED ──start──► LIVE (lelang baru, riwayat lama tetap)
```

- `start` ditolak (`INVALID_STATE`) bila status `LIVE`/`PAUSED`.
- `SOLD`: `currentHighestBid` = `finalPrice`, `highestBidder` = pemenang, `endedAt` terisi; emit `auction:sold`.
- `CANCELLED`: `currentHighestBid`/`highestBidder` = `null`, `finalPrice`/winner DB = `NULL`, `endedAt` terisi; emit `auction:cancelled`.
- Hanya ada satu timer aktif per lelang; timer dibersihkan saat pause, terminal, start baru, dan shutdown. Tick berjalan hanya saat `LIVE`.
- Saat `PAUSED`, sisa waktu dibekukan. `reset_timer` menetapkan sisa waktu ke nilai baru tanpa mengubah `durationSeconds` lelang dan tanpa memicu anti-sniping.

### 5.6 Leaderboard & Undo

- **Top 3:** maksimal 3 penawar unik `(platform, username)` dengan bid valid tertinggi masing-masing, urut `amount DESC`.
- **`undoHighestBid()`:** cari bid valid dengan `amount` tertinggi (ekuivalen `id` terbesar), set `is_valid = 0` di DB. Lalu hitung ulang pemenang & Top 3 dari bid valid tersisa.
  - `LIVE`/`PAUSED`: state tetap, pemenang sementara mundur ke bid tertinggi berikutnya (bisa penawar yang sama bila ia punya bid lebih rendah); bila tidak ada bid tersisa, `currentHighestBid`/`highestBidder` = `null`. Timer tidak berubah.
  - `SOLD`: pemenang turun ke penawar tertinggi berikutnya, status tetap `SOLD`, DB (`final_price`, `winner_*`, `ended_at`, `end_reason = 'FALLBACK'`) di-update, emit `auction:sold` dengan `reason: 'FALLBACK'`. Bila tidak ada bid tersisa → `CANCELLED` (`FALLBACK_EXHAUSTED`), emit `auction:cancelled`.
- **`kickBidder()`:** tambahkan `(platform, username)` ke blacklist (upsert; `reason` opsional) lalu set `is_valid = 0` untuk semua bid user tersebut di lelang aktif. Hitung ulang pemenang/leaderboard dengan aturan fallback yang sama seperti undo. Bila pemenang `SOLD` terkena kick, pemenang berpindah ke penawar tertinggi berikutnya. Selalu emit `blacklist:update`.

---

## 6. Konektor Platform

Semua konektor mewarisi `BaseAggregator` (`server/src/aggregators/base.js`):

```js
class BaseAggregator extends EventEmitter {
  async connect(targetId) {}   // mulai koneksi; tidak boleh melempar error ke server
  async disconnect() {}        // hentikan koneksi & bersihkan listener/timer
  getStatus() {}               // { platform, enabled, status, targetId, error }
  // Helper subclass: _markConnecting(targetId), _markConnected(), _markError(err),
  // _markDisconnected(), createMessage(chat), _emitMessage(chat)
}
// Event: 'message' (NormalizedChatMessage) dan 'status' (objek status di atas)
```

Helper `createNormalizedChatMessage` (di `base.js`) membentuk `{ id: 'msg_<ms>_<acak>', platform, username, displayName, message, timestamp }`; `username` lowercase tanpa `@`, `timestamp` = jam server. Input tidak valid melempar `AggregatorError` dengan `code = 'INVALID_PAYLOAD'`. `Simulator` (`simulator.js`) adalah `EventEmitter` terpisah dengan `send(payload)` dan `sendRandom(overrides?)` yang memakai helper yang sama dan mengeluarkan event `message` ke pipeline chat.

| Platform | Library | Format `targetId` |
| :--- | :--- | :--- |
| YouTube | `youtubei.js` | Video ID/URL live, atau username/@handle channel (`@SkyNews`, `SkyNews`, `youtube.com/@SkyNews/live`) |
| TikTok | `tiktok-live-connector` | Username tanpa `@` |
| Twitch | `tmi.js` | Nama channel tanpa `#` |
| Simulator | internal | – (tidak pernah `enabled`; hanya mengirim pesan lewat pipeline) |

- Error koneksi ditangkap di dalam aggregator → status `ERROR` + `error` message; konektor lain dan server tetap berjalan. Saat `connect` → `CONNECTING`, sukses → `CONNECTED`, toggle off → `DISCONNECTED`.
- `connector:toggle` divalidasi lalu dijalankan asinkron; ack `{ ok: true }` diberikan setelah proses dimulai, perubahan status dikirim via `connector:status`.
- Simulator (`simulator.js`) menghasilkan pesan normal palsu untuk `youtube`/`tiktok`/`twitch` (username & displayName acak, pesan bid acak atau sesuai input host) dan memasukkannya ke pipeline yang sama dengan memakai server timestamp saat itu juga.

**Detail implementasi konektor (Fase 5):**

- **Normalisasi `targetId`** (`connectorUtils.js`): Twitch → nama channel lowercase tanpa `#` (1–25 karakter `[a-z0-9_]`); TikTok → username lowercase tanpa `@` (1–24 karakter `[a-z0-9._]`); YouTube menerima:
  - **Username/@handle channel** → dinormalisasi lowercase dengan awalan `@` (`@SkyNews`/`SkyNews`/`  @@Budi_88 ` → `@skynews`/`@skynews`/`@budi_88`). Format: 3–30 karakter `[A-Za-z0-9._-]` (huruf, angka, titik, underscore, hyphen). URL `youtube.com/@NamaChannel[/live|/streams|/featured|...]` (termasuk host `m.`/`www.`) juga dikenali sebagai handle `@namachannel`.
  - **Video ID 11 karakter** dari input langsung atau URL `watch?v=...`, `youtu.be/...`, `/live/...`, `/shorts/...`, `/embed/...` (host `youtube.com`/`youtube-nocookie.com`).
  - Ambiguitas: token 11 karakter `[A-Za-z0-9_-]` tanpa `@` selalu dianggap Video ID; awali dengan `@` untuk memaksa handle 11 karakter. Handle 11 karakter yang mengandung titik otomatis dikenali sebagai handle.
  - Target tidak valid (mis. `ab`, `@bad handle`, URL non-YouTube, bukan URL) → langsung `ERROR` dengan pesan validasi `Target YouTube ...`, tanpa membuat client dan tanpa retry.
- **Twitch (`twitch.js`, `tmi.js`)**: `tmi.js` Client dengan channel = target dan `connection.reconnect = false`; mode baca anonim (`justinfan*`) dipakai bila kredensial tidak lengkap. Kredensial opsional dibaca dari env `TWITCH_USERNAME` + `TWITCH_OAUTH` (keduanya wajib ada agar dipakai; `TWITCH_OAUTH` boleh berawalan `oauth:`). Event `connected`/`disconnected`/`message` (`tags.id` → `id: twitch_<id>`, `tags.username`, `tags['display-name']`, `message`); pesan milik bot (`self = true`) diabaikan.
- **YouTube (`youtube.js`, `youtubei.js`)**: `Innertube.create({ retrieve_player: false })` → (bila target `@handle`) resolusi Video ID live → `getInfo(videoId)` → `getLiveChat()`. Koneksi dianggap `CONNECTED` saat event `start` live chat; `chat-update` dengan `AddChatItemAction` bertipe `LiveChatTextMessage`/`LiveChatPaidMessage` dinormalisasi (`id: youtube_<id>`, `author.name`). Video tidak live (`basic_info.is_live === false`), live chat tidak tersedia, event `error`, atau event `end` → `ERROR` + retry.
  - **Resolusi handle (`@handle` → Video ID live)**: `innertube.resolveURL('https://www.youtube.com/@handle/live')`; bila `payload.videoId` ada → dipakai langsung. Bila yang dikembalikan `payload.browseId` (channel tidak sedang live / tab live) → fallback `innertube.getChannel(browseId).getLiveStreams()` lalu ambil `content_id`/`video_id`/`id` video pertama yang valid (11 karakter) dan verifikasi lewat `getInfo` + `basic_info.is_live !== false`. Error resolusi dengan status 404 → `Channel YouTube @handle tidak ditemukan`; tanpa video live → `Channel YouTube @handle tidak sedang live`. Semua kegagalan tetap melalui `_handleFailure` → `ERROR` + retry backoff. `targetId` pada status tetap `@handle`; resolusi dijalankan ulang setiap percobaan koneksi dan hasil async dibuang bila generation sudah berubah (disconnect/ganti target).
- **TikTok (`tiktok.js`, `tiktok-live-connector`)**: `TikTokLiveConnection(username)`; `connected` → `CONNECTED`; event `chat` dinormalisasi (`user.uniqueId`, `user.nickname`, `comment`/`content`, `common.msgId` → `id: tiktok_<msgId>`). `disconnected`, `streamEnd`, `error`, atau promise `connect()` yang ditolak (mis. user offline) → `ERROR` + retry.
- **Reconnect backoff** (`ReconnectBackoff` di `connectorUtils.js`): exponential `baseDelayMs × factor^(n-1)` dengan default `baseDelayMs = 1000`, `factor = 2`, `maxDelayMs = 30000`; hanya satu timer aktif per konektor (`schedule()` membatalkan timer sebelumnya), direset saat `CONNECTED` dan saat `disconnect()`. Maksimum percobaan tidak dibatasi, delay dibatasi `maxDelayMs`.
- **Cleanup & isolasi**: `disconnect()` menaikkan generation, membatalkan timer retry, melepas semua listener client (`off`/`removeListener`), memanggil `disconnect()`/`stop()` library dengan aman, lalu `_markDisconnected()`. Callback async/event dari generation atau client lama diabaikan, sehingga tidak ada listener/timer bocor dan konektor lain/server tidak terpengaruh.
- **Wiring runtime**: `createRuntime` memakai `createDefaultConnectors({ env, timers, logger })` dari `aggregators/index.js` bila opsi `connectors` tidak diberikan; injeksi `connectors: {}` tetap dihormati (tanpa konektor platform, dipakai di test). `startServer` meneruskan `env` ke `createRuntime`. Factory/testing dapat menyuntikkan `createClient`/`createInnertube`/`createConnection`, `timers`, `now`, dan `reconnect` agar test berjalan tanpa jaringan.
- **Panel Konektor (`client/src/components/dashboard/ConnectorPanel.jsx`)**: tiga kartu platform berisi input target, toggle (`role="switch"`), indikator `Connected/Connecting/Disconnected/Error`, serta pesan error. Sumber status utama `connector:status` via `useSocket`; `GET /api/health` diambil saat socket tersambung sebagai snapshot cadangan (status socket yang lebih baru menang per platform). Toggle mengirim `connector:toggle` (`{ platform, targetId, enabled: true }` atau `{ platform, enabled: false }`).

---

## 7. Port, Static Build & Konfigurasi

| Item | Nilai |
| :--- | :--- |
| Backend | `http://localhost:3000` (bind `127.0.0.1`, env `HOST`, `PORT`) |
| Frontend dev (Vite) | `http://localhost:5173`; proxy `/api` dan `/socket.io` (ws) → backend |
| Production | `client/dist` disajikan backend di port yang sama; `/` redirect `302` ke `/dashboard`; SPA fallback untuk route non-API (GET/HEAD tanpa ekstensi file); `/api/*` dan aset file yang hilang tetap `404` JSON |
| Database | `server/data/multibid.db` (env `DB_PATH`) |
| Auth | Tidak ada di MVP; server bind ke `127.0.0.1` (local-only) |
| Kredensial Twitch (opsional) | `TWITCH_USERNAME` + `TWITCH_OAUTH`; bila salah satu kosong, konektor Twitch membaca chat secara anonim. |

**Static serving (Fase 6):**

- `createMultiBidServer({ staticDir })` menyajikan frontend hanya bila `staticDir` diberikan **dan** `index.html` ada di dalamnya; jika tidak, seluruh route non-API tetap `404` JSON (perilaku test/unit dan mode tanpa build). `createRuntime` memakai `staticDir = DEFAULT_STATIC_DIR` (`client/dist` relatif terhadap `server/src/index.js`); `staticDir: null`/`false` menonaktifkan static serving.
- Urutan middleware: `/api` router → 404 JSON `/api/*` → static production → 404 JSON fallback. Static production terdiri dari `GET /` → redirect `/dashboard`, `express.static(staticDir, { index: false })`, lalu fallback SPA yang hanya melayani `GET`/`HEAD` tanpa ekstensi file (mengembalikan `index.html` dengan `Cache-Control: no-cache`). Permintaan aset berekstensi yang tidak ada dan metode non-GET/HEAD pada route non-API tidak di-fallback ke HTML.
- `startServer` meneruskan seluruh `runtimeOptions` (termasuk `staticDir`) ke `createRuntime`; build `client/dist` yang ada langsung disajikan pada `http://localhost:3000/dashboard` dan `/overlay`.


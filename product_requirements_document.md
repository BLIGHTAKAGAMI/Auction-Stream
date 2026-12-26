# PRD.md — MultiBid Live Product Requirements Document

Dokumen ini mendefinisikan **kebutuhan produk**. Kontrak teknis (skema DB, REST, Socket.io, aturan engine) ada di `arsitektur_sistem_data.md`; urutan pengerjaan di `checklist_pengerjaan_proyek.md`.

## 1. Ringkasan Sistem
* **Nama Produk:** MultiBid Live
* **Jenis:** Aplikasi *local-first / self-hosted* berbasis web untuk mengelola lelang *real-time* dari banyak platform *live streaming*.
* **Masalah yang Diselesaikan:**
  1. Audiens terpecah di YouTube, TikTok, dan Twitch sehingga sulit disatukan dalam satu lelang yang adil.
  2. Perbedaan *delay* video antar platform menyebabkan pencatatan manual rawan salah dan memicu perselisihan.
  3. Penawar iseng (*hit & run*) mengganggu alur siaran jika tidak ada fitur pembatalan cepat.
* **Target Pengguna:** Streamer, *live seller*, dan kreator konten yang melakukan *multistreaming*.

### Indikator Keberhasilan (Success Metrics)
* **Latensi Sistem:** Pembaruan harga tampil di layar OBS dalam `< 1 detik` setelah komentar diterima server.
* **Akurasi Parsing:** `≥ 98%` komentar berformat *bid* terbaca benar tanpa duplikasi atau *race condition*.
* **Stabilitas:** Berjalan lancar di `localhost` selama `4+ jam` siaran tanpa *crash* atau *memory leak*.

---

## 2. User Flow (Alur Pengguna)

### A. Persiapan (Host)
1. Host membuka Dashboard: `http://localhost:5173/dashboard` (mode dev) atau `http://localhost:3000/dashboard` (mode production).
2. Di panel **Konektor**, host memasukkan target platform (YouTube: username/@handle channel dengan atau tanpa `@`, Video ID, atau URL live; TikTok: username; Twitch: nama channel) lalu menyalakan toggle. Status tiap platform tampil: *Connected / Connecting / Disconnected / Error*.
3. Host mengisi form lelang: **Nama Barang**, **Open Bid**, **Bid Increment**, **Durasi Timer (detik)**, dan opsional **BIN**. Tersedia **Pengaturan Lanjutan** (opsional):
   * `allowPlainNumber` (default aktif) dan `plainNumberMultiplier` (default 1000; nilai 1 = nominal penuh).
   * Anti-Typo Cap (default 10× `bidIncrement`; 0 = nonaktif).
   * Anti-Sniping threshold & extension (default 10 detik & 15 detik; 0 = nonaktif).
4. Host menekan **"MULAI LELANG" (`START`)** → status `LIVE`, timer berjalan, dan Overlay OBS menampilkan lelang. `START` hanya bisa saat status `IDLE`, `SOLD`, atau `CANCELLED` (tidak saat `LIVE`/`PAUSED`).

### B. Sesi Lelang Berjalan (Real-Time)
1. Penonton di berbagai platform mengetik tawaran, misal `!bid 150k`, `bid 150`, `150rb`, `ob 100`, atau `BIN`.
2. Sistem menangkap komentar, memberi *server timestamp*, lalu memvalidasi berurutan: status `LIVE` → blacklist → BIN → minimum bid → anti-typo cap. Komentar yang ditolak dicatat di Live Feed beserta alasannya.
3. Jika valid:
   * Harga tertinggi, `minNextBid`, dan pemenang sementara langsung diperbarui.
   * Jika sisa waktu `< threshold` (default 10 detik), timer otomatis bertambah **`+15 detik`** (*Anti-Sniping*).
   * Dashboard dan Overlay OBS menampilkan animasi harga naik + efek suara.
4. Selama lelang host dapat `PAUSE`, `RESUME`, `RESET TIMER`, `UNDO BID`, `KICK` penawar, dan mengirim *manual bid*.

### C. Penutupan & Pasca Lelang
1. Lelang berakhir saat timer mencapai `00:00`, ada penonton memicu **BIN**, atau host menekan **`STOP`**.
2. Jika sudah ada minimal satu bid valid → status **`SOLD`**. Overlay menampilkan nama pemenang, ikon platform, harga akhir, serta efek *confetti* + SFX.
3. Jika berakhir tanpa bid valid (timer habis atau `STOP`) → status **`CANCELLED`**; Overlay menghapus layar lelang/pemenang.
4. Hasil otomatis tersimpan ke SQLite (lelang `SOLD` maupun `CANCELLED`).
5. Jika pemenang batal/kabur, host menekan **"UNDO BID / Fallback ke #2"** saat `SOLD`: bid pemenang dibatalkan, kemenangan berpindah ke penawar tertinggi berikutnya, dan Overlay mengumumkan pemenang baru. Jika tidak ada bid tersisa → `CANCELLED`.
6. Host dapat memulai lelang barang berikutnya; seluruh riwayat lama tetap tersimpan.

---

## 3. Spesifikasi Detail Fitur

### 3.1 Chat Aggregator (Multi-Platform)
* **Toggle Per Platform:** YouTube (`youtubei.js`), TikTok (`tiktok-live-connector`), dan Twitch (`tmi.js`) dapat dinyalakan/dimatikan kapan saja tanpa restart. Gangguan satu platform tidak menjatuhkan server atau platform lain.
* **Normalisasi:** setiap pesan menjadi format seragam `{ id, platform, username, displayName, message, timestamp }` dengan `timestamp` dari server.
* **Mode Simulator:** generator komentar palsu multi-platform (YouTube/TikTok/Twitch) melalui pipeline yang sama, mendukung pengiriman manual dan acak, untuk menguji alur lelang dan overlay tanpa sedang live.

### 3.2 Bid Parser & Smart Rules
* **Dukungan Format Indonesia:** `50000`, `50k`, `50rb`, `1.5jt`, `1,5jt`, `!bid 50k`, `bid 50`, `ob 50`, `BIN`/`!bin`/`!bid bin`.
* **Angka Polos:** jika `allowPlainNumber` aktif, penonton cukup mengetik angka/format bid tanpa prefix. Tanpa suffix, angka `< 1000` dikalikan `plainNumberMultiplier` (default 1000 → `150` = 150.000); angka `≥ 1000` dianggap nominal penuh (`50000` = 50.000). Notasi suffix (`50k`, `1.5jt`) selalu berlaku.
* **Validasi Ketat (berurutan):**
  1. Format bid valid.
  2. Status lelang wajib `LIVE` (bid saat `PAUSED` ditolak).
  3. Pengirim tidak ada di blacklist `(platform, username)`.
  4. **BIN** (lihat di bawah) dievaluasi sebelum minimum bid & anti-typo.
  5. Nominal `≥ minNextBid`, yaitu `openBid` untuk bid pertama atau `currentHighestBid + bidIncrement` untuk berikutnya.
  6. **Anti-Typo Cap:** menolak lonjakan tidak wajar: `amount > reference + 10 × bidIncrement` (default; `reference` = harga tertinggi saat ini atau `openBid` jika belum ada bid). Dapat dinonaktifkan dengan nilai 0.
* **Buy It Now (BIN):** aktif hanya jika `binPrice` diisi. Dipicu oleh nominal `≥ binPrice` atau kata kunci BIN. Harga efektif di-cap ke `binPrice`, lelang langsung `SOLD`, dan pemeriksaan minimum bid, anti-typo, serta anti-sniping dilewati. Kata kunci BIN saat BIN nonaktif ditolak dengan alasan `BIN_NOT_AVAILABLE`.
* **Anti-Sniping:** setiap bid valid (non-BIN) saat sisa waktu `< threshold` (default 10 detik) menambah `+extend` (default 15 detik); dapat berulang; nonaktif jika threshold atau extend = 0.
* **Manual Bid Override:** host dapat memasukkan bid atas nama penonton (`displayName`, `amount`). Wajib status `LIVE` dan memenuhi minimum bid; melewati blacklist & anti-typo cap; BIN dan anti-sniping tetap berlaku.

### 3.3 Host Control Dashboard (`/dashboard`)
* **Form Pengaturan Lelang:** Nama Barang, Open Bid, Bid Increment, Durasi, BIN opsional, serta Pengaturan Lanjutan (allow plain number, multiplier, anti-typo cap, anti-sniping).
* **Kontrol Utama:** `START`, `PAUSE`, `RESUME`, `STOP`, `RESET TIMER`, `UNDO BID` — tombol tidak aktif saat status tidak sesuai.
* **Undo & Kick Bidder:**
  * `UNDO BID`: membatalkan bid valid tertinggi dan mengembalikan pemenang sementara ke penawar sebelumnya (bisa diulang). Saat `SOLD`, berfungsi sebagai *fallback* ke #2.
  * `KICK`: memblacklist penawar dan membatalkan seluruh bid-nya di lelang aktif, lalu menghitung ulang pemenang/fallback.
* **Konektor:** input target + toggle per platform, indikator *Connected / Connecting / Disconnected / Error* beserta pesan error.
* **Simulator Komentar & Manual Bid Override.**
* **Live Feed:** komentar diterima dan ditolak beserta alasan (`INVALID_FORMAT`, `AUCTION_NOT_LIVE`, `BLACKLISTED`, `BIN_NOT_AVAILABLE`, `BID_TOO_LOW`, `ANTI_TYPO_CAP`).
* **Manajemen Blacklist:** tambah/hapus `username` + `platform` + `reason` opsional; daftar ter-update otomatis.
* **Riwayat & Export CSV:** tabel riwayat lelang dan tombol **Export CSV**.

### 3.4 OBS Browser Source Overlay (`/overlay`)
* **Transparan:** `background: transparent`, `overflow: hidden`, tanpa scrollbar; optimal di Browser Source OBS `1920x1080` (16:9).
* **Konten:** nama barang, harga tertinggi, nama penawar + *Platform Badge* (YouTube/TikTok/Twitch/Manual), timer, dan Mini Leaderboard **Top 3 Bidders** unik secara *real-time*.
* **Feedback Visual & Audio:**
  * Animasi transisi saat harga naik + SFX *bid* masuk.
  * Indikator anti-sniping saat timer diperpanjang; timer merah berkedip saat sisa waktu `≤ threshold` (default 10 detik) dan status `LIVE`.
  * Layar pemenang + *confetti* + SFX saat `SOLD`; tampil ulang saat pemenang fallback.
  * Overlay bersih saat `IDLE`/`CANCELLED`; status terbaru tetap benar setelah reconnect (menerima snapshot state saat connect).
* **Audio OBS:** SFX memakai aset lokal; audio Browser Source OBS harus diaktifkan (jika autoplay diblokir, gunakan `--autoplay-policy=no-user-gesture-required`).

### 3.5 Logging & Export
* SQLite menyimpan seluruh sesi lelang (`IDLE` tidak disimpan) dan semua bid valid beserta status pembatalannya (`is_valid`).
* **Export CSV** (satu baris per lelang, terbaru dulu): `ID, Nama Item, Status, Pemenang, Username Pemenang, Platform, Harga Awal, Harga Akhir, Alasan Selesai, Waktu Mulai, Waktu Selesai` (waktu ISO 8601).

### 3.6 Ringkasan Status & Pengakhiran

| Status | Arti |
| :--- | :--- |
| `IDLE` | Belum ada lelang aktif (hanya di memori). |
| `LIVE` | Lelang berjalan; timer berjalan; bid diterima. |
| `PAUSED` | Timer dibekukan; bid ditolak (`AUCTION_NOT_LIVE`). |
| `SOLD` | Selesai dengan pemenang. |
| `CANCELLED` | Selesai tanpa pemenang (tanpa bid, atau fallback habis). |

`SOLD` terjadi karena timer habis dengan bid, BIN, `STOP` dengan bid, atau fallback; `CANCELLED` terjadi karena timer habis/`STOP` tanpa bid atau seluruh bid pemenang dibatalkan. Detail transisi di `arsitektur_sistem_data.md` §5.5.

### 3.7 Non-Functional Requirements & Batasan
* Local-first, satu proses server, tanpa login/autentikasi; bind ke `127.0.0.1`.
* Latensi event bid → overlay `< 1 detik`; UI berbahasa Indonesia; dashboard dioptimalkan untuk desktop.
* Stabil untuk siaran `4+ jam`: listener/timer dibersihkan saat unmount, koneksi putus, atau shutdown; error platform tidak menghentikan server.
* Berjalan di Chrome/Edge modern dan OBS Studio Browser Source.

### 3.8 Di Luar Cakupan (MVP)
Pembayaran otomatis, akun/multi-user, hosting cloud, moderasi chat umum, aplikasi mobile, dan multi-bahasa.

---

## 4. Kriteria Penerimaan
* Semua format bid pada §3.2 dikenali; aturan validasi & urutannya sesuai; unit test *edge case* lulus.
* Bid ganda/bersamaan diproses berurutan tanpa race condition; hanya bid valid tertinggi yang menang.
* Anti-sniping, BIN, undo, fallback #2, kick, dan transisi `SOLD`/`CANCELLED` berjalan sesuai §3.2–3.6 dan tercermin di DB.
* Overlay transparan tanpa scrollbar di OBS 1920x1080, menampilkan Top 3, badge platform, animasi, SFX, dan confetti.
* Export CSV berisi kolom dan data yang benar; riwayat bertahan setelah server restart.
* `npm --prefix server test` lulus 100% dan `npm --prefix client run build` sukses; backend menyajikan frontend build dari port yang sama.

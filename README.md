# MultiBid Live

Multi-platform live auction system supporting YouTube, TikTok, and Twitch chat bids, real-time OBS overlay, customizable currency & item media, and optional host-key authentication.

## Architecture

- **Frontend (`client/`):** React + Vite SPA, deployable on **Vercel**.
- **Backend (`server/`):** Express + Socket.io + live-chat connectors, deployable on **Render Free**.
- **Persistence & Media (`server/sql/supabase_schema.sql`):** **Supabase Free** (500 MB PostgreSQL + 1 GB Storage).
- **Local Fallback:** Without `DATABASE_URL` or Supabase credentials, the server automatically runs offline using SQLite and local uploads in `server/data/uploads`.

## Local Development

```bash
# Install dependencies (if not installed)
npm --prefix server install
npm --prefix client install

# Start backend (SQLite + local uploads, default http://127.0.0.1:3000)
npm --prefix server run dev

# Start frontend (Vite dev proxy at http://localhost:5173)
npm --prefix client run dev
```

### Tests

```bash
npm --prefix server test
npm --prefix client test
```

## Cloud Deployment (Vercel + Render + Supabase)

### 1. Supabase Free (Database & Storage)

1. Create a Supabase project.
2. Open **SQL Editor** and run [`server/sql/supabase_schema.sql`](server/sql/supabase_schema.sql).
3. Go to **Storage** and create a **public** bucket named `multibid-media` (or match your `SUPABASE_STORAGE_BUCKET`).
4. Copy:
   - `DATABASE_URL` (PostgreSQL connection string)
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` (keep strictly on the backend, never in `client/`)

> **Note:** Supabase Free projects automatically pause after **7 days of inactivity**. Resume the project in the Supabase dashboard before going live if it has been idle.

### 2. Render Free (Backend Server)

1. Create a new **Blueprint** service in Render pointing to this repository (`render.yaml` configures `rootDir: server`, `buildCommand: npm install`, `startCommand: npm start`, and `healthCheckPath: /api/health`).
2. Set the environment variables listed in `server/.env.example`:
   - `CORS_ORIGIN`: your Vercel URL(s), comma-separated (e.g. `https://your-app.vercel.app`)
   - `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - `SUPABASE_STORAGE_BUCKET=multibid-media`
   - `HOST_KEY`: optional secret key to protect dashboard controls and write endpoints
   - `TWITCH_USERNAME` / `TWITCH_OAUTH`: optional Twitch credentials

### 3. Vercel (Frontend SPA)

1. Import the repository into Vercel and set the Root Directory to `client`.
2. `client/vercel.json` handles SPA rewrites so `/dashboard` and `/overlay` resolve to `/index.html`.
3. Set `VITE_SERVER_URL` to your Render backend URL (see `client/.env.example`).

## Security Notes

- When `HOST_KEY` is configured:
  - Protected REST endpoints (`/api/blacklist`, `/api/uploads`, `PUT /api/settings`, `/api/auctions/history`, `/api/auctions/export`) require `x-host-key` (CSV export also accepts `?hostKey=`).
  - Dashboard Socket.io connections must pass matching `auth.hostKey`.
  - OBS overlay (`/overlay`) connects with `auth.role = 'overlay'` without a key and is strictly **read-only** (host events are rejected with `UNAUTHORIZED`).
- `GET /api/auctions/export` preserves its 11 columns with raw integer amounts for compatibility.

-- MultiBid Live — Supabase / PostgreSQL Schema
-- Mirrors server/src/db/index.js SQLite schema for cloud persistence.

CREATE TABLE IF NOT EXISTS auctions (
    id BIGSERIAL PRIMARY KEY,
    item_name TEXT NOT NULL,
    item_display_mode TEXT NOT NULL DEFAULT 'text'
        CHECK (item_display_mode IN ('text', 'image_text', 'image_only')),
    item_image_url TEXT NULL,
    currency_type TEXT NOT NULL DEFAULT 'text'
        CHECK (currency_type IN ('text', 'emoji', 'image')),
    currency_value TEXT NOT NULL DEFAULT 'Rp',
    currency_position TEXT NOT NULL DEFAULT 'prefix'
        CHECK (currency_position IN ('prefix', 'suffix')),
    thousand_separator TEXT NOT NULL DEFAULT '.'
        CHECK (thousand_separator IN ('.', ',')),
    open_bid BIGINT NOT NULL,
    bid_increment BIGINT NOT NULL,
    bin_price BIGINT NULL,
    duration_seconds INTEGER NOT NULL,
    allow_plain_number BOOLEAN NOT NULL DEFAULT TRUE,
    plain_number_multiplier INTEGER NOT NULL DEFAULT 1000,
    anti_typo_cap_multiplier INTEGER NOT NULL DEFAULT 10,
    anti_snipe_threshold_sec INTEGER NOT NULL DEFAULT 10,
    anti_snipe_extend_sec INTEGER NOT NULL DEFAULT 15,
    status TEXT NOT NULL DEFAULT 'IDLE'
        CHECK (status IN ('IDLE','LIVE','PAUSED','SOLD','CANCELLED')),
    final_price BIGINT NULL,
    winner_username TEXT NULL,
    winner_display_name TEXT NULL,
    winner_platform TEXT NULL,
    end_reason TEXT NULL,
    started_at BIGINT NULL,
    ended_at BIGINT NULL
);

CREATE TABLE IF NOT EXISTS bids (
    id BIGSERIAL PRIMARY KEY,
    auction_id BIGINT NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    platform TEXT NOT NULL
        CHECK (platform IN ('youtube','tiktok','twitch','manual')),
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    amount BIGINT NOT NULL,
    raw_message TEXT NOT NULL,
    is_valid BOOLEAN NOT NULL DEFAULT TRUE,
    server_timestamp BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bids_auction_valid
    ON bids(auction_id, is_valid, amount DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_auctions_started_at
    ON auctions(started_at DESC);

CREATE TABLE IF NOT EXISTS blacklist (
    id BIGSERIAL PRIMARY KEY,
    platform TEXT NOT NULL
        CHECK (platform IN ('youtube','tiktok','twitch','manual')),
    username TEXT NOT NULL,
    reason TEXT NULL,
    created_at BIGINT NOT NULL,
    UNIQUE(platform, username)
);

CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    language TEXT NOT NULL DEFAULT 'id'
        CHECK (language IN ('id', 'en')),
    currency_type TEXT NOT NULL DEFAULT 'text'
        CHECK (currency_type IN ('text', 'emoji', 'image')),
    currency_value TEXT NOT NULL DEFAULT 'Rp',
    currency_position TEXT NOT NULL DEFAULT 'prefix'
        CHECK (currency_position IN ('prefix', 'suffix')),
    thousand_separator TEXT NOT NULL DEFAULT '.'
        CHECK (thousand_separator IN ('.', ',')),
    overlay_position TEXT NOT NULL DEFAULT 'bottom'
        CHECK (overlay_position IN ('bottom', 'top', 'bottom-left', 'bottom-right')),
    overlay_compact BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at BIGINT NOT NULL
);

INSERT INTO app_settings (id, updated_at)
VALUES (1, (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT)
ON CONFLICT (id) DO NOTHING;

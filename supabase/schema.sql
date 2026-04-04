-- Loyalty Card System — Supabase Schema
-- Run this in Supabase SQL Editor

CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  points     INTEGER NOT NULL DEFAULT 0,
  merchant_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS transactions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points_added INTEGER NOT NULL,
  timestamp    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subscription JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id)
);

-- Index for anti-abuse query (recent transactions per user)
CREATE INDEX IF NOT EXISTS idx_transactions_user_time
  ON transactions(user_id, timestamp DESC);

-- Row Level Security (optional but recommended)
-- Enable if you expose Supabase to the client directly.
-- For this backend-only setup, service key bypasses RLS.

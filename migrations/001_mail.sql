-- Idempotent mail schema for the live D1 database.
-- Safe to run more than once. The Worker also runs CREATE TABLE IF NOT EXISTS on first mail use.

CREATE TABLE IF NOT EXISTS drafts (
  prospect_id TEXT PRIMARY KEY,
  subject TEXT,
  body_en TEXT,
  body_zh TEXT,
  photos TEXT,
  contact_name TEXT,
  contact_email TEXT,
  recipient TEXT,
  version INTEGER DEFAULT 1,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS mail_jobs (
  id TEXT PRIMARY KEY,
  prospect_id TEXT NOT NULL,
  draft_version INTEGER NOT NULL,
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL,
  code TEXT,
  claim_token TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  created_at TEXT NOT NULL,
  claimed_at TEXT,
  reported_at TEXT,
  confirmed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mail_jobs_state ON mail_jobs(state, created_at);
CREATE INDEX IF NOT EXISTS idx_mail_jobs_prospect ON mail_jobs(prospect_id, created_at);

CREATE TABLE IF NOT EXISTS mail_nonces (
  nonce TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

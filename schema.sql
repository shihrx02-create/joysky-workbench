-- 久翔精密海外開發工作台 - D1 Schema

CREATE TABLE IF NOT EXISTS prospects (
  prospect_id TEXT PRIMARY KEY,
  batch_date TEXT,
  original_batch_date TEXT,
  company_legal_name TEXT NOT NULL,
  trading_name TEXT,
  country TEXT,
  website TEXT,
  industry TEXT,
  company_summary_zh TEXT,
  product_name TEXT,
  product_model TEXT,
  product_application_zh TEXT,
  part_name TEXT,
  entry_point_zh TEXT,
  why_fit_zh TEXT,
  confirmed_material TEXT,
  unknowns TEXT,
  product_sources TEXT,      -- JSON array
  photo_sources TEXT,        -- JSON array
  scale TEXT,                -- JSON object
  factory_footprint TEXT,    -- JSON array
  contacts TEXT,             -- JSON array
  dedupe TEXT,               -- JSON object
  research_status TEXT DEFAULT 'qualified',
  delivery_status TEXT DEFAULT 'ready',
  review_status TEXT DEFAULT 'pending',
  review_note TEXT,
  selected_product TEXT,
  selected_contact TEXT,
  last_updated TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_batch_date ON prospects(batch_date);
CREATE INDEX IF NOT EXISTS idx_review_status ON prospects(review_status);
CREATE INDEX IF NOT EXISTS idx_country ON prospects(country);

CREATE TABLE IF NOT EXISTS drafts (
  prospect_id TEXT PRIMARY KEY,
  subject TEXT,
  body_en TEXT,
  body_zh TEXT,
  photos TEXT,               -- JSON
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

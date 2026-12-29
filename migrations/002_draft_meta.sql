-- Adds draft generation metadata. Safe to run more than once only if columns are absent.
-- The Worker also adds these columns automatically on first mail use.

ALTER TABLE drafts ADD COLUMN generated_by TEXT;
ALTER TABLE drafts ADD COLUMN skip_reason TEXT;

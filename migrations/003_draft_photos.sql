-- Draft photo selection and send-job attachment metadata.
-- The Worker also adds these columns automatically on first mail use.

ALTER TABLE drafts ADD COLUMN photo_id TEXT;
ALTER TABLE drafts ADD COLUMN photo_reason TEXT;
ALTER TABLE drafts ADD COLUMN photo_filename TEXT;

ALTER TABLE mail_jobs ADD COLUMN photo_id TEXT;
ALTER TABLE mail_jobs ADD COLUMN photo_filename TEXT;

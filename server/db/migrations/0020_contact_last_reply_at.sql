-- "Ping recruiter": when this recruiter last genuinely replied (not a bulk
-- re-send, not your own mail), so "I followed up" stays cleared until they do.
-- Additive only: one nullable column, no default, no backfill. Existing rows keep NULL.
ALTER TABLE `contacts` ADD COLUMN `last_reply_at` text;

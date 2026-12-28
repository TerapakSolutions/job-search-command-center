-- Auto-archive: how many quiet days before a Saved or Applied role is archived
-- (NULL = off), and, on a role it archived, when and from which stage, so it can
-- be restored. Additive only: nullable columns, no default, no backfill.
ALTER TABLE `users` ADD COLUMN `auto_archive_days` integer;--> statement-breakpoint
ALTER TABLE `applications` ADD COLUMN `auto_archived_at` text;--> statement-breakpoint
ALTER TABLE `applications` ADD COLUMN `auto_archived_from` text;

-- Adds Awards.consecutive_years for the first release that stores how many consecutive years a
-- consec-gold award covers (issue #80, ADR-0014 amended 2026-12-02).
-- Production does not run schema pushes, so run this once, before `make deploy`:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f deploy/production/awards-consecutive-years.sql
-- Taken from `drizzle-kit export` of src/drizzle/schema.ts, which stays authoritative.
-- It writes no data: existing rows keep null, with no backfill.
-- It fails on a rerun by design. An existing column must be inspected, not skipped.

BEGIN;

ALTER TABLE "Awards" ADD COLUMN "consecutive_years" integer;

ALTER TABLE "Awards" ADD CONSTRAINT "Awards_consecutive_years_consec_gold" CHECK ("Awards"."consecutive_years" IS NULL OR ("Awards"."grade" = 'consec-gold' AND "Awards"."consecutive_years" > 0));

COMMIT;

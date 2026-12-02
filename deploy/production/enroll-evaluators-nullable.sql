-- Makes the three Enrolls evaluator ids optional for the release that stops filling them (issue #82).
-- Production does not run schema pushes, so run this once, before `make deploy`:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f deploy/production/enroll-evaluators-nullable.sql
-- src/drizzle/schema.ts stays authoritative. The foreign keys and existing rows are unchanged.
-- A rerun is harmless: DROP NOT NULL on a nullable column does nothing.

BEGIN;

ALTER TABLE "Enrolls" ALTER COLUMN "eval_doh_id" DROP NOT NULL;
ALTER TABLE "Enrolls" ALTER COLUMN "eval_odpc_id" DROP NOT NULL;
ALTER TABLE "Enrolls" ALTER COLUMN "eval_mental_id" DROP NOT NULL;

COMMIT;

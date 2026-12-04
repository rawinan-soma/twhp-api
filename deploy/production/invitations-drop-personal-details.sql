-- Deletes every pending Invitation and drops its name and phone columns, for the first release in
-- which the invited person gives their own details at acceptance (issue #89, ADR-0015 amended
-- 2026-12-04). Pending Invitations are not migrated: the Admin invites those people again.
-- Production does not run schema pushes, so run this once, after deploy/production/invitations.sql
-- and before `make deploy`:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f deploy/production/invitations-drop-personal-details.sql
-- src/drizzle/schema.ts stays authoritative.
-- It fails on a rerun by design. A missing column means an unexpected state that must be
-- inspected, not skipped.

BEGIN;

DELETE FROM "Invitations";

ALTER TABLE "Invitations" DROP COLUMN "first_name";
ALTER TABLE "Invitations" DROP COLUMN "last_name";
ALTER TABLE "Invitations" DROP COLUMN "phone_number";

COMMIT;

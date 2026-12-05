# Database and persistence

This guide documents the persistence model implemented by the current source and configuration, verified on 2026-08-25, re-checked on 2026-09-02, and re-checked against `src/drizzle/schema.ts` on 2026-11-11 at `f194141`. Where older requirements or prose disagree with the code, current code/schema is described as behavior and the disagreement is recorded under [Documentation conflicts](#documentation-conflicts).

Related guides:

- [Domain model](./domain-model.md) — business entities and workflow vocabulary
- [Business rules](./business-rules.md) — application-level invariants and transitions
- [Deployment](./deployment.md) — containers, environments, and production operations
- [Technical debt](./technical-debt.md) — prioritized remediation across the system

## Evidence status

- **Verified**: directly present in current source/config/data or confirmed by a local non-mutating command.
- **Inferred**: follows from PostgreSQL/Drizzle behavior or an observed query pattern, but was not checked against a running database.
- **Unknown**: cannot be established from the repository alone.

This is not a live-database inventory. `DATABASE_URL` was absent from the audit shell, so live catalog state, row counts, query plans, server timezone, extensions, grants, backups, and production drift are **Unknown**.

## Persistence overview

**Verified.** PostgreSQL is the relational source of truth. Redis holds transient OTP/password-reset data and BullMQ state; an S3-compatible object store holds evidence objects. Compose has run RustFS for that store since 2026-11-09, under the service name `minio` and through the `minio` client, so "MinIO" below means that store. PostgreSQL stores only UUID object filenames. The application uses `drizzle-orm/node-postgres` through `db` in `src/drizzle/index.ts:1-4` and a single schema file, `src/drizzle/schema.ts`. TypeBox select/insert/update schemas are derived from the Drizzle tables in `src/schema/index.ts:1-87`.

The schema contains 16 tables and 8 PostgreSQL enums. Scores are calculated on demand; the Grade is stored in `Awards` at finalize (`docs/adr/0001-score-calculated-on-demand.md:9-22`, `src/service/score.ts:createScoreService`). Current Cover and Answer state is derived by “latest log wins,” ordered by descending serial `id`, not timestamp (`src/service/coverStatus.ts` for Covers; the `selectDistinctOn` reads in `src/service/evaluator-review.ts` and `src/service/answer.ts` for Answers).

```mermaid
erDiagram
    Accounts ||--o| Factories : "account_id; CASCADE"
    Accounts ||--o| Evaluators : "account_id; CASCADE"
    Accounts ||--o| AdminsDoed : "account_id; CASCADE"
    Accounts ||--o| ProvincialOfficers : "account_id; RESTRICT"

    Provinces ||--o{ Districts : "province_id; RESTRICT"
    Provinces ||--o{ Invitations : "province_id; RESTRICT"
    Districts ||--o{ Subdistricts : "district_id; RESTRICT"
    Provinces ||--o{ Factories : "province_id; RESTRICT"
    Districts ||--o{ Factories : "district_id; RESTRICT"
    Subdistricts ||--o{ Factories : "subdistrict_id; RESTRICT"
    Provinces ||--o{ ProvincialOfficers : "province_id; RESTRICT"

    Factories ||--o{ Enrolls : "factory_id; RESTRICT"
    Factories ||--o{ Awards : "factory_id; RESTRICT"
    Evaluators ||--o{ Enrolls : "eval_doh_id; RESTRICT"
    Evaluators ||--o{ Enrolls : "eval_odpc_id; RESTRICT"
    Evaluators ||--o{ Enrolls : "eval_mental_id; RESTRICT"
    Enrolls ||--o{ Covers : "enroll_id; CASCADE"
    Covers ||--o{ CoverLogs : "cover_id; NO ACTION"
    Covers ||--o| Awards : "cover_id; RESTRICT; nullable"
    Covers ||--o{ Answers : "cover_id; NO ACTION"
    Questions ||--o{ Answers : "question_id; NO ACTION"
    Answers ||--o{ AnswerLogs : "answer_id; RESTRICT"

    Accounts {
      serial id PK
      text username UK
      text email UK
      text password
      Roles role
      text hashed_refresh_token NULL
    }
    Factories {
      int account_id PK_FK
      int province_id FK
      int district_id FK
      int subdistrict_id FK
      boolean is_validate
    }
    Enrolls {
      serial id PK
      timestamp enroll_date
      int factory_id FK
      int eval_doh_id FK "nullable"
      int eval_odpc_id FK "nullable"
      int eval_mental_id FK "nullable"
      boolean standard_flags
      text standard_file_names NULL
    }
    Covers {
      serial id PK
      int enroll_id FK
      timestamp enroll_date
    }
    CoverLogs {
      serial id PK
      int cover_id FK
      coverStatus status
      timestamp updated_at
      int evaluator_id NULL
    }
    Questions {
      int id PK
      QuestionCategories category
      StandardTypes_array standard
      int special
    }
    Answers {
      serial id PK
      int question_id FK
      int cover_id FK
      Choices selected_choice
      text evidence_file_names NULL
    }
    AnswerLogs {
      serial id PK
      int answer_id FK
      answerStatus status
      Choices verdict_choice NULL
      text description NULL
      timestamp updated_at
      int evaluation_id NULL
    }
```

The diagram shows physical FK cardinality, not intended business cardinality. The database currently permits many Covers per Enroll and duplicate Answers per `(cover_id, question_id)`. The application expects narrower cardinalities; see [Intended or assumed application invariants](#intended-or-assumed-application-invariants).

## PostgreSQL enums

All are **Verified** in `src/drizzle/schema.ts`.

| Symbol / database type | Values | Evidence |
|---|---|---|
| `evaluatorLevels` / `EvaluatorLevels` | `Mental`, `DOH`, `ODPC` | line 17 |
| `roles` / `Roles` | `Factory`, `Provincial`, `Evaluator`, `DOED` | line 18 |
| `coverStatus` / `coverStatus` | `finished`, `in_progress`, `in_review` | line 327 |
| `answerStatus` / `answerStatus` | `finished`, `in_review`, `recommended`, `rejected` | lines 328-333 |
| `questionCategories` / `QuestionCategories` | `Collaborate`, `Disease`, `Safety`, `Mental`, `Outcome` | lines 388-394 |
| `standardTypes` / `StandardTypes` | `standardHC`, `standardSAN`, `standardSANPlus`, `standardWellness`, `standardSafety`, `standardTIS18001`, `standardISO45001`, `standardISO14001`, `standardZero`, `standard5S`, `standardHAS` | lines 396-409 |
| `choices` / `Choices` | `0`, `1`, `2`, `3`, `n/a` | line 423 |
| `grades` / `Grades` | `consec-gold`, `gold`, `silver`, `certificate`, `joined` | line 336, values from `src/drizzle/grades.ts` |

Several database type names are quoted/mixed-case, so raw SQL must quote them exactly. `AnswerLogs.verdict_choice` physically permits `n/a` because it uses `Choices`; the verdict API restricts score changes to `0`-`3` (`src/schema/evaluator-review.ts:77-85`). That narrower rule is application-only.

## Model catalog

Unless stated otherwise, columns are `NOT NULL`; columns marked `NULL` have no default. PostgreSQL automatically indexes each primary-key and unique constraint. No Drizzle `relations()` declarations exist; services use FKs and explicit joins.

### Accounts

`Accounts` is defined at `src/drizzle/schema.ts:232-250`.

- `id serial` — PK, sequence default.
- `username text` — unique index `Accounts_username_key`.
- `password text` — bcrypt hash in application paths.
- `email text` — unique index `Accounts_email_key`.
- `role Roles`.
- `hashed_refresh_token text NULL`.
- `Accounts_id_key` is an explicit unique index on the PK and is likely redundant with the PK index.

`Accounts.role` is not linked to subtype membership. The database permits a role/subtype mismatch, no subtype, or multiple subtypes; authentication services assume the matching subtype (`src/service/authentication.ts:getAccountById`, `getAutheticatedAccount`).

### Factories

`Factories` is defined at `src/drizzle/schema.ts:91-128`.

- `account_id int` — PK and FK to `Accounts.id`; update/delete cascade.
- Required: `factory_type`, Thai/English names, TSIC code, address number, zipcode, phone.
- Nullable: `soi`, `road`, `fax_number`.
- `province_id`, `district_id`, `subdistrict_id` — independent FKs; update cascade, delete restrict.
- `is_validate boolean DEFAULT false`.

The three independent location FKs do not guarantee that the subdistrict belongs to the district or that the district belongs to the province. Registration/update derives them together in `src/service/factory.ts:createFactoryHelper.getFactoryLocation` and `update`, but direct writes can create impossible combinations.

### Evaluators

`Evaluators` is defined at `src/drizzle/schema.ts:20-34`.

- `account_id int` — PK and FK to `Accounts.id`; update/delete cascade.
- `level EvaluatorLevels`, `first_name`, `last_name`, `region int`, `phone_number`.
- `isChangePassword boolean DEFAULT false`.

No unique constraint ensures one Evaluator per `(region, level)`, and none is intended: several Evaluators may share a region and level, and Invitations add Evaluators to a region that already has one. Enrollment does not depend on any Evaluator: since #82 a new Enrollment stores no Evaluator ids.

### AdminsDoed

`AdminsDoed` is defined at `src/drizzle/schema.ts:130-150`.

- `account_id int` — PK and FK to `Accounts.id`; update/delete cascade.
- `first_name`, `last_name`, `phone_number`.
- `AdminsDoed_account_id_key` duplicates the PK uniqueness.

### ProvincialOfficers

`ProvincialOfficers` is defined at `src/drizzle/schema.ts:252-279`.

- `account_id int` — PK and FK to `Accounts.id`; update cascade, delete restrict.
- `first_name`, `last_name`, `phone_number`.
- `province_id` — FK to `Provinces.province_id`; update cascade, delete restrict.
- `isChangePassword boolean DEFAULT false`.
- `ProvincialOfficers_account_id_key` duplicates the PK uniqueness.

### Invitations

`Invitations` is defined at `src/drizzle/schema.ts:281-303`. It holds pending Invitations for Evaluators and Provincial Officers only. Acceptance and cancel delete the row. Resend replaces `token_hash` and `expires_at`, and email correction also replaces `email`. The staff list derives `pending` or `expired` from `expires_at`; no status column exists (ADR-0015).

- `id serial` — PK.
- `email text` — unique, stored lowercase.
- `role "Roles"`. The row holds no name or phone number; the invited person gives them at acceptance, and they are stored on the Evaluator or Provincial Officer row (#89).
- `level "EvaluatorLevels"`, `region int`, `province_id` — nullable. `province_id` is an FK to `Provinces.province_id`; update cascade, delete restrict.
- `token_hash text` — unique SHA-256 of the link token.
- `expires_at timestamptz`.
- `Invitations_role_target` CHECK — an Evaluator row has `level` and `region` and no `province_id`. A Provincial row has `province_id` and no `level` or `region`. Other roles are rejected.

Production does not run `db:push`, so the table is created by `deploy/production/invitations.sql`, run once before the first release that contains Invitations. `deploy/production/invitations-drop-personal-details.sql` then deletes every pending Invitation and drops `first_name`, `last_name`, and `phone_number`, once, before the release that contains #89 (see [Deployment](./deployment.md)).

### Provinces

`Provinces` is defined at `src/drizzle/schema.ts:36-49`.

- `province_id int` — PK.
- `name_th text`, `health_region int`.
- `Provinces_province_id_key` duplicates the PK uniqueness.

### Districts

`Districts` is defined at `src/drizzle/schema.ts:51-69`.

- `district_id int` — PK.
- `province_id` — FK to `Provinces`; update cascade, delete restrict.
- `name_th text`.
- `Districts_district_id_key` duplicates the PK uniqueness.

### Subdistricts

`Subdistricts` is defined at `src/drizzle/schema.ts:71-89`.

- `subdistrict_id int` — PK.
- `district_id` — FK to `Districts`; update cascade, delete restrict.
- `name_th text`.
- `Subdistricts_subdistrict_id_key` duplicates the PK uniqueness.

### Enrolls

`Enrolls` is defined at `src/drizzle/schema.ts:152-230`.

- `id serial` — PK.
- `enroll_date timestamp(3) DEFAULT CURRENT_TIMESTAMP`.
- `factory_id` — FK to `Factories.account_id`; update cascade, delete restrict.
- `eval_doh_id`, `eval_odpc_id`, `eval_mental_id` — nullable FKs to `Evaluators.account_id`; update cascade, delete restrict. Optional since #82: enrollment creation leaves them `NULL`, no write path sets them, and rows created before #82 keep the ids they were given. Review access never reads them.
- Twenty required employee-count integers: ten nationalities/categories for male and female employees.
- Eleven required standard booleans and eleven nullable standard filename columns.
- Required safety-officer prefix, first name, last name, and position.
- Nullable safety-officer email, phone, and Line ID.
- `enrolls_id_key` duplicates the PK uniqueness.

There is no uniqueness on Factory/date and no constraint proving evaluator level or region matches the assignment.

### Covers

`Covers` is defined at `src/drizzle/schema.ts:305-316`.

- `id serial` — PK.
- `enroll_id` — FK to `Enrolls.id`; update/delete cascade.
- TypeScript field `startDate` maps to physical column `enroll_date`, `timestamp(3) DEFAULT CURRENT_TIMESTAMP`.

There is no unique constraint on `enroll_id`.

### Awards

`Awards` (`src/drizzle/schema.ts:338-372`) is the permanent record of what each factory has won. It is written by finalize (ADR-0001, amended), by the manual backfill SQL, and by DOED approval of a Factory that has Prior Awards (ADR-0014, amended 2026-11-10).

- `id serial` — PK.
- `factory_id` — FK to `Factories.account_id`; delete `RESTRICT`, update cascade.
- `fiscal_year int` — **Common Era** year the fiscal year ends in (FY2569 is `2026`). `CHECK` between 2000 and 2100 (`Awards_fiscal_year_range`), so a Buddhist Era year is rejected on the first bad write.
- `grade Grades`.
- `consecutive_years int NULL` — how many consecutive years a `consec-gold` award covers. Written only by finalize, with a `consec-gold` row, and never recomputed. `CHECK` `Awards_consecutive_years_consec_gold`: null, or `grade = 'consec-gold'` and above 0. Rows written before 2026-12-02 and Prior Awards are null (ADR-0014, amended 2026-12-02).
- `cover_id int NULL` — FK to `Covers.id`; delete `RESTRICT`, so an awarded Cover cannot be deleted. Null for a backfilled row or a Prior Award, which have no Cover here.
- `awarded_at timestamp(3) DEFAULT CURRENT_TIMESTAMP`.
- Unique `Awards_factory_id_fiscal_year_key` on (`factory_id`, `fiscal_year`), and unique `Awards_cover_id_key` on `cover_id`. Postgres treats nulls as distinct, so many Cover-less rows coexist while each real Cover is awarded at most once.

Finalize inserts the row in the same transaction as the `finished` `CoverLogs` row, with the Cover's own fiscal year, and `ON CONFLICT (cover_id) DO NOTHING` so a repeat finalize keeps the first Grade. Approval inserts Prior Awards in the same transaction as `Factories.is_validate = true`, with `ON CONFLICT (factory_id, fiscal_year) DO NOTHING`; a year that writes no row refuses and rolls back the whole approval. `awarded_at` then records when the row was written, not when the award was won. The table, column and constraint names are a contract with the manual backfill SQL in `.scratch/consecutive-gold-award/`.

### CoverLogs

`CoverLogs` is defined at `src/drizzle/schema.ts:374-384`.

- `id serial` — PK and event ordering key.
- `cover_id` — FK to `Covers.id`; delete `NO ACTION`, update action unspecified/`NO ACTION`.
- `status coverStatus`.
- `updated_at timestamp(3) DEFAULT CURRENT_TIMESTAMP`.
- `evaluator_id int NULL` — deliberately no FK so Evaluator and DOED actor IDs can share the column, but nonexistent/deleted IDs are also possible.

### Questions

`Questions` is defined at `src/drizzle/schema.ts:409-419`.

- `id int` — manually assigned PK.
- `category QuestionCategories`, `question_text`.
- `standard StandardTypes[]` — required, may be empty.
- Choice text for `1`, `2`, `3`; nullable `choice_na`.
- `special int`.

No checks constrain `special` or the relationship between `choice_na` and permitted Answer values.

### Answers

`Answers` is defined at `src/drizzle/schema.ts:423-441`.

- `id serial` — PK.
- `question_id` — FK to `Questions.id`; delete `NO ACTION`.
- `cover_id` — FK to `Covers.id`; delete `NO ACTION`.
- Nine nullable evidence filename columns.
- `selectedChoice Choices`.

There is no unique constraint on `(cover_id, question_id)`.

### AnswerLogs

`AnswerLogs` is defined at `src/drizzle/schema.ts:443-455`.

- `id serial` — PK and event ordering key.
- `answer_id` — FK to `Answers.id`; delete restrict.
- `status answerStatus`.
- Nullable `verdict_choice Choices`, `description`, and `evaluation_id int`.
- `updated_at timestamp(3) DEFAULT CURRENT_TIMESTAMP`.

`evaluation_id` has no FK. Status/verdict/description combinations are not checked by the database.

## Schema lifecycle and connection

### Development and staging

**Verified.** `package.json:12-13` defines:

```bash
bun run db:push   # bunx drizzle-kit push
bun run db:seed   # bun src/drizzle/seed.ts
```

The audited local versions were Bun `1.3.6`, drizzle-kit `0.31.10`, and drizzle-orm `0.45.1`. `drizzle.config.ts:4-10` points at `src/drizzle/schema.ts`, PostgreSQL dialect, output `src/core/drizzle/generated`, and `process.env.DATABASE_URL`. No generated directory or SQL migrations were found.

`docker-compose.yaml:3-19` runs `db:push && db:seed` in the dev/staging `migrate-dev` one-shot before API startup. The staging server overrides that one-shot to a no-op (`deploy/staging/compose.staging.yml`), so on staging a schema change is applied explicitly with `make -C deploy/staging migrate`, which runs `db:push` only. PostgreSQL is `postgres:17-alpine`, persisted in `postgres_data`, exposed on host port 5433 (`docker-compose.yaml:144-162`).

`db:push` converges state rather than preserving an auditable migration history. Reviewable ordered DDL, rollback, and repeatable production promotion are absent.

### Production

**Verified repository behavior.** `migrate-prod` only echoes `do not migrate in production, import csv directly`; it performs no migration or import (`docker-compose.yaml:59-71`). The production schema artifacts are one-time hand-run scripts: `deploy/production/invitations.sql` creates `Invitations`, `deploy/production/awards-consecutive-years.sql` adds `Awards.consecutive_years`, and `deploy/production/enroll-evaluators-nullable.sql` drops `NOT NULL` from the three `Enrolls` evaluator ids (#82). `deploy/production/` also holds the release tooling: `fit-check.ts` refuses a release whose image needs a table, column, or enum value missing from the live database, and `backup.sh` writes a verified `pg_dump` first. No general production import script, migration history, or schema runbook was found.

**Unknown / Requires Organizational Knowledge.** The actual production schema/import process, approval gate, restore procedure, and full drift verification (`fit-check.ts` does not compare types, constraints, or indexes) are unknown. See [Deployment](./deployment.md) for other operational unknowns. Do not infer that production is provisioned by Compose.

### Connection configuration

Runtime `db` uses `drizzle(env.DATABASE_URL)` with node-postgres (`src/drizzle/index.ts:1-4`). Seeding separately creates a `pg.Pool`, passes the schema to Drizzle, and closes the pool (`src/drizzle/seed.ts:14-22,287-294`). Pool size, timeouts, SSL, application name, and transaction isolation are not explicitly configured; exact behavior depends on defaults and `DATABASE_URL`.

**Tooling full-environment coupling.** `drizzle.config.ts:2` imports `env` but uses `process.env.DATABASE_URL` directly. Importing `env` eagerly validates every required API, Redis, SMTP, frontend, and MinIO variable (`src/config.ts:59-109`). Therefore `db:push` can fail because an unrelated non-database variable is absent. This is current behavior, not a documented requirement.

### Live-environment unknowns

The repository does not establish:

- live schema drift, actual indexes, sequences, or row counts;
- server/session timezone and isolation defaults;
- SSL mode, roles/grants, RLS, or extensions;
- backups/PITR, monitoring, maintenance, or production data retention;
- whether `.env` and `docker.env` agree.

Environment values were intentionally not reproduced during the audit.

## Seed data

**Verified.** `src/drizzle/seed.ts:24-282` seeds in FK order: Provinces, Districts, Subdistricts (batches of 1,000), Provincial accounts/profiles, Evaluator accounts/profiles, one fixed DOED admin, and Questions. Most writes upsert by PK/username. There is no global transaction, so failure can leave partial refresh state.

| Dataset | Static validation |
|---|---|
| `provinces.csv` | 77 rows; unique IDs |
| `districts.csv` | 929 rows; unique IDs; all province references present |
| `sub_districts.csv` | 7,451 rows; unique IDs; all district references present |
| `admin_province.json` | 77 entries; usernames, emails, province IDs unique |
| `eval.json` | 39 entries; exactly Mental/DOH/ODPC for each region 1-13; usernames/emails unique |
| `questions.json` | 41 unique IDs; all five categories and all 11 standard values; 32 `None` standards normalize to empty arrays; `special` 0/1/2/3 distribution is 30/3/5/3 |

Seed risks:

- Reruns re-hash and overwrite every seeded staff password (`src/drizzle/seed.ts:110-130,158-179`).
- A fixed development admin credential is embedded in source (`:205-244`); seeding deletes another account that owns its email before upsert. This is unsuitable for production.
- Username is the upsert target while email is independently unique, so cross-swapped values can conflict.
- Provincial/Evaluator account and subtype writes are not one transaction.
- Removing a record from a seed file does not remove the existing database row; seeding is not an exact mirror.
- Every run resets the test factories (below): their Enrolls, Covers, Answers, logs and Awards are deleted and rebuilt, so anything a tester did with those accounts is lost.

### Test factories

The last step, `src/drizzle/seed-test-factories.ts`, upserts five Factory accounts in health region 1, province เชียงใหม่ (50), all with password `1234` and `is_validate = true`. Their data lives in code, not `seed_data/`. Every Cover is in the fiscal year of the seed run.

| Username | State |
|---|---|
| `11111` | Registered, not enrolled |
| `22222` | Enrolled, self-evaluation not started (no Cover) |
| `33333` | All 41 Answers submitted; Cover and Answers `in_review` |
| `44444` | Finalized by the region's ODPC evaluator; Award `gold` |
| `55555` | Finalized by the region's ODPC evaluator; Award `silver` |

The seed checks each finished factory's choices with `computeGrade` and fails if the grade differs, so a change to the grade ladder or to `questions.json` cannot silently seed the wrong grade. Answers carry no evidence files and the Enrolls claim no standards.

## Transactions and MinIO consistency

Verified atomic database units include:

- Account + Factory registration (`src/service/factory.ts:register`, lines 147-170).
- Admin profile + Account update (`src/service/admin.ts:editAdminData`, lines 34-42).
- Factory fields, location + Account update (`src/service/factory.ts:update`, lines 395-403).
- Cover + initial CoverLog (`src/service/cover.ts:create`, lines 40-44).
- Answer insert/update + AnswerLog append (`src/service/answer.ts:saveAnswer`, `update`, `negotiate`).
- First-password Account/profile updates (`src/service/authentication.ts:editFirstPassword`).
- Factory approval + Prior Award inserts, with the Factory row locked `FOR UPDATE` (`src/service/admin.ts:approveFactoryRegister`).
- Invitation acceptance: Invitation delete (the claim) + Account insert + Evaluator or ProvincialOfficer insert (`src/service/invitation.ts:acceptInvitation`).
- The staff list reads Invitations, Evaluators, and Provincial Officers in one read-only `REPEATABLE READ` transaction (`src/service/staff.ts:list`).
- Finalize promotions, settled-choice writes, file-column clearing, standard un-claims, CoverLog append, and the `Awards` insert (`src/service/evaluator-review.ts:finalize`, lines 760-841).

PostgreSQL and MinIO cannot be one transaction:

- Enrollment creation uploads up to 11 objects before the database insert and has no cleanup if insertion fails (`src/service/enroll.ts:create`).
- Enrollment/Answer updates delete old objects and upload replacements before the database update. A database failure can leave missing referenced objects or orphan new objects (`src/service/enroll.ts:updateEnroll`, `src/service/answer.ts:update`, `negotiate`).
- Finalize strictly deletes objects before its database transaction. A deletion failure stops the transition, but a later database failure leaves files gone while old filenames/state remain (`src/service/evaluator-review.ts:finalize`).

No outbox, compensating cleanup, reconciliation job, object versioning, request idempotency key, row lock, serializable transaction, or optimistic version was found.

## Dates, fiscal years, and timezone

### Current behavior

All persisted timestamps except one use PostgreSQL `timestamp(3)` **without time zone**, Drizzle string mode, and `CURRENT_TIMESTAMP`: `Enrolls.enroll_date`, `Covers.enroll_date`, `Awards.awarded_at`, `CoverLogs.updated_at`, and `AnswerLogs.updated_at` (`src/drizzle/schema.ts:156-158,313-315,356-358,380-382,451-453`). The exception is `Invitations.expires_at`, a `timestamptz` in Drizzle date mode, set and compared with the database `now()` (`src/drizzle/schema.ts:294`). Latest state is ordered by log `id`, avoiding timestamp-tie ambiguity.

`utilities().getFiscalYear(fiscalYear?)` constructs the October 1 00:00 boundaries against a **fixed UTC+7 offset**, not host-local dates, then callers compare ISO UTC strings against the timezone-less column. The FY2026 start therefore serialises to `2025-09-30T17:00:00.000Z` regardless of where the process runs. API/worker Compose services set `TZ=Asia/Bangkok`, and the PostgreSQL container does not set `TZ` — but the resolver no longer depends on either.

### Observed behavior

Server timezone **was** observed on 2026-08-21. PostgreSQL reports `TimeZone = UTC`, sourced from the configuration file, with no per-database or per-role override; `docker.env` sets no `TZ` or `PGTZ`, and the same `postgres` service definition backs the `dev`, `staging`, and `production` profiles. `LOCALTIMESTAMP` matches host UTC exactly.

Consequently `enroll_date` holds UTC wall-clock, and `2025-09-30T17:00:00.000Z` is exactly midnight on 1 October in Bangkok. Fiscal-boundary membership is correct, and is now covered by tests that run under `TZ=UTC`, `TZ=Asia/Bangkok`, and `TZ=America/New_York`.

### Remaining risk

Fiscal-year identity is **derived, not stored** — every historical read re-computes its own boundary through `getFiscalYear`. Rows imported directly from CSV rather than written by `CURRENT_TIMESTAMP` (see `CLAUDE.md`) carry dates outside that verified chain. To check an environment:

```sql
SELECT count(*) FROM "Enrolls"
WHERE (extract(month from enroll_date)=9  AND extract(day from enroll_date)=30)
   OR (extract(month from enroll_date)=10 AND extract(day from enroll_date)=1);
```

An empty result means no existing row sits close enough to a boundary to be reclassified.

This is **Inferred risk** with **Unknown live configuration**, not proof that current production rows are wrong. Establish one canonical timezone, verify session settings, test Sep-30/Oct-1 Bangkok boundaries, and consider `timestamptz` for instants. If fiscal membership must be unique, use an enforceable fiscal-year key or equivalent database design rather than only a time-range pre-check.

## Query patterns and indexes

### Observed access patterns

- Current-fiscal owner lookup filters `Enrolls(factory_id, enroll_date range)` and joins `Covers(enroll_id)` throughout `answer.ts`, `cover.ts`, and `score.ts`.
- Staff lists filter/sort `Enrolls.enroll_date` and join Factory/Province (`enroll.ts`, `score.ts`).
- Factory Name Search on the nine staff lists adds `name_th ILIKE '%term%' OR name_en ILIKE '%term%'` (`src/service/factoryNameSearch.ts`). A leading wildcard cannot use a B-tree index, so this is a scan of the already-filtered rows.
- Location endpoints filter `Districts.province_id` and `Subdistricts.district_id` (`location.ts`).
- Factory lists filter `Factories.is_validate`, province/region, and join Enrolls (`factory.ts`). The Admin lists also accept optional `region` and `provinceId` filters, and the Evaluator lists an optional `provinceId` inside the caller's region.
- Latest-state reads filter and order by `(cover_id, id DESC)` or `(answer_id, id DESC)`.
- Answer reads filter by `cover_id`, frequently `(cover_id, question_id)`.
- Refresh-token lookup filters `Accounts.hashed_refresh_token` (`authentication.ts:getUserFromRefreshToken`).
- Invitation acceptance filters `Invitations.token_hash` (unique) and `expires_at`; invite and accept check `lower(Accounts.email)` and `lower(Accounts.username)`, which no index covers.

### Declared indexes

**Verified.** Only PK indexes, unique Account username/email indexes, several redundant explicit PK unique indexes, and the unique constraints on `Invitations` (`email`, `token_hash`) and `Awards` (`(factory_id, fiscal_year)`, `cover_id`) are declared. No secondary indexes exist in the Drizzle schema for FK, latest-log, status, or date query columns (`src/drizzle/schema.ts`, `uniqueIndex` at lines 44,64,84,145,234,249-254,280).

Candidate indexes, to validate against live `EXPLAIN (ANALYZE, BUFFERS)`:

1. `UNIQUE Answers(cover_id, question_id)` for correctness and dominant lookup.
2. `UNIQUE Covers(enroll_id)` if one Cover per Enroll is confirmed.
3. `Enrolls(factory_id, enroll_date DESC)` for current-fiscal owner lookup; extend/replace it with a fiscal-year uniqueness design if required.
4. `CoverLogs(cover_id, id DESC)` and `AnswerLogs(answer_id, id DESC)` for latest-log queries.
5. `Districts(province_id)`, `Subdistricts(district_id)`, `Factories(province_id)`, and `ProvincialOfficers(province_id)` for joins/FK checks.
6. `Evaluators(region, level)`, non-unique: several Evaluators may share a pair.
7. A partial `Accounts(hashed_refresh_token)` index excluding null/empty values, after token semantics are confirmed.
8. Plan-dependent indexes on `Enrolls(enroll_date DESC)`, `Provinces(health_region)`, or Factory validation filters.

Inspect the live catalog before removing explicit PK unique indexes; they are **Inferred** redundant, not live-verified.

### Repeated statement risks

Read paths in `enroll.ts:enrichAndFilterCovers`, `score.ts:buildScoreReports`, evaluator Answer listing, and Factory Answer listing are batched; no classic per-row read N+1 was found.

- `answer.ts:submit` inserts each unanswered standard Answer and log sequentially: 2N statements.
- `evaluator-review.ts:finalize` inserts promotion logs and settled-choice updates sequentially: N statements each.
- `factory.ts:getAllFactories` can duplicate Factory rows when multiple Enrolls match, especially when its left join is not date-bounded.

## Intended or assumed application invariants

The following are not database guarantees. Some are checked on particular service paths; others are only expectations in documentation/query code and are not enforced consistently. Treat each item as an audit prompt, not a promise that every write path validates it:

- One Enroll per Factory per fiscal year (`src/service/enroll.ts:create`). This is a check-then-insert race with no unique constraint.
- One Cover per Enroll (`src/service/cover.ts:create`). Also check-then-insert.
- One Answer per Cover/Question (`src/service/answer.ts:saveAnswer`). Also check-then-insert.
- Enroll evaluator ids on rows created before #82 match the intended region and level. New rows store none.
- Account role matches exactly one subtype.
- Factory location hierarchy is internally consistent.
- Employee counts are intended to be nonnegative, but current DTOs do not set a minimum; region, factory type, and Question `special` ranges likewise rely partly on seed/input discipline.
- Claimed standards are intended to have filenames and unclaimed standards not to, but update paths can persist a filename for a false standard.
- Answer evidence matches selected choice and Question-specific requirements.
- AnswerLog status/verdict/description combinations and CoverLog transitions are intended to be legal, but there is no general transition validator or database check.
- `evaluation_id`/`evaluator_id` is intended to identify a real actor, but no foreign key enforces it.
- Product prose suggests Question-specific `n/a`, but current DTO/service code accepts `n/a` for every Question.

Concurrent enrollment, Cover creation, Answer save, verdict save, submit, or finalize can pass stale checks and append conflicting rows. Default transaction isolation does not protect multi-request check-then-write sequences.

### Finalize is not locked or idempotent

`src/service/evaluator-review.ts:finalize` checks caller level/access and latest AnswerLogs, but it does not:

- read/gate on latest CoverLog status;
- lock the Cover or Answers;
- use a request idempotency key or optimistic version;
- reject an already-finished Cover.

Two finalizers can read the same state, append duplicate promotion AnswerLogs, and append multiple CoverLogs. The `Awards` insert uses `ON CONFLICT (cover_id) DO NOTHING`, so the stored Grade is the first one written. A later repeated finalize can append another Cover transition. “Only finalize writes the transition” describes which code path writes; it does not provide mutual exclusion.

## DTO/schema alignment

Verified strengths:

- Base DTOs derive from Drizzle tables (`src/schema/index.ts`).
- `StandardKeySchema` has a compile-time two-way equality guard against `standardTypes` (`src/schema/evaluator-review.ts:31-53`).
- Multipart DTOs convert uploaded files into persisted filenames rather than accepting public URLs.

Verified weak spots:

- Create Enroll accepts an unrestricted optional safety-officer email, while update requires email format (`src/schema/enroll.ts:60,116`); the database stores nullable text.
- Employee fields use `t.Numeric()` without nonnegative constraints (`src/schema/enroll.ts:24-44,80-100`).
- Evaluator Answer view and Score cover status use broad strings rather than enum unions (`src/schema/evaluator-review.ts:5-24`, `src/schema/score.ts:17-23`).
- `AnswerLogs.verdict_choice` physically accepts `n/a`; verdict DTOs do not.
- Generated JSON schemas and separate multipart schemas can drift (`src/schema/answer.ts:7`, `src/schema/enroll.ts:15-22`).
- The Factory Answers route omits `"cover_id"` from a generated schema whose TypeScript property is `coverId`; the apparent omit is ineffective (`src/routes/factories/assessments/index.ts:84-101`).
- `Covers.startDate` maps to physical column `enroll_date` (`src/drizzle/schema.ts:313`).

## Documentation conflicts

Current source/schema above is authoritative behavior. These older statements are recorded as conflicts, not truths.

### Finalize concurrency

`CONTEXT.md` (Evaluator Verdict and the evaluation-flow reading notes) and ADR-0005 (`docs/adr/0005-per-answer-verdict-save.md:14,43,51`) claim a single-finalizer/no-cover-race model. `memory-bank/intents/004-admin-as-evaluator/requirements.md:198` admits admin/ODPC concurrency but claims the second call hits an already-finalized guard. The current `finalize` implementation has no such guard, lock, or idempotency. **Confidence: High. Decision required:** accept/document duplicate finalization semantics or implement explicit concurrency control.

### Cardinality guarantees

`CONTEXT.md` (Cover) and `memory-bank/intents/009-review-standard-files/requirements.md:119` describe one-assessment cardinalities as guaranteed. The schema has no uniqueness for one Enroll/fiscal year, `Covers.enroll_id`, or `(Answers.cover_id, Answers.question_id)`. **Confidence: High. Decision required:** confirm durable cardinalities and model them in PostgreSQL.

### Verdict Cover-state guard

`CONTEXT.md` (Evaluator override rule, Evaluator Verdict edit guard) says tier-1 reviewers edit their own verdicts only while the Cover is `in_review`. `saveAnswerVerdict` checks region, fiscal-year writability, Answer status/authorship/category, and refuses hard rejects in the evaluation period, but does not read Cover status (`src/service/evaluator-review.ts:saveAnswerVerdict`). **Confidence: High. Decision required:** decide whether Cover status is authorization and align code/docs.

### File deletion on change-score

**Resolved 2026-08-25 by ADR-0012.** Finalize deletes evidence only for hard rejects (`status = 'rejected'` and `verdict_choice IS NULL`), plus, on a standard-backed question, the named standard certificates (`src/service/evaluator-review.ts:finalize`). Code, `CONTEXT.md`, and ADR-0005 now agree; ADR-0006 is superseded in full. Prose written between 2026-07-07 and 2026-08-25 may still describe deletion on every change score.

### Verdict email column

**Resolved 2026-11-11.** Finalize addresses the verdict email to the Factory's `Accounts.email` and cc's `Enrolls.safety_officer_email` when it is present and differs (`src/service/evaluator-review.ts:finalize`, `src/service/verdictEmail.ts`). `CONTEXT.md` named a non-existent `enrolls.email` until it was corrected on 2026-11-11.

### Historical batch requirements

Intent 003 and portions of intent 004 specify atomic batch verdicts. ADR-0005 explicitly supersedes that mechanism (`docs/adr/0005-per-answer-verdict-save.md:3-5`); current routes implement per-Answer save plus separate finalize. Historical memory-bank requirements are not current behavior.

### Production migration/import

AGENTS/CLAUDE say production data is imported directly, but Compose only echoes. Since 2026-11-09 the repository has `deploy/production/` (release, `fit-check.ts` schema fit check, verified `pg_dump` backup, rollback) and three hand-run schema scripts, `invitations.sql`, `awards-consecutive-years.sql`, and `enroll-evaluators-nullable.sql`; it still has no general production schema/data migration procedure. That absence is **Verified**; actual operations are **Unknown / Requires Organizational Knowledge**.

### Drizzle full-env coupling

`drizzle.config.ts` imports the eager application env validator while reading `DATABASE_URL` directly. Database tooling therefore requires unrelated application configuration. This is **Verified current behavior** and should either be removed or intentionally documented as a requirement.

## Persistence priorities

These items are also tracked in [Technical debt](./technical-debt.md):

1. Enforce confirmed uniqueness for Answer, Cover, and fiscal-year Enrollment cardinalities.
2. Make verdict/finalize concurrency explicit with state checks and locking, optimistic versioning, serializable isolation, or idempotency.
3. Add and live-validate latest-log, FK, and fiscal-date indexes.
4. Establish one timestamp/timezone policy and Bangkok fiscal-boundary tests.
5. Define production schema/import, backup, rollback, and drift-verification procedures.
6. Add database constraints for high-value numeric, hierarchy, assignment, and log-semantic rules.
7. Add MinIO/PostgreSQL compensation or reconciliation.
8. Tighten DTO enum, email, and numeric constraints.

## Verification limits

This document was produced without connecting to or mutating a database. Index and constraint recommendations require live catalog inspection, representative data, and query-plan validation before implementation.

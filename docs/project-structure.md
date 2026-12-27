# Project Structure

Use this page to find the code that owns a behavior. Verified on 2026-09-02 on branch `dev`; source tree, service list, and tests re-checked against the tree on 2026-12-27. Read [Architecture](architecture.md) first when a change crosses HTTP, persistence, files, queues, or process boundaries.

## Quick navigation

| If you need to change... | Start here | Then read |
|---|---|---|
| API route or contract | `src/routes/<actor-or-domain>/`, `src/schema/` | [API conventions](api-conventions.md) |
| Business workflow | `src/service/` | [Business rules](business-rules.md) |
| Authentication or roles | `src/routes/authentication/`, `src/middleware/`, `src/service/authentication.ts` | [Authentication and authorization](authentication-authorization.md) |
| Tables or enums | `src/drizzle/schema.ts`, `src/schema/index.ts` | [Database](database.md) |
| File upload/presign/delete | `src/utils.ts`, caller service | [Architecture](architecture.md#postgresql-and-minio) |
| Email or scheduled work | `src/queue/email.ts`, `src/workers.ts`, `src/worker/email.ts` | [Architecture](architecture.md#worker-process) |
| Cover status filter/count/pagination | `src/service/coverStatus.ts` | [ADR-0010](adr/0010-lateral-latest-cover-log-resolution.md), [ADR-0008](adr/0008-exists-subquery-for-enrolled-filter.md) |
| A paginated staff list | `src/schema/pagination.ts`, the route's service | [API conventions](api-conventions.md#pagination), [ADR-0007](adr/0007-pagination-envelope-scoped-exception.md), [ADR-0009](adr/0009-offset-pagination-for-staff-lists.md) |
| Factory Name Search on a staff list | `src/service/factoryNameSearch.ts`, `src/schema/factory-name-search.ts` | [API conventions](api-conventions.md) |
| Staff Invitations or the Admin staff list | `src/routes/admins/{invitations,staff}/`, `src/service/{invitation,staff}.ts`, `src/schema/{invitation,staff}.ts` | [ADR-0015](adr/0015-invitations-are-separate-from-accounts.md) |
| Role guard coverage of every route | `src/middleware/guards.test.ts`, `src/test/route-access-matrix.ts` | [Authentication and authorization](authentication-authorization.md) |
| Local commands | `package.json`, `bunfig.toml`, `docker-compose.yaml` | [Development](development.md), [Testing](testing.md) |
| Containers or proxying | `Dockerfile`, `docker-compose.yaml`, `nginx/`, `deploy/` | [Deployment](deployment.md) |
| Incident diagnosis | relevant service plus infrastructure config | [Troubleshooting](troubleshooting.md) |

## Source tree

```text
src/
├── index.ts                  API composition root
├── workers.ts                worker composition root and repeat schedule
├── config.ts                 eager environment parser/validator
├── utils.ts                  fiscal-year, Redis, and MinIO utilities
├── drizzle/
│   ├── index.ts              production Drizzle client
│   ├── schema.ts             all tables, enums, and foreign keys
│   ├── grades.ts             Grade values and gold-tier constants
│   ├── fiscal-year-bounds.ts fiscal-year range and the Bangkok boundary arithmetic
│   ├── seed.ts               CSV/JSON seed program
│   └── seed-test-factories.ts  five test factories, the last seed step
├── middleware/
│   ├── jwt.ts                access verification and refresh rotation
│   ├── rbac.ts               role allow-list plugin factory
│   └── guards.ts             role-specific guard singletons
├── routes/                   filesystem-routed HTTP adapters
├── schema/                   TypeBox request/response schemas
│   ├── pagination.ts         shared offset-pagination contract for the nine staff lists
│   ├── fiscal-year.ts        shared fiscalYear query parameter
│   ├── factory-name-search.ts  shared `search` query parameter for Factory Name Search
│   ├── invitation.ts         Invitation create/correct bodies (ADR-0015)
│   └── staff.ts              Admin staff-list entry
├── service/                  workflows and direct Drizzle queries
│   ├── coverStatus.ts        the single latest-cover-log resolution (both query shapes)
│   ├── awardHistory.ts       the single "held gold in year Y" reader (ADR-0014)
│   ├── answerFileRules.ts    pure per-choice evidence requirements
│   ├── scoreHelpers.ts       pure score and grade rules
│   ├── factoryNameSearch.ts  the one Factory Name Search predicate
│   ├── hasValues.ts          "does this patch carry any field" check for partial profile writes
│   ├── invitation.ts         staff Invitations: create, resend, correct, cancel, accept
│   ├── pgError.ts            PostgreSQL error behind a failed Drizzle query
│   ├── staff.ts              Admin staff list (accounts plus pending/expired Invitations)
│   └── verdictEmail.ts       pure verdict-email recipient and job builders
├── queue/
│   ├── email.ts              BullMQ producer queue singleton
│   └── schedule.ts           validation-reminder name, weekday pattern, and time zone
├── worker/
│   ├── email.ts              BullMQ consumer and email templates
│   └── gradeLabel.ts         Thai Grade labels for the result email
└── test/
    ├── setup.ts              Bun test environment preload
    ├── authenticated-request.ts, handle-request.ts  real-token route requests in a child process
    ├── route-access-matrix.ts  child-process observer of every route's guard outcome per role
    ├── route-query.ts        reads a route module's registered query schema
    └── staff-list-fixtures.ts  shared fixtures for staff-list integration tests
```

There is no controller or repository directory. Routes perform controller/adapter work; services combine business workflows and persistence queries.

## Route layout

`src/index.ts` autoloads `src/routes/`. Directory segments become URL segments, bracketed names become path parameters, and the app adds the global `/twhp/api` prefix.

Example:

```text
src/routes/evaluators/covers/[coverId]/answers/[answerId]/verdict/index.ts
    -> /twhp/api/evaluators/covers/:coverId/answers/:answerId/verdict
```

Each module default-exports a function accepting the inferred `App` type. Route modules attach guards, define TypeBox/OpenAPI contracts, call service singletons, and return their result.

| Route root | Responsibility |
|---|---|
| `src/routes/index.ts` | Health endpoint |
| `src/routes/authentication/` | Login, staff OTP, reset, logout, current account, Invitation acceptance (`/accept-invitation`) |
| `src/routes/factories/` | Registration, profile, enrollment, assessments, evidence, score |
| `src/routes/evaluators/` | Evaluator profile/scope, review, finalize, score |
| `src/routes/admins/` | DOED administration and national review adapters, including `invitations/` (invite, resend, correct email, cancel) and `staff/` (staff list) |
| `src/routes/provincialOfficers/` | Provincial profile, scoped lists, and province-scoped enrollment/factory/cover-review detail reads |
| `src/routes/location/` | Public geographic lookup |
| `src/routes/file/` | Authenticated presigned file URL |

Do not derive the complete endpoint from filenames alone. A route file may add suffixes such as `covers`, `answers`, `answers/negotiate`, or `submission` in its Elysia method calls. Consult the route source or `docs/api/openapi.json`.

`POST /factories/assessments/answers/negotiate` still exists, but since [ADR-0012](adr/0012-score-changes-are-terminal.md) both of its actions are refused on a settled score change; it is reachable only for redoing a hard reject. The path name predates that decision.

The nine staff list routes — `/{admins,evaluators,provincialOfficers}/{factories,enrolls,score}` — compose `PaginationQuery` from `src/schema/pagination.ts` into their existing query schema with `t.Composite` and return an `{ items, meta }` envelope. Every other list route returns a bare array. See [API conventions](api-conventions.md#pagination).

Type-only route imports point back to `src/index.ts` for `App`. This is erased at runtime, but it creates a conceptual navigation cycle: the bootstrap discovers routes while route types reference the bootstrap.

## Service layout

| Module | Primary responsibility |
|---|---|
| `admin.ts` | DOED profile and factory administration queries |
| `answer.ts` | Factory answers, evidence, submission, redo of hard rejects, and the now-unreachable `accept` branch |
| `answerFileRules.ts` | Pure per-choice evidence requirements shared by save, edit, and redo |
| `authentication.ts` | Passwords, JWT/refresh, reset, staff OTP, dev bypass |
| `awardHistory.ts` | The one reader of `Awards` for "held a gold-tier award in year Y" (ADR-0014) |
| `cover.ts` | Cover creation and current cover state |
| `coverStatus.ts` | The single latest-cover-log rule: a lateral for lists/counts and a standalone read for one Cover (ADR-0010) |
| `enroll.ts` | Enrollment CRUD, scoped lists, standard files |
| `evaluator-review.ts` | Reviewer access, answer verdicts, finalization |
| `evaluator.ts` | Evaluator data and category scope |
| `factory.ts` | Factory profile/list/update workflows |
| `factoryNameSearch.ts` | Pure Factory Name Search predicate (case-insensitive substring on Thai or English name) shared by the factory, enrollment, and score lists |
| `file.ts` | Presigned URL service adapter |
| `hasValues.ts` | Pure check used by admin and factory profile updates to write only supplied fields |
| `invitation.ts` | Staff Invitations: create, resend, email correction, cancel, and accept (ADR-0015) |
| `location.ts` | Province/district/subdistrict queries |
| `pgError.ts` | Extracts the PostgreSQL error (code, constraint name) behind a failed Drizzle query |
| `provincialOfficer.ts` | Provincial-officer lookup |
| `question.ts` | Question list |
| `score.ts` | Scoped score-report queries |
| `scoreHelpers.ts` | Pure scoring and grade rules |
| `staff.ts` | Admin staff list: accepted Evaluators and Provincial Officers plus pending/expired Invitations |
| `verdictEmail.ts` | Pure verdict-email cc and job-payload builders |

Most database services expose `createXxxService(database)` plus a production singleton. This only substitutes the database. Several factories retain global Redis, BullMQ, MinIO, configuration, or service collaborators; see [Architecture: Module organization](architecture.md#module-organization-and-dependency-direction).

Large workflow modules deserve extra care:

- `answer.ts` coordinates many assessment, evidence, state, and factory-response paths.
- `authentication.ts` owns several security protocols and global external dependencies.
- `enroll.ts` coordinates eleven standard/certificate fields and files.
- `evaluator-review.ts` combines access rules, verdicts, finalization, storage, scoring, and notification.

See [Technical debt](technical-debt.md) before restructuring these modules.

## Schema and persistence layout

`src/drizzle/schema.ts` is the single Drizzle schema. `src/drizzle/index.ts` exports the production `db` object. Services import table declarations and issue Drizzle queries directly.

`src/schema/index.ts` generates base TypeBox schemas from Drizzle tables with `drizzle-typebox`. Domain schema files extend, pick, omit, or compose those bases:

```text
src/drizzle/schema.ts
        -> src/schema/index.ts
        -> src/schema/<domain>.ts
        -> src/routes/<domain>/**
```

A database column change can therefore affect transport types. Review both persistence and DTO exposure when changing a table. See [Database](database.md).

## Infrastructure modules

| Path | Ownership and caveats |
|---|---|
| `src/config.ts` | Mostly centralized app config; validates eagerly at import. |
| `src/utils.ts` | Process-global MinIO client, Redis connector creation/singleton, fiscal-year helper. |
| `src/queue/email.ts` | Process-global BullMQ producer handle. |
| `src/queue/schedule.ts` | Validation-reminder job name, weekday pattern, and pinned time zone. |
| `src/workers.ts` | Starts the consumer, removes legacy repeatable reminder entries, and upserts the weekday reminder scheduler. |
| `src/worker/email.ts` | Worker dispatch, Nodemailer transport, templates, scheduled admin query. |
| `src/middleware/jwt.ts` | Authentication plus refresh-session writes. |
| `src/middleware/rbac.ts` | Role authorization. |
| `src/middleware/guards.ts` | Reusable role guard instances. |

These modules instantiate infrastructure at import time. Importing a service in a test can transitively create external clients.

## Tests

Tests are colocated as `*.test.ts` under `src/`; `bunfig.toml` preloads `src/test/setup.ts`. Test files are isolated, `*.integration.test.ts` PostgreSQL files, or `src/service/evaluator-review.pastyear.test.ts`, which skips without a database but writes to one when it is reachable. [Testing](testing.md) owns the counts. Shared harnesses live beside the preload in `src/test/`.

The real test runner is `bun test <files>`. Run bare `bun test` only against a disposable database (see below):

```bash
bun test <files>
```

The `package.json` `test` script is stale and intentionally exits with `Error: no test specified`; do not use `bun run test` as evidence that tests are absent.

The suite includes both unit tests and PostgreSQL integration tests. Integration tests create a Drizzle client from `DATABASE_URL` and mutate database fixtures. Follow [Testing](testing.md) before running the full suite; do not point it at shared or production data.

## Repository root

| Path | Purpose |
|---|---|
| `package.json`, `bun.lock` | Bun dependencies and scripts; lockfile fixes checkout resolution |
| `bunfig.toml` | Bun test preload |
| `tsconfig.json` | Strict, ESNext, no-emit TypeScript |
| `biome.json` | Formatting and linting rules |
| `Dockerfile` | Release image; source API and compiled worker |
| `docker-compose.yaml` | Development, staging, and production service topology |
| `drizzle.config.ts` | Drizzle Kit configuration |
| `nginx/` | Development and templated staging/production proxy configuration |
| `deploy/staging/`, `deploy/production/` | Release helpers: Makefiles, staging Compose override, production backup/preflight/fit checks, and the hand-run DDL production needs because it does not run `db:push`: `invitations.sql` creates `Invitations`, `awards-consecutive-years.sql` adds `Awards.consecutive_years`, `enroll-evaluators-nullable.sql` makes the `Enrolls` evaluator ids optional, and `invitations-drop-personal-details.sql` drops the name and phone columns from `Invitations` |
| `seed_data/` | CSV/JSON inputs used by `src/drizzle/seed.ts`; ignored and absent from Git, so supplied out of band |
| `scripts/gen-api-docs.ts` | Generates static Markdown/HTML from OpenAPI |
| `scripts/resend-fy2569-grade-emails.ts` | One-off script that re-sends FY2569 Grade emails; read it before running, because it sends real email |
| `CONTEXT.md` | Detailed domain context and current workflow vocabulary |
| `docs/adr/` | Architecture decisions |
| `memory-bank/` | Intent, story, bolt, and implementation history — **legacy as of 2026-09-03**; kept as history, not extended for new work |
| `.specs-fire/` | FIRE intent briefs, work items, and per-run plan/test/review/walkthrough artifacts — **legacy as of 2026-09-03**; kept as history, not extended for new work |
| `.scratch/` | Legacy local issue tracker (before 2026-11-06): `.scratch/<feature-slug>/PRD.md` plus `issues/NN-*.md`, each carrying a `Status:` triage line. New issues are GitHub Issues — see [issue tracker](agents/issue-tracker.md) |

`drizzle.config.ts` points generated migration output at `src/core/drizzle/generated`, but that directory is absent and the current development workflow uses `db:push`. Production migration in Compose is an intentional no-op; see [Deployment](deployment.md).

`Dockerfile` and `db:seed` require `seed_data/`, but `.gitignore` excludes it and `git ls-files seed_data` is empty. A clean clone cannot reproduce the current image build or seed without an approved out-of-band copy. Its authoritative source and access controls are **Unknown / Requires Organizational Knowledge**.

## Generated and historical documentation

- `docs/api/openapi.json` is a captured API contract artifact, not an API startup input.
- `docs/api/API.md` and `docs/api/index.html` are written by `scripts/gen-api-docs.ts`.
- `docs/adr/` records accepted design decisions.
- `memory-bank/intents/` and `memory-bank/bolts/` preserve detailed implementation history for work done under the FIRE/specsmd process. That process, and `memory-bank/`, are **legacy as of 2026-09-03**: existing content stays as history, but no new intent or bolt artifacts are created. Current work is planned and tracked with the mattpocock skills workflow — in GitHub Issues since 2026-11-06, and in `.scratch/<feature-slug>/` before that — see [issue tracker](agents/issue-tracker.md) and [triage labels](agents/triage-labels.md).
- `.specsmd/`, `.agents/`, `.codex/`, and `docs/superpowers/` are artifacts of that legacy FIRE/specsmd process and are not runtime modules. `.claude/` supports the current agent tooling (skills, commands) and is likewise not a runtime module.

The root `README.md` was rewritten on 2026-09-02 as the project entry point: stack summary, repository map, quick start, commands, load-bearing conventions, and links into this documentation set. It is orientation only. Current source is authoritative; use `docs/handover.md`, this set, and `CONTEXT.md` for detail.

## Naming and coupling conventions to watch

- `authentication.ts` exports `createAuthenticationUsecase`, unlike the usual `createXxxService` name, and contains a private misspelling `createAuthentocationService`.
- Role definitions live in `src/service/authentication.ts`, so authorization middleware imports a large service module to obtain `Role`.
- Standard names differ across enum keys and columns, for example `standardHC` versus `standardHc` and `fileStandardHcUrl`.
- Queue job names and payloads are string literals duplicated between producers and the worker switch.
- Answer latest-log queries are still repeated across services and are part of domain correctness. Cover latest-log queries are not: they belong to `src/service/coverStatus.ts` and a second implementation is a review failure (ADR-0010).
- The API and both Nginx configurations separately define the 130 MB request limit.

Treat these as cross-file change indicators: search the repository before modifying any one occurrence.

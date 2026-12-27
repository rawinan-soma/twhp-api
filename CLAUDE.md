# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development (hot-reload, pino-pretty logs)
bun run dev

# Production
bun run start

# BullMQ worker process (separate from API)
bun run worker

# Database
bun run db:push    # Push schema.ts to DB via drizzle-kit (no migration files)
bun run db:seed    # Seed from seed_data/ (CSV + JSON)
```

`package.json`'s `test` script is a placeholder that exits 1. The real runner is `bun test <files>`.
Test files are the isolated ones listed below, `*.integration.test.ts` files that need
a disposable PostgreSQL, and `src/service/evaluator-review.pastyear.test.ts`, which skips without a
database but writes to one when `DATABASE_URL` is reachable — treat it as an integration file.
`docs/testing.md` owns the file counts.

```bash
# Isolated only — safe anywhere. 485 pass / 1 skip / 8 fail as of 2026-12-27 (Linux, Bun 1.3.6);
# every file passes when run alone.
# Bun runs the files in filesystem order, not this order; when auth-dev-bypass's
# `utilities: () => ({})` stub loads before evaluation-period.test.ts (as on Linux), that file's
# 8 getReviewerFiscalYear tests fail. #74 fixed the stub on main only.
bun test src/config.test.ts src/middleware/guards.test.ts src/queue/schedule.test.ts \
  src/routes/admins/factories/index.test.ts src/routes/enrolls-openapi.test.ts \
  src/routes/authentication/index.test.ts src/schema/fiscal-year.test.ts \
  src/service/admin-region-province-routes.test.ts src/service/auth-dev-bypass.test.ts \
  src/service/authentication.2fa.test.ts src/service/coverStatus.test.ts \
  src/service/evaluation-period.routes.test.ts src/service/evaluation-period.test.ts \
  src/service/evaluator-province-routes.test.ts src/service/factory-closed-year.test.ts \
  src/service/fiscal-year-routes.test.ts src/service/pagination-routes.test.ts \
  src/service/pagination.test.ts src/service/score.test.ts src/service/verdictEmail.test.ts \
  src/utils.fiscal-year.test.ts

bun ./node_modules/.bin/biome check src   # read-only lint; the package scripts all --write
```

Never run bare `bun test` or a `*.integration.test.ts` file until `DATABASE_URL` names a disposable
database — the preload falls back to the ordinary local `twhp` database and the tests mutate it.

**Docker** (uses `docker.env`):
```bash
docker compose --profile dev up --build        # Dev with hot-reload (rebuild on schema/dep changes)
docker compose --profile production up         # Production build
```
The `migrate-dev` service runs `db:push && db:seed` as a one-shot before `api-dev` starts. If schema changes don't apply after `down -v && up`, always pass `--build` — Docker caches the `twhp-api:dev` image.
Both `docker.env` and `seed_data/` are git-ignored and must be supplied out of band; without
`seed_data/`, `migrate-dev` fails with `ENOENT ... /app/seed_data/provinces.csv` and `api-dev` never
starts. The `staging` and `production` profiles also need the external network:
`docker network create shared-web-network`.

`worker-dev` bakes its source in at `build` (`target: build`) — it has **no bind mount**, so it does
not hot-reload and `up -d` without `--build` keeps running the old code indefinitely, even while
`api-dev` is rebuilt around it. **Any change under `src/worker/` or `src/queue/` needs
`docker compose --profile <dev|staging> up -d --build worker-dev`.** A stale worker is silent: the
API enqueues the new payload shape and the old worker quietly ignores the fields it doesn't know
(this is what dropped the safety-officer `cc` from verdict emails on staging for two weeks —
see `.scratch/verdict-email-safety-officer/issues/01-safety-officer-cc-not-delivered.md`).
Production runs a compiled `./worker-bin` from `rawinan/twhp-elysia-api:latest`; that image must be
rebuilt and pushed, not just restarted.

## Architecture

**Runtime**: Bun + ElysiaJS. Prefer `Bun.env`, `Bun.SHA256` etc. over Node equivalents.

**API prefix**: All routes under `/twhp/api`. OpenAPI docs at `/twhp/api/document`. Health check at `/twhp/api/health` (skipped from request logs).

### Routing (autoload)

Routes are **auto-registered** from `src/routes/` via `elysia-autoload` in `src/index.ts`. There is no manual route registration and no `src/controller/` folder — files under `src/routes/<domain>/[...nested]/index.ts` are the route layer.

Each route file exports a default `(app: App) => app.group(...)` that attaches guards, defines endpoints, and wires `xxxService` methods. Nested folders become nested path segments (e.g. `src/routes/factories/assessments/index.ts` → `/twhp/api/factories/assessments/*`).

### Layer structure (per domain)

- `src/routes/<domain>/**/index.ts` — ElysiaJS route definitions with TypeBox validation + OpenAPI detail
- `src/service/<domain>.ts` — Business logic, exported as a singleton via `createXxxService(db)` factory
- `src/schema/<domain>.ts` — TypeBox DTOs for request/response validation

### Services

Services follow the factory-function pattern:
```ts
export const createXxxService = (database: typeof db) => ({ ... });
export const xxxService = createXxxService(db);  // singleton at bottom of file
```
Routes import the `xxxService` singleton. The `createXxxService(db)` factory exists so services can be instantiated against a test/alt DB if needed.

**Services return `status(code, body)` (Elysia's `ElysiaCustomStatusResponse`) rather than throwing.** Routes check for these and return them directly. Global error handler in `src/index.ts` catches unexpected errors and returns 500 with an error log.

### Schemas

`src/schema/index.ts` auto-generates base TypeBox schemas from Drizzle tables via `drizzle-typebox` (`createSelectSchema`, `createInsertSchema`, `createUpdateSchema`). Domain files in `src/schema/` extend these — when adding DTOs, compose from `BaseXxxSelect/Insert/Update` rather than re-declaring column shapes.

### Auth flow

- Cookie-based JWT: `Authentication` (access) + `Refresh` cookies
- `src/middleware/jwt.ts` — `jwtPlugin` globally derives `jwtPayload`; verifies access token, auto-rotates refresh token, or returns 401
- `src/middleware/rbac.ts` — `requireRoles(...roles)` plugin guards routes by role
- `src/middleware/guards.ts` — Pre-composed guards: `adminGuard`, `factoryGuard`, `evalGuard`, `officerGuard` (use these in routes, don't compose `jwtPlugin + requireRoles` manually)
- Roles enum in `src/service/authentication.ts`: `Factory`, `Provincial`, `Evaluator`, `DOED`

### Database

PostgreSQL via Drizzle ORM. **Single-file schema** at `src/drizzle/schema.ts`. `drizzle.config.ts` points to it. DB client is a plain `drizzle(env.DATABASE_URL)` export from `src/drizzle/index.ts`.

**Do not edit drizzle migration output directly** — generate schema changes via schema.ts and use `db:push` for dev. For production, import CSV/data directly (see `migrate-prod` in compose).

**Standard enum**: The `standardTypes` pgEnum has 11 values in camelCase: `standardHC`, `standardSAN`, `standardSANPlus`, `standardWellness`, `standardSafety`, `standardTIS18001`, `standardISO45001`, `standardISO14001`, `standardZero`, `standard5S`, `standardHAS`. These match the keys used in `standardBoolMap`/`standardUrlMap` inside `src/service/answer.ts`, and must stay in sync with `seed_data/questions.json`.

### Cover status

Current Cover status is the `coverLogs` row with the greatest **serial `id`**, never the greatest
timestamp. That rule has one owner: `src/service/coverStatus.ts`, which exports
`latestCoverLogLateral(db)` for a `LEFT JOIN LATERAL` in list/count queries and a standalone read for
one already-known Cover. Every query that filters, counts, or paginates on Cover status must import
from it; a second correlated subquery over `coverLogs` is a review failure. See
`docs/adr/0010-lateral-latest-cover-log-resolution.md`.

Answer status follows the same latest-log rule but is **not** yet centralized.

### Pagination

The nine staff list endpoints — `/{admins,evaluators,provincialOfficers}/{factories,enrolls,score}` —
return an `{ items, meta }` envelope built from `src/schema/pagination.ts`. Compose `PaginationQuery`
into the route's existing query schema with `t.Composite`; do not replace it. Every paginated query
must impose a total order, or OFFSET has no defined meaning. Every other list stays a bare array.
See ADRs 0007, 0009, and 0011.

### Review verdicts

An evaluator's `change_score` is **terminal**: it writes `recommended`, keeps `verdict_choice` and
`description`, preserves evidence, and the factory has no response to it — `accept` and `redo` both
return 400. Only a hard reject bounces the Cover and deletes files, and on a standard-backed question
it also deletes the named standard certificates and un-claims them for the fiscal year.

The classification is normative and must not be narrowed to a status test:

> A hard reject is `status = 'rejected'` **AND** `verdict_choice IS NULL`.
> A settled score change is any Answer whose latest log carries a non-null `verdict_choice`.

Rows written before 2026-08-25 are `rejected` **with** a `verdict_choice`; they are score changes. No
migration was run. Finalize writes the settled Verdict Score into `answers.selected_choice` and is the
only writer of `finished`. See `docs/adr/0012-score-changes-are-terminal.md`.

During the evaluation period (1–31 Oct, the prior year) a hard reject is refused with 400 on verdict
save and on finalize, because the factory can no longer edit a closed year. Approve or change the
score instead (ADR-0012, amended).

### Grade ladder

Five grades, first match wins: `consec-gold` → `gold` → `silver` → `certificate` → `joined`. `gold`
gates on `special == 1` only (full score = the literal `"3"`; `n/a` never satisfies a gate;
`special == 3` gates no tier). `consec-gold` adds `special == 2` and a gold-tier `Awards` row (`gold` or `consec-gold`) in the
**Cover's own** fiscal year − 3. `computeGrade` is pure and takes that history as an input; the one
reader of `Awards` for "did this factory hold gold in year Y" is `src/service/awardHistory.ts` — a
second ad-hoc query over `Awards` for it is a review failure. The Grade is stored at finalize, so
the gate change never re-scores a past Cover. See `docs/adr/0014-consec-gold-and-the-gold-gate.md`.

### Provincial read-only review

A Provincial Officer reads Covers in its province through the **same**
`evaluatorReviewService.getAnswers` and `AnswerViewSchema` the Evaluator and DOED reads use — there is
no parallel provincial read, and adding one is a review failure. Two rules fire only for
`ReviewerScope.kind === "province"`:

> An `in_progress` Cover returns `404 { message: "cover not found" }`, byte-identical to the
> out-of-province response — never a 403, which would confirm the Cover exists.
> While `in_review`, every Answer's `verdictChoice` and `description` are forced `null` and its
> per-Answer `status` is forced `in_review`. Standard certificates are never redacted.

The redaction lives in the service, not the route, so any route reusing `getAnswers` inherits it. The
Officer resolves at level `ODPC` **for category filtering only** — it means "all five categories",
never authority; no write route may be exposed under `provincialOfficers/**`. Any change to the
verdict fields needs a province-scope test alongside the Evaluator one. See
`docs/adr/0013-province-scoped-read-only-cover-review.md`.

### Fiscal year

All enrollment/cover queries are scoped to the current fiscal year (Oct 1 – Sep 30). Always use `utilities().getFiscalYear()` from `src/utils.ts` — don't hand-roll date boundaries.

**Evaluation period.** The fiscal year that just ended stays under evaluation for 31 days after the
Oct 1 rollover (through 31 Oct, `EVALUATION_DAYS`). During it, every reviewer level may save
verdicts on that year (`finalize` stays ODPC-only), and the nine staff list endpoints default to it
when `?fiscalYear` is omitted. When it ends, the year is closed to every Evaluator level, ODPC
included (`403`); only a DOED admin (`scope.kind === "national"`) may still write to it (#78). Staff-side list reads use `utilities().getReviewerFiscalYear()`;
factory-side reads and writes keep `getFiscalYear()`. Hard rejects are refused during it (verdict save and
finalize return 400), since factories cannot edit a closed year. Factories have no grace: they finish
self-evaluation before the rollover (`resolveWritableYear`). The default window is relative to the
rollover, never literal dates. The one override is the optional config value
`EVALUATION_PERIOD_END` (ISO 8601 instant with offset): it replaces the end only when it lies in the
current fiscal year and after the 31-day end, and unset it changes nothing (ADR-0012, amended).

### File storage

MinIO-client object storage (Compose runs RustFS, S3-compatible, under the service name `minio`). Use `utilities().uploadFile(file)` / `utilities().deleteFile(url)` / `utilities().getPresignedUrl(name)` from `src/utils.ts`. Files are stored with UUID filenames; only the filename (not full URL) is persisted to DB — the presigned URL helper rewrites internal Docker hostnames to public-facing ones via `MINIO_PUBLIC_URL`.

**File I/O is always done outside DB transactions** — upload first, then run the transaction with resulting URLs. See `src/service/answer.ts` for the pattern.

### Background jobs

BullMQ + Redis. Queue in `src/queue/email.ts`, worker in `src/worker/email.ts`, entrypoint `src/workers.ts` (run as separate process via `bun run worker`). `src/workers.ts` also registers the `factory-validation-reminder` job scheduler at 08:30 on weekdays (`30 8 * * 1-5`, time zone `Asia/Bangkok` pinned in `src/queue/schedule.ts`).

### Config

All env vars are validated at startup in `src/config.ts`. Missing or malformed vars throw immediately. Required: `DATABASE_URL`, `APP_PORT`, `AUTH_JWT_SECRET`, `AUTH_TOKEN_EXP`, `REFRESH_JWT_SECRET`, `REFRESH_TOKEN_EXP`, `COOKIE_SECURE`, `REDIS_HOST`, `REDIS_PORT`, `SMTP_*`, `FRONTEND_URL`, `MINIO_*`. Add new env vars here — don't reach for `Bun.env` directly elsewhere.

### Logging

Uses `@bogeychan/elysia-logger` with custom Bangkok timestamp. `onError` classifies errors into expected (`VALIDATION`, `INVALID_FILE_TYPE`, `PARSE` → 400), `NOT_FOUND` → 404, and unexpected → 500. `onAfterResponse` logs any 4xx that wasn't already logged by `onError`. Don't add ad-hoc `console.log` for error handling — rely on this flow.

## Human-Agent Collaboration Model

### Roles
- **Human**: Defines requirements, makes architecture decisions, reviews changes, specifies routes, endpoints, context (parameters, body, query), response schemas, and service-layer logic.
- **Agent**: Implements service-layer logic and fills in response schemas according to spec.

### Workflow
1. Human describes the task and context (often as route-file comments or a verbal spec).
2. Agent analyzes and proposes an approach before implementing.
3. Agent edits the relevant service/route, reusing existing helpers where possible.
4. Human reviews and approves or requests changes.
5. Agent does not push to remote without explicit permission.

### Constraints
- Do not commit directly to `main`/`master`.
- Do not modify drizzle migration files directly — generate them and wait for human review.
- Ask first if a task is unclear — do not assume and implement.
- Ask for permission before installing any new dependency.
- For large tasks, break into subtasks and confirm approach first.

## Agent skills

### Issue tracker

Issues live in GitHub Issues (`rawinan-soma/twhp-api`, via `gh`) as of 2026-11-06. Earlier tickets under
`.scratch/` are legacy history. See `docs/agents/issue-tracker.md`.

### Triage labels

Default label vocabulary (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context — one `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Handover documentation

`docs/` is a maintained handover set. Start at `docs/handover.md`, then `docs/README.md` for the
reading order and task-to-document map. `README.md` is the project entry point. `AGENTS.md` is the
working agreement for agents on this repository — read it before non-trivial work.

Read the relevant ADR before changing scoring, authentication, review/finalization, evidence
deletion, list pagination, Cover-status resolution, what a reader role may see of a Cover, or staff
invitations (ADR-0015).
ADR-0006 is superseded in full by ADR-0012;
ADR-0004's consensus loop is superseded in part by it.

When a public contract or business rule changes, update the affected guide and ADR in the same
change.

# API conventions and integration behavior

This document describes the current HTTP contract and integration behavior of the TWHP API, verified on 2026-08-25 and re-checked on 2026-09-02, 2026-11-11, and 2026-12-27. On 2026-12-27 the OpenAPI snapshot was identical to the document served by the app. It is a conventions guide, not a complete route reference. For endpoint-specific fields, see the [generated API reference](api/API.md) or [OpenAPI snapshot](api/openapi.json); when generated artifacts differ from route/service code, the code is authoritative.

Known defects and contract drift are called out explicitly so clients do not mistake current behavior for the intended long-term design.

## Base path and route discovery

All application routes are mounted below `/twhp/api` by [`src/index.ts`](../src/index.ts). The live OpenAPI UI is available at `/twhp/api/document`.

Routes are auto-registered from `src/routes/` by `elysia-autoload`. Directories become path segments, and `[param]` files or directories become path parameters. For example:

```text
src/routes/evaluators/covers/[coverId]/answers/[answerId]/verdict/index.ts
→ POST /twhp/api/evaluators/covers/{coverId}/answers/{answerId}/verdict
```

Route files use `""` for their exact autoloaded path and normally use a leading slash for child paths. New routes should preserve that convention.

## Public and protected surfaces

Paths in this section omit the common `/twhp/api` prefix.

| Surface | Access |
| --- | --- |
| `GET /health` | Public |
| `GET /document` and OpenAPI assets | Public |
| `GET /location/**` | Public |
| `POST /factories/register` | Public |
| `POST /authentication/login` | Public |
| `POST /authentication/login/verify-otp` | Public |
| `POST /authentication/login/resend-otp` | Public |
| `POST /authentication/reset-password-request` | Public |
| `POST /authentication/reset-password` | Public |
| `POST /authentication/accept-invitation` | Public |
| `GET /factories/assessments/questions` | Any authenticated role |
| Other `/factories/**` routes | `Factory` role |
| `/admins/**` | `DOED` role |
| `/evaluators/**` | `Evaluator` role |
| `/provincialOfficers/**` | `Provincial` role |
| `GET /authentication`, `POST /authentication/logout` | Any authenticated role |
| `GET /file/presigned-url` | Any authenticated role; see the authorization defect below |

Role guards are composed in [`src/middleware/guards.ts`](../src/middleware/guards.ts). A route that mounts a guard rejects every other authenticated role with 403, and `src/middleware/guards.test.ts` checks this for every autoloaded route. Protected routes do not use Bearer authentication.

### Cookie authentication

Clients must retain and send two HTTP-only cookies:

- `Authentication`: access JWT
- `Refresh`: refresh JWT

Cookie options are defined by `authenticationService.helper.getCookieOption` in [`src/service/authentication.ts`](../src/service/authentication.ts):

- `HttpOnly`
- `SameSite=Lax`
- `Path=/`
- `Secure` according to `COOKIE_SECURE`
- `Max-Age` from `AUTH_TOKEN_EXP` or `REFRESH_TOKEN_EXP`

When the access token is absent or invalid and a refresh string matches the one stored database hash, [`src/middleware/jwt.ts`](../src/middleware/jwt.ts) silently issues a new access cookie. Current code does **not** cryptographically verify that refresh JWT's signature or expiry before rotation; the exact retained token can mint sessions after `exp`. See [Authentication and authorization](authentication-authorization.md#access-verification-and-refresh). The refresh cookie rotates only after its decoded (unverified) `exp` enters the latter half of its configured lifetime. A newer login or rotation can replace the stored hash and invalidate an older device's refresh string while that device's access token remains valid until expiry.

Browser clients using a separate origin must send credentials explicitly. The repository does not configure CORS, an Origin check, or a CSRF token. Whether every deployed frontend is same-origin or same-site is currently unknown; deployment owners must confirm the CORS/CSRF posture before enabling cross-origin credentialed requests.

### Login and OTP

`POST /authentication/login` returns one of two HTTP 200 shapes:

```json
{
  "message": "login successful",
  "user": { "id": 1, "role": "Factory", "username": "factory01", "full_name": "..." }
}
```

```json
{
  "twoFactorRequired": true,
  "challengeId": "opaque-id",
  "email": "r****@example.com"
}
```

Submit a six-digit OTP to `/authentication/login/verify-otp`. OTP challenges are stored in Redis and default to:

- five-minute challenge TTL;
- five attempts per challenge;
- 60-second resend throttle;
- ten failures per account within a 15-minute failure window.

OTP, password-reset, and Invitation email jobs request three attempts with five-second fixed backoff.

Factory accounts bypass OTP. DOED accounts are mapped to the OTP-required state. Seeded Evaluator and Provincial accounts bypass OTP until their first-password flag has been changed, then require OTP. An account created by accepting an Invitation has the flag set already, so it requires OTP from its first login ([ADR-0015](adr/0015-invitations-are-separate-from-accounts.md)).

Development may bypass staff OTP with the `x-dev-bypass` header only when `DEV_SKIP_OTP=true`, `COOKIE_SECURE=false`, and the header matches `DEV_BYPASS_SECRET`. This control is hard-blocked when secure cookies are enabled. See [ADR-0002](adr/0002-email-otp-2fa-for-staff.md) for the staff OTP design.

## Requests and validation

### JSON and multipart bodies

JSON is the default request format. The following file-bearing operations require `multipart/form-data`:

- `POST /factories/enrolls`
- `PATCH /factories/enrolls`
- `POST /factories/assessments/answers`
- `PATCH /factories/assessments/answers`
- `POST /factories/assessments/answers/negotiate`

`PATCH /admins/factories/validate/{id}` is the reverse case: it reads only JSON or an empty body. Malformed JSON, a JSON value that is not an object, and any non-JSON body, multipart included, return 400 and leave the Factory pending, so a Prior Award can never be silently dropped. See [frontend handoff](frontend-handoff.md), section 8.

Each uploaded file must be a PDF no larger than 10 MiB. Enrollment bodies support up to eleven standard-certificate files; answer bodies support up to nine evidence files. The Elysia server and Nginx API location allow a total body size of 130 MiB, but the per-file TypeBox limits still apply.

Multipart numeric fields use `t.Numeric()` and decode numeric strings to numbers. Enrollment standard booleans accept actual booleans or the exact strings `"true"` and `"false"`. Answer choices are strings: `"0"`, `"1"`, `"2"`, `"3"`, or `"n/a"`.

Answer PATCH requests have no field for deleting a single evidence file. Omitting a file keeps the stored one, and supplying a PDF replaces it. On a `special=3` question, changing the choice also clears the evidence of the choices that are no longer selected. On every other question, old evidence stays even when the choice is lowered.

### DTO and serialization style

Domain schemas normally compose Drizzle-derived base schemas from [`src/schema/index.ts`](../src/schema/index.ts). Request DTOs generally use camelCase.

Responses do not have one global casing convention:

- enrollment, scoring, and evaluator-review responses mostly use camelCase;
- factory list/detail responses use snake_case;
- authentication mixes styles such as `full_name`, `change_pw`, and `eval_level`.

Clients must follow each endpoint schema and must not apply a global case conversion.

### Partial profile updates

`PATCH /factories`, `PATCH /admins/factories/{id}`, and `PATCH /admins` accept any subset of their fields. The service writes only the fields the request supplies, and it writes the `Accounts` row and the profile row in one transaction, so a refused request changes nothing. A body with no fields returns 200 and changes nothing.

On the two Factory routes, an empty `password` counts as absent and keeps the current password. A supplied `subdistrictId` also sets the province and district. An unknown `subdistrictId`, including `0`, returns 400 `invalid subdistrict id`. On `PATCH /admins`, a password needs at least 12 characters.

### Factory deletion

`DELETE /admins/factories/{id}` returns one of three results:

| Status | Condition | Effect |
| --- | --- | --- |
| 200 | The Factory has no `Awards` or `Enrolls` row. | The `Factories` and `Accounts` rows go together. The username and email can register again. |
| 400 | The Factory has an `Awards` or `Enrolls` row, including one that commits during the delete. | Nothing changes. `message` states the reason. |
| 404 | The id has no `Factories` row. | Nothing changes. This covers staff accounts and a repeat delete. |

### Parameters, filtering, and ordering

Path identifiers are numeric. Current routes mix `t.Number()` and `t.Numeric()`; clients should send plain decimal path segments.

#### Pagination

Nine staff list endpoints accept offset pagination and return a `{ items, meta }` envelope. Every other route is unpaginated and returns its bare shape; this is a deliberate scoped exception, not a global wrapper ([ADR-0007](adr/0007-pagination-envelope-scoped-exception.md)). An endpoint gets the envelope if and only if its result set grows with the data — bounded collections such as the question set, per-cover answers, and location lookups stay bare arrays.

```
GET /twhp/api/admins/factories?page=2&limit=50
```

| Parameter | Type | Default | Range | Notes |
|-----------|------|---------|-------|-------|
| `page` | integer | `1` | `>= 1` | 1-indexed; the first page is `1`. |
| `limit` | integer | `20` | `1..100` | The `100` ceiling is a resource-exhaustion control, enforced before any query runs. |

Both are optional. `page=0`, `limit=0`, `limit=101`, and fractional or non-numeric values are rejected with HTTP 400 by the global handler.

The response is:

```json
{
  "items": [],
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 }
}
```

`total` is the number of rows matching the complete filter predicate, not the number of items returned. `totalPages` is `ceil(total / limit)`, and `0` when `total` is `0`. A page past the last page is a successful, empty result — HTTP 200 with accurate `meta`, not a 404.

Existing `404` responses on these routes are **not** wrapped. `{ "message": "invalid evaluator" }` and `{ "message": "officer not found" }` keep their bare shape, so a missing staff record stays distinguishable from an empty page.

There is no cursor pagination, no `hasNext`/`hasPrev`, and no general client-selected sorting.

#### Fiscal year

Thirteen read endpoints accept an optional `fiscalYear` query parameter — the nine staff lists above, plus the four Factory self-reads (`/factories/enrolls`, `/factories/assessments/covers`, `/factories/assessments/answers`, `/factories/assessments/score`).

```
GET /twhp/api/admins/enrolls?fiscalYear=2026&page=2&limit=50
```

The value is a **Common Era** year, labelled by the year the fiscal year *ends*: `2026` means 1 October 2025 through 30 September 2026. Buddhist Era is a presentation concern owned by the client, which renders `fiscalYear + 543` (2026 → พ.ศ. 2569). No BE value crosses the API in either direction.

**Omitting the parameter selects the current fiscal year**, with one exception: the nine staff list endpoints default to the fiscal year that just ended during 1–31 Oct (see [Evaluation period](#evaluation-period)). Factory-side endpoints always default to the current year. The bounds are 2000–2100 and are declared once in `src/schema/fiscal-year.ts`; an out-of-range or fractional value is rejected with 400 before any query runs. A valid year holding no data returns an empty page (`meta.total: 0`) or the endpoint's existing not-found shape — never an error implying the year itself is invalid.

Addressing is open-ended in both directions and applies to **reads only**. The Factory assessment writes accept `fiscalYear` too, but refuse any year except the current one with 403. Reviewer writes take the year from the Cover. See [Fiscal-year write authority](#fiscal-year-write-authority).

Responses carry the resolved `fiscalYear` so a client never has to infer it from a date. The value is the year the query was scoped to, not a per-row derivation — every row a fiscal-scoped query returns belongs to that year by construction. The one exception is described under [Filters](#filters): the Factory list with `enrolled=false` disables fiscal-year filtering entirely, so its rows may span years and the field is **omitted** rather than guessed.

#### Fiscal-year write authority

Reads may address any fiscal year (see [Fiscal year](#fiscal-year)). **Writes are current-fiscal-year only, with two exceptions:** the evaluation period and closed-year authority. A Factory has no exception: it finishes self-evaluation before the 1 Oct rollover.

| Actor | May write a closed fiscal year? |
|-------|-------------------------------|
| Any evaluator or DOED admin | **Verdict saves only, during the evaluation period** — 1 Oct through 31 Oct, for the year that just ended (see below). Finalize remains ODPC-only |
| DOED admin | **Yes**, on review and finalize. Does not expire |
| Evaluator at level `ODPC` | **Only during the evaluation period**, on review and finalize, within its existing region. After the period: refused with `403 fiscal year {N} is closed; only DOED may write to it` |
| Evaluator at level `Mental` or `DOH` | Only verdict saves during the evaluation period. After the period: refused with the same `403` |
| Provincial Officer | No — has no write path |
| Factory | **No.** Closed years are refused with `fiscal year {N} is closed to factories`; there is no grace window |

The target year of an evaluator write is read from the Cover's Enrollment; it is never named by the request. A request that could nominate its own year could relabel which year it is editing.

The ODPC deadline is the end of the evaluation period of that year: a FY2570 Cover is writable by an ODPC Evaluator until 1 Nov 2027 00:00 Bangkok, or until `EVALUATION_PERIOD_END` when it applies. Before 2026-12-02 (#78) an ODPC Evaluator had no deadline, and the refusal message read `only ODPC may write to it`.

Region scope is unchanged by any of this. Authority over a closed year does not widen geographic reach, and an out-of-region caller receives the existing `404 cover not found` rather than a year-related message — so no caller learns that a Cover exists in a particular year.

#### Evaluation period

For **31 days** after the fiscal-year boundary (1 Oct up to 1 Nov 00:00 Bangkok, i.e. through 31 Oct), the fiscal year that just ended is still being audited. A Factory enrolled in FY2570 is audited until 31 Oct of FY2571. During that period:

- every Evaluator level and DOED may save verdicts on Covers of that year, not only ODPC. `finalize` stays ODPC-only (ADR-0003);
- staff list reads (`/{admins,evaluators,provincialOfficers}/{factories,enrolls,score}`) default to that year when `fiscalYear` is omitted. From 1 Nov they default to the current year again. An explicit `fiscalYear` always wins;
- hard rejects are refused (`400`) on Covers of that year, on verdict save and on finalize, because the factory can no longer edit a closed year and a bounced Cover would be stranded. Approve or change the score instead. Rejects saved before the rollover must be re-saved before finalize;
- factory-side reads and `getFiscalYear()` are unchanged.

The default period is a rule relative to the boundary, not a date range: `EVALUATION_DAYS` and `evaluationPeriodApplies` in `src/utils.ts`.

**One-off extension.** The optional env var `EVALUATION_PERIOD_END` (an ISO 8601 instant with an offset, e.g. `2027-01-01T00:00:00+07:00`) replaces the end of the period when it lies in the current fiscal year and after the default end. It only extends: an earlier value, or one in another fiscal year, is ignored. Every rule above then holds until that instant, including the `400` on hard rejects. Unset it and redeploy to fall back to the 31-day rule. See ADR-0012.

#### Factory writes

A Factory writes only the **current** fiscal year. These four endpoints accept `fiscalYear`, but only the current year is admitted:

- `POST /factories/assessments/answers`
- `PATCH /factories/assessments/answers`
- `POST /factories/assessments/answers/negotiate`
- `POST /factories/assessments/submission`

The other factory write endpoints (`POST /factories/assessments/covers`, `POST` and `PATCH /factories/enrolls`) are current-year only as well. A prior-year write is refused with `fiscal year {N} is closed to factories`. A Cover already at `in_review` is not Factory-writable, and a `finished` Cover is never reopened by anyone.

#### Fiscal-year expiry

**Nothing happens at the rollover.** A Cover still `in_progress` stays `in_progress`, permanently. There is no sweep, no scheduled job, no persisted expiry marker, and no terminal status — `coverStatus` has exactly three values and none was added.

Expiry is a change in *who may write*, not in *what the Cover is*. Such a Cover remains readable by every role within its normal scope, remains writable by every Evaluator level during its evaluation period and by DOED without deadline (an ODPC Evaluator's authority ends with the period, #78), and remains non-scorable exactly as any `in_progress` Cover already was.

#### Breaking change

All nine endpoints below changed from a bare JSON array to the `{ items, meta }` envelope, and now return at most `limit` rows per request (20 by default) instead of the complete set:

- `GET /twhp/api/admins/factories`
- `GET /twhp/api/admins/enrolls`
- `GET /twhp/api/admins/score`
- `GET /twhp/api/evaluators/factories`
- `GET /twhp/api/evaluators/enrolls`
- `GET /twhp/api/evaluators/score`
- `GET /twhp/api/provincialOfficers/factories`
- `GET /twhp/api/provincialOfficers/enrolls`
- `GET /twhp/api/provincialOfficers/score`

Item field names, casing, filters, role guards, and region and province scoping are unchanged. A client that read the array directly must now read `items` and page through `meta.totalPages`.

Fiscal-year scoping was subsequently made addressable rather than implicit — see [Fiscal year](#fiscal-year). Omitting `fiscalYear` selects the current fiscal year, except on the staff lists during the evaluation period.

**A consumer that needs the complete data set is not served by these endpoints.** Without paging through every page it now receives the first 20 rows and no error. A dedicated bulk-export path is planned as a separate intent and does not exist yet.

#### Ordering

Every paginated query imposes a *total order* — an ordering whose final sort column is unique. Without one, `OFFSET` has no defined meaning and rows can repeat or vanish between pages ([ADR-0009](adr/0009-offset-pagination-for-staff-lists.md)).

| List | Order |
|------|-------|
| factory lists (all three roles) | `accountId` ascending (unique) |
| enrollment lists (all three roles) | `enrollDate` descending, then `id` descending |
| score report lists (all three roles) | factory `accountId` ascending, then cover `id` ascending |
| provinces | Thai name ascending (unpaginated) |

Enrollment lists kept their existing primary direction and gained the `id` tiebreaker, because `enrollDate` is not unique. Score report lists previously had **no** `ORDER BY` at all. Ordering outside this table is not guaranteed.

#### Filters

Supported filters include:

- factory lists: required `validated`, optional `enrolled`;
- staff enrollment lists: optional `coverStatus=finished|in_progress|in_review|none`;
- Admin and Evaluator factory, enrollment, and score lists: optional area filters, described in [Region and province filters](#region-and-province-filters).

Filters are applied in SQL and are reflected in `meta.total`: the count and the page are built from the same predicate.

Current `enrolled=false` behavior does not mean “only unenrolled factories.” It disables the current-fiscal-year enrollment-date filter. The evaluator and provincial variants still require at least one enrollment row to exist, but this is now expressed as a correlated `EXISTS` predicate rather than an inner join ([ADR-0008](adr/0008-exists-subquery-for-enrolled-filter.md)) — so a factory with several enrollments appears once, not once per enrollment. Treat the `enrolled=false` semantics as current implementation behavior, not a stable semantic contract.

Because `enrolled=false` disables the fiscal-year predicate, `fiscalYear` has **no effect** on that path, and the rows returned may span several fiscal years. The `fiscalYear` field is therefore omitted from those items rather than being set to a value that would not be true of every row.

#### Region and province filters

| Route | Optional numeric query params |
|-------|-------------------------------|
| `GET /twhp/api/admins/factories` | `region`, `provinceId` |
| `GET /twhp/api/admins/enrolls` | `region`, `provinceId` |
| `GET /twhp/api/admins/score` | `region`, `provinceId` |
| `GET /twhp/api/evaluators/factories` | `provinceId` |
| `GET /twhp/api/evaluators/enrolls` | `provinceId` |
| `GET /twhp/api/evaluators/score` | `provinceId` |

Provincial Officer lists have neither param. The live OpenAPI document at `/twhp/api/document` and the static files under `docs/api/` list them.

`region` is a health region number. `provinceId` is a `province_id` from `GET /twhp/api/location/provinces`. Without these params, an Admin list covers every region and an Evaluator list covers the Evaluator's whole region.

These filters combine with AND, with each other and with the `validated`, `enrolled`, `coverStatus`, `fiscalYear`, and pagination params. `meta.total` counts only the filtered rows.

The Evaluator routes do not declare `region`. The server reads the health region from the Evaluator's account at every level and always applies it. A `region` sent by the client has no effect.

Each of these requests returns `200` with `items: []` and `meta.total` 0:

- a `region` and a `provinceId` that do not belong together.
- an unknown numeric `region` or `provinceId`.
- a `provinceId` outside the Evaluator's region.

The server does not look up these values and returns neither `403` nor `400` for them. A non-numeric value fails query validation and returns `400`, as [Validation status](#validation-status) describes.

#### Factory name search

Every paginated staff list accepts an optional `search` query parameter: `GET /twhp/api/{admins,evaluators,provincialOfficers}/{factories,enrolls,score}`.

`search` narrows the list to rows whose factory's Thai or English name contains the term. The match ignores letter case and treats the term as one string, so `Motors Toyota` does not match `Toyota Motors`. `%`, `_`, and `\` in the term match only those characters.

The server removes surrounding spaces before matching. An empty or whitespace-only value applies no filter. A term longer than 100 characters, measured before the spaces are removed, fails query validation and returns `400`, as [Validation status](#validation-status) describes.

`search` combines with AND with every other filter and with the caller's region or province scope, so it never adds a row the list would not otherwise return. `meta.total` and `meta.totalPages` count only the matches, and each list keeps its existing order. Evaluator and Provincial Officer factory lists still exclude a factory that has never enrolled.

Enrollment and Score Report rows show only the Thai name, but a row can match on either name.

#### Data for filter dropdowns

`GET /twhp/api/location/provinces` is public and returns a bare array of `{ name_th, province_id, health_region }` rows.

`GET /twhp/api/authentication` returns the current session. Its `region` field is the health region for an Evaluator at any level, and `null` for Admin, Provincial Officer, and Factory accounts.

Frontend filtering on these fields is for display only and is not a security control. The [frontend handoff](frontend-handoff.md), section 7, describes how each role builds its dropdowns.

### Validation status

The global error handler maps validation, body parse, and invalid-file-type failures to HTTP 400. Its response is normally:

```json
{
  "message": "...",
  "on": "body",
  "property": "/field",
  "summary": "..."
}
```

The optional fields depend on whether the framework error message can be parsed. Some route-level tests mount routes without the global handler and therefore observe Elysia's default 422; deployed root-app behavior is 400.

Input strength is not uniform. For example, admin password updates require 12 characters and Invitation acceptance requires 8, while registration, password reset, and first-password routes use unconstrained `t.String()` and accept an empty password. Factory update also uses `t.String()`, but treats an empty password as absent. Enrollment creation accepts an unformatted optional safety-officer email, while enrollment update validates email format. Consumers should not infer validation rules from a related endpoint.

## Responses and errors

Successful reads normally return an object or array directly, without an envelope. The nine paginated staff list endpoints are the one exception and return `{ items, meta }` — see [Pagination](#pagination) and [ADR-0007](adr/0007-pagination-envelope-scoped-exception.md). Mutations normally return `{ "message": "..." }`; verdict and finalize operations add identifiers or state.

Empty lists normally return `[]`; the nine paginated staff lists return `{ "items": [], "meta": { ... } }` instead. One important exception is `GET /factories/enrolls`, which returns HTTP 200 with `{ "message": "no enrollment found" }` when no current enrollment exists.

Expected service failures usually use:

```json
{ "message": "human-readable text" }
```

Do not branch on exact message strings. Spelling, capitalization, examples, and actual service text are not fully consistent.

Global errors from [`src/index.ts`](../src/index.ts) are:

| Condition | Status | Body |
| --- | ---: | --- |
| Validation, parse, invalid file | 400 | `{message, on?, property?, summary?}` |
| Unmatched route | 404 | `{"message":"Not found"}` |
| Unexpected exception | 500 | `{"message":"Unexpected error"}` |

Authentication middleware returns 401 JSON with `unauthorized` or `session expired`. Role denial currently returns HTTP 403 with the bare string `forbidden`, while domain-level 403 responses return `{message}`.

### Documented and actual status drift

The following operations are declared as HTTP 201 in their route schemas and generated OpenAPI, but their current handlers return plain objects and therefore respond with HTTP 200:

- `POST /factories/register`
- `POST /factories/enrolls`
- `POST /factories/assessments/covers`
- `POST /authentication/reset-password-request`

This is confirmed current behavior. Declaring a `201` response schema does not set the Elysia response status.

Declared error unions are also incomplete. Current examples include:

- enrollment creation can return `invalid factory id`;
- login challenge creation can return `account has no email address configured`;
- answer save/update/negotiate can return shorter `choice N requires file_N_1` messages;
- admin factory update documents `admin not found` but returns `factory not found`;
- file presigning documents `invalid file url` but returns `invalid file name`.

The route/service code is authoritative until the schemas and generated reference are aligned.

## Important workflows

### Factory enrollment and assessment

1. Register with `POST /factories/register` and wait for DOED validation.
2. Create the current-fiscal-year enrollment with employee counts, standard flags, and a PDF for every claimed standard.
3. Create one assessment cover with `POST /factories/assessments/covers`.
4. Read questions and save one multipart answer per question.
5. Submit the cover. Submission requires an `in_progress` cover, all questions answered, and no rejected answer awaiting negotiation.
6. Read scores only after the cover reaches `in_review` or `finished`.

Fiscal-year scope is October 1 inclusive through the following October 1 exclusive, resolved in `Asia/Bangkok` by `utilities().getFiscalYear()`. The boundary is pinned to a fixed UTC+7 offset in code rather than inherited from the host timezone, so it does not depend on container configuration.

`getFiscalYear()` with no argument resolves the current fiscal year; `getFiscalYear(2026)` resolves a nominated one. No service constructs fiscal-year boundaries itself. Read endpoints expose this through the optional `fiscalYear` query parameter — see [Fiscal year](#fiscal-year). Factory writes remain current-fiscal-year only; reviewers may also write in the cases listed under [Fiscal-year write authority](#fiscal-year-write-authority).

### Evaluator review

Evaluators read `/evaluators/covers/{coverId}/answers`. Answers are category-filtered by evaluator level; all claimed standard files are included for evaluators with cover access.

`POST .../answers/{answerId}/verdict` appends a verdict log with one of:

- `approve`, which writes `recommended`;
- `change_score`, which writes `recommended` with a `verdictChoice` and `description`. It is terminal: the factory cannot accept or redo it;
- `reject`, a hard reject, which writes `rejected` with a null `verdictChoice`.

Only ODPC, or a DOED admin acting as national ODPC, may finalize a cover. Finalize:

1. rejects the request if any answer remains `in_review`;
2. promotes every answer that is not a hard reject and not already `finished` to `finished`, and writes each settled `verdictChoice` into `answers.selectedChoice`;
3. for hard rejects only, deletes and nulls evidence, deletes and un-claims the standard certificates the question names, and returns answers scored from those certificates to `in_review`;
4. writes a cover-status transition: `in_progress` when a hard reject exists, otherwise `finished`;
5. calculates the grade and stores it in `Awards` in the same transaction as the `finished` log, with, for `consec-gold` only, how many consecutive years the award covers (`consecutiveYears` in the response, null for every other grade; ADR-0014, amended 2026-12-02);
6. attempts to enqueue a result email to the factory account email, with the safety officer in cc.

During the evaluation period, a hard reject is refused with 400 on verdict save and on finalize. See [ADR-0003](adr/0003-hierarchical-odpc-gated-cover-review.md), [ADR-0005](adr/0005-per-answer-verdict-save.md), and [ADR-0012](adr/0012-score-changes-are-terminal.md), which supersedes ADR-0006 and part of ADR-0004.

Finalize is currently non-idempotent. Already `finished` answers are skipped and the stored grade is kept, but repeating an already successful request still inserts another cover transition and enqueues another email, because the service does not gate on the latest cover status or use an idempotency key. Do not retry finalize blindly after an ambiguous client/network failure; verify the latest cover state first.

## File storage and authorization

MinIO stores uploaded files under UUID-based object names. Database columns store the object name, even where a property ends in `Url`.

Resolve an object name with:

```http
GET /twhp/api/file/presigned-url?fileName=<stored-object-name>
```

The response is `{ "url": "..." }`. [`utilities().getPresignedUrl`](../src/utils.ts) currently passes `5` as the MinIO expiry argument, so the signed URL is valid for **five seconds**. The route description that says “5-minute presigned URL” is stale prose. Do not persist or cache the signed URL.

### Confirmed authorization defects

One confirmed defect affects resource isolation: `/file/presigned-url` authorizes only that the caller has some valid session. It does not verify ownership, role, region, enrollment, cover, answer, or evaluator category before signing a non-empty filename. UUID filenames reduce guessing but do not provide authorization because legitimate names are exposed by API responses.

The Evaluator enrollment and factory detail routes (`/evaluators/enrolls/{id}`, `/evaluators/factories/{id}`) formerly ignored the evaluator's region. Since 2026-09-03 they enforce it, and an out-of-region id returns the same not-found response as a missing one.

Clients must not treat this gap as permission. Integrations should request only resources already authorized by their business scope. Server-side fixes are required for enforcement.

## External integrations and failure boundaries

### Integration topology

| Integration | Purpose | Important behavior |
| --- | --- | --- |
| PostgreSQL / Drizzle | System of record | Synchronous; domain services commonly use DB transactions |
| Redis | OTP/reset state | Challenges, throttles, failure counters, reset tokens |
| BullMQ queue `email` | Async email handoff | API producers and a separate worker process |
| Nodemailer / SMTP | Email delivery | OTP, reset, Invitation, result, revision, and reminder messages |
| MinIO | Certificates and evidence | UUID object names; short-lived presigned GET URLs |
| Nginx | Reverse proxy | API and MinIO paths; 130 MiB API request limit |

Database transactions do not include MinIO, Redis, BullMQ, or SMTP:

- uploads occur before DB insert/update, so a later failure can orphan objects;
- replacement updates can delete the old object before the DB update succeeds;
- finalize strictly deletes rejected files before its DB transaction and aborts on delete failure;
- finalize commits DB state before enqueueing email and deliberately does not roll back if enqueue fails;
- OTP/reset state is written before queueing, so queue failure can leave throttling/challenge state;
- SMTP delivery happens asynchronously and cannot change the original API response.

These are eventual-consistency workflows. An API success that mentions sending email means queued or attempted, not delivered.

### Retry, timeout, and idempotency behavior

- OTP, password-reset, and Invitation jobs request three attempts with five-second fixed backoff.
- Verdict-result jobs and the daily reminder do not configure multiple attempts.
- Verdict enqueue failure after finalize is logged and swallowed; finalize still succeeds.
- The daily reminder uses a fixed BullMQ `jobId`; OTP, reset, and verdict jobs do not.
- Per-answer verdict save is append-only; repeating the same request appends another log.
- MinIO and Nodemailer clients have no explicit application-level timeout configuration.
- `SMTP_STARTTLS` and `SMTP_SECURE` are validated environment variables but are not applied to the Nodemailer transporter.

Service-level “already exists” checks are not backed by database uniqueness for one fiscal-year enrollment per factory, one cover per enrollment, or one answer per cover/question. Concurrent requests can therefore create duplicates.

### Operational checks

If OTP or reset email does not arrive, verify Redis, BullMQ queue `email`, the separately running `bun run worker` process, and SMTP connectivity. Challenge/reset TTL can expire even while email delivery is delayed.

If finalize succeeds without an email, treat the database transition as authoritative and inspect `verdict-result-finished` or `verdict-result-in-progress` jobs. Do not re-run finalize before checking current state.

If finalize returns `failed to delete rejected answer files; finalize aborted`, the service failed during strict MinIO deletion before its DB transaction. If MinIO deletion succeeded but a later DB operation failed, database filenames may refer to removed objects.

If a signed file URL expires immediately, confirm the caller fetched it within five seconds, clocks are synchronized, and `MINIO_PUBLIC_URL` matches the Nginx `/twhp/files/` rewrite.

## OpenAPI limitations and drift

The live OpenAPI document and generated snapshots are useful for endpoint-specific request and response fields, but they are not a complete security or failure contract:

- no cookie security scheme is defined;
- protected operations do not declare security requirements;
- middleware-generated 401/403 responses are usually absent;
- common validation and unexpected-error responses are usually absent;
- a declared status can differ from the handler's actual status;
- finalize is described as taking no body in code comments, but its empty-object schema makes OpenAPI mark a request body as required while runtime accepts no body;
- the static snapshot does not record the source commit and uses API version `0.0.0`.

The public login schema also exposes the existence and conditions of the development `x-dev-bypass` header, though not its secret.

Generated API artifacts should be regenerated after route/schema changes and reviewed against runtime behavior. Until a generation check is automated, use this precedence:

1. current route and service code;
2. this conventions guide for cross-cutting behavior and known drift;
3. generated [API reference](api/API.md) and [OpenAPI snapshot](api/openapi.json).

## Related documentation

- [Generated API reference](api/API.md)
- [OpenAPI snapshot](api/openapi.json)
- [Score calculation ADR](adr/0001-score-calculated-on-demand.md)
- [Staff OTP ADR](adr/0002-email-otp-2fa-for-staff.md)
- [Hierarchical review ADR](adr/0003-hierarchical-odpc-gated-cover-review.md)
- [Verdict consensus ADR](adr/0004-verdict-score-consensus-loop.md)
- [Per-answer verdict ADR](adr/0005-per-answer-verdict-save.md)
- [Evidence deletion ADR](adr/0006-delete-files-on-change-score.md), superseded by the [terminal score change ADR](adr/0012-score-changes-are-terminal.md)
- [Invitations ADR](adr/0015-invitations-are-separate-from-accounts.md)

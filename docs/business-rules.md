# Business Rules

This document records current executable behavior, verified on 2026-08-25 (ADR-0012) and re-checked on 2026-09-02, 2026-11-11, and 2026-12-27. Current code is authoritative when `CONTEXT.md` or an ADR disagrees; contradictions are identified in each affected rule.

Confidence labels: **Verified** is directly present in code/schema/tests; **Inferred** follows from observed behavior but lacks direct runtime confirmation; **Unknown** cannot be established from the repository alone.

Related references: [domain model](domain-model.md), [database](database.md), [authentication and authorization](authentication-authorization.md), [API](api/API.md), and [technical debt](technical-debt.md).

## Identity, eligibility, and ownership

### BR-01 — Factory registration, validation, and login

- **Rule:** Registration atomically creates `Accounts(role=Factory)` and `Factories(isValidate=false)`. Location is derived from a valid subdistrict. Factory password login requires `isValidate=true`.
- **Implementation:** `src/service/factory.ts:register`; `createFactoryHelper.getFactoryLocation`; `src/service/admin.ts:approveFactoryRegister`; `authenticationService.getAutheticatedAccount`; `CreateFactorySchema`.
- **Inputs/conditions:** unique username/email, valid `subdistrictId`, correct password, validated Factory.
- **Result:** new unvalidated Factory; DOED can validate; validated login issues cookies without OTP.
- **Approval with Prior Awards:** `PATCH /admins/factories/validate/:id` takes an optional body `{ awards?: { fiscalYear, grade }[] }`. A missing body, a missing `awards` and an empty array are a plain approval. `fiscalYear` is a Common Era integer from 2023 to 2025 (FY2566–FY2568), and `grade` is `gold` or `consec-gold`. The approval and every `Awards` row (`cover_id` null) commit in one transaction with the Factory row locked. Each refusal returns 400, leaves the Factory pending and writes no row: invalid body, a repeated `fiscalYear`, or a year that already has an `Awards` row of any Grade (the message names the year). An already-validated Factory keeps the existing 400, so Prior Awards cannot be added after approval, and a lost approval race gets that same 400.
- **Profile update:** `PATCH /factories` (own account) and `PATCH /admins/factories/:id` (DOED) write only the supplied fields, with the `Factories` and `Accounts` writes in one transaction, so a refused update changes nothing and an empty body is a 200 no-op. An empty `password` counts as absent. A supplied `subdistrictId` also sets province and district; an unknown one, including `0`, returns 400 `invalid subdistrict id` before any write (`factoryService.update`, `hasValues`). The DOED's own `PATCH /admins` follows the same supplied-fields-only, one-transaction rule (`adminService.editAdminData`).
- **Factory deletion:** `DELETE /admins/factories/:id` (DOED) refuses a Factory that holds any `Awards` or `Enrolls` row with 400 and deletes nothing, because an award is a public record that drives the three-year plaque bar and `consec-gold`. The foreign keys stay `restrict` and decide the refusal, so a row that commits during the delete also gives 400. A Factory with neither loses its `Factories` and `Accounts` rows in one statement, and its username and email can register again. An id with no `Factories` row returns 404 `factory not found`, which covers an unknown id, a repeat delete, a staff account, and an `Accounts` row left behind by a delete before #66 (`adminService.deleteFactory`).
- **Edges/failure:** duplicate pre-check is race-prone, though DB uniqueness remains; invalid location 404, duplicate 400, unvalidated login 401. Validation is checked only at login. An already-issued session of a deleted Factory is not immediately revoked.
- **Risk of change:** High—onboarding and access compatibility.
- **Confidence:** **Verified.**

### BR-02 — Staff OTP and first-login exception

- **Rule:** DOED, Evaluator, and Provincial logins require six-digit email OTP after a correct password. Evaluator/Provincial accounts with `isChangePassword=false` bypass OTP until first password/email replacement. Factory always bypasses OTP.
- **Implementation:** `authenticationService.requiresOtp`, `createChallenge`, `verifyChallenge`, `resendOtp`, `editFirstPassword`; `src/routes/authentication/index.ts`; `config.ts:OTP_*`.
- **Inputs/conditions:** correct credentials, role/first-login flag, Redis challenge/counters, OTP.
- **Result:** direct cookies or `{twoFactorRequired, challengeId, email}`; successful OTP is single-use and issues cookies.
- **Edges/failure:** default challenge TTL 300s, per-challenge maximum 5 wrong codes, cumulative threshold 10, resend throttle 60s. A new login during throttle reuses the existing challenge without another email. Failure-key TTL begins on the first failure and is not reset at the threshold, so the effective lock is not necessarily 15 minutes after the tenth failure—contrary to the prose description.
- **Failure behavior:** bad credentials/code 401, invalid/expired challenge 400, threshold/throttle 429.
- **Risk of change:** High—security and login behavior.
- **Confidence:** **Verified.** See [authentication and authorization](authentication-authorization.md).

### BR-03 — Development OTP bypass

- **Rule:** Staff OTP may be bypassed only when `DEV_SKIP_OTP=true`, `COOKIE_SECURE=false`, a nonempty secret exists, and `x-dev-bypass` matches it with constant-time comparison.
- **Implementation:** `authenticationService.isDevOtpBypass`; login route; `DEV_SKIP_OTP` and `DEV_BYPASS_SECRET` in `src/config.ts`; bypass tests.
- **Inputs/conditions:** environment gates and header secret.
- **Result:** same direct-login response/cookies as a non-OTP login, with a warning log.
- **Edges/failure:** production-style `COOKIE_SECURE=true`, disabled flag, empty secret, absent/mismatched/length-mismatched header all fail closed. This exception is implemented/tested but absent from ADR-0002's main domain narrative.
- **Risk of change:** High if deployed environments rely on it; low for production behavior when correctly gated.
- **Confidence:** **Verified.**

### BR-04 — Refresh sessions and password recovery

- **Rule:** One refresh-token hash is stored per Account. A matching refresh token renews access without another OTP and rotates in the back half of configured lifetime. Password reset uses Redis tokens with 300s TTL and rejects the current password.
- **Implementation:** `authenticationService.getUserFromRefreshToken`, `rotateToken`, `sendPasswordResetEmail`, `updatePassword`; `src/middleware/jwt.ts`.
- **Inputs/conditions:** stored hash match or valid reset token; distinct new password.
- **Result:** new access token, optionally new refresh token; successful reset clears Redis keys.
- **Edges/failure:** refresh processing matches the stored hash and decodes expiry only for rotation timing; it does not verify refresh signature/expiry before issuing access. Browser cookie expiry limits normal use, but replay of an expired token whose hash is still stored is possible.
- **Failure behavior:** bad refresh 401; missing reset email 404; invalid reset/same password 400; duplicate reset request 429.
- **Risk of change:** High—session semantics.
- **Confidence:** Behavior **Verified**; replay consequence **Inferred**.

### BR-05 — Role and geographic ownership

- **Rule:** Factory reads its own current-fiscal data; Provincial reads one province, including cover-review, enrollment, and factory detail; Evaluator lists/scores one region and reviews by region/category, including enrollment and factory detail; DOED reads/reviews nationally.
- **Implementation:** route guards; Provincial/Evaluator subtype services; `scoreService`; `evaluator-review.ts:assertCoverAccess` (dispatches on the `ReviewerScope` discriminator — `national | region | province`); `categoriesFor`; `enrollService.getEnrollById(id, provinceId?, region?)`; `factoryService.getFactoryById(id, provinceId?, region?)`.
- **Inputs/conditions:** JWT role/sub, subtype scope, current Factory location, evaluator level.
- **Result:** scoped data and reviewer actions.
- **Edges/failure:** as of 2026-09-03, Evaluator enrollment/factory detail reads enforce the caller's health region and Provincial Officer enrollment/factory/cover-review reads enforce the caller's province; an out-of-scope id returns the same not-found response as a non-existent id in every case (`.scratch/evaluator-detail-scope/`, `.scratch/provincial-read-only-review/`). Review does not require matching Enrollment evaluator IDs. `/file/presigned-url` permits any authenticated caller with a known filename — deliberately unchanged by both of the above; see [technical debt](technical-debt.md) (TD-02). Moving a Factory can change the evaluator region for an existing Cover.
- **Failure behavior:** guarded wrong-region/wrong-province review and detail reads return 404; the presign path has no ownership rejection. An Evaluator list filtered by an out-of-region `provinceId` is not a failure and returns `200` with an empty page.
- **Risk of change:** High—authorization contracts.
- **Confidence:** Intended list/review/detail scopes and the remaining presign gap are **Verified**.

## Fiscal year, Enrollment, and Cover

### BR-06 — Fiscal-year membership

- **Rule:** A fiscal year is the half-open range `[Oct 1 00:00, next Oct 1 00:00)` in **Asia/Bangkok**, labelled by its **ending** Common Era year: FY2026 runs 2025-10-01 to 2026-09-30. The boundary is pinned to a fixed UTC+7 offset in application code and does **not** depend on the host timezone.
- **Implementation:** `src/utils.ts:getFiscalYear(fiscalYear?)`; all `gte/lt(enrolls.enrollDate)` callers. Reads the clock exactly once. A nominated year may be supplied; omitting it selects the current fiscal year, except that staff lists use `getReviewerFiscalYear`, which selects the year that just ended during 1–31 Oct (BR-06a).
- **Inputs/conditions:** an optional Common Era year (2000–2100, validated at the route) and the timezone-less `Enrolls.enroll_date`.
- **Result:** Enrollment/Cover/Answer/Score selection for the resolved year.
- **Edges/failure:** none known at the boundary. The former host-timezone dependency and the two-`new Date()` rollover race were both removed.
- **Failure behavior:** an out-of-range or fractional year is rejected with 400 before any query runs; the resolver throws `RangeError` as a backstop.
- **Risk of change:** Very high—annual identity and historical selection.
- **Confidence:** Boundary interpretation **Verified** (2026-08-21). Evidence: production PostgreSQL reports `TimeZone = UTC` with no per-database or per-role override; no production code sets `enrollDate` explicitly, so every value comes from `CURRENT_TIMESTAMP` and is UTC wall-clock; the resolver emits `2025-09-30T17:00:00.000Z` for the FY2026 boundary, which **is** midnight on 1 October in Bangkok. Verified by test under `TZ=UTC`, `TZ=Asia/Bangkok`, and `TZ=America/New_York`.
- **Still open:** fiscal-year identity is **not persisted** — it is re-derived from `enroll_date` on every read. Correctness therefore rests on this one function rather than on stored data. Rows imported directly from CSV (see `CLAUDE.md`, production data import) carry dates that did not originate from `CURRENT_TIMESTAMP` and are outside the verified chain. See [database](database.md).

### BR-06a — Fiscal-year write authority

- **Rule:** Writes target the current fiscal year. A closed year is writable by `Role.DOED` without
  expiry, and never by a Factory, which finishes self-evaluation before the rollover. Every evaluator
  level may also save verdicts in the year that just ended during the 31-day evaluation period
  (through 31 Oct), and staff reads default to that year. An ODPC Evaluator may also finalize that
  year during the period. When the period ends, the year is closed to every Evaluator level, ODPC
  included (changed 2026-12-02, #78; ODPC previously had no deadline).
  The optional `EVALUATION_PERIOD_END` config value extends that period's end (FY2569: to 31 Dec 2026);
  it is ignored unless it falls in the current fiscal year and after the 31-day end.
- **Implementation:** `assertYearWritable` in `src/service/evaluator-review.ts` (review and finalize,
  admitting `evaluationPeriodApplies`, then only `scope.kind === "national"`); `getReviewerFiscalYear` for staff-read defaults;
  `resolveWritableYear` in `src/service/answer.ts` refuses a non-current year on the four Factory paths.
  Hard rejects are refused during the evaluation period (`assertHardRejectAllowed`, on verdict save and finalize).
- **Inputs/conditions:** the target Cover's Enrollment date, the caller's role and evaluator level,
  and the current instant.
- **Result:** the write proceeds, or is refused with a message naming the closed year.
- **Edges/failure:** an out-of-region caller receives the existing `404 cover not found`, never a
  year-related message, so the existence of a Cover in a given year is not disclosed.
- **Failure behavior:** `403` with a distinct message per authority path.
- **Risk of change:** High—governs who may alter a closed year.
- **Confidence:** **Verified.** Evaluator authority: a DOED admin is modelled as a national ODPC
  (`adminReviewerContext`), so closed-year authority needs both `level === "ODPC"` and
  `scope.kind === "national"`. A regional ODPC Evaluator fails the second test. Factory refusal and the evaluation-period
  boundaries are asserted by isolated tests.
- **Not attributable in the database.** Factory writes are **not** recorded with an
  acting identity. `CoverLogs.evaluator_id` is semantically an evaluator reference and a Factory is
  not an evaluator; writing a factory id there would corrupt every query reading that column. Adding
  a column was out of scope for the intent. Refusals and grants are distinguishable in request logs
  by their distinct messages, but **per-actor attribution of Factory writes requires a schema change
  and does not exist.**

### BR-06b — Fiscal-year expiry

- **Rule:** A Cover still `in_progress` when the fiscal year ends remains `in_progress`,
  permanently.
- **Implementation:** none — expiry is evaluated at write time by `resolveWritableYear`. No sweep, no
  scheduled job, no persisted marker.
- **Result:** the Cover stays readable by every role in scope, writable by DOED without
  deadline and by Evaluators only until the evaluation period ends (BR-06a), and non-scorable exactly as any `in_progress` Cover already was
  (`SCORABLE_STATUSES`, unchanged).
- **Edges/failure:** such Covers accumulate indefinitely and are indistinguishable from any other
  unfinished Cover. This is intended, not an oversight — `coverStatus` has three values and no
  terminal state was invented for it.
- **Risk of change:** Medium—introducing a status later would be a schema change.
- **Confidence:** **Verified** by test: the log count for an untouched Cover is invariant, and its
  latest status remains `in_progress`.

### BR-07 — One Enrollment per Factory per fiscal year

- **Rule:** Enrollment creation pre-checks for an existing row for that Factory in the current fiscal interval.
- **Implementation:** `enrollService.create` in `src/service/enroll.ts`; `Enrolls` schema.
- **Inputs/conditions:** authenticated Factory and no matching row.
- **Result:** creation proceeds; detected duplicate returns 400.
- **Gold-tier lockout:** creation is also rejected with 400 when `Awards` holds a `gold` or
  `consec-gold` row for the Factory in fiscal year Y − 1 or Y − 2 (Y = the enrolment's fiscal year,
  Common Era). The Gold plaque is valid for three fiscal years, so an award in A closes A + 1 and
  A + 2 and A + 3 is open. The message names the next eligible fiscal year (Common Era). The check
  runs after the duplicate guard and before any upload, through `awardHistory.firstEligibleEnrolmentYear`
  (ADR-0014). A Prior Award recorded at approval (BR-01) counts exactly like an award earned through a
  Cover. `silver`/`certificate`/`joined` and no row carry no lockout; update and delete are
  unguarded, and there is no override.
- **Edges/failure:** no database uniqueness or fiscal-year key. Concurrent/direct writes can duplicate; owner lookups use nondeterministic `.limit(1)`.
- **Risk of change:** Very high—constraint introduction requires timezone policy and duplicate cleanup.
- **Confidence:** Application rule **Verified**; durable cardinality absent.
- **Unchanged by intent `013-fiscal-year-addressing`.** That intent added no unique constraint, so
  `.limit(1)` owner lookups remain arbitrary where duplicates exist. What it *did* add is that a
  Factory may hold enrollments in two fiscal years (the earlier one is read-only to it); self-reads
  resolve the intended year, but that is year-disambiguation, not cardinality enforcement.

### BR-08 — Enrollment fields and standard certificates

- **Rule:** Enrollment requires 20 workforce counts, 11 standard flags, and safety-officer identity. A true standard requires a PDF certificate. Update retains/replaces certificates and deletes one when its flag becomes false.
- **Implementation:** `CreateEnrollWithFilesSchema`, `UpdateEnrollWithFilesSchema`; `enrollService.create/updateEnroll`.
- **Inputs/conditions:** multipart PDFs up to 10 MB, standard flag/file pairs, current-fiscal Enrollment.
- **Result:** MinIO filenames stored with workforce/contact data.
- **Edges/failure:** counts may be negative; create email is not format-validated. Create permits a false standard with a supplied file and persists it. File I/O precedes DB writes without compensation. Enrollment can be changed after submit/finish because no Cover-state freeze exists.
- **Failure behavior:** true flag without file 400; missing Enrollment 404; DB/file failures can orphan or break objects.
- **Risk of change:** High—historical inputs and storage consistency.
- **Confidence:** Current behavior **Verified**; intended freeze policy **Unknown**.

### BR-09 — Evaluator references on Enrollment

- **Rule:** Enrollment creation stores no Evaluator. `evalMentalId`, `evalDohId`, and `evalOdpcId` are null on every Enrollment created since #82 (2026-12-02), and no write path sets them later. Older Enrollments keep the ids they recorded.
- **Implementation:** `enrollService.create`; the three nullable columns on `Enrolls`.
- **Inputs/conditions:** the Factory's region must resolve from its province. Whether that region has any Evaluator does not matter.
- **Result:** three null evaluator foreign keys. Staff Enrollment reads document them as nullable.
- **Edges/failure:** review authorization never uses these ids. It compares the Evaluator's level and region with the Factory's current region (BR-17). On older rows the DB does not ensure that a referenced Evaluator has the matching level or region.
- **Failure behavior:** a Factory whose region cannot be resolved gets 400 `invalid factory id`.
- **Risk of change:** Medium—the columns are legacy data; whether to keep or drop them is an open decision.
- **Confidence:** **Verified.** Integration tests assert that a new Enrollment leaves the ids empty.

### BR-10 — One Cover per Enrollment

- **Rule:** Factory needs a current-fiscal Enrollment. Create pre-checks no Cover and atomically inserts Cover plus initial `in_progress` CoverLog.
- **Implementation:** `coverService.create`; `Covers`, `CoverLogs`.
- **Inputs/conditions:** current Enrollment and no detected Cover.
- **Result:** new assessment.
- **Edges/failure:** no unique constraint and the check-then-insert races. Downstream code assumes at most one.
- **Failure behavior:** missing Enrollment 404; detected duplicate 400.
- **Risk of change:** Very high—identity/cardinality migration.
- **Confidence:** Application rule **Verified**; DB guarantee absent.

## Answers and evidence

### BR-11 — One Answer per Cover and Question

- **Rule:** Save rejects an existing Cover/Question pair and atomically creates Answer plus initial `in_review` AnswerLog.
- **Implementation:** `answerService.saveAnswer` in `src/service/answer.ts`; `Answers` schema.
- **Inputs/conditions:** Factory's current-fiscal Cover, existing Question, no detected pair.
- **Result:** persisted Answer and state event.
- **Edges/failure:** no unique constraint and no Cover-state guard. A missing Answer can be added while Cover is `in_review` or `finished`; concurrent duplicates are possible.
- **Failure behavior:** missing Cover/Question 404; detected duplicate 400.
- **Risk of change:** Very high—state and completeness integrity.
- **Confidence:** **Verified.**

### BR-12 — Standard Question auto-credit

- **Rule:** If any Question standard has a true Enrollment flag, choice is forced to `3`. Manual save/update/redo independently require (a) any relevant true flag and (b) any relevant certificate URL; current code does not require the URL to belong to the same standard whose flag is true. Submission auto-fill checks only for a relevant true flag and does not check certificate filenames.
- **Implementation:** `answerService.saveAnswer`, `submit`, `update`, and `negotiate` in `src/service/answer.ts`.
- **Inputs/conditions:** Question standards, matching Enrollment flag and filename.
- **Result:** choice `3` with `in_review`, or `recommended` on accept.
- **Edges/failure:** the independent `some()` checks can pair one standard's true flag with another relevant standard's URL. Submit can auto-credit without a certificate. The `accept` branch for a standard Question still forces `3` instead of the verdict, but it is unreachable: `negotiate` refuses every score change first (BR-15, ADR-0012). A later Enrollment standard change can diverge from the already-created Answer.
- **Failure behavior:** Answer evidence supplied 400; missing certificate 404.
- **Risk of change:** Very high—automatic score and consensus meaning.
- **Confidence:** **Verified.**

### BR-13 — Choice/evidence matrix

- **Rule:** Initial non-standard `0`/`n/a` stores no evidence. For `special=3`, choice 1/2/3 requires the corresponding row's `_1` file. For every other special value, choice 1 requires row 1, choice 2 rows 1+2, and choice 3 rows 1+2+3. Extra `_2/_3` files are optional.
- **Implementation:** `answerService.saveAnswer`, `update`, and `negotiate`; `src/service/answerFileRules.ts`; answer DTOs.
- **Inputs/conditions:** effective choice, Question `special`, new/existing PDF files.
- **Result:** validated filenames stored.
- **Edges/failure:** on initial `0`/`n/a`, supplied files pass DTO validation but are silently ignored. `special=3` edit/redo clears non-selected groups. Other specials preserve all old groups even on lowering and offer no explicit delete operation. For non-special `0`/`n/a`, update/redo may preserve or upload evidence although initial create ignores it. MinIO changes happen before DB commit.
- **Failure behavior:** missing required evidence 400.
- **Risk of change:** High—evidence retention and client uploads.
- **Confidence:** **Verified.**

### BR-14 — N/A choice

- **Rule:** `n/a` is accepted for every Question and is excluded from score numerator/denominator.
- **Implementation:** answer DTO unions; `choices` enum; `scoreHelpers.CHOICE_POINTS`.
- **Inputs/conditions:** `selectedChoice="n/a"`.
- **Result:** persisted Answer; zero contribution and no denominator count.
- **Edges/failure:** service never checks `Questions.choiceNA`, even though seed data exposes N/A only selectively. This is a deliberate code-authority contradiction to the apparent Question-option model.
- **Failure behavior:** none; any Question silently accepts N/A.
- **Risk of change:** Very high—existing validity and scores.
- **Confidence:** **Verified.**

### BR-15 — Factory edit and negotiation eligibility

- **Rule:** Generic update permits latest Answer state `in_review` or `rejected` and writes `in_review`. Negotiation requires Cover `in_progress`. An Answer whose latest log carries a `verdictChoice` (a settled score change, in any status) is refused with 400 `this score is final and needs no response` for both `accept` and `redo` (ADR-0012). Otherwise the Answer must be `rejected`, and only a hard reject remains, which may be redone and cannot be accepted.
- **Implementation:** `answerService.update`; `answerService.negotiate` in `src/service/answer.ts`.
- **Inputs/conditions:** own current-fiscal Cover/Question, latest states, action and evidence.
- **Result:** edit/redo changes Answer and appends `in_review`. The `accept` branch remains in code and schema but is unreachable.
- **Edges/failure:** generic update has no Cover-state check, so Factory can modify Answers during evaluator review or bypass negotiation before finalize. This contradicts `CONTEXT.md`'s no Factory/evaluator race claim. Recommended/finished are blocked.
- **Failure behavior:** invalid state/wrong negotiation Cover state 400; missing entity 404.
- **Risk of change:** Very high—workflow and concurrency compatibility.
- **Confidence:** **Verified.**

### BR-16 — Submission and re-submission

- **Rule:** Submit requires latest Cover `in_progress`, auto-fills standard matches, requires Answer count equal Question count, and requires no latest AnswerLog `rejected`; it then appends Cover `in_review`.
- **Implementation:** `answerService.submit` in `src/service/answer.ts`.
- **Inputs/conditions:** own current Cover, status, counts, latest logs.
- **Result:** Cover enters review.
- **Edges/failure:** count equality does not prove one Answer for every Question because duplicates are legal; duplicate-plus-missing can pass. Checks and CoverLog insert are not locked together against concurrent writers.
- **Failure behavior:** wrong status/incomplete/rejections 400; missing Cover 404.
- **Risk of change:** Very high—assessment completeness.
- **Confidence:** **Verified.**

## Review and finalization

### BR-17 — Reviewer region and category

- **Rule:** Mental owns Mental; DOH owns Disease/Safety; ODPC owns all five. Regional access uses current Factory region; Admin is national.
- **Implementation:** `evaluator.ts:CATEGORIES_FOR_LEVEL`; `evaluator-review.ts:assertCoverAccess/getAnswers/saveAnswerVerdict`.
- **Inputs/conditions:** reviewer level/region, Cover, Answer category.
- **Result:** scoped reads/writes; wrong category 403; wrong region 404.
- **Edges/failure:** no Cover-status or Enrollment-assignment-ID check. Tier-1 can act on a bounced `in_progress` Cover if Answer state permits. Factory relocation changes historical regional ownership.
- **Risk of change:** High—organizational authority.
- **Confidence:** **Verified.**

### BR-18 — Verdict shape and edit guard

- **Rule:** `approve` writes `recommended`; `change_score` requires a different `0`–`3` plus description and writes `recommended` with that `verdictChoice` (terminal, ADR-0012); `reject` requires description and writes `rejected` with null verdict (a hard reject), and is refused with 400 on a Cover in the evaluation period. No evidence check runs in either direction. Finished is immutable. Recommended is editable by its author or ODPC; rejected/in-review by any scoped reviewer.
- **Implementation:** `VerdictSaveBodySchema`; `evaluatorReviewService.saveAnswerVerdict`; save integration tests.
- **Inputs/conditions:** accessible Answer, category, latest state/author, valid decision.
- **Result:** exactly one AnswerLog; no file, CoverLog, or email side effect.
- **Edges/failure:** “different” compares against mutable `Answers.selectedChoice`. There is no Cover `in_review` gate despite the prose rule. `evaluation_id` is nullable/non-FK in the DB.
- **Failure behavior:** invalid payload/no-op/finished 400; scope/authorship 403; missing Answer-in-Cover 400.
- **Risk of change:** High—review history and resume behavior.
- **Confidence:** **Verified.**

### BR-19 — Finalize authorization and unresolved gate

- **Rule:** Only ODPC or Admin-as-ODPC may finalize. Regional ODPC needs region access. Any latest Answer state `in_review` blocks finalization.
- **Implementation:** `evaluatorReviewService.finalize` in `src/service/evaluator-review.ts`; finalize tests.
- **Inputs/conditions:** ODPC context, Cover access, latest AnswerLogs.
- **Result:** proceed only when every observed Answer is recommended, rejected, or already finished.
- **Edges/failure:** no latest Cover-status guard, idempotency key, row lock, version, or explicit nonempty/full-catalog gate. A repeated finalize skips `finished` Answers but appends another CoverLog; concurrent finalizers can still append duplicate promotions/transitions. This is non-idempotent despite ADR/CONTEXT race-free claims. Empty-Cover runtime behavior was not verified.
- **Failure behavior:** tier-1 403; wrong region/nonexistent Cover 404; unresolved Answer 400.
- **Risk of change:** Very high—finality and audit semantics.
- **Confidence:** Main behavior **Verified**; empty-Cover behavior **Unknown**.

### BR-20 — Finalize transition and rejected evidence

- **Rule:** Finalize promotes every Answer that is neither a hard reject nor already `finished` to `finished`, carrying its `verdictChoice` and `description` forward. A hard reject (`rejected` with null `verdictChoice`) produces Cover `in_progress`; otherwise Cover `finished`. Only hard rejects lose evidence: their evidence is deleted and cleared, every standard certificate the Question names and the Factory claims is deleted and un-claimed on `Enrolls`, and other non-`finished` Answers backed by those standards return to `in_review` instead of being promoted. Score changes keep their evidence.
- **Implementation:** `evaluatorReviewService.finalize`; ADR-0012 (supersedes ADR-0006); finalize tests.
- **Inputs/conditions:** resolved latest states and successful strict MinIO delete.
- **Result:** promotions, settled scores, evidence-column clearing, certificate un-claims, and one CoverLog commit atomically in PostgreSQL.
- **Edges/failure:** legacy rows that are `rejected` with a `verdictChoice` are classified as score changes, so no backfill is needed. MinIO success followed by DB failure leaves DB references to deleted objects. Repeated finalize appends another CoverLog. During the evaluation period a hard reject makes finalize return 400.
- **Failure behavior:** MinIO failure returns 500 before DB writes; later DB failure is not compensated.
- **Risk of change:** Very high—irreversible evidence and finality.
- **Confidence:** **Verified.**

### BR-21 — Score settlement and live choice

- **Rule:** Finalize writes each settled score change's `verdictChoice` into `Answers.selectedChoice` inside its transaction, and the Grade is computed from it. The Factory cannot accept or redo a score change. Only a hard reject keeps the loop: redo writes the Factory's new choice and `in_review`, with no limit on rounds.
- **Implementation:** `evaluatorReviewService.finalize`; `answerService.negotiate`; `scoreService` reads `Answers.selectedChoice` only. ADR-0012.
- **Inputs/conditions:** a settled score change at finalize; for redo, Cover `in_progress` and a hard-rejected Answer.
- **Result:** the corrected score is final at finalize, or another review round after a hard reject.
- **Edges/failure:** this overwrites the Factory's original claim, and no column keeps the prior value (ADR-0012, consequences). There is no deadline/escalation cap on hard-reject rounds.
- **Failure behavior:** any response to a score change, hard-reject accept, or unsupported redo evidence 400.
- **Risk of change:** Very high—score meaning, provenance, and existing data.
- **Confidence:** **Verified.**

## Score, Grade, and notification

### BR-22 — Score calculation and availability

- **Rule:** Points are 3/2/1/0; N/A is excluded. Percentage is `Math.round(achieved / (3 × scoredCount) × 100)`. Total combines raw Answers, not category percentages. Score is available for `in_review` and `finished`; list endpoints omit `in_progress`.
- **Implementation:** `scoreHelpers.CHOICE_POINTS/scoreGroup/calculateBreakdown`; `scoreService`; ADR-0001; score tests.
- **Inputs/conditions:** current-fiscal accessible Cover and current `Answers.selectedChoice` rows.
- **Result:** on-demand nested Score Report; `grade` is the stored `Awards` value, null unless finished (or not yet awarded). `consecutiveYears` is the stored count of a `consec-gold` award, null for every other grade and for a `consec-gold` award stored before 2026-12-02 (ADR-0014, amended 2026-12-02).
- **Edges/failure:** all-N/A/empty group returns zeros. AnswerLogs are not consulted. No completeness gate exists beyond Cover status. The breakdown is recomputed from current Answers, but the Grade is not: it is stored at finalize and does not change when rules or Answers later change.
- **Failure behavior:** own missing Cover 404; own in-progress Cover 400; list path silently omits non-ready Covers.
- **Risk of change:** Very high—published and historical results.
- **Confidence:** **Verified.**

### BR-23 — Grade tiers

- **Rule:** Evaluate top-down, first match wins: **consec-gold** when the gold gate holds, every `special=2` Answer is `3`, and the factory held a gold-tier award (`gold` or `consec-gold`) in the Cover's fiscal year minus 3, whether that row came from a finalize or from a Prior Award recorded at approval (BR-01); **gold** when every category is >80, total ≥90, and every `special=1` Answer is `3`; silver when every category is >60 and total ≥80; certificate when total ≥60; otherwise joined. A special gate needs the literal choice `3` — `n/a` does not satisfy it. Grade exists only for finished Covers. See [ADR-0014](adr/0014-consec-gold-and-the-gold-gate.md).
- **Implementation:** `scoreHelpers.computeGrade`; `awardHistory.ts` (the one reader of the FY − 3 question); `scoreService`; `evaluatorReviewService.finalize`.
- **Inputs/conditions:** rounded score groups, current choices, and whether the factory held a gold-tier `Awards` row three fiscal years before the Cover's own (a missing row, or a `silver`/`certificate`/`joined` row, means it did not).
- **Result:** one award tier, computed once at finalize and stored in `Awards` (ADR-0001, amended); read paths return the stored value.
- **Edges/failure:** Empty categories score 0 and prevent gold/silver. The `gold` special set is `special=1` only (maintainer's rule, ADR-0014 as amended 2026-09-21); the five `special=2` Questions gate only `consec-gold`, and `special=3` gates no tier. Covers finalized before that change keep their stored Grade (ADR-0014).
- **Failure behavior:** no explicit error; a prose-based implementation would silently award a different grade.
- **Risk of change:** Very high—award eligibility and prior reports.
- **Confidence:** **Verified.**

### BR-24 — Finalize email

- **Rule:** After commit, finalize queues one result email to the Factory's account email (`Accounts.email`, not null): finished includes Grade; in-progress requests revision. `Enrolls.safetyOfficerEmail` is added as cc when present and different from the account email. Queue failure is logged and swallowed.
- **Implementation:** `evaluatorReviewService.finalize`; `src/service/verdictEmail.ts`; email queue/worker; finalize tests.
- **Inputs/conditions:** successful finalize.
- **Result:** BullMQ job; API success does not guarantee delivery.
- **Edges/failure:** the safety-officer address is optional and not format-validated on create, so the cc may be absent or undeliverable. Non-idempotent repeated finalize may email repeatedly. A worker built before the cc field ignores it (see `CLAUDE.md`).
- **Failure behavior:** queue failure still returns finalize success.
- **Risk of change:** Medium/high—notification expectations.
- **Confidence:** **Verified.**

## Consistency and audit

### BR-25 — Latest-log-wins state

- **Rule:** Current Cover/Answer state is the event with greatest serial ID; timestamps are informational.
- **Implementation:** queries using `orderBy(desc(id))` or `selectDistinctOn`; `CoverLogs`, `AnswerLogs`.
- **Inputs/conditions:** append-only log rows.
- **Result:** deterministic current state under serial-ID order.
- **Edges/failure:** illegal/concurrent transitions remain legal writes; latest may simply be the last race winner. Actor IDs are nullable/non-FK.
- **Risk of change:** Very high—every state query and history.
- **Confidence:** **Verified.**

### BR-26 — Cross-store consistency

- **Rule:** Entity+log pairs and finalize DB changes use PostgreSQL transactions. MinIO I/O occurs outside transactions; finalize email queues after commit.
- **Implementation:** Factory/Cover/Answer/Enrollment/Evaluator Review services; `utilities.uploadFile/deleteFile/deleteFileStrict`.
- **Inputs/conditions:** object I/O plus DB mutation.
- **Result:** local DB atomicity, not distributed atomicity.
- **Edges/failure:** failed DB after upload leaves orphans; delete-before-update may break references; finalize delete-before-transaction can lose evidence on DB failure. There is no outbox, compensation, reconciliation, lock, version, or idempotency key.
- **Risk of change:** High—architectural and operational migration.
- **Confidence:** **Verified.**

### BR-27 — Application-only invariants

- **Rule:** Services attempt to enforce one Enrollment/year, one Cover/Enrollment, one Answer/Cover/Question, evidence rules, and transition conventions.
- **Implementation:** service pre-checks; `src/drizzle/schema.ts`.
- **Inputs/conditions:** normal single-request service paths.
- **Result:** happy-path data usually follows domain expectations.
- **Edges/failure:** the DB lacks corresponding uniqueness and checks for subtype exclusivity, location hierarchy, nonnegative workforce, N/A eligibility, flag/file parity, legal transitions, and actor references. Default isolation does not protect check-then-write races.
- **Risk of change:** Very high—constraints require live-data audit and conflict handling.
- **Confidence:** Repository schema **Verified**; live violations **Unknown**. See [database](database.md) and [technical debt](technical-debt.md).

## Provincial read-only review

### BR-28 — Provincial Officer cover-review status gate and verdict redaction

- **Rule:** A Provincial Officer may open a Cover in their own province only when its latest status is `in_review` or `finished`; an `in_progress` Cover returns the same 404 as an out-of-province Cover. While `in_review`, every Answer's latest verdict choice and description are forced `null` and its per-Answer status is forced `in_review`, regardless of the underlying record. Once `finished`, the Officer sees the same verdict values an Evaluator sees. Standard certificates are unredacted at both statuses.
- **Implementation:** `evaluator-review.ts:getAnswers`, gated on `ReviewerScope.kind === "province"`; `resolveProvincialOfficer` (level `ODPC`, so all five `QuestionCategory` values are in scope); `latestCoverLogFor` for the status gate; `src/routes/provincialOfficers/covers/[coverId]/answers/index.ts`. Decision recorded in [ADR-0013](adr/0013-province-scoped-read-only-cover-review.md).
- **Inputs/conditions:** province-scoped reviewer context, Cover's latest `coverLogs` status.
- **Result:** same response shape as the Evaluator/DOED cover-review read (`AnswerViewSchema`), with verdict fields nulled and status pinned while `in_review`.
- **Edges/failure:** the redaction and status gate apply only to the province scope — Evaluator and DOED reads of the same Cover are unaffected. The Officer has no write path: verdict-save and finalize routes are not exposed under `provincialOfficers/**`.
- **Failure behavior:** `in_progress` or out-of-province Cover → `404 { message: "cover not found" }`.
- **Risk of change:** High—confidentiality of an open review and authorization scope.
- **Confidence:** **Verified.**

## Invitations

### BR-29 — Who may invite, and what an Invitation must name

- **Rule:** Only DOED (the Admin) may create or manage an Invitation or read the staff list. An Evaluator Invitation needs `level` and `region`. A Provincial Officer Invitation needs `provinceId`. Both need `email`. A body of either role that sends `firstName`, `lastName`, or `phoneNumber` fails schema validation, because the invited person gives those at acceptance (BR-33). The email is trimmed and lowercased before every check and write.
- **Implementation:** `adminGuard` on `src/routes/admins/invitations/index.ts` and `src/routes/admins/staff/index.ts`; `CreateInvitationBody`; `invitation.ts:normalizeEmail`, `findEmailConflict`, `roleRules`; `Invitations_role_target` CHECK.
- **Inputs/conditions:** Admin session, role-shaped body, an email free of accounts and of other pending Invitations, an existing health region or province.
- **Result:** one `Invitations` row and one queued `invitation` email. `POST /admins/invitations` returns 201 `{ id, message }`.
- **Edges/failure:** an email counts as taken when it equals another account's `email` or `username` in any letter case. A field belonging to the other role fails schema validation. A failed queue add leaves the row listed for resend.
- **Failure behavior:** anonymous 401; any other role 403; `email already exists`, `email already invited`, `health region not found`, and `province not found` are 400; schema failure 400 through the root handler.
- **Risk of change:** High—this is the only way to grant a reviewer account.
- **Confidence:** **Verified.** See [ADR-0015](adr/0015-invitations-are-separate-from-accounts.md).

### BR-30 — 24-hour single-use link

- **Rule:** An Invitation link holds a random 256-bit token, valid for 24 hours and usable once. Only its SHA-256 hash is stored.
- **Implementation:** `invitation.ts:issueLink`, `INVITATION_TTL_SECONDS`; `Invitations.token_hash`, `expires_at`; `src/worker/email.ts:sendInvitationEmail`.
- **Inputs/conditions:** a pending `Invitations` row.
- **Result:** the email names the project and the invited role, says the link is for choosing a username and password, states the 24-hour expiry beside the link, and links to `${FRONTEND_URL}/accept-invitation?token=...`.
- **Edges/failure:** the expiry is computed by the database clock. An expired Invitation stays listed with status `expired` and can be resent. Use deletes the row, so a used token matches nothing.
- **Failure behavior:** see BR-32.
- **Risk of change:** High—the token is the only credential for creating the account.
- **Confidence:** **Verified.**

### BR-31 — Resend, correct, and cancel

- **Rule:** Until acceptance, an Admin may resend an Invitation, correct its email, or cancel it. Resend and correction replace the token hash and expiry, so every earlier link stops working. Correction also sends the new link to the corrected address. Cancel deletes the row and leaves nothing behind, so that email can be invited again. Only the email can be corrected; a wrong level, region, or province is fixed by cancelling and inviting again. The invited person gives their own name and phone number at acceptance (BR-33).
- **Implementation:** `invitationService.resend`, `correctEmail`, `cancel`; `issueLink(database, id, correctedEmail?)`; `POST /admins/invitations/:id/resend`, `PATCH /admins/invitations/:id/email`, `DELETE /admins/invitations/:id`; `staffService.list` reports each row as `pending` or `expired`.
- **Inputs/conditions:** an existing pending Invitation; for correction, an email free of accounts and of other pending Invitations. The Invitation's own email does not conflict with itself.
- **Result:** a fresh 24-hour link, or no row after cancel.
- **Edges/failure:** an accepted Invitation has no row, so it is treated as missing. A concurrent correction to the same address loses on the unique email index and gets `email already invited`.
- **Failure behavior:** missing Invitation 404 `invitation not found`; correction conflicts 400 `email already exists` or `email already invited`.
- **Risk of change:** High—a stale link that keeps working would let a stranger claim the account.
- **Confidence:** **Verified.**

### BR-32 — Identical refusal for every unusable token

- **Rule:** `POST /authentication/accept-invitation` answers every refused attempt with the same `400 { "message": "invalid token" }`, whether the token is unknown, expired, used, voided by a resend or correction, or cancelled, or whether the email was claimed by another account after the invite. The one exception is a taken username, which gets `400 { "message": "username already exists" }` only after the token has been verified live (BR-33).
- **Implementation:** `invitationService.acceptInvitation`; `acceptRefusalOf` maps an `AcceptRefused` throw, or a unique violation on `Accounts_email_key`, to the one 400 response.
- **Inputs/conditions:** a `{ token, username, password, firstName, lastName, phoneNumber }` body with no session.
- **Result:** the response does not reveal which case applied.
- **Edges/failure:** a refusal after the claim rolls back, so the Invitation stays listed and the Admin can cancel it. Of two concurrent accepts, exactly one succeeds and the other gets this 400.
- **Failure behavior:** the 400 above; a missing field fails schema validation.
- **Risk of change:** High—a distinguishable response would let a caller probe which tokens or emails exist.
- **Confidence:** **Verified.**

### BR-33 — Acceptance is the moment the account exists

- **Rule:** No `Accounts`, `Evaluators`, or `ProvincialOfficers` row exists for a pending person. The invited person chooses their own username and gives their own first name, last name, and phone number. One transaction claims the Invitation, re-checks that the email is free, refuses a username that any account already holds in any letter case, creates the account with the chosen username and the invited email, and creates the role's profile with the Invitation's role and scope, the submitted name and phone, and `isChangePassword=true`. The person cannot change the email, the role, or the scope.
- **Implementation:** `invitationService.acceptInvitation`; `roleRules[role].createProfile(tx, accountId, target, details)`; `AcceptInvitationBody` in `src/schema/invitation.ts`.
- **Inputs/conditions:** a live token; a username matching `^[a-z0-9._-]{4,32}$`; a password of at least 8 characters, hashed with bcrypt cost 12 outside the transaction and only after the token is found live; a first name, last name, and phone number. The username is lowercase only and is never rewritten, because login compares usernames exactly. It cannot contain `@`, so it can never equal an email.
- **Result:** a pending person cannot log in and no Enrollment can record them. After acceptance the person logs in with OTP from the first login (BR-02), skips the seeded first-login step, and can use password reset. Acceptance sets no cookies.
- **Edges/failure:** the re-check and the account unique indexes cover a seeded account claiming the email between invite and accept. A taken username returns `400 username already exists` and rolls back, so the Invitation stays pending and the same link can be retried with another username. Of two concurrent accepts of different Invitations with the same username, the unique index `Accounts_username_key` lets one win; the other gets the same `username already exists` and its Invitation stays pending. Seeded accounts and their first-login flow are unchanged.
- **Failure behavior:** see BR-32; a username, name, phone, or password that fails the body schema is refused before anything is written.
- **Risk of change:** High—account creation and the OTP guarantee.
- **Confidence:** **Verified.** See [ADR-0015](adr/0015-invitations-are-separate-from-accounts.md).

## Coverage and known gaps

Current tests cover OTP flows, score arithmetic/report shape, Enrollment Cover-status filters, evaluator region/category reads, verdict payload/authorship behavior, finalize authorization/gates/outcomes, rejected evidence deletion, MinIO abort, DB finalize transaction, and email-job selection.

Fiscal boundaries and time zone, the evaluation period, closed-year writes, repeat finalize, and every Grade tier and boundary now have tests; see [Testing](testing.md).

Important rules without direct coverage include cardinality concurrency, Factory writes by Cover state, accepted-verdict provenance, Standard Question acceptance, N/A eligibility, workforce nonnegativity, false-standard-with-file, full Question set equality, concurrent finalize, empty Cover finalize, presigned-file ownership, and refresh-token expiry verification. Evaluator and Provincial Officer detail-read region/province scoping (BR-05) and the provincial cover-review status gate/redaction (BR-28) gained integration coverage 2026-09-03.

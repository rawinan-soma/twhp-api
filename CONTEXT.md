# Domain Context

## Glossary

### Staff Account
An internal `accounts` row whose role is `DOED`, `Evaluator`, or `Provincial` — the three privileged tiers with cross-factory data visibility (DOED: all factories; Evaluator: one region; Provincial: one province). Distinguished from a **Factory** account, which is external and sees only its own Cover. Two-Factor Authentication applies to Staff Accounts only; Factory accounts are out of scope.

### Admin
The Staff Account of the national department (role `DOED`), and only that. An Admin may add [[Evaluator]] and [[Provincial Officer]] accounts, but not another Admin.
_Avoid_: "admin" for a Provincial Officer or an Evaluator, even where a file or seed name still says so (`admin_province.json`).

### Two-Factor Authentication (2FA)
A mandatory second login step for every Staff Account, delivered as an **Email OTP**: a one-time numeric code emailed to the account's `email` after a correct password. Login only succeeds once the code is verified. State is held entirely in Redis (mirroring the password-reset token pattern) — there is no database column and no per-user enrollment.

**First-login exemption:** Evaluator and Provincial accounts set their real `email` during their first-login password change (`editFirstPassword`, gated by `isChangePassword`). While `isChangePassword === false`, that login bypasses OTP so the code is never sent to a placeholder address. From the second login onward, OTP is enforced. DOED accounts have no first-login flow and are subject to OTP from the start. The exemption concerns seeded accounts only: an account added through an [[Invitation]] has a real email from the start and never uses it.

### Invitation
An [[Admin]]'s emailed offer of a new [[Evaluator]] or [[Provincial Officer]] account to an email address. The Admin decides the role and its scope: the Evaluator's level and region, or the Provincial Officer's province. The invited person accepts by choosing their own username and password and giving their name and phone number. They cannot change the email, the role or the scope. The Admin never knows that password. No account exists until it is accepted. Its link works once and expires after 24 hours. Until it is accepted the Admin may resend it, correct its email, or cancel it, and each resend voids the previous link.
_Avoid_: "temporary password" or "first login" for this path; those belong to seeded accounts.

### 2FA Challenge
The server-side pending state created after a correct staff password but before OTP verification. Held only in Redis at `2fa:challenge:{challengeId}` as `{ accountId, codeHash, attempts }` with a 5-minute TTL. The `challengeId` (opaque random string) is returned in the `/login` response body; no auth cookie exists until the challenge is satisfied, so a Challenge can never be mistaken for a real session. A successful verify deletes the key (single-use). The OTP is a 6-digit numeric code, stored hashed (`Bun.SHA256`), never in plaintext.

**Attempt limits:** 5 wrong codes destroy the Challenge (forcing a fresh login). At most one active Challenge per account; re-issuing is throttled to once per 60s. After 10 cumulative failed codes within 15 minutes, 2FA is locked for that account for 15 minutes.

### Factory Name Search
A Staff Account's free-text lookup that narrows a staff list to the factories whose registered Thai or English name contains the term. It only ever narrows: it cannot surface a factory, enrollment, or [[Score Report]] that the same list would not show without it.
_Avoid_: "filter by name" for an exact match — the term is a fragment of either name, never the whole name.

## Authentication Endpoints

Login is a two-step flow for Staff Accounts; Factory and first-login staff complete in one step.

| Endpoint | Body | Behaviour |
|----------|------|-----------|
| `POST /login` | `{ username, password }` | Factory / first-login staff → set `Authentication`+`Refresh` cookies, return `{ message, user }`. Normal staff → no cookies, return `{ twoFactorRequired: true, challengeId, email }` (email masked, e.g. `r****@gmail.com`) and queue the OTP email. |
| `POST /login/verify-otp` | `{ challengeId, code }` | Verify code against the 2FA Challenge → set cookies, return `{ message, user }` (same shape as one-step login). `400` invalid/expired challenge · `401` wrong code · `429` locked. |
| `POST /login/resend-otp` | `{ challengeId }` | Issue and email a **new** code. The old code stops working and the attempt count resets. Throttled to once per 60s (`429` otherwise). |

The OTP email is delivered via the existing BullMQ `email` queue (new `2fa-otp` job, higher priority than bulk jobs) — so the email worker is now login-critical for staff.

## Assessment & Evaluation

### Cover
One assessment instance per factory enrollment per fiscal year. Created by the factory, progresses through statuses: `in_progress → in_review → finished`. A Cover is the unit of scoring.

### Score
A calculated metric for a Cover. Derived on-demand from the Cover's Answers — never persisted. Only available when the Cover's latest status is `in_review` or `finished`; requesting a score for an `in_progress` Cover returns an error.

Each Answer contributes its **live choice** — `answers.selectedChoice`. A settled [[Verdict Score]] enters the Score when finalize writes it into that column; before finalize the Score still shows the factory's choice.

**Formula:** `sum(choice_points) / (3 × non_na_count) × 100%`

| selectedChoice | Points |
|---------------|--------|
| `"3"` | 3 |
| `"2"` | 2 |
| `"1"` | 1 |
| `"0"` | 0 |
| `"n/a"` | excluded from numerator and denominator |

### Category Score
A Score scoped to one QuestionCategory (`Collaborate`, `Disease`, `Safety`, `Mental`, `Outcome`). Calculated using the same formula, restricted to answers whose question belongs to that category.

### Score Report
The full response object returned by the score endpoints. Contains:
- `factoryId`, `factoryNameTh`, `coverId`, `coverStatus`, `enrollId`
- `totalScore` — overall Score for the Cover
- Per-category scores: `collaborate`, `disease`, `safety`, `mental`, `outcome`
- `grade` — the [[Grade]] (`consec-gold`/`gold`/`silver`/`certificate`/`joined`), present **only when `coverStatus` is `finished`** (otherwise `null`). Read from the stored `Awards` row (the score is recomputed on demand) — this is the retrieval path for a Grade after the finalize email.
- `consecutiveYears` — how many consecutive years a `consec-gold` award covers (`โล่ทองต่อเนื่อง N ปี`), stored at finalize. Non-null only when `coverStatus` is `finished`, the Grade is `consec-gold`, and the stored count exists; `consec-gold` awards stored before 2026-12-02 read `null`. See [ADR-0014](docs/adr/0014-consec-gold-and-the-gold-gate.md#amendment-2026-12-02-how-many-consecutive-years-a-consec-gold-award-covers).

For list endpoints (Evaluator, Provincial Officer, Admin), the response is a **page** of Score Reports — `{ items, meta }`, default 20 per page — each carrying `grade` for its `finished` Covers. The Factory endpoint returns a single Score Report and is not paginated. See [API conventions](docs/api-conventions.md#pagination).

### Grade
The award tier derived from a `finished` Cover's scores. One of `consec-gold`, `gold`, `silver`, `certificate`, `joined`. Computed once at finalize and **stored** in `Awards` (never recomputed), evaluated **strictly top-down — the first tier whose conditions all pass** (the lower tiers are *floors*, not bands, so the ordering is load-bearing):

| Grade | Conditions (all must hold) |
|-------|----------------------------|
| `consec-gold` | The `gold` conditions · **and** full score (`"3"`) on every question where `special` is `2` (so `special` `1` and `2` in all) · **and** the factory held a gold-tier award (`gold` or `consec-gold`) in fiscal year **FY − 3**, read from `Awards` (ADR-0014) |
| `gold` | Every Category Score **> 80%** · overall `totalScore` **≥ 90%** · **full score** (live choice `"3"`) on every question where `special` is `1` |
| `silver` | Every Category Score **> 60%** · overall `totalScore` **≥ 80%** |
| `certificate` | overall `totalScore` **≥ 60%** |
| `joined` | overall `totalScore` **< 60%** |

The lower tiers use overall **floors** (`≥ 80`, `≥ 60`), not closed bands — so a Cover demoted from a higher tier (e.g. missing a `gold` category/`special` gate) falls cleanly to the next tier instead of into an ungraded hole. Examples: `92%` overall with a category at `70%` → fails `gold` (category ≤ 80%) → **`silver`**; `85%` overall with a category at `55%` → fails `silver` (category ≤ 60%) → **`certificate`**; `95%` overall but a `special` question not full → **`silver`**. Note the deliberate **Silver→Certificate cliff**: a single category **≤ 60%** drops even a very-high-overall Cover to `certificate` — `silver` requires *high **and** balanced*. The Grade is meaningful **only for a `finished` Cover**, computed from each Answer's **settled choice** (the settled [[Verdict Score]] where one exists, else the factory's `selectedChoice`; finalize then writes that value into `selectedChoice`). It is returned both in the ODPC finalize response **and** in the [[Score Report]] (`grade` field, `null` for non-`finished` Covers) — the latter is how a Grade is retrieved after the finalize email. Stored at finalize, never recomputed (ADR-0001, amended).

### Prior Award
A gold-tier award (`gold` or `consec-gold`) a Factory won in an earlier fiscal year, with no Cover for that year in this system. It counts exactly like an award earned through a Cover for the enrolment lockout and for `consec-gold`. _Avoid_: imported history, which names one way of recording it.

### Verdict Score
An Evaluator's **settled correction** of a single Answer's choice, recorded on `answerLogs` (`verdict_choice`, reusing the `Choices` enum **restricted to `0`/`1`/`2`/`3` — never `n/a`**) together with a mandatory `description`. It is final on save — the Factory neither accepts nor contests it (ADR-0012).

- **Live choice** (what the Score calculation reads) = `answers.selectedChoice`. At **finalize** the Verdict Score is written into that column, and the Grade is computed from the same settled choices, so the settled value and the live choice converge. _(ADR-0004 promised `selectedChoice` was "never overwritten"; the Factory's `accept` already overwrote it, and ADR-0012 moved that write to finalize. The factory's **original** claim is consequently not preserved anywhere.)_
- Because `n/a` is not a valid Verdict Score, an Evaluator can pull a factory `n/a` *into* scoring (assign 0–3) but can never push a scored Answer *out* to `n/a`.
- This does **not** violate "Score never persisted" — raw choices were always persisted columns; only the computed percentage Score Report is never persisted.

**Classification (normative, ADR-0012).** A **hard reject** is `status = rejected` **and** `verdict_choice IS NULL`. A **settled score change** is any Answer whose latest log carries a non-null `verdict_choice`, whatever its status — `recommended` before finalize, `finished` after, and `rejected` for rows written before ADR-0012. Keying on `verdict_choice` rather than status is what let the change ship against live production data with no migration; it must not be narrowed back to a status-only test. `description` is **mandatory** for both change-score and reject; `approve` requires none.

### Negotiation Loop (hard rejects only)
**Retired for score changes on 2026-08-25 (ADR-0012).** A [[Verdict Score]] is terminal: the Factory can neither accept nor object, and both actions return `400 this score is final and needs no response`. The Evaluator is the authority on what the evidence supports, and **no file check runs on a verdict in either direction** — refusing an unsupported upgrade would leave the Evaluator only the hard reject, which destroys the Factory's evidence.

The loop survives for **hard rejects**. A hard-rejected Answer returns to the Factory, which **redoes** it: a free re-answer with managed evidence — append into empty file slots, replace, or delete files no longer needed when lowering the score. Validated against the new choice's file requirements, reconciling MinIO before the txn. The Answer returns to `in_review` and the owning level re-judges (ODPC backstops/finalizes).

_Historical note:_ ADR-0004 designed this as an unbounded consensus loop covering score disputes, on the PO's instruction that the Factory must be able to object. ADR-0006 then deleted the files that `accept` validates against, so from 2026-07-07 the loop was **redo-only in production** — accept returned 400 for essentially every score change. ADR-0012 formalised finality and stopped the evidence destruction. The "a Cover may never settle" trade-off ADR-0004 accepted no longer arises for score changes.

### Question
An assessment item with a `category` (QuestionCategory) and a `special` integer. `special` controls file-upload behavior and is the gold-grade gate: every `special` `1` question must have full score (`"3"`) for `gold`, and every `special` `2` question as well for `consec-gold`. `special` `3` gates no tier; it only means one evidence file per choice. It has no effect on the Score **formula** itself.

### Answer Review
The Evaluator's per-answer verdict on a submitted Cover. Each Answer is in exactly one state, derived from its latest `answerLogs` row. The `answerStatus` enum has **four** values (`in_review`, `recommended`, `rejected`, `finished`):
- **in_review** — submitted (or re-submitted) by the Factory, awaiting an Evaluator verdict. Also the state of any Answer no evaluator has acted on yet.
- **recommended** — **signed off but not yet final**: a **tier-1 (Mental/DOH) or ODPC approve**, or a **settled score change** (`verdict_choice` set). Still overridable by ODPC; becomes `finished` only when ODPC finalizes. (This is why tier-1 is genuinely *non-finalizing* — see [[Evaluator]].)
- **rejected** — **always a hard reject** since ADR-0012 (`description` **mandatory**, `verdict_choice` null). The Answer is invalid and the Factory must **redo** it. Files are **deleted** from MinIO at **finalize**, not at the reject save. If the question is **standard-backed**, finalize also deletes the standard certificates it names and the factory claims, un-claims them on `Enrolls`, and returns non-`finished` sibling Answers backed by those standards to `in_review`.
  - _Legacy shape:_ rows written before ADR-0012 may be `rejected` **with** a `verdict_choice`. Those are settled score changes and are treated as such — evidence kept, score applied — with no migration.
- **finished** — terminal. **Only finalize writes `finished`** (by converting a `recommended` Answer ODPC does not override); no per-Answer save ever writes it, not even an ODPC `approve` (which writes `recommended`). **`finished` is immutable to everyone — including ODPC.**

A Cover becomes **finished** only when **all** of its Answers are `finished` (which, since only finalize writes `finished`, can only happen at ODPC's finalize).
_Avoid_: "approved" as a distinct status — every approve (tier-1 **or** ODPC) is `recommended` until finalize; an ODPC finalize converts it to `finished`. _Avoid_: treating change-score as a distinct status — it is `recommended` + a `verdict_choice`. _Avoid_: reading `rejected` as "needs a factory decision" — the only decision left to the Factory is redoing a hard reject.

### Evaluator
A Staff Account scoped by `region` (which factories' Covers it sees) and `level`, which sets both **what it reviews** and **its authority**. Several Evaluators may share one region and level, and each holds that level's full authority over the region's Covers, including finalize at ODPC. Review is **hierarchical**, not peer:
- **Mental** and **DOH** — tier-1 reviewers. Category ownership: **DOH** → `Disease`, `Safety`; **Mental** → `Mental`. Each renders verdicts only on its own categories. Tier-1 Evaluators **may edit their own previously submitted verdicts** at any time. Their submissions are **non-finalizing** — a tier-1 approve writes `recommended` (not `finished`), so ODPC can still override it.
- **ODPC** — the final reviewer. Primary categories: `Collaborate`, `Outcome`. Holds **full override authority over all categories** — via per-Answer saves it may rewrite any non-`finished` verdict (re-score a change-score, flip a reject to approve, override a tier-1 `recommended`, etc.) and backstops any Answer still `in_review`, then finalizes. It may do so for the current fiscal year and, until the evaluation period ends (31 October, or `EVALUATION_PERIOD_END`), for the year before it; after that only DOED may write to that year (#78). ODPC is the **sole finalizer** — **only finalize writes `finished`** and transitions the Cover.

**Override rule:** A tier-1 Evaluator (Mental/DOH) may edit verdicts they themselves authored, but **only while the Cover is `in_review`** (before ODPC finalizes), and never on the other tier-1 level's categories. ODPC may override **any non-`finished`** Answer (`in_review`, `recommended`, or `rejected`) on **any** category (authorship-keyed guard: a `recommended` is editable by its author or ODPC — see [[Evaluator Verdict]]). **A `finished` Answer is immutable to everyone — ODPC included.** Pre-finalize, ODPC rules all; once `finished`, the Answer is locked forever. The Factory can act only on **hard-rejected** Answers (redo) and never on `recommended`, `finished`, or settled score changes.
_Avoid_: "Auditor" — the same role under another name.

### Provincial Officer
A Staff Account scoped by `province`, in a purely **observer** capacity: it reads every [[Cover]] in its province and writes nothing at all — no [[Evaluator Verdict]], no [[Verdict Score]], no finalize. Unlike an [[Evaluator]], it carries no tier and no authority over the review; it exists to let the province see what its factories submitted and how the review of it turned out, never to act on it.

The Officer may open a Cover whose latest status is `in_review` or `finished`. A Cover still `in_progress` is **invisible to the Officer entirely** — that status means the factory hasn't submitted it, so it is the factory's private draft, on par with a Cover in a different province.

**Open-review confidentiality.** While a Cover is `in_review`, the Officer reads the factory's side of the record — each Answer's selected choice and uploaded evidence, plus the factory's claimed standard certificates — but not the verdict layer: no [[Verdict Score]], no verdict description, and no per-Answer status (see [[Answer Review]]). Exposing the bare status would leak the open review as surely as the verdict itself, since a status of anything but "awaiting review" already tells the Officer a verdict exists. Standard certificates are visible at **both** statuses regardless — they are the factory's own submission, not Evaluator output, so there is nothing of the review to protect.

The status gate and the redaction above are recorded in ADR-0013. Once the Cover reaches `finished`, this redaction lifts: Verdict Scores, verdict descriptions and per-Answer statuses all become visible. This is consistent with the [[Grade]] the Officer can already retrieve from a [[Score Report]] once a Cover is `finished` — the outcome is settled, so the detail behind it is no longer sensitive.

### Evaluator Verdict
A verdict is recorded **per Answer, one save at a time** (not as a single batch — see ADR-0005). Each save carries one of **three outcomes**, and the resulting status depends on the caller's level:
- **approve** → **`recommended`** for **every** caller, tier-1 *and* ODPC (no `description` required). `finished` is **never** written by a save.
- **change-score** → Answer **`recommended`** with a [[Verdict Score]] (`verdict_choice` `0–3`) + **mandatory** `description`. **Terminal** — the Factory has no response (ADR-0012). Files preserved. **No file check runs**, in either direction: the Evaluator may name any choice `0–3`.
- **reject** → Answer `rejected`, `verdict_choice` null, + **mandatory** `description`. Files deleted from MinIO **at finalize**, not at save — and, for a standard-backed question, the standard certificates with them.

Review has **two phases**:

**1. Save (per-Answer).** Each save appends exactly one `answerLogs` row for a single Answer and returns its new status. It has **no side effects beyond the log insert** — no file I/O, no Cover transition, no email. The save *is* the verdict (there is no draft state; `recommended` already means "provisionally settled, ODPC-overridable"). Saves are durable and resumable: a half-reviewed Cover simply has some Answers still `in_review`. Tier-1 and ODPC/admin both save this way. The acting evaluator is recorded via `answerLogs.eval_id`.

- **Edit guard (keyed off authorship):** `finished` → nobody; `recommended` → its author (`eval_id`) or ODPC; `rejected`/`in_review` → any category-scoped reviewer. A tier-1 may re-edit its **own** verdicts while the Cover is `in_review`. Since ADR-0012 a settled score change is `recommended`, so it falls under this guard too: only its author or ODPC may re-score it.
- **Tier-1 (Mental/DOH) saves are non-finalizing** — the Cover stays `in_review`; no files are deleted.

**2. Finalize (whole-Cover, atomic, ODPC/admin only).** `finalize` is a **separate action with an empty body** — the sole finalizing operation and the **only writer of `finished`**. It reads the already-persisted latest `answerLogs` (no in-flight batch) and, in one transaction: **converts every un-overridden `recommended` → `finished`** (including ODPC's own approvals and settled score changes, whose `verdict_choice` and `description` are carried forward), **writes each settled [[Verdict Score]] into `answers.selectedChoice`**, deletes MinIO files for hard-rejected Answers (outside the txn, before it, per the file-I/O pattern), and writes the single `coverLogs` transition. Before finalizing, ODPC resolves any Answer it wants to act on via ordinary per-Answer saves (overriding a `recommended`, re-scoring, flipping a reject, or backstopping an `in_review`). Finalize **hard-gates**: it is valid only when **no Answer remains `in_review`** — every Answer is terminal (`finished` or `rejected`); a finalize that would leave an `in_review` Answer is **rejected as invalid** (finalize never invents a verdict). The single transition is computed across the **whole** Cover from the aggregate answer states:
  - No **hard reject** → Cover `finished` (compute [[Grade]] from the settled choices; email Factory: "complete + grade"). A Cover whose only corrections are score changes therefore finishes **in one pass**.
  - Any **hard reject** → Cover `in_progress` (consolidated send-back; no Grade; email Factory: "revision needed").

**Every finalize emails the Factory** (to its account email, `accounts.email`, with the enrolment's safety officer cc'd when `enrolls.safety_officer_email` is set and differs) — `finished` carries the result + Grade, `in_progress` notifies that results came back for revision. **Per-Answer saves, tier-1 activity, and Factory re-submissions never email.**

Because **only finalize writes the `coverLogs` transition** and the Factory never holds the Cover while an Evaluator is active, there is no factory↔evaluator race and no cover-status race. Since ADR-0012 an Evaluator **does** control the score's value: a change-score is settled on save and applied at finalize. The Factory cannot contest it. _(This reverses ADR-0004, which rejected exactly this on the PO's instruction — see ADR-0012 for why.)_

### Re-evaluation Loop
The cycle when ODPC finalizes with ≥1 `rejected` Answer:
1. ODPC's finalize leaves ≥1 Answer `rejected` → **Cover → `in_progress`**, returning the consolidated send-backs to the Factory. (Every Answer is now `finished` or `rejected` — none `in_review`.)
2. Factory **redoes** each hard-rejected Answer (re-upload evidence; → `in_review`). That is its only action: `recommended` (settled score changes included), `finished`, and legacy `rejected`-with-`verdict_choice` Answers are all **locked**.
   - If a hard reject deleted a **standard certificate**, its standard is un-claimed on `Enrolls`, so the question falls through to a normal file-based answer. Non-`finished` siblings backed by that standard were returned to `in_review` and must be re-answered too.
3. Factory re-submits → Cover returns to `in_review`. Allowed when **no Answer is still a hard reject** (every send-back redone → `in_review`).
4. The owning tier-1 level re-judges its re-submitted Answers (or ODPC backstops via per-Answer saves); **`recommended` Answers carry over** and are not re-reviewed by tier-1 (finalize converts them to `finished` unless ODPC overrides). ODPC finalizes again.
5. Iterate until ODPC finalizes with no hard reject remaining → Cover `finished`. The loop now turns only on **evidence**, not on agreement about a score: an Evaluator can end it by approving or correcting, and the Factory cannot prolong it by contesting a value.

## Evaluation Flow (diagram)

```
                        ┌───────────────────────────┐
                        │          FACTORY          │
                        │   Cover: in_progress      │
                        │   (fills in Answers)      │
                        └─────────────┬─────────────┘
                                      │ submit
                                      │ (all Answers → in_review;
                                      │  allowed when no Answer is rejected)
                                      ▼
                        ┌───────────────────────────┐
              ┌────────▶│       Cover: in_review    │
              │         └─────────────┬─────────────┘
              │                       │
              │                       ▼
              │         ┌───────────────────────────┐
              │         │  SAVE PHASE (per-Answer)  │   non-finalizing;
              │         │  POST …/answers/:id/verdict│   each save = 1
              │         │                           │   answerLogs row.
              │         │  TIER-1 (Mental/DOH, own  │   Cover stays
              │         │   cats): approve→recommend │   in_review.
              │         │   / change-score→recommend │   NO files deleted,
              │         │   / reject→rejected        │
              │         │  ODPC (all 5 cats): same   │   NO cover move,
              │         │   saves + overrides any    │   NO email.
              │         │   non-finished + backstops │   Durable +
              │         │   in_review. approve also  │   resumable;
              │         │   →recommended (NOT final).│   edits allowed
              │         └─────────────┬─────────────┘   per guard.
              │                       │
              │                       ▼
              │         ┌───────────────────────────┐
              │         │  ODPC FINALIZE  (atomic)  │   sole finalizer;
              │         │  POST …/covers/:id/finalize│   ONLY writer of
              │         │   (empty body; ODPC only)  │   `finished` and
              │         │  • hard-gate: reject if    │   the ONLY cover
              │         │    any Answer in_review    │   transition.
              │         │  • recommended → finished  │
              │         │    (verdict_choice + reason│
              │         │     carried forward)       │
              │         │  • settled verdict score → │
              │         │    answers.selectedChoice  │
              │         │  • delete HARD-REJECT files│
              │         │    (+ standard certs, and  │
              │         │     un-claim on Enrolls)   │
              │         │  • compute Grade; email    │
              │         └─────────────┬─────────────┘
              │                       │ valid only when
              │                       │ NO Answer remains in_review
              │                       ▼
              │                ╱─────────────────╲
              │           yes ╱   any HARD        ╲ no
              │         ┌─────┤    reject?           ├─────┐
              │         │      ╲                    ╱      │
              │         │       ╲──────────────────╱       │
              │         ▼                                  ▼
              │  ┌───────────────────────────┐   ┌───────────────────────────┐
              │  │   Cover: in_progress      │   │     Cover: finished       │
              │  │   (send-backs returned    │   │  (no hard reject; Grade   │
              │  │    to Factory; email       │   │   from SETTLED choices;   │
              │  │    "revision needed")     │   │   factory score endpoint  │
              │                │                 │   is the final report)    │
              │                │                 └───────────────────────────┘
              │                │ Per HARD-REJECTED Answer the Factory:
              │                │  • REDO (re-answer with new evidence →in_review)
              │                │ A settled score change is TERMINAL — no accept,
              │                │ no object; both return 400 (ADR-0012).
              │                │ recommended/finished Answers locked, not re-reviewed.
              │                │ Re-submit allowed when no hard reject remains.
              └────────────────┘
                    re-submit  →  back to in_review (loop turns on EVIDENCE)
```

**Reading the loop:** Both review boxes are **per-Answer saves** (one `answerLogs` row per save, durable and resumable — ADR-0005); the ODPC box is followed by a separate **finalize** action (the only writer of `finished` and the only `coverLogs` transition). Tier-1 (Mental/DOH) verdicts never move the Cover. Only finalize writes the `coverLogs` transition, so there is no factory↔evaluator or cover-status race. Each pass only re-touches Answers the Factory re-submitted; `finished` Answers are immutable to **everyone** (the Factory and all Evaluators, ODPC included). Since ADR-0012 an Evaluator **does** force the score: a change-score is settled on save, applied at finalize, and not contestable. The loop therefore turns only on **evidence** — a hard reject the Factory must redo.

## Resolved PO Decisions

- **Verdict outcome model** _(resolved; revised 2026-08-25, ADR-0012)_: Three per-Answer outcomes — **approve** (→`recommended`), **change-score** (→**`recommended`** + [[Verdict Score]] `0–3` + mandatory desc, **terminal**), **reject** (→`rejected`, null verdict + mandatory desc). Only a hard reject writes `rejected`; change-score reusing `rejected` was the pre-ADR-0012 model and survives only as a legacy row shape.
- **When an Answer is `finished`** _(resolved 2026-06-17, Gap 1 → option a)_: **Only ODPC's commit writes `finished`.** A tier-1 approve and a Factory-accept both write the new **`recommended`** status — provisionally settled, still overridable by ODPC, converted to `finished` at ODPC's commit. This makes "tier-1 non-finalizing" literally true and keeps ODPC's override authority total (it never collides with an immutable `finished`). **Cost:** `answerStatus` enum grows to 4 values (`in_review`, `recommended`, `rejected`, `finished`).
- **Verdict Score storage** _(resolved; revised 2026-08-25, ADR-0012)_: Nullable `verdict_choice` column on `answerLogs` (Choices enum, `0–3` only — no `n/a`). ~~Factory's `answers.selectedChoice` is never overwritten~~ — **finalize writes the settled Verdict Score into it**, the write the Factory's `accept` used to perform. Live choice for Score/Grade = the Verdict Score where one exists, else `selectedChoice`. The factory's original claim is **not preserved** anywhere; restoring it would need a schema change.
- **Score dispute = unbounded [[Negotiation Loop]]** _(**reversed 2026-08-25, ADR-0012** — a change-score is terminal; the Factory can neither accept nor object, and `redo` on one is refused too. The loop survives for hard rejects only. Superseded text kept for provenance:)_: Factory accepts a change-score (→ `recommended`, ODPC finalizes) or objects (free re-answer → `in_review`). Repeats without bound; ends only by agreement. ODPC cannot force a score value. **Accept re-uses the normal file validator** (Gap C) — an upward Verdict Score the existing files don't support requires the missing files, else the Factory must object instead.
- **Evaluator authority** _(resolved; guard clarified 2026-07-02, ADR-0005)_: Tier-1 edit their **own** verdicts only while Cover `in_review`; ODPC has full override of any non-`finished` Answer (`in_review`/`recommended`/`rejected`) on any category. The write guard is **authorship-keyed**: `recommended` is editable by its author (`eval_id`) or ODPC — protecting Factory-accepted recommendations from tier-1 re-opening. **`finished` is immutable to everyone, ODPC included.**
- **Grade retrieval** _(resolved 2026-06-17, Gap 2 → option a)_: `grade` is added to the [[Score Report]] (and the Evaluator/Provincial/Admin list endpoints), populated for `finished` Covers and `null` otherwise. This is the post-finalize retrieval path; since 2026-09-21 the Grade is read from the stored `Awards` row (ADR-0001, amended).
- **ODPC coverage assumption** _(noted, Gap D; corrected 2026-12-27)_: ODPC is the sole regional finalizer, so in a region with no ODPC Evaluator only a DOED admin could finalize a Cover. Per PO every region always has an ODPC Evaluator. Nothing in the code guarantees it: since #82 an Enrollment stores no Evaluator ids, and the server does not check that a region has one.
- **Verdict write model** _(resolved 2026-07-02, ADR-0005)_: Verdicts are saved **per Answer, one at a time** (durable + resumable), not as a single batch; a separate ODPC-only **finalize** (empty body) performs the whole-Cover transition. **Only finalize writes `finished`** — every approve (tier-1 *and* ODPC) writes `recommended` during the save phase. Hard-reject file deletion stays deferred to finalize. Edit guard is authorship-keyed (`recommended` editable by its author or ODPC). Supersedes ADR-0003's "single batch / no partial save" and the "ODPC single `commit` action" framing.
- **Email notifications** _(resolved 2026-06-17; write path updated 2026-07-02)_: One email to the Factory on **every finalize** (to `accounts.email`, cc the safety officer) — both finalize-to-`finished` ("complete + Grade") and bounce-to-`in_progress` ("revision needed"). **No** email for per-Answer saves, tier-1 activity, or Factory re-submissions. New BullMQ job type(s) (see ADR-0002 for email-worker scope).
- **`level → category` ownership map** _(resolved)_: **DOH** → `Disease`, `Safety`. **Mental** → `Mental`. **ODPC** → `Collaborate`, `Outcome` (primary) + override over all 5.
- **Final verdict grading** _(resolved)_: Five tiers — `consec-gold` / `gold` / `silver` / `certificate` / `joined` — computed **only on the transition to `finished`**, from each Answer's live (verdict-adjusted) choice, and returned in the finalize response. Evaluated **strictly top-down with overall floors** (`consec-gold` and `gold` ≥90, `silver` ≥80, `certificate` ≥60, `joined` <60), not closed bands — bands left ungraded holes for demoted high-overall Covers (resolved 2026-06-17). See [[Grade]] for the full gates.
- **File handling on send-back** _(resolved; corrected 2026-08-25)_: **change-score preserves** files — not because the Factory needs them to object (it can no longer object), but because a settled correction costs the Factory nothing. **Hard reject deletes** them from MinIO at **finalize** (outside the txn, per the file-I/O pattern), not at the per-Answer save; for a **standard-backed** question it also deletes the standard certificates the question names and the factory claims, un-claims them on `Enrolls`, and returns non-`finished` siblings to `in_review`. On redo the Factory freely manages files, validated against the new choice's file requirements.
  _This entry was stale between 2026-07-07 and 2026-08-25: ADR-0006 deleted change-score files and this line was never updated. ADR-0012 restored preservation, so the text is right again — for a different reason._

## Review Endpoints

Evaluator-facing, under `evalGuard`; the same shape is mirrored for the DOED admin surface under `admins/covers/*` (admin reviews as national ODPC). The save endpoint is **level-aware** — the service reads the caller's `level` (via `evaluatorService.helper.getEvaluatorData`) and applies the tier-1 vs ODPC rules. **Category → level ownership** (the access map every endpoint enforces server-side): `Mental → {Mental}`, `DOH → {Disease, Safety}`, `ODPC → all 5`.

| Endpoint | Caller | Behaviour |
|----------|--------|-----------|
| `GET /twhp/api/evaluators/covers/:coverId/answers` | Any Evaluator (region-scoped) | Each Answer with current status, question + category, the factory's `selectedChoice`, and any existing `verdict_choice` + `description`. Results are a **hard server-side filter** by the caller's owned categories (not a UI hint): Mental sees only `Mental`, DOH only `Disease`/`Safety`, ODPC all 5. |
| `POST /twhp/api/evaluators/covers/:coverId/answers/:answerId/verdict` | Any Evaluator | **Per-Answer save.** Body is a single `{ decision: approve\|change_score\|reject, verdictChoice?, description? }`. **Out-of-scope guard (fail-loud):** an Answer outside the caller's owned categories → `403`. Edit guard: `finished` → nobody; `recommended` → its author or ODPC; `rejected`/`in_review` → any owning reviewer. `change_score` requires `verdictChoice` (`0–3`) + `description`; `reject` requires `description`; `approve` needs neither. **approve → `recommended`** for every caller (tier-1 *and* ODPC); **`change_score` → `recommended`** (terminal, ADR-0012); `reject` → `rejected`. **No file check runs on `change_score`, in either direction.** Appends one `answerLogs` row; **no file I/O, no Cover transition, no email.** |
| `POST /twhp/api/evaluators/covers/:coverId/finalize` | **ODPC only** (tier-1 → `403`) | **Whole-Cover finalize** (empty body). Reads persisted logs; **hard-gates** — invalid if any Answer is still `in_review`. Converts un-overridden `recommended` → `finished` (carrying `verdict_choice` + `description` forward) and writes each settled [[Verdict Score]] into `answers.selectedChoice`; deletes MinIO files of **hard-rejected** Answers before the txn — plus their standard certificates, un-claiming those on `Enrolls` and returning non-`finished` siblings to `in_review`; then **no hard reject** → Cover `finished` (response includes **Grade**, computed from settled choices), any hard reject → Cover `in_progress`. **Either outcome queues a factory email** ("complete + Grade" or "revision needed"). Single `coverLogs` transition — the only writer of `finished`. |
| _(factory side)_ `redo` on a **hard-rejected** Answer | Factory (own Cover) | Handled via the existing factory answer endpoints: **redo** → re-answer with managed evidence → `in_review`. Re-submit the Cover when no hard reject remains. **`accept` and `object` on a settled score change both return `400 this score is final and needs no response`** (ADR-0012) — including for legacy `rejected`-with-`verdict_choice` rows, which would otherwise write a score `finalize` now owns. The `accept` branch is retained but unreachable, pending confirmation that no deployed frontend calls it. |

**v1 scope:** "sent to evaluators / factory" means the Cover surfaces in the other party's list endpoint. **Email notification** is sent to the Factory (to `accounts.email`, cc the safety officer) on **every finalize** — both finalize-to-`finished` and bounce-to-`in_progress` — but **not** for per-Answer saves, tier-1 activity, or Factory re-submissions (see ADR-0002). Both `change_score` and `reject` require a `description`; `approve` does not. After ODPC finalizes to `finished`, the **existing** factory score endpoint (`GET /twhp/api/factories/assessments/score`) is the final-score report — but it now reflects **settled (verdict-adjusted) choices**, because finalize writes each Verdict Score into `answers.selectedChoice`, and the finalize response additionally carries the [[Grade]] (ADR-0001 still holds: no *new* score endpoint).

## Score Endpoints

Every Score Report carries `grade` (populated for `finished` Covers, `null` otherwise) — this is the retrieval path for a Grade after finalize (the stored `Awards` row).

The three staff list endpoints below are paginated (`?page=`, `?limit=`, default 20, max 100), accept a [[Factory Name Search]] term (`?search=`), and return `{ items, meta }`. The Factory endpoint returns one Score Report directly.

| Role | Path | Scope |
|------|------|-------|
| Factory | `GET /twhp/api/factories/assessments/score` | Own Cover |
| Evaluator | `GET /twhp/api/evaluators/score` | All Covers in evaluator's region (optional `?provinceId=` filter inside that region) |
| Provincial Officer | `GET /twhp/api/provincialOfficers/score` | All Covers in officer's province — the Score Report itself is one facet of a broader read; see [[Provincial Officer]] for the per-Cover read and its `in_review` confidentiality rule |
| Admin (DOED) | `GET /twhp/api/admins/score` | All Covers (optional `?region=` / `?provinceId=` filters) |

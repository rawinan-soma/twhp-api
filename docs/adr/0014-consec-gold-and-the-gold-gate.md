# ADR 0014: The five-grade ladder, the FY − 3 rule, and the settled gold gate

**Status:** Accepted (2026-09-21); the `gold` special gate is corrected by the [Amendment](#amendment-2026-09-21-the-gold-gate-is-special--1-only) below — read that before the tables here. Prior Awards recorded at approval are added by the [Amendment 2026-11-10](#amendment-2026-11-10-prior-awards-recorded-at-approval). The consecutive-years count of a `consec-gold` award is added by the [Amendment 2026-12-02](#amendment-2026-12-02-how-many-consecutive-years-a-consec-gold-award-covers).

**Builds on:** [ADR-0001](0001-score-calculated-on-demand.md) (amended: the Grade is stored at finalize).
The `Awards` table that this ADR reads is what that amendment introduced.

## Context

Until now there were four Grades, and a Cover's Grade depended only on its own Answers. Two things
changed together:

1. A top tier, **`consec-gold`**, for a factory that held gold three fiscal years earlier.
2. A recorded conflict over the `gold` special-question gate had to be settled. `CONTEXT.md` said
   *full score on every question where `special` is `1` or `3`*; the deployed calculator gated on every
   `special > 0` Question, including the five at `special == 2`. BR-23, the conflict table in
   `docs/domain-model.md` and TD-06 all listed it as unsettled, with the code named authoritative.

## Decision

Five grades, evaluated strictly top-down, first match wins:

| Grade | Gate |
| --- | --- |
| `consec-gold` | the `gold` gate **and** every `special == 2` Answer scored `"3"` **and** a gold-tier award in fiscal year FY − 3 |
| `gold` | every category > 80%, total >= 90%, every `special == 1` Answer scored `"3"` *(as amended; first accepted as `special` 1 and 3)* |
| `silver` | every category > 60% and total >= 80% |
| `certificate` | total >= 60% |
| `joined` | otherwise |

**The `gold` gate was first settled in favour of `CONTEXT.md` (`special` 1 and 3), and the maintainer
has since corrected it to `special == 1` only** — see the Amendment. Against the *deployed code*
(`special > 0`) `gold` becomes easier to reach, because the five `special == 2` and the three
`special == 3` Questions stop gating it. The `consec-gold` special gate is `special` in `{1, 2}`.
`special == 3` gates no tier.

**"Held a gold-tier award in FY − 3"** means the `Awards` table holds a row for that factory and that
fiscal year whose grade is `gold` or `consec-gold`. Where the row came from does not matter — a
finalize or the FY2566 import. No row, or a `silver`/`certificate`/`joined` row, means not held.

- **Only FY − 3 is read.** FY − 1 and FY − 2 are not consulted and their absence is not a
  disqualification; a gold winner is locked out of those years by design (the enrolment lockout).
- **FY − 3 is the Cover's own fiscal year minus 3**, in Common Era — not the current year minus 3. A
  past-year Cover finalized after rollover looks back from its own year. Fiscal years are integers, so
  the lookup is arithmetic, not a date window.
- **`n/a` never satisfies a special gate.** The gate needs the literal choice `"3"`, though `n/a` is
  excluded from the percentages. A first-year factory answering *เข้าร่วมเป็นปีแรก* on the one
  `special == 2` Question that offers it is therefore not eligible for `consec-gold`.

### The enrolment lockout

An award in fiscal year A closes enrolment creation in A + 1 and A + 2; A + 3 is open
(`GOLD_ENROLMENT_LOCKOUT_YEARS = 2`). `enrollService.create` asks
`awardHistory.firstEligibleEnrolmentYear(factoryId, Y)`, which walks Y − 1 and Y − 2 through the same
`heldGoldTierIn` the grading path uses and returns the first fiscal year the factory may enrol in, or
`null`. It runs after the duplicate-enrolment guard and before any upload, so a rejected enrolment
leaves no object in storage. Rejection is 400. The message names that year in Common Era — the
convention the API uses everywhere — and its wording is a placeholder until the maintainer supplies
the Thai text. Only creation is guarded; there is no administrative override.

### Where the rule lives

- **`computeGrade(breakdown, answers, history)`** stays pure and synchronous. The FY − 3 result is an
  **input** (`GradeHistory.heldGoldTierInFyMinus3`), resolved by the caller — so a list path could
  resolve a whole page's history in one batched query (ADR-0011) rather than one per item. Today only
  finalize computes a Grade; every read path returns the stored value.
- **`src/service/awardHistory.ts` is the one reader** of `Awards` for the question "did this factory
  hold a gold-tier award in fiscal year Y". Grading at finalize and the enrolment lockout both ask it,
  through `goldTierFactoriesIn` (batched, one query) or `heldGoldTierIn`. A second ad-hoc query over
  `Awards` for this question is a review failure, on the same footing as `coverStatus.ts` (ADR-0010).
- The `Grades` database enum, `GradeSchema` and the `Grade` type all derive from `GRADE_VALUES` in
  `src/drizzle/grades.ts`; the lookback distance and the gold-tier set live beside it.
- The result email maps every Grade to a Thai label in `src/worker/gradeLabel.ts`, typed
  `Record<Grade, string>` so a new Grade without a label fails compilation instead of printing its raw
  key. `consec-gold` is *…ประเภท โล่ทองต่อเนื่อง*.

## Consequences

- **A deliberate discontinuity.** Already-`finished` Covers keep the Grade they were stored with; no past
  Cover is re-scored, because the Grade is stored at finalize. Covers finalized after this change use the
  new ladder, so two Covers with identical Answers can carry different Grades either side of the release.
  The release note must say so.
- Adding a value to a Postgres enum is not reversible by `db:push`; apply it to a disposable database
  first. The value is added before `gold`, matching ladder order.
- The Outcome category is all-or-nothing for `consec-gold` specifically: all four Outcome Questions are
  `special == 2`. The gates read the `special` column — treat the counts as data, not constants.
- The worker bakes its source in at build (see CLAUDE.md): `worker-dev` must be rebuilt for the new
  label, or a `consec-gold` factory is emailed its raw grade key.
- A six-year tier is not built. The ladder is a list of rungs, each a predicate, so a further tier is a
  new gate above `consec-gold`, not a rewrite of the ones below.

## Considered options

- **Keep gating `gold` on `special > 0` and add `consec-gold` above it (rejected).** It would leave the
  recorded conflict unsettled and make `consec-gold` indistinguishable from `gold` on Answers alone.
- **Let `computeGrade` query `Awards` itself (rejected).** It would stop being pure and force one query
  per item on any list path.
- **Consult FY − 1 and FY − 2 as well (rejected).** A gold winner cannot enrol in those years, so their
  absence carries no information.

## Amendment 2026-09-21: the gold gate is `special == 1` only

The maintainer stated the rule directly: **`gold` requires the literal choice `"3"` on every Question
where `special == 1`, and on no other `special` value.** The decision above had read `CONTEXT.md`
("`special` is `1` or `3`") as the intended rule and adopted it; the document itself was wrong, and
the drift spread into BR-23, `CONTEXT.md`, the PRD, `CLAUDE.md`, `AGENTS.md` and the backfill SQL.

| Grade | Special gate, as amended |
| --- | --- |
| `consec-gold` | every `special == 1` **and** every `special == 2` Answer at `"3"`, plus the FY − 3 award |
| `gold` | every `special == 1` Answer at `"3"` |
| `silver`, `certificate`, `joined` | none |

- `special == 3` **gates no tier.** It keeps its unrelated meaning: one evidence file per choice
  (`src/service/answerFileRules.ts`). A `special == 3` Answer below `"3"` blocks neither `gold` nor
  `consec-gold`.
- `n/a` still never satisfies a special gate, and a Cover with no gating Answers is graded on its
  percentages alone. Percentage thresholds and the three lower rungs are unchanged.
- **The FY2569 backfill uses this same rule** (`.scratch/consecutive-gold-award/backfill-fy2569.sql`),
  replacing the earlier plan to reproduce the `special > 0` rule the auditors saw. It gates `gold` on
  `special == 1` and checks `special == 2` explicitly for the `consec-gold` upgrade — the old comment
  that the gold gate covers `special == 2` held only for `special > 0`.
- **Effect.** The corrected gate is looser than `special > 0`, so a FY2569 Score Report can only move
  up after the backfill. It is also looser than the `{1, 3}` gate that ran on `dev`.
- **No re-grade.** The Grade is stored at finalize (ADR-0001, amended). An `Awards` row written by the
  `{1, 3}` code on `dev` keeps that Grade; nothing rewrites it. `main` and production never ran `{1, 3}`,
  so no production row exists. A staging database finalized against `dev` may hold such rows — list
  them for the maintainer rather than rewriting them.

## Amendment 2026-11-10: Prior Awards recorded at approval

**A gold-tier award won in FY2566–FY2568 by a Factory with no account can now be recorded when DOED
approves that Factory's registration.** The backfill skipped these Factories because every `Awards`
row needs an existing Factory. Such a Factory could then enrol in a year the plaque bars it from, and
it lost its claim to `consec-gold`.

- `PATCH /admins/factories/validate/:id` takes optional `awards: { fiscalYear, grade }[]`. The year
  bounds (2023–2025) sit beside the Grade constants in `src/drizzle/grades.ts`, and `grade` derives
  from `GOLD_TIER_GRADES`.
- A Prior Award is an ordinary `Awards` row with `cover_id` null. `awardHistory` stays the only reader
  of "held gold in year Y" and is unchanged, so the lockout and the FY − 3 lookback count a Prior Award
  exactly like an award earned through a Cover. A `consec-gold` Prior Award counts the same as `gold`.
- The approval and every row commit in one transaction under a row lock on the Factory. A repeated
  year or a year with an existing row of any Grade refuses the whole approval with 400; an existing
  row is neither overwritten nor skipped.
- Only a pending Factory can receive one. A pending Factory cannot log in, so it has no Enrollment or
  Cover, and an award cannot contradict an enrolment that already happened. The year bounds also keep
  it clear of the row finalize would later write.
- No endpoint lists, edits or deletes a Prior Award. A correction after approval is a maintainer's SQL.

## Amendment 2026-12-02: how many consecutive years a `consec-gold` award covers

**Finalize now records, with a `consec-gold` award, how many consecutive years the gold-tier run
covers, and the Score Report, the finalize response and the result email show it** (issue #80). The
email reads `…ประเภท โล่ทองต่อเนื่อง N ปี`.

- **Counting rule.** A plaque covers three fiscal years, so the gold-tier awards of one run sit three
  years apart. For a `consec-gold` award in fiscal year Y, walk back Y − 3, Y − 6, … while the Factory
  holds a gold-tier row in that year, and stop at the first year without one. The count is 3 × the
  rows found: gold FY2570 then `consec-gold` FY2573 is 3; a further `consec-gold` in FY2576 is 6. A
  gap ends the run, whatever lies behind it.
- **Single reader.** The walk reads the Factory's actual `Awards` rows of any source (finalize,
  backfill, Prior Award), never a count stored on an earlier row, so it is right where earlier rows
  have no count. `awardHistory.consecutiveGoldTierYears` reads them in one query and shares the
  gold-tier predicate with `heldGoldTierIn`; the walk itself is the pure `consecutiveGoldTierYears` in
  `src/drizzle/grades.ts`. `computeGrade` is unchanged, and `consec-gold` is still decided from FY − 3
  alone.
- **Storage.** `Awards.consecutive_years` is a nullable integer, written only when finalize writes a
  `consec-gold` row, in the same transaction, and never recomputed, like `grade` (ADR-0001, amended).
  The check `Awards_consecutive_years_consec_gold` allows a non-null value only on a `consec-gold` row
  and only above 0. A null on a `consec-gold` row is allowed.
- **No backfill.** `consec-gold` rows written before this change, and Prior Awards, keep null; the
  maintainer checks them by hand. The Score Report and finalize response return null for them, and the
  email falls back to the label with no number.
- Production does not run `db:push`: `deploy/production/awards-consecutive-years.sql` adds the column
  and check by hand.

/**
 * The Grade values, in ladder order. The single declaration: the `Grades` database enum, the wire
 * `GradeSchema` and the `Grade` type all derive from it. Pure module — no ORM import — so the scoring
 * helpers can depend on it without depending on the schema.
 */
export const GRADE_VALUES = ["consec-gold", "gold", "silver", "certificate", "joined"] as const;

export type Grade = (typeof GRADE_VALUES)[number];

/** A stored award: its Grade and, on a `consec-gold` row only, how many consecutive years it covers. */
export type StoredAward = { grade: Grade; consecutiveYears: number | null };

/** The Grades that count as a gold-tier award when a later fiscal year looks back at history. */
export const GOLD_TIER_GRADES = ["consec-gold", "gold"] as const satisfies readonly Grade[];

/** How many fiscal years back `consec-gold` looks for a gold-tier award (docs/adr/0014). */
export const CONSEC_GOLD_LOOKBACK_YEARS = 3;

/**
 * How many consecutive years a `consec-gold` award in `fiscalYear` covers (docs/adr/0014, amended).
 * A plaque covers `CONSEC_GOLD_LOOKBACK_YEARS` years, so one run of gold-tier awards sits that many
 * years apart: walk back from `fiscalYear` while each step is in `goldTierYears`, and count three
 * years per award found. A gap ends the run, however many awards lie behind it.
 */
export const consecutiveGoldTierYears = (
  fiscalYear: number,
  goldTierYears: ReadonlySet<number>,
): number => {
  let years = 0;
  for (
    let year = fiscalYear - CONSEC_GOLD_LOOKBACK_YEARS;
    goldTierYears.has(year);
    year -= CONSEC_GOLD_LOOKBACK_YEARS
  ) {
    years += CONSEC_GOLD_LOOKBACK_YEARS;
  }
  return years;
};

/**
 * How many fiscal years after a gold-tier award a factory may not enrol (docs/adr/0014). The plaque
 * is valid for three fiscal years: an award in year A blocks A + 1 and A + 2, and A + 3 is open.
 */
export const GOLD_ENROLMENT_LOCKOUT_YEARS = 2;

export const PRIOR_AWARD_FIRST_FISCAL_YEAR = 2023;
export const PRIOR_AWARD_LAST_FISCAL_YEAR = 2025;

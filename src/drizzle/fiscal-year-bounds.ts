/**
 * Bounds of a valid Common Era fiscal year. Declared in the database layer so the schema's CHECK
 * constraint on `Awards.fiscal_year` and the request-validation layer share one value without the
 * database layer importing from the DTO layer. `src/schema/fiscal-year.ts` re-exports them.
 */
export const FISCAL_YEAR_MIN = 2000;
export const FISCAL_YEAR_MAX = 2100;

/**
 * Thailand has been UTC+7 since 1920 and has never observed DST.
 *
 * Pinned here so the fiscal-year boundary does not depend on the host's TZ. This matters more than
 * it looks: no fiscal-year value is persisted anywhere, so every historical read re-derives its own
 * boundary through this file. Measured before pinning, the old host-local implementation produced
 * boundaries 7-11 hours apart across TZ=UTC, America/New_York, and Pacific/Kiritimati, and was
 * correct only because the API containers set TZ=Asia/Bangkok while PostgreSQL runs on UTC.
 *
 * The calendar lives here, free of config, MinIO and Redis, so the seed script can use it without
 * opening connections. Everything else reaches it through `utilities()` in src/utils.ts.
 */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** The instant of 1 October 00:00 Bangkok time in year `y`. */
export const fiscalYearBoundary = (y: number) => new Date(Date.UTC(y, 9, 1) - BANGKOK_OFFSET_MS);

/**
 * The Common Era fiscal year whose window contains `instant`.
 *
 * A fiscal year is labelled by its ENDING year: FY2026 runs 2025-10-01 to 2026-09-30.
 */
export const getFiscalYearOf = (instant: Date) => {
  const bangkok = new Date(instant.getTime() + BANGKOK_OFFSET_MS);
  // getUTCMonth() is 0-based; 9 is October.
  return bangkok.getUTCMonth() >= 9 ? bangkok.getUTCFullYear() + 1 : bangkok.getUTCFullYear();
};

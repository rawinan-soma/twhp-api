import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { ElysiaCustomStatusResponse } from "elysia";
import { env } from "../config";
import { createEnrollService } from "./enroll";
import {
  adminReviewerContext,
  createEvaluatorReviewHelper,
  createEvaluatorReviewService,
} from "./evaluator-review";
import { createFactoryService } from "./factory";
import { createScoreService } from "./score";

/**
 * Isolated wiring tests for the evaluation period. A stubbed pg client records every query's
 * parameters and returns no rows, so nothing touches a database.
 */

const bkk = (isoWallClock: string) => new Date(`${isoWallClock}+07:00`);

afterEach(() => {
  setSystemTime();
});

const recorder = (rows: unknown[] = []) => {
  const params: unknown[] = [];
  const client = {
    query: async (_config: { rowMode?: string }, values?: unknown[]) => {
      params.push(...(values ?? []));
      return { rows, rowCount: rows.length, fields: [] };
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: a stub client is all the driver needs here
  const database = drizzle({ client: client as any });
  return { database, params };
};

const iso = (wallClock: string) => bkk(wallClock).toISOString();
const FY2026_START = iso("2025-10-01T00:00:00.000");
const FY2027_END = iso("2027-10-01T00:00:00.000");

describe("staff list default year", () => {
  const lists: [string, (db: ReturnType<typeof recorder>["database"]) => Promise<unknown>][] = [
    ["enrolls", (db) => createEnrollService(db).getAllEnrolls()],
    ["score", (db) => createScoreService(db).getAllScores()],
    [
      "factories",
      (db) => createFactoryService(db).getAllFactories({ validated: true, enrolled: true }),
    ],
  ];

  for (const [name, run] of lists) {
    it(`${name}: prior year during 1-31 Oct`, async () => {
      setSystemTime(bkk("2026-10-20T12:00:00.000"));
      const { database, params } = recorder();
      await run(database);
      expect(params).toContain(FY2026_START);
      expect(params).not.toContain(FY2027_END);
    });

    it(`${name}: current year from 1 Nov`, async () => {
      setSystemTime(bkk("2026-11-01T00:00:00.000"));
      const { database, params } = recorder();
      await run(database);
      expect(params).toContain(FY2027_END);
      expect(params).not.toContain(FY2026_START);
    });
  }
});

const codeOf = (r: unknown) => (r as { code: number }).code;
const messageOf = (r: unknown) => (r as { response: { message: string } }).response.message;

const reviewer = (level: "Mental" | "DOH" | "ODPC") =>
  ({ accountId: 1, level, scope: { kind: "region", region: 1 } }) as never;

const LEVELS = ["Mental", "DOH", "ODPC"] as const;

describe("assertYearWritable on a FY2026 Cover", () => {
  const helperAt = (now: string) => {
    setSystemTime(bkk(now));
    return createEvaluatorReviewHelper(recorder([[iso("2026-03-01T12:00:00.000")]]).database); // array row mode
  };
  const expectClosed = (result: unknown) => {
    expect(result).toBeInstanceOf(ElysiaCustomStatusResponse);
    expect(codeOf(result)).toBe(403);
    expect(messageOf(result)).toBe("fiscal year 2026 is closed; only DOED may write to it");
  };

  it("admits every level while the year is current", async () => {
    const helper = helperAt("2026-06-01T12:00:00.000");
    for (const level of LEVELS) {
      expect(await helper.assertYearWritable(1, reviewer(level))).toBeNull();
    }
  });

  it("admits every level through 31 Oct", async () => {
    const helper = helperAt("2026-10-31T23:59:59.999");
    for (const level of LEVELS) {
      expect(await helper.assertYearWritable(1, reviewer(level))).toBeNull();
    }
  });

  it("refuses every region-scoped level from 1 Nov with 403", async () => {
    const helper = helperAt("2026-11-01T00:00:00.000");
    for (const level of LEVELS) {
      expectClosed(await helper.assertYearWritable(1, reviewer(level)));
    }
  });

  it("refuses a region-scoped ODPC two years later", async () => {
    expectClosed(await helperAt("2028-06-01T12:00:00.000").assertYearWritable(1, reviewer("ODPC")));
  });

  it("admits a DOED admin on a closed year at any date", async () => {
    for (const now of [
      "2026-11-01T00:00:00.000",
      "2028-06-01T12:00:00.000",
      "2031-10-15T12:00:00.000",
    ]) {
      expect(await helperAt(now).assertYearWritable(1, adminReviewerContext(1))).toBeNull();
    }
  });
});

describe("closed-year gate on verdict save and finalize", () => {
  /**
   * Answers the Cover-access and fiscal-year lookups, then fails every later query. A write that
   * reaches a third query got past the year gate.
   */
  const serviceAt = (now: string) => {
    setSystemTime(bkk(now));
    let queries = 0;
    const client = {
      query: async () => {
        if (++queries > 2) throw new Error("no fixture past the year gate");
        return { rows: [[iso("2026-03-01T12:00:00.000")]], rowCount: 1, fields: [] };
      },
    };
    // biome-ignore lint/suspicious/noExplicitAny: a stub client is all the driver needs here
    const service = createEvaluatorReviewService(drizzle({ client: client as any }));
    return { service, passedYearGate: () => queries > 2 };
  };
  type Service = ReturnType<typeof serviceAt>["service"];

  const writes: [string, (s: Service, r: never) => Promise<unknown>][] = [
    ["saveAnswerVerdict", (s, r) => s.saveAnswerVerdict(1, 1, r, { decision: "approve" })],
    ["finalize", (s, r) => s.finalize(1, r)],
  ];

  for (const [name, write] of writes) {
    it(`${name}: refuses a region-scoped ODPC after the evaluation period`, async () => {
      const { service, passedYearGate } = serviceAt("2026-11-01T00:00:00.000");
      const result = await write(service, reviewer("ODPC"));
      expect(codeOf(result)).toBe(403);
      expect(messageOf(result)).toContain("fiscal year 2026 is closed");
      expect(passedYearGate()).toBe(false);
    });

    it(`${name}: lets a region-scoped ODPC through during the evaluation period`, async () => {
      const { service, passedYearGate } = serviceAt("2026-10-31T23:59:59.999");
      await write(service, reviewer("ODPC")).catch(() => null);
      expect(passedYearGate()).toBe(true);
    });

    it(`${name}: lets a DOED admin through years later`, async () => {
      const { service, passedYearGate } = serviceAt("2028-06-01T12:00:00.000");
      await write(service, adminReviewerContext(1) as never).catch(() => null);
      expect(passedYearGate()).toBe(true);
    });
  }
});

describe("assertHardRejectAllowed — the October hard-reject block", () => {
  const coverIn = (wallClock: string) => recorder([[iso(wallClock)]]);
  const helperAt = (now: string, enrollDate = "2026-03-01T12:00:00.000") => {
    setSystemTime(bkk(now));
    return createEvaluatorReviewHelper(coverIn(enrollDate).database);
  };

  it("refuses a prior-year hard reject during 1-31 Oct with 400", async () => {
    const result = await helperAt("2026-10-20T12:00:00.000").assertHardRejectAllowed(1);
    expect(result).toBeInstanceOf(ElysiaCustomStatusResponse);
    expect(messageOf(result)).toContain("approve or change the score");
  });

  it("names the pending reject ids for finalize", async () => {
    const result = await helperAt("2026-10-20T12:00:00.000").assertHardRejectAllowed(1, [7, 9]);
    expect(messageOf(result)).toContain("re-save answers 7, 9");
  });

  it("allows it from 1 Nov", async () => {
    expect(await helperAt("2026-11-01T00:00:00.000").assertHardRejectAllowed(1)).toBeNull();
  });

  it("allows it before the rollover (current-year Cover)", async () => {
    expect(await helperAt("2026-09-20T12:00:00.000").assertHardRejectAllowed(1)).toBeNull();
  });
});

describe("with EVALUATION_PERIOD_END set to 2027-01-01T00:00:00+07:00", () => {
  const config = env as { EVALUATION_PERIOD_END?: Date };
  const original = config.EVALUATION_PERIOD_END;

  afterEach(() => {
    config.EVALUATION_PERIOD_END = original;
  });

  const helperAt = (now: string) => {
    config.EVALUATION_PERIOD_END = new Date("2027-01-01T00:00:00+07:00");
    setSystemTime(bkk(now));
    return createEvaluatorReviewHelper(recorder([[iso("2026-03-01T12:00:00.000")]]).database);
  };

  it("admits every level on a FY2026 Cover until the override instant", async () => {
    for (const now of ["2026-12-15T12:00:00.000", "2026-12-31T23:59:59.999"]) {
      const helper = helperAt(now);
      for (const level of LEVELS) {
        expect(await helper.assertYearWritable(1, reviewer(level))).toBeNull();
      }
    }
  });

  it("refuses a hard reject with the unchanged 400 message on 2026-12-15", async () => {
    const result = await helperAt("2026-12-15T12:00:00.000").assertHardRejectAllowed(1);
    expect(result).toBeInstanceOf(ElysiaCustomStatusResponse);
    expect(codeOf(result)).toBe(400);
    expect(messageOf(result)).toBe(
      "hard reject is closed during the evaluation period; approve or change the score instead",
    );
  });

  it("refuses every region-scoped level and allows a hard reject from the override instant", async () => {
    const helper = helperAt("2027-01-01T00:00:00.000");
    for (const level of LEVELS) {
      const result = await helper.assertYearWritable(1, reviewer(level));
      expect(result).toBeInstanceOf(ElysiaCustomStatusResponse);
      expect(codeOf(result)).toBe(403);
    }
    expect(await helper.assertYearWritable(1, adminReviewerContext(1))).toBeNull();
    expect(await helper.assertHardRejectAllowed(1)).toBeNull();
  });
});

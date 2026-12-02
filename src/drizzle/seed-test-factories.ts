import * as bcrypt from "bcrypt";
import { asc, desc, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { type CategoryKey, calculateBreakdown, computeGrade } from "../service/scoreHelpers";
import { getFiscalYearOf } from "./fiscal-year-bounds";
import type { Grade } from "./grades";
import * as schema from "./schema";

/**
 * Test factories for dev and staging, one per stage of the self-evaluation flow, all in health
 * region 1, province เชียงใหม่ (50), password "1234". Every run resets them: the enroll, Cover,
 * Answers and Awards of these accounts are deleted and rebuilt in the current fiscal year, so a
 * tester always starts from the same five states. Accounts outside this list are never touched.
 *
 * The rows mirror what the services write (cover.ts start, answer.ts submit, evaluator-review.ts
 * finalize), except that Answers carry no evidence files, so a reviewer sees empty evidence.
 */
type Stage = "registered" | "enrolled" | "in_review" | "gold" | "silver";

const TEST_FACTORIES: { username: string; stage: Stage; label: string }[] = [
  { username: "11111", stage: "registered", label: "สมัครแล้ว ยังไม่ enroll" },
  { username: "22222", stage: "enrolled", label: "enroll แล้ว ยังไม่เริ่มประเมิน" },
  { username: "33333", stage: "in_review", label: "ประเมินเสร็จ รอตรวจสอบ" },
  { username: "44444", stage: "gold", label: "ได้รางวัลทอง" },
  { username: "55555", stage: "silver", label: "ได้รางวัลเงิน" },
];

const PASSWORD = "1234";
const PROVINCE_ID = 50; // เชียงใหม่, health region 1
const REGION = 1;

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Question = { id: number; category: CategoryKey; special: number };
type Choice = (typeof schema.answers.selectedChoice.enumValues)[number];

/**
 * The choice per question for each answered stage. The finished stages are checked against
 * `computeGrade` below, so a change to the ladder or to questions.json fails the seed loudly
 * instead of seeding a "gold" factory that the app would grade otherwise.
 */
const choicesFor = (stage: Stage, questions: Question[]): Choice[] =>
  questions.map((q, i) => {
    if (stage === "gold") return "3";
    // Silver: full marks except the `special == 1` questions, which closes the gold gate.
    if (stage === "silver") return q.special === 1 ? "2" : "3";
    return i % 3 === 0 ? "2" : "3";
  });

const expectedGrade: Partial<Record<Stage, Grade>> = { gold: "gold", silver: "silver" };

const deleteTestData = async (tx: Tx, factoryIds: number[]) => {
  if (factoryIds.length === 0) return;
  const enrollIds = (
    await tx
      .select({ id: schema.enrolls.id })
      .from(schema.enrolls)
      .where(inArray(schema.enrolls.factoryId, factoryIds))
  ).map((r) => r.id);
  const coverIds =
    enrollIds.length === 0
      ? []
      : (
          await tx
            .select({ id: schema.covers.id })
            .from(schema.covers)
            .where(inArray(schema.covers.enrollId, enrollIds))
        ).map((r) => r.id);
  const answerIds =
    coverIds.length === 0
      ? []
      : (
          await tx
            .select({ id: schema.answers.id })
            .from(schema.answers)
            .where(inArray(schema.answers.coverId, coverIds))
        ).map((r) => r.id);

  await tx.delete(schema.awards).where(inArray(schema.awards.factoryId, factoryIds));
  if (answerIds.length > 0) {
    await tx.delete(schema.answerLogs).where(inArray(schema.answerLogs.answerId, answerIds));
    await tx.delete(schema.answers).where(inArray(schema.answers.id, answerIds));
  }
  if (coverIds.length > 0) {
    await tx.delete(schema.coverLogs).where(inArray(schema.coverLogs.coverId, coverIds));
    await tx.delete(schema.covers).where(inArray(schema.covers.id, coverIds));
  }
  if (enrollIds.length > 0) {
    await tx.delete(schema.enrolls).where(inArray(schema.enrolls.id, enrollIds));
  }
};

const enrollValues = (
  factoryId: number,
  evaluatorIds: { doh: number; odpc: number; mental: number },
): typeof schema.enrolls.$inferInsert => ({
  factoryId,
  evalDohId: evaluatorIds.doh,
  evalOdpcId: evaluatorIds.odpc,
  evalMentalId: evaluatorIds.mental,
  employeeThM: 50,
  employeeMmM: 10,
  employeeKhM: 0,
  employeeLaM: 0,
  employeeVnM: 0,
  employeeCnM: 0,
  employeePhM: 0,
  employeeJpM: 0,
  employeeInM: 0,
  employeeOtherM: 0,
  employeeThF: 40,
  employeeMmF: 5,
  employeeKhF: 0,
  employeeLaF: 0,
  employeeVnF: 0,
  employeeCnF: 0,
  employeePhF: 0,
  employeeJpF: 0,
  employeeInF: 0,
  employeeOtherF: 0,
  standardHc: false,
  standardSan: false,
  standardSanPlus: false,
  standardWellness: false,
  standardSafety: false,
  standardTis18001: false,
  standardIso45001: false,
  standardIso14001: false,
  standardZero: false,
  standard5S: false,
  standardHas: false,
  safetyOfficerPrefix: "นาย",
  safetyOfficerFirstName: "ทดสอบ",
  safetyOfficerLastName: "ความปลอดภัย",
  safetyOfficerPosition: "เจ้าหน้าที่ความปลอดภัยในการทำงาน",
});

export const seedTestFactories = async (db: Db) => {
  console.log("Seeding test factories...");

  const [geo] = await db
    .select({
      districtId: schema.districts.districtId,
      subdistrictId: schema.subdistricts.subdistrictId,
    })
    .from(schema.districts)
    .innerJoin(schema.subdistricts, eq(schema.subdistricts.districtId, schema.districts.districtId))
    .where(eq(schema.districts.provinceId, PROVINCE_ID))
    .orderBy(asc(schema.districts.districtId), asc(schema.subdistricts.subdistrictId))
    .limit(1);
  if (!geo) throw new Error(`No district/subdistrict seeded for province ${PROVINCE_ID}`);

  // Enrollment stores no evaluator ids since #82. The seed still records the newest evaluator of each
  // level in the region, as enroll.ts did before, so these fixtures look like pre-#82 rows.
  const regionEvaluators = await db
    .select({ id: schema.evaluators.accountId, level: schema.evaluators.level })
    .from(schema.evaluators)
    .where(eq(schema.evaluators.region, REGION))
    .orderBy(desc(schema.evaluators.accountId));
  const pick = (level: (typeof schema.evaluatorLevels.enumValues)[number]) => {
    const found = regionEvaluators.find((e) => e.level === level);
    if (!found) throw new Error(`No ${level} evaluator seeded for region ${REGION}`);
    return found.id;
  };
  const evaluatorIds = { doh: pick("DOH"), odpc: pick("ODPC"), mental: pick("Mental") };

  const questions = await db
    .select({
      id: schema.questions.id,
      category: schema.questions.category,
      special: schema.questions.special,
    })
    .from(schema.questions)
    .orderBy(asc(schema.questions.id));
  if (questions.length === 0) throw new Error("No questions seeded");

  const password = await bcrypt.hash(PASSWORD, 12);

  await db.transaction(async (tx) => {
    const accounts = await tx
      .insert(schema.accounts)
      .values(
        TEST_FACTORIES.map((f) => ({
          username: f.username,
          password,
          email: `factory${f.username}@test.com`,
          role: "Factory" as const,
        })),
      )
      .onConflictDoUpdate({
        target: schema.accounts.username,
        set: { password, role: "Factory", hashedRefreshToken: null },
      })
      .returning({ id: schema.accounts.id, username: schema.accounts.username });
    const accountIdOf = new Map(accounts.map((a) => [a.username, a.id]));

    await deleteTestData(
      tx,
      accounts.map((a) => a.id),
    );

    for (const f of TEST_FACTORIES) {
      const factoryId = accountIdOf.get(f.username);
      if (factoryId === undefined) throw new Error(`Account ${f.username} was not upserted`);
      const factory = {
        factoryType: 1,
        nameTh: `โรงงานทดสอบ ${f.username} (${f.label})`,
        nameEn: `Test Factory ${f.username}`,
        tsicCode: "10111",
        addressNo: f.username,
        zipcode: "50000",
        phoneNumber: "0530000000",
        provinceId: PROVINCE_ID,
        districtId: geo.districtId,
        subdistrictId: geo.subdistrictId,
        isValidate: true,
      };
      await tx
        .insert(schema.factories)
        .values({ accountId: factoryId, ...factory })
        .onConflictDoUpdate({ target: schema.factories.accountId, set: factory });

      if (f.stage === "registered") continue;

      const [enroll] = await tx
        .insert(schema.enrolls)
        .values(enrollValues(factoryId, evaluatorIds))
        .returning({ id: schema.enrolls.id, enrollDate: schema.enrolls.enrollDate });

      if (f.stage === "enrolled") continue;

      const [cover] = await tx
        .insert(schema.covers)
        .values({ enrollId: enroll.id })
        .returning({ id: schema.covers.id });
      await tx.insert(schema.coverLogs).values({ coverId: cover.id, status: "in_progress" });

      const choices = choicesFor(f.stage, questions);
      const answerIds: number[] = [];
      for (const [i, q] of questions.entries()) {
        const [answer] = await tx
          .insert(schema.answers)
          .values({ questionId: q.id, coverId: cover.id, selectedChoice: choices[i] })
          .returning({ id: schema.answers.id });
        await tx.insert(schema.answerLogs).values({ answerId: answer.id, status: "in_review" });
        answerIds.push(answer.id);
      }
      await tx.insert(schema.coverLogs).values({ coverId: cover.id, status: "in_review" });

      const expected = expectedGrade[f.stage];
      if (expected === undefined) continue;

      // Finalize by the ODPC evaluator: every Answer approved, the Cover finished, the Grade stored.
      const graded = questions.map((q, i) => ({ ...q, selectedChoice: choices[i] }));
      const grade = computeGrade(calculateBreakdown(graded), graded, {
        heldGoldTierInFyMinus3: false,
      });
      if (grade !== expected) {
        throw new Error(`Test factory ${f.username} grades "${grade}", expected "${expected}"`);
      }
      for (const answerId of answerIds) {
        await tx
          .insert(schema.answerLogs)
          .values({ answerId, status: "finished", eval_id: evaluatorIds.odpc });
      }
      await tx
        .insert(schema.coverLogs)
        .values({ coverId: cover.id, status: "finished", evaluatorId: evaluatorIds.odpc });
      await tx.insert(schema.awards).values({
        factoryId,
        // Read the way finalize reads it, so the Award lands in the Cover's own fiscal year.
        fiscalYear: getFiscalYearOf(new Date(enroll.enrollDate)),
        grade,
        coverId: cover.id,
      });
    }
  });

  console.log(`Test factories seeded: ${TEST_FACTORIES.map((f) => f.username).join(", ")}`);
};

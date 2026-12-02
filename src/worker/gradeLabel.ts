import type { Grade, StoredAward } from "../drizzle/grades";

const PLAQUE = "รางวัลเชิดชูเกียรติและประกาศนียบัตรระดับประเทศ ประเภท";

/**
 * The Thai label the result email shows for each Grade. `Record<Grade, string>` makes a new Grade
 * without a label a type error, so an email can never fall back to printing the raw grade key.
 */
export const GRADE_LABEL: Record<Grade, string> = {
  "consec-gold": `${PLAQUE} โล่ทองต่อเนื่อง`,
  gold: `${PLAQUE} โล่ทอง`,
  silver: `${PLAQUE} โล่เงิน`,
  certificate: "ใบประกาศเกียรติคุณระดับจังหวัด",
  joined: "ใบประกาศเกียรติคุณเข้าร่วมโครงการฯ",
};

/**
 * The result email's label for a Grade. A `consec-gold` award with a stored count names its years;
 * without one (a row that predates the count) it falls back to the plain label.
 */
export const gradeLabel = ({
  grade,
  consecutiveYears,
}: Pick<StoredAward, "grade"> & Partial<Pick<StoredAward, "consecutiveYears">>): string =>
  grade === "consec-gold" && consecutiveYears != null
    ? `${GRADE_LABEL[grade]} ${consecutiveYears} ปี`
    : GRADE_LABEL[grade];

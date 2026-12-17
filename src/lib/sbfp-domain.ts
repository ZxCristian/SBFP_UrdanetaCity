/**
 * The SBFP domain — everything both websites share, and nothing that renders.
 *
 * This module used to live inside `src/sbfp-app.tsx` (the district console).
 * The school portal only needs the types, the period/status lists and the WHO
 * classification helpers, but importing them from the console pulled the whole
 * console into the teacher route's bundle. Keeping the domain here means a
 * teacher downloads her own page and no district UI.
 *
 * No React, no theme, no server imports: plain data and pure functions, so both
 * the browser and the PGlite/Node tests can use it.
 */

import { UNDER5_MONTHS, bmiLMS, hfaLMS, zFromLMS } from "./who-under5.ts";

// ── Types ──────────────────────────────────────────────────────────────────────
export type GradeLevel =
  |"Kinder"|"Grade 1"|"Grade 2"|"Grade 3"|"Grade 4"|"Grade 5"|"Grade 6"
  |"Grade 7"|"Grade 8"|"Grade 9"|"Grade 10"|"Grade 11"|"Grade 12"
  |"SPED"|"SPED Kinder"|"SPED Grade 1"|"SPED Grade 2"|"SPED Grade 3"|"SPED Grade 4"|"SPED Grade 5"|"SPED Grade 6";
export type Sex = "M"|"F";
export type Period = "Baseline"|"Midline"|"Endline";
export type SchoolType = "Elementary"|"High School";
export type BMIStatus = "Severely Wasted"|"Wasted"|"Normal"|"Overweight"|"Obese"|"";
export type HFAStatus = "Severely Stunted"|"Stunted"|"Normal"|"Tall"|"";
export type YesNo = "Yes"|"No"|"";

export interface SchoolRecordStats {
  schoolId: string;
  /** Period rows (Baseline/Midline/Endline) in the active year. */
  records: number;
  /** Distinct learners across those periods. */
  learners: number;
  /** Periods that have at least one record for this school. */
  periods: Period[];
}

/** One district-wide dashboard slice (all schools, elementary, or high school). */
export interface DivisionSummarySlice {
  learners: number;
  schoolsWithData: number;
  bmi: Record<string, number>;
  hfa: Record<string, number>;
  periods: { period: Period; learners: number }[];
  topSchools: { schoolId: string; learners: number; atRisk: number }[];
}

/** Dashboard totals, computed by the database instead of downloading every row. */
export interface DivisionSummary {
  all: DivisionSummarySlice;
  elementary: DivisionSummarySlice;
  highSchool: DivisionSummarySlice;
  elementaryLearners: number;
  highSchoolLearners: number;
}

export interface School {
  id: string; name: string; type: SchoolType;
  /** SBFP form header block (Form 1A export, and Form 2's field block) */
  division: string;
  cityMunicipalityBarangay: string;
  schoolIdNumber: string;
  /** The SPED center's own DepEd school ID — printed on SPED cohort forms. */
  spedSchoolIdNumber: string;
  principal: string;
  focalPerson: string;
  /** Form 2 only: ISO date the feeding starts. */
  dateStartFeeding: string;
  /** Form 2 only: Last Mile School, printed as ___Y ___N. */
  lastMileSchool: YesNo;
}
/** The editable form header fields, minus identity. */
export type SchoolFormDetails = Pick<School, "division"|"cityMunicipalityBarangay"|"schoolIdNumber"|"spedSchoolIdNumber"|"principal"|"focalPerson"|"dateStartFeeding"|"lastMileSchool">;
export const EMPTY_FORM_DETAILS: SchoolFormDetails = {
  division: "Urdaneta City", cityMunicipalityBarangay: "", schoolIdNumber: "", spedSchoolIdNumber: "",
  principal: "", focalPerson: "",
  dateStartFeeding: "", lastMileSchool: "",
};

export const FORM_DETAIL_FIELDS: [keyof SchoolFormDetails, string][] = [
  ["division", "Division"],
  ["cityMunicipalityBarangay", "City/Municipality/Barangay"],
  ["schoolIdNumber", "School ID Number"],
  ["principal", "Name of Principal / School Head"],
  ["focalPerson", "Name of Feeding Focal Person"],
  ["dateStartFeeding", "Date of Start of Feeding"],
  ["lastMileSchool", "Last Mile School"],
];

export interface Student {
  id: string; schoolId: string; period: Period; sy: string;
  name: string; sex: Sex|""; gradeLevel: GradeLevel|"";
  /** The class section inside the grade (e.g. "Rizal"); optional. */
  section: string;
  dateOfBirth: string; dateOfWeighing: string;
  ageYears: string; ageMonths: string;
  weight: string; height: string; bmi: string;
  bmiStatus: BMIStatus; hfaStatus: HFAStatus; nutritionalStatus: string;
  classificationOfBeneficiary: "Primary"|"Secondary"|"";
  pregnant: YesNo; hasYoungChildren: YesNo; dewormed: YesNo;
  parentConsentMilk: YesNo; fourPs: YesNo; sbfpPreviousYears: YesNo;
}

/** A learner record in the trash, with when and by whom it was removed. */
export interface TrashedRecord extends Student {
  deletedAt: string;
  deletedBy: string;
}

/** One displayed Form 2 row: a grade (or "GRAND TOTAL") for one sex bucket. */
export interface SummaryMatrixRow {
  grade: string;
  sex: "M" | "F" | "Total";
  /** BMI counts, in the same order as `BMI_STATUSES`. */
  bmi: number[];
  /** HFA counts, in the same order as `HFA_STATUSES`. */
  hfa: number[];
  /**
   * Learners in the row with no weight status even after their measurements
   * are classified at the tables' age band — a record still missing a weight,
   * height or date of birth. Form 2's Weight Total adds these to the status
   * columns, so every learner the row counts is in the Total.
   */
  bmiUnclassified: number;
  /** The Height Total's equivalent: learners with no height-for-age status. */
  hfaUnclassified: number;
  /** Learners with `pregnant` or `hasYoungChildren` = Yes. */
  pregnantYoung: number;
  /** Learners dewormed (Yes). */
  dewormed: number;
  fourPs: number;
  sbfp: number;
  /** Form 2's hand-entered "pupils at risk of dropping out" count. */
  atRisk: number;
  /** Form 2's hand-entered "Indigenous Peoples (IPs)" count. */
  ips: number;
}

/**
 * Form 2's two hand-entered secondary-target figures, for one grade and sex in
 * one feeding period. `Total` rows are summed on screen and are never stored.
 */
export interface SummaryExtra {
  schoolId: string;
  sy: string;
  period: Period;
  grade: string;
  sex: "M" | "F";
  atRisk: number;
  ips: number;
}

// ── School feedback — what the schools send up, aggregated district-wide ───────
export type FeedbackCategory =
  |"Feeding Implementation"|"Nutrition Data"|"Supplies & Logistics"
  |"Learner Concerns"|"System / Forms"|"Other";
export type FeedbackStatus = "New"|"Acknowledged"|"Resolved";
export interface SchoolFeedback {
  id: string;
  /** The school that sent it — the Feedbacks page shows every school together. */
  schoolId: string;
  author: string;
  /** e.g. "SBFP Focal", "School Head", "Grade 6 Adviser" */
  role: string;
  category: FeedbackCategory;
  /** 1–5: how the feeding program is running at that school. */
  rating: number;
  message: string;
  /** ISO date the school sent it. */
  createdAt: string;
  status: FeedbackStatus;
  /** The district's answer back to the school, once written. */
  response?: string;
  /**
   * Set when the entry came in through the teacher website rather than the
   * district's own Feedbacks form — the feed shows a "School Portal" tag so
   * the district can tell a school's submission from its own records.
   */
  origin?: "School Portal";
}
export const FEEDBACK_CATEGORIES: FeedbackCategory[] = [
  "Feeding Implementation","Nutrition Data","Supplies & Logistics",
  "Learner Concerns","System / Forms","Other",
];
export const FEEDBACK_STATUSES: FeedbackStatus[] = ["New","Acknowledged","Resolved"];

// ── Constants ──────────────────────────────────────────────────────────────────
const ES_GRADES: GradeLevel[] = ["Kinder","Grade 1","Grade 2","Grade 3","Grade 4","Grade 5","Grade 6"];
const ES_GRADES_WITH_SPED: GradeLevel[] = [
  "Kinder","Grade 1","Grade 2","Grade 3","Grade 4","Grade 5","Grade 6",
  "SPED Kinder","SPED Grade 1","SPED Grade 2","SPED Grade 3","SPED Grade 4","SPED Grade 5","SPED Grade 6",
];
const HS_GRADES: GradeLevel[] = ["Grade 7","Grade 8","Grade 9","Grade 10","Grade 11","Grade 12"];
export const PERIODS: Period[] = ["Baseline","Midline","Endline"];
/**
 * Rows a records table can show per page. Both record lists add an "All"
 * choice after these, which shows every filtered row at once.
 */
export const PAGE_SIZE_OPTIONS = [5, 10, 25, 50, 100] as const;
/** Default rows per page for a records table. */
export const DEFAULT_PAGE_SIZE = 50;
export const BMI_STATUSES: BMIStatus[] = ["Severely Wasted","Wasted","Normal","Overweight","Obese"];
export const HFA_STATUSES: HFAStatus[] = ["Severely Stunted","Stunted","Normal","Tall"];
export const SPED_SCHOOL_ID = "es44";

/** The seeded Urdaneta I Central row is the division's SPED school. */
export const isSpedSchool = (school: { id?: string } | undefined): boolean =>
  school?.id === SPED_SCHOOL_ID;

/** The SPED center's name, as printed on its own Form 1 and Form 2. */
export const SPED_SCHOOL_NAME = "URDANETA CITY SPED CENTER";

/**
 * The school name the SBFP forms print. The SPED center is a program inside
 * Urdaneta I Central School, so only its own (SPED cohort) exports carry the
 * center's name; the host school keeps its name everywhere else.
 */
export const printedSchoolName = (
  school: { id?: string; name: string },
  cohort?: string,
): string =>
  cohort === "SPED" && isSpedSchool({ id: school.id }) ? SPED_SCHOOL_NAME : school.name;

/** The School ID Number printed beside that name — the SPED ID when set. */
export const printedSchoolIdNumber = (
  school: { id?: string; schoolIdNumber: string; spedSchoolIdNumber?: string },
  cohort?: string,
): string => {
  if (cohort !== "SPED" || !isSpedSchool({ id: school.id })) return school.schoolIdNumber;
  return school.spedSchoolIdNumber?.trim() || school.schoolIdNumber;
};

/** The printed Form 2 secondary-target labels, in column order. */
export const FORM2_SECONDARY = [
  "No. of Adolescent Pregnant Learners/ Learners with 0-1 year-old child/ren",
  "No. of Pupils at risk of dropping out",
  "No. of Stunted Learners",
  "No. of Indigenous Peoples (IPs)",
  "No. of Learners Dewormed",
  "No. of 4Ps Beneficiaries",
  "No. of Pupils who are beneficiaries in previous years (Repeaters)",
  "Date Feeding Started/Ended",
] as const;

export const FORM2_NOTE =
  "Note: This form shall be prepared by the school before the start of feeding and after feeding, " +
  "to be compiled by the SDO, and for the final compilation by the RO, for submission to DepEd BLSS-SHD.";

const GRADE_ORDER: GradeLevel[] = [
  "Kinder","Grade 1","Grade 2","Grade 3","Grade 4","Grade 5","Grade 6",
  "SPED Kinder","SPED Grade 1","SPED Grade 2","SPED Grade 3","SPED Grade 4","SPED Grade 5","SPED Grade 6",
  "Grade 7","Grade 8","Grade 9","Grade 10","Grade 11","Grade 12","SPED",
];
const gradeRank = (g: string) => {
  const i = GRADE_ORDER.indexOf(g as GradeLevel);
  return i < 0 ? 99 : i;
};
const periodRank: Record<Period, number> = { Baseline: 0, Midline: 1, Endline: 2 };

/** Kinder → Grade 6, then SPED, then Grade 7–12; within a grade, by name, then period. */
export function sortRecords(list: Student[]): Student[] {
  return [...list].sort((a, b) => {
    const ga = gradeRank(a.gradeLevel);
    const gb = gradeRank(b.gradeLevel);
    if (ga !== gb) return ga - gb;
    const name = a.name.localeCompare(b.name);
    if (name !== 0) return name;
    return (periodRank[a.period] ?? 9) - (periodRank[b.period] ?? 9);
  });
}

export const getGrades = (school: School|undefined): GradeLevel[] => {
  if (!school) return ES_GRADES;
  if (school.type === "High School") return HS_GRADES;
  // Only Urdaneta 1 Central School offers SPED Kinder–Grade 6
  if (isSpedSchool(school)) return ES_GRADES_WITH_SPED;
  return ES_GRADES;
};

/** Unique person key (same student across Baseline/Midline/Endline) */
export const studentKey = (s: { name: string; dateOfBirth: string; sex: string; schoolId?: string }) =>
  `${s.schoolId ?? ""}|${s.name}|${s.dateOfBirth}|${s.sex}`;

/** Count unique students (not period records) */
export const uniqueCount = (list: Student[]) => new Set(list.map(studentKey)).size;

/** One record per student, preferring Endline → Midline → Baseline (for accurate counts) */
export function uniqueStudents(list: Student[]): Student[] {
  const order: Record<Period, number> = { Endline: 0, Midline: 1, Baseline: 2 };
  const map = new Map<string, Student>();
  for (const s of list) {
    const k = studentKey(s);
    const existing = map.get(k);
    if (!existing || order[s.period] < order[existing.period]) map.set(k, s);
  }
  return Array.from(map.values());
}

/** Grades 2–12 used for Primary/Secondary beneficiary rules */
const BENEFICIARY_GRADES: GradeLevel[] = ["Grade 2","Grade 3","Grade 4","Grade 5","Grade 6","Grade 7","Grade 8","Grade 9","Grade 10","Grade 11","Grade 12"];

/** Auto-assign beneficiary class
 *  - Kinder & Grade 1 → always Primary
 *  - Grades 2–12: Primary = Wasted or Severely Wasted;
 *    Secondary = Stunted or Severely Stunted. When a learner is both, the
 *    wasted status wins (Primary).
 */
export function classifyBeneficiary(grade: string, bmiStatus: string, hfaStatus: string): "Primary"|"Secondary"|"" {
  // Kinder / Grade 1 (regular or SPED) → always Primary
  if (grade === "Kinder" || grade === "Grade 1" || grade === "SPED Kinder" || grade === "SPED Grade 1") return "Primary";
  // SPED Grade 2–6 follow the same rules as the regular grades
  const normalized = grade.replace(/^SPED /, "") as GradeLevel;
  if (!BENEFICIARY_GRADES.includes(normalized) && !BENEFICIARY_GRADES.includes(grade as GradeLevel)) return "";
  if (bmiStatus === "Wasted" || bmiStatus === "Severely Wasted") return "Primary";
  if (hfaStatus === "Stunted" || hfaStatus === "Severely Stunted") return "Secondary";
  return "";
}

/**
 * Whether the pregnancy answer is locked: only male learners are. The server
 * applies the same rule on save, so a crafted request cannot store a male as
 * pregnant. A girl aged 10 or below starts at "No" but keeps the field
 * editable — an unusual case must not be made impossible to record.
 */
export function mustNotBePregnant(sex: string): boolean {
  return sex === "M";
}

/**
 * Whether the pregnancy answer should start (or fall back) to "No" when the
 * learner's sex or age changes. Unlike `mustNotBePregnant`, this is a default,
 * not a lock: a female learner aged 10 or below can still be marked pregnant.
 */
export function defaultsToNotPregnant(sex: string, ageYears: string | number): boolean {
  if (sex === "M") return true;
  const age = Number(ageYears);
  return sex === "F" && Number.isFinite(age) && age > 0 && age <= 10;
}

/**
 * Does this learner count in Form 2's "pregnant / with 0–1 year-old child"
 * column? A legacy row that stored "Yes" for a male must not be counted, even
 * before it is next opened and saved. A female learner's answer always counts,
 * whatever her age, because the field is no longer locked at 10.
 */
export function countsAsPregnantOrYoung(s: {
  sex: string;
  pregnant: string;
  hasYoungChildren: string;
}): boolean {
  if (s.hasYoungChildren === "Yes") return true;
  return s.pregnant === "Yes" && !mustNotBePregnant(s.sex);
}

/** Every figure for one grade/sex row, computed in one pass over the records. */
export interface Tally {
  bmi: number[];
  hfa: number[];
  /**
   * Counted learners with no WHO weight class even after their own
   * measurements are read at the tables' age band — a record still missing a
   * weight, height or date of birth. Form 2's Weight Total adds them in.
   */
  bmiUnclassified: number;
  /** Counted learners with no height-for-age status, for the Height Total. */
  hfaUnclassified: number;
  learners: number;
  fourPs: number;
  sbfp: number;
  dewormed: number;
  pregnantYoung: number;
}

/**
 * Count one grade/sex cohort from a set of learner records in a single pass.
 * `inGrade` decides which grade rows a record belongs to, so the SPED school's
 * merged rows can fold `SPED Kinder` into `Kinder`, and so on.
 */
export function tallyRecords(
  rows: readonly Student[],
  grade: GradeLevel | null,
  sex: Sex | null,
  inGrade: (grade: string, rowGrade: GradeLevel) => boolean,
): Tally {
  const out: Tally = {
    bmi: BMI_STATUSES.map(() => 0),
    hfa: HFA_STATUSES.map(() => 0),
    bmiUnclassified: 0,
    hfaUnclassified: 0,
    learners: 0,
    fourPs: 0,
    sbfp: 0,
    dewormed: 0,
    pregnantYoung: 0,
  };
  for (const s of rows) {
    if (sex !== null && s.sex !== sex) continue;
    if (grade !== null && !inGrade(s.gradeLevel, grade)) continue;
    out.learners += 1;
    // A stored status always wins. A blank one (a record saved before the
    // status was filled in, or one weighed before the status existed) is read
    // from her own measurements at her own age — the WHO 0–60 month tables
    // below five years, the 5–19 table from five — so the row's status columns
    // add up to the learners the row counts.
    const measured = s.bmiStatus && s.hfaStatus ? null : classifyFromMeasurements(s);
    const bmiStatus: BMIStatus = s.bmiStatus || measured?.bmi || "";
    const hfaStatus: HFAStatus = s.hfaStatus || measured?.hfa || "";
    const bmi = BMI_STATUSES.indexOf(bmiStatus);
    if (bmi >= 0) out.bmi[bmi] += 1;
    else out.bmiUnclassified += 1;
    const hfa = HFA_STATUSES.indexOf(hfaStatus);
    if (hfa >= 0) out.hfa[hfa] += 1;
    else out.hfaUnclassified += 1;
    if (s.fourPs === "Yes") out.fourPs += 1;
    if (s.sbfpPreviousYears === "Yes") out.sbfp += 1;
    if (s.dewormed === "Yes") out.dewormed += 1;
    if (countsAsPregnantOrYoung(s)) out.pregnantYoung += 1;
  }
  return out;
}

/** Format date YYYY-MM-DD → MM/DD/YYYY for SBFP form */
export function formatDateMDY(iso: string): string {
  if (!iso) return "";
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[2]}/${m[3]}/${m[1]}`;
}

/** Join a real calendar date into ISO (YYYY-MM-DD), or "" when it is not valid. */
export function isoDate(year: number, month: number, day: number): string {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return "";
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) return "";
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Read an MM/DD/YYYY date typed by hand → ISO date (YYYY-MM-DD), or "" when invalid. */
export function parseDateMDY(value: string): string {
  const match = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return "";
  return isoDate(Number(match[3]), Number(match[1]), Number(match[2]));
}

/** Print a person's name in full capitals on the forms. */
export function uppercasePersonName(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleUpperCase("en-PH");
}

// ── WHO 2007 Reference Tables ──────────────────────────────────────────────────
// BMI-for-age [median, SD] age 5–19 (index 0 = age 5)
const WHO_BMI_M: [number,number][] = [[15.3,1.0],[15.3,1.1],[15.5,1.2],[15.8,1.4],[16.3,1.6],[16.8,1.9],[17.5,2.2],[18.2,2.5],[19.0,2.8],[19.8,3.0],[20.5,3.1],[21.1,3.2],[21.6,3.3],[22.0,3.4],[22.3,3.4]];
const WHO_BMI_F: [number,number][] = [[15.3,1.0],[15.3,1.1],[15.5,1.3],[16.0,1.6],[16.6,1.9],[17.3,2.2],[18.0,2.6],[18.7,2.9],[19.4,3.1],[19.9,3.2],[20.4,3.3],[20.8,3.3],[21.1,3.3],[21.3,3.4],[21.4,3.4]];
// HFA [median cm, SD] age 5–19
const WHO_HFA_M: [number,number][] = [[110.0,4.3],[116.0,4.5],[121.7,4.8],[127.3,5.1],[132.6,5.4],[137.8,5.8],[143.5,6.4],[149.8,7.2],[156.4,7.8],[162.6,7.8],[167.0,7.3],[170.0,6.9],[171.6,6.7],[172.4,6.6],[173.0,6.6]];
const WHO_HFA_F: [number,number][] = [[109.4,4.2],[115.1,4.5],[120.8,4.8],[126.3,5.2],[131.5,5.6],[136.8,5.9],[142.5,6.0],[147.6,6.0],[151.4,5.9],[153.7,5.8],[154.9,5.8],[155.6,5.7],[156.0,5.7],[156.3,5.7],[156.4,5.7]];

// ── Helper Functions ───────────────────────────────────────────────────────────
/**
 * The WHO 2007 BMI-for-age reference `[median, SD]` for an age and sex, or
 * null outside the 5–19 table. Exported so the sample-data generator can build
 * measurements that classify exactly the way `classifyBMI` will read them.
 */
export function bmiReference(ageYears: string | number, sex: string): [number, number] | null {
  const age = parseInt(String(ageYears));
  if (!age || age < 5 || age > 19 || (sex !== "M" && sex !== "F")) return null;
  return (sex === "M" ? WHO_BMI_M : WHO_BMI_F)[Math.min(age - 5, 14)];
}

/** The WHO 2007 height-for-age reference `[median, SD]` (cm) for age 5–19. */
export function hfaReference(ageYears: string | number, sex: string): [number, number] | null {
  const age = parseInt(String(ageYears));
  if (!age || age < 5 || age > 19 || (sex !== "M" && sex !== "F")) return null;
  return (sex === "M" ? WHO_HFA_M : WHO_HFA_F)[Math.min(age - 5, 14)];
}

export function calcBMI(w: string, h: string): string {
  const wn = parseFloat(w), hn = parseFloat(h) / 100;
  if (!wn || !hn || hn <= 0) return "";
  return (wn / (hn * hn)).toFixed(2);
}
/**
 * A learner's age in whole years and whole months.
 *
 * `asOf` is the date the age is measured against — the date of weighing, not
 * today, because that is the age the SBFP form prints: a learner weighed in
 * July is still the age she was on that day even when the page is opened after
 * her birthday. Falls back to today while no weighing date is recorded.
 */
export function computeAge(dob: string, asOf?: string): { years: string; months: string } {
  if (!dob) return { years:"", months:"" };
  // Date-only strings are read at local midnight, so a date of birth and "now"
  // are compared on the same day boundary whatever the browser's timezone.
  const atStart = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  const birth = atStart(dob), today = asOf ? atStart(asOf) : new Date();
  if (isNaN(birth.getTime()) || isNaN(today.getTime()) || birth > today) return { years:"", months:"" };
  let years = today.getFullYear() - birth.getFullYear();
  let months = today.getMonth() - birth.getMonth();
  if (today.getDate() < birth.getDate()) months--;
  if (months < 0) { years--; months += 12; }
  return { years: String(years), months: String(months) };
}
/**
 * A whole age in months from the two age fields, or null when the years are
 * blank. The months are only added when they are a real month count (0–11), so
 * a stray value cannot move a learner a year or more.
 */
function ageInMonths(ageYears: string | number, ageMonths: string | number = ""): number | null {
  const years = parseInt(String(ageYears ?? "").trim(), 10);
  if (!Number.isFinite(years) || years < 0) return null;
  const months = parseInt(String(ageMonths ?? "").trim(), 10);
  return years * 12 + (Number.isFinite(months) && months >= 0 && months < 12 ? months : 0);
}

/**
 * The BMI class for an age. Below five years it reads the WHO 0–60 month table
 * at the learner's own month, so a four-year-old is not read as a five-year-old.
 * From five years it uses the 5–19 table, as before.
 *
 * The two standards set the upper cut-offs differently: from 5 years,
 * overweight starts at +1 SD and obesity at +2 SD; below 5, the WHO child
 * growth standard puts overweight at +2 SD and obesity at +3 SD.
 */
export function classifyBMI(bmi: string, ageYears: string, sex: string, ageMonths: string | number = ""): BMIStatus {
  const b = parseFloat(bmi);
  if (!b) return "";
  const months = ageInMonths(ageYears, ageMonths);
  if (months !== null && months < UNDER5_MONTHS) {
    const lms = bmiLMS(months, sex);
    if (!lms) return "";
    const z = zFromLMS(b, lms);
    if (!Number.isFinite(z)) return "";
    if (z < -3) return "Severely Wasted";
    if (z < -2) return "Wasted";
    if (z <= 2) return "Normal";
    if (z <= 3) return "Overweight";
    return "Obese";
  }
  const ref = bmiReference(ageYears, sex);
  if (!ref) return "";
  const [med, sd] = ref;
  const z = (b - med) / sd;
  if (z < -3) return "Severely Wasted";
  if (z < -2) return "Wasted";
  if (z <= 1) return "Normal";
  if (z <= 2) return "Overweight";
  return "Obese";
}

/**
 * The height class for an age. Below five years it reads the WHO 0–60 month
 * length (under 2) and height (2 and over) table at the learner's own month.
 * From five years it uses the 5–19 table, as before.
 */
export function classifyHFA(height: string, ageYears: string, sex: string, ageMonths: string | number = ""): HFAStatus {
  const h = parseFloat(height);
  if (!h) return "";
  const months = ageInMonths(ageYears, ageMonths);
  if (months !== null && months < UNDER5_MONTHS) {
    const lms = hfaLMS(months, sex);
    if (!lms) return "";
    const z = zFromLMS(h, lms);
    if (!Number.isFinite(z)) return "";
    if (z < -3) return "Severely Stunted";
    if (z < -2) return "Stunted";
    if (z <= 2) return "Normal";
    return "Tall";
  }
  const ref = hfaReference(ageYears, sex);
  if (!ref) return "";
  const [med, sd] = ref;
  const z = (h - med) / sd;
  if (z < -3) return "Severely Stunted";
  if (z < -2) return "Stunted";
  if (z <= 2) return "Normal";
  return "Tall";
}

/** The first and last age the WHO 2007 5–19 reference tables cover. */
export const WHO_MIN_AGE = 5;
export const WHO_MAX_AGE = 19;

/**
 * A learner's age in whole months at the weighing date, or NaN when unknown.
 * The two dates come first because they give the month; a record that only
 * carries the printed age fields still works from those.
 */
function monthsAtWeighing(s: {
  ageYears?: string; ageMonths?: string; dateOfBirth?: string; dateOfWeighing?: string;
}): number {
  if (s.dateOfBirth && s.dateOfWeighing) {
    const age = computeAge(s.dateOfBirth, s.dateOfWeighing);
    if (age.years !== "") return Number(age.years) * 12 + Number(age.months || 0);
  }
  return ageInMonths(s.ageYears ?? "", s.ageMonths ?? "") ?? NaN;
}

/**
 * The WHO classes a learner's own measurements give.
 *
 * Below five years the learner is read at her own month in the WHO 0–60 month
 * tables, so a four-year-old gets a real class instead of the five-year row.
 * From five years she uses the 5–19 table, held inside its band so a learner
 * past 19 still lands in a column. A record with no usable age or measurement
 * comes back blank.
 */
export function classifyFromMeasurements(s: {
  sex: string;
  ageYears?: string;
  ageMonths?: string;
  dateOfBirth?: string;
  dateOfWeighing?: string;
  weight?: string;
  height?: string;
  bmi?: string;
}): { bmi: BMIStatus; hfa: HFAStatus } {
  const months = monthsAtWeighing(s);
  if (Number.isNaN(months)) return { bmi: "", hfa: "" };
  const bmi = s.bmi || calcBMI(s.weight ?? "", s.height ?? "");
  if (months < UNDER5_MONTHS) {
    const years = String(Math.floor(months / 12));
    const rest = String(months % 12);
    return {
      bmi: classifyBMI(bmi, years, s.sex, rest),
      hfa: classifyHFA(s.height ?? "", years, s.sex, rest),
    };
  }
  const band = String(Math.min(WHO_MAX_AGE, Math.max(WHO_MIN_AGE, Math.floor(months / 12))));
  return {
    bmi: classifyBMI(bmi, band, s.sex),
    hfa: classifyHFA(s.height ?? "", band, s.sex),
  };
}

// ── Learner records ────────────────────────────────────────────────────────────
export const EMPTY_STUDENT = (schoolId: string, period: Period|"" = "", sy = "2025-2026"): Omit<Student,"id"> => ({
  schoolId, period: (period || "") as Period, sy, name:"", sex:"", gradeLevel: "", section: "",
  dateOfBirth:"", dateOfWeighing:"", ageYears:"", ageMonths:"",
  weight:"", height:"", bmi:"", bmiStatus:"", hfaStatus:"",
  nutritionalStatus:"", classificationOfBeneficiary:"",
  // The six Yes/No answers start at "No" rather than blank: a blank answer is
  // not one of the two the form prints, and leaving it blank made the encoder
  // answer it twice (once on screen, once on the printed form). Every one of
  // them is still editable, and a male learner's pregnancy answer stays locked.
  pregnant:"No", hasYoungChildren:"No", dewormed:"No", parentConsentMilk:"No", fourPs:"No", sbfpPreviousYears:"No",
});

// ── Feedback helpers ───────────────────────────────────────────────────────────
const MONTH_ABBR = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

/** ISO date → "Oct 02, 2026" */
export function shortDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${MONTH_ABBR[Number(m[2]) - 1] ?? m[2]} ${m[3]}, ${m[1]}`;
}

/** ISO date → "today" / "6 days ago"; anything older stays an absolute date. */
export function ageLabel(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(`${iso}T00:00:00`)) / 86400000);
  if (!Number.isFinite(days) || days < 0) return shortDate(iso);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return shortDate(iso);
}

/**
 * All-schools "NUTS STATS" summary — one pure aggregation for the server read
 * and the Excel export.
 *
 * Every figure comes from the stored/imported fields exactly: a blank BMI or
 * HFA status is left blank (never guessed from weight, height or age), and a
 * learner goes to the Primary or Secondary table by the classification on the
 * record. That keeps the exported workbook identical to the imported Excel.
 */
import {
  BMI_STATUSES,
  HFA_STATUSES,
  type BMIStatus,
  type HFAStatus,
} from "./sbfp-domain.ts";

export type NutsSex = "M" | "F" | "Total";
export type NutsClass = "Primary" | "Secondary";

export interface NutsStatRow {
  grade: string;
  sex: NutsSex;
  /** Counts in BMI_STATUSES order. Blank statuses are not counted. */
  bmi: number[];
  /** Counts in HFA_STATUSES order. Blank statuses are not counted. */
  hfa: number[];
  fourPs: number;
  /** Learners who were SBFP beneficiaries in previous years. */
  repeaters: number;
}

export interface NutsSchoolSummary {
  schoolId: string;
  schoolName: string;
  schoolType: string;
  primary: NutsStatRow[];
  secondary: NutsStatRow[];
}

export interface NutsSchoolSource {
  id: string;
  name: string;
  type: string;
}

export interface NutsRecordSource {
  schoolId: string;
  gradeLevel: string;
  sex: string;
  bmiStatus: string;
  hfaStatus: string;
  classificationOfBeneficiary: string;
  fourPs: string;
  sbfpPreviousYears: string;
}

export const NUTS_GRAND_TOTAL = "GRAND TOTAL:";

const GRADE_SEQUENCE = [
  "Kinder",
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
  "Grade 7",
  "Grade 8",
  "Grade 9",
  "Grade 10",
  "Grade 11",
  "Grade 12",
];

/** All grade rows a combined school-search sheet can show, in printed order. */
export const NUTS_SEARCH_GRADES = [...GRADE_SEQUENCE, "SPED"];

/** Grade rows printed for one school level's export. */
export function nutsSearchGrades(schoolType: string): string[] {
  return schoolType === "High School"
    ? GRADE_SEQUENCE.slice(7)
    : [...GRADE_SEQUENCE.slice(0, 7), "SPED"];
}

interface Counts {
  bmi: number[];
  hfa: number[];
  fourPs: number;
  repeaters: number;
}

function emptyCounts(): Counts {
  return {
    bmi: BMI_STATUSES.map(() => 0),
    hfa: HFA_STATUSES.map(() => 0),
    fourPs: 0,
    repeaters: 0,
  };
}

function addCounts(target: Counts, source: Counts): void {
  source.bmi.forEach((value, index) => {
    target.bmi[index] = (target.bmi[index] ?? 0) + value;
  });
  source.hfa.forEach((value, index) => {
    target.hfa[index] = (target.hfa[index] ?? 0) + value;
  });
  target.fourPs += source.fourPs;
  target.repeaters += source.repeaters;
}

function rowFor(grade: string, sex: NutsSex, counts: Counts): NutsStatRow {
  return {
    grade,
    sex,
    bmi: [...counts.bmi],
    hfa: [...counts.hfa],
    fourPs: counts.fourPs,
    repeaters: counts.repeaters,
  };
}

function gradeKey(gradeLevel: string): string {
  const text = String(gradeLevel ?? "").trim();
  return /^SPED\b/i.test(text) ? "SPED" : text;
}

function baseGrades(type: string): string[] {
  return nutsSearchGrades(type);
}

function gradeRank(label: string): number {
  if (label === "SPED") return 1000;
  const index = GRADE_SEQUENCE.indexOf(label);
  return index >= 0 ? index : 900;
}

function sortGrades(labels: Iterable<string>): string[] {
  return [...new Set(labels)].sort((a, b) => gradeRank(a) - gradeRank(b) || a.localeCompare(b));
}

function orderedGrades(labels: Set<string>, schoolType: string): string[] {
  return sortGrades([...baseGrades(schoolType), ...labels]);
}

function rowsForGrades(grades: string[], cells: Map<string, Counts>): NutsStatRow[] {
  const rows: NutsStatRow[] = [];
  const grandM = emptyCounts();
  const grandF = emptyCounts();
  for (const grade of grades) {
    const m = cells.get(`${grade}|M`) ?? emptyCounts();
    const f = cells.get(`${grade}|F`) ?? emptyCounts();
    const total = emptyCounts();
    addCounts(total, m);
    addCounts(total, f);
    rows.push(rowFor(grade, "M", m), rowFor(grade, "F", f), rowFor(grade, "Total", total));
    addCounts(grandM, m);
    addCounts(grandF, f);
  }
  const grandTotal = emptyCounts();
  addCounts(grandTotal, grandM);
  addCounts(grandTotal, grandF);
  rows.push(
    rowFor(NUTS_GRAND_TOTAL, "M", grandM),
    rowFor(NUTS_GRAND_TOTAL, "F", grandF),
    rowFor(NUTS_GRAND_TOTAL, "Total", grandTotal),
  );
  return rows;
}

/** Build every school's Primary and Secondary summary from stored records. */
export function buildNutsSchoolSummaries(
  schools: NutsSchoolSource[],
  records: NutsRecordSource[],
): NutsSchoolSummary[] {
  const bySchool = new Map<string, Record<NutsClass, Map<string, Counts>>>();
  const gradesBySchool = new Map<string, Set<string>>();
  for (const school of schools) {
    bySchool.set(school.id, { Primary: new Map(), Secondary: new Map() });
    gradesBySchool.set(school.id, new Set());
  }

  for (const record of records) {
    const cells = bySchool.get(record.schoolId);
    if (!cells) continue;
    const classification = record.classificationOfBeneficiary;
    if (classification !== "Primary" && classification !== "Secondary") continue;
    if (record.sex !== "M" && record.sex !== "F") continue;
    const grade = gradeKey(record.gradeLevel);
    if (!grade) continue;
    gradesBySchool.get(record.schoolId)!.add(grade);
    const key = `${grade}|${record.sex}`;
    let counts = cells[classification].get(key);
    if (!counts) {
      counts = emptyCounts();
      cells[classification].set(key, counts);
    }
    const bmiIndex = BMI_STATUSES.indexOf(record.bmiStatus as BMIStatus);
    if (bmiIndex >= 0) counts.bmi[bmiIndex] += 1;
    const hfaIndex = HFA_STATUSES.indexOf(record.hfaStatus as HFAStatus);
    if (hfaIndex >= 0) counts.hfa[hfaIndex] += 1;
    if (record.fourPs === "Yes") counts.fourPs += 1;
    if (record.sbfpPreviousYears === "Yes") counts.repeaters += 1;
  }

  return [...schools]
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        a.type.localeCompare(b.type) ||
        a.id.localeCompare(b.id),
    )
    .map((school) => {
      const cells = bySchool.get(school.id)!;
      const grades = orderedGrades(gradesBySchool.get(school.id)!, school.type);
      return {
        schoolId: school.id,
        schoolName: school.name,
        schoolType: school.type,
        primary: rowsForGrades(grades, cells.Primary),
        secondary: rowsForGrades(grades, cells.Secondary),
      };
    });
}

/** Add several schools' rows together for a final grand-total block. */
export function combineNutsRows(
  rowSets: NutsStatRow[][],
  searchGrades: string[] = NUTS_SEARCH_GRADES,
): NutsStatRow[] {
  const cells = new Map<string, Counts>();
  const observed = new Set<string>();
  for (const rows of rowSets) {
    for (const row of rows) {
      if (row.grade === NUTS_GRAND_TOTAL || row.sex === "Total") continue;
      observed.add(row.grade);
      const key = `${row.grade}|${row.sex}`;
      let counts = cells.get(key);
      if (!counts) {
        counts = emptyCounts();
        cells.set(key, counts);
      }
      addCounts(counts, {
        bmi: row.bmi,
        hfa: row.hfa,
        fourPs: row.fourPs,
        repeaters: row.repeaters,
      });
    }
  }
  return rowsForGrades(sortGrades([...searchGrades, ...observed]), cells);
}

/** Whether a summary has any learner row worth printing. */
export function hasNutsCounts(rows: NutsStatRow[]): boolean {
  return rows.some(
    (row) =>
      row.grade !== NUTS_GRAND_TOTAL &&
      row.sex !== "Total" &&
      (row.bmi.some((value) => value > 0) ||
        row.hfa.some((value) => value > 0) ||
        row.fourPs > 0 ||
        row.repeaters > 0),
  );
}

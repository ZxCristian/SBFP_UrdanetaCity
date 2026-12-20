import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import type { Worksheet } from "exceljs";
import {
  EMPTY_STUDENT,
  computeAge,
  type School,
  type Student,
} from "./sbfp-domain.ts";
import { buildNutsSummaryWorkbook, buildSbfpWorkbook } from "./sbfp-export.ts";
import { readSbfpWorkbook } from "./sbfp-import-xlsx.ts";
import {
  buildNutsSchoolSummaries,
  type NutsRecordSource,
  type NutsSchoolSource,
} from "./sbfp-nuts.ts";

const SY = "2026-2027";

const school: School = {
  id: "es01",
  name: "Anonas East Elementary School",
  type: "Elementary",
  division: "Urdaneta City",
  cityMunicipalityBarangay: "Anonas, Urdaneta City",
  schoolIdNumber: "100001",
  spedSchoolIdNumber: "",
  principal: "Juan Dela Cruz",
  focalPerson: "Maria Santos",
  dateStartFeeding: "2026-07-01",
  lastMileSchool: "No",
};

function learner(
  overrides: Partial<Student> & Pick<Student, "id" | "name" | "sex" | "gradeLevel">,
): Student {
  const dateOfBirth = overrides.dateOfBirth ?? "2016-02-20";
  const dateOfWeighing = overrides.dateOfWeighing ?? "2026-07-10";
  const age = computeAge(dateOfBirth, dateOfWeighing);
  return {
    ...EMPTY_STUDENT(school.id, "Baseline", SY),
    ...overrides,
    dateOfBirth,
    dateOfWeighing,
    ageYears: age.years,
    ageMonths: age.months,
  };
}

async function loadWorkbook(buffer: ArrayBuffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    Buffer.from(buffer) as unknown as Parameters<typeof workbook.xlsx.load>[0],
  );
  return workbook;
}

function findSearchRow(sheet: Worksheet, grade: string, sex: string): number {
  const offset = sex === "M" ? 0 : sex === "F" ? 1 : 2;
  for (let row = 10; row <= 50; row++) {
    if (sheet.getCell(row, 1).value === grade) return row + offset;
  }
  throw new Error(`No Search row for ${grade} ${sex}`);
}

type FormulaCell = { formula: string; result?: string | number };

function cached(sheet: Worksheet, row: number, col: number): string | number | undefined {
  const value = sheet.getCell(row, col).value as FormulaCell | string | number | null;
  return value && typeof value === "object" ? value.result : undefined;
}

describe("Form 1A export and import", () => {
  it("round-trips every exported field, including section, and computes blank derived cells", async () => {
    const rows = [
      learner({
        id: "a",
        name: "Dela Cruz, Ana",
        sex: "F",
        gradeLevel: "Grade 2",
        section: "Rizal",
        dateOfBirth: "2018-01-15",
        dateOfWeighing: "2026-07-10",
        weight: "20",
        height: "115",
        bmi: "15.12",
        bmiStatus: "Wasted",
        hfaStatus: "Stunted",
        nutritionalStatus: "Wasted",
        classificationOfBeneficiary: "Primary",
        pregnant: "No",
        hasYoungChildren: "No",
        dewormed: "Yes",
        parentConsentMilk: "Yes",
        fourPs: "Yes",
        sbfpPreviousYears: "No",
      }),
      learner({
        id: "b",
        name: "Excel Test Two",
        sex: "M",
        gradeLevel: "Grade 4",
        section: "",
        dateOfBirth: "2016-02-20",
        dateOfWeighing: "2026-07-10",
        weight: "22",
        height: "120",
        bmi: "",
        bmiStatus: "",
        hfaStatus: "",
        nutritionalStatus: "",
        classificationOfBeneficiary: "",
        pregnant: "No",
        hasYoungChildren: "No",
        dewormed: "No",
        parentConsentMilk: "No",
        fourPs: "No",
        sbfpPreviousYears: "No",
      }),
    ];

    const exported = await buildSbfpWorkbook(school, rows, "Baseline", undefined, undefined, SY);
    const parsed = await readSbfpWorkbook(exported, school);
    assert.equal(parsed.detectedPeriod, "Baseline");
    assert.equal(parsed.issues.length, 0);
    assert.equal(parsed.rows.length, 2);

    const ana = parsed.rows.find((row) => row.student.name === "Dela Cruz, Ana")!.student;
    assert.equal(ana.section, "Rizal");
    assert.equal(ana.sex, "F");
    assert.equal(ana.gradeLevel, "Grade 2");
    assert.equal(ana.dateOfBirth, "2018-01-15");
    assert.equal(ana.dateOfWeighing, "2026-07-10");
    assert.equal(ana.weight, "20");
    assert.equal(ana.height, "115");
    assert.equal(ana.bmi, "15.12");
    assert.equal(ana.bmiStatus, "Wasted");
    assert.equal(ana.hfaStatus, "Stunted");
    assert.equal(ana.classificationOfBeneficiary, "Primary");
    assert.equal(ana.dewormed, "Yes");
    assert.equal(ana.parentConsentMilk, "Yes");
    assert.equal(ana.fourPs, "Yes");
    assert.equal(ana.sbfpPreviousYears, "No");

    const blank = parsed.rows.find((row) => row.student.name === "Excel Test Two")!.student;
    assert.equal(blank.section, "");
    assert.equal(blank.bmi, "15.28");
    assert.equal(blank.bmiStatus, "Normal");
    assert.equal(blank.hfaStatus, "Severely Stunted");
    assert.equal(blank.nutritionalStatus, "Normal");
    assert.equal(blank.classificationOfBeneficiary, "Secondary");
  });

  it("ships a blank template with the printed headers and no learner rows", async () => {
    const template = await buildSbfpWorkbook(school, [], "Template", undefined, undefined, SY);
    const workbook = await loadWorkbook(template);
    const sheet = workbook.getWorksheet("SBFP Master List")!;
    assert.equal(sheet.getCell("B12").value, "Name");
    assert.equal(sheet.getCell("D12").value, "Grade / Section");
    assert.equal(sheet.getCell("J12").value, "BMI for 6 y.o. and above");
    assert.equal(sheet.getCell("K13").value, "BMI-A");
    assert.equal(sheet.getCell("L13").value, "HFA");
    assert.equal(
      String(sheet.getCell("M12").value).startsWith("Classification of Beneficiary"),
      true,
    );
    assert.equal(sheet.getCell("B14").value, null);

    const parsed = await readSbfpWorkbook(template, school);
    assert.equal(parsed.rows.length, 0);
    assert.equal(parsed.detectedPeriod, "");
    assert.match(parsed.issues[0]!.message, /No learner rows/);
  });
});

describe("NUTS summary workbook — separate school levels", () => {
  const schools: NutsSchoolSource[] = [
    { id: "es01", name: "Anonas East Elementary School", type: "Elementary" },
    { id: "es02", name: "Badipa Elementary School", type: "Elementary" },
    { id: "hs01", name: "Anonas National High School", type: "High School" },
    { id: "hs02", name: "Bactad East National High School", type: "High School" },
  ];
  const record = (overrides: Partial<NutsRecordSource>): NutsRecordSource => ({
    schoolId: "es01",
    gradeLevel: "Grade 2",
    sex: "M",
    bmiStatus: "Wasted",
    hfaStatus: "Stunted",
    classificationOfBeneficiary: "Primary",
    fourPs: "No",
    sbfpPreviousYears: "No",
    ...overrides,
  });
  const summaries = buildNutsSchoolSummaries(schools, [
    record({ schoolId: "es01", gradeLevel: "Grade 2", sex: "M", fourPs: "Yes" }),
    record({
      schoolId: "hs01",
      gradeLevel: "Grade 7",
      sex: "M",
      bmiStatus: "Severely Wasted",
      hfaStatus: "Normal",
      fourPs: "Yes",
    }),
    record({
      schoolId: "hs02",
      gradeLevel: "Grade 9",
      sex: "F",
      bmiStatus: "Normal",
      hfaStatus: "Tall",
    }),
  ]);

  it("writes only high schools, Grade 7–12 search rows and cached formula values", async () => {
    const exported = await buildNutsSummaryWorkbook({
      period: "Baseline",
      sy: SY,
      schools: summaries,
      schoolType: "High School",
      selectedSchool: "hs01",
    });
    const workbook = await loadWorkbook(exported);
    assert.deepEqual(
      workbook.worksheets.map((sheet) => sheet.name),
      ["Search", "BMI & HFA", "SECONDARY BENEFICIARIES", "DATABASE", "Lookup"],
    );
    assert.equal(workbook.getWorksheet("Lookup")!.state, "hidden");

    const database = workbook.getWorksheet("DATABASE")!;
    const labels: string[] = [];
    for (let row = 1; row <= database.rowCount; row++) {
      const value = database.getCell(row, 1).value;
      if (value) labels.push(String(value));
    }
    assert.deepEqual(labels, ["ANONAS NATIONAL HIGH SCHOOL", "BACTAD EAST NATIONAL HIGH SCHOOL"]);

    const search = workbook.getWorksheet("Search")!;
    assert.equal(search.getCell("E1").value, "ANONAS NATIONAL HIGH SCHOOL");
    const validation = search.getCell("E1").dataValidation;
    assert.ok(validation?.formulae?.includes("DATABASE!$A$1:$A$2"));

    const gradeLabels: string[] = [];
    for (let row = 10; row <= 40; row++) {
      const value = search.getCell(row, 1).value;
      if (typeof value === "string" && gradeLabels[gradeLabels.length - 1] !== value) {
        gradeLabels.push(value);
      }
    }
    assert.deepEqual(gradeLabels, [
      "Grade 7",
      "Grade 8",
      "Grade 9",
      "Grade 10",
      "Grade 11",
      "Grade 12",
      "GRAND TOTAL:",
    ]);

    const grade7M = findSearchRow(search, "Grade 7", "M");
    const bmiCell = search.getCell(grade7M, 3).value as FormulaCell;
    assert.match(bmiCell.formula, /^IFERROR\(IF\(VLOOKUP\(/);
    assert.equal(bmiCell.result, 1);
    assert.equal(cached(search, grade7M, 4) ?? "", "");
    assert.equal(cached(search, grade7M, 8), 1);
    assert.equal(cached(search, grade7M, 9) ?? "", "");
    assert.equal(cached(search, grade7M, 11), 1);
    assert.equal(cached(search, grade7M, 13), 1);
    assert.equal(cached(search, grade7M, 15), 1);
    assert.equal(cached(search, grade7M, 16) ?? "", "");

    const grade7F = findSearchRow(search, "Grade 7", "F");
    assert.equal(cached(search, grade7F, 3) ?? "", "");
    assert.equal(cached(search, grade7F, 8) ?? "", "");

    const grandM = findSearchRow(search, "GRAND TOTAL:", "M");
    assert.equal(cached(search, grandM, 3), 1);
    assert.equal(cached(search, grandM, 15), 1);

    const bmiSheet = workbook.getWorksheet("BMI & HFA")!;
    const blockTitles: string[] = [];
    for (let row = 1; row <= bmiSheet.rowCount; row++) {
      const value = bmiSheet.getCell(row, 1).value;
      if (typeof value === "string") blockTitles.push(value);
    }
    assert.ok(blockTitles.includes("ANONAS NATIONAL HIGH SCHOOL"));
    assert.ok(blockTitles.includes("BACTAD EAST NATIONAL HIGH SCHOOL"));
    assert.ok(blockTitles.includes("GRAND TOTAL OF PRIMARY BENEFICIARY"));
    assert.ok(!blockTitles.includes("ANONAS EAST ELEMENTARY SCHOOL"));
    assert.ok(!blockTitles.includes("Kinder"));
    assert.ok(!blockTitles.includes("Grade 2"));
  });

  it("writes only elementary schools with Kinder–Grade 6 search rows and cached values", async () => {
    const exported = await buildNutsSummaryWorkbook({
      period: "Baseline",
      sy: SY,
      schools: summaries,
      schoolType: "Elementary",
      // A high school selection falls back to the first elementary school.
      selectedSchool: "hs01",
    });
    const workbook = await loadWorkbook(exported);
    const search = workbook.getWorksheet("Search")!;
    assert.equal(search.getCell("E1").value, "ANONAS EAST ELEMENTARY SCHOOL");

    const database = workbook.getWorksheet("DATABASE")!;
    const labels: string[] = [];
    for (let row = 1; row <= database.rowCount; row++) {
      const value = database.getCell(row, 1).value;
      if (value) labels.push(String(value));
    }
    assert.deepEqual(labels, [
      "ANONAS EAST ELEMENTARY SCHOOL",
      "BADIPA ELEMENTARY SCHOOL",
    ]);

    const gradeLabels: string[] = [];
    for (let row = 10; row <= 40; row++) {
      const value = search.getCell(row, 1).value;
      if (typeof value === "string" && gradeLabels[gradeLabels.length - 1] !== value) {
        gradeLabels.push(value);
      }
    }
    assert.deepEqual(gradeLabels, [
      "Kinder",
      "Grade 1",
      "Grade 2",
      "Grade 3",
      "Grade 4",
      "Grade 5",
      "Grade 6",
      "SPED",
      "GRAND TOTAL:",
    ]);

    const grade2M = findSearchRow(search, "Grade 2", "M");
    assert.equal(cached(search, grade2M, 4), 1); // Wasted
    assert.equal(cached(search, grade2M, 10), 1); // Stunted
    assert.equal(cached(search, grade2M, 15), 1); // 4Ps
    assert.equal(cached(search, grade2M, 16) ?? "", "");

    const bmiSheet = workbook.getWorksheet("BMI & HFA")!;
    const blockTitles: string[] = [];
    for (let row = 1; row <= bmiSheet.rowCount; row++) {
      const value = bmiSheet.getCell(row, 1).value;
      if (typeof value === "string") blockTitles.push(value);
    }
    assert.ok(blockTitles.includes("ANONAS EAST ELEMENTARY SCHOOL"));
    assert.ok(blockTitles.includes("BADIPA ELEMENTARY SCHOOL"));
    assert.ok(blockTitles.includes("GRAND TOTAL OF PRIMARY BENEFICIARY"));
    assert.ok(!blockTitles.includes("ANONAS NATIONAL HIGH SCHOOL"));
    assert.ok(!blockTitles.includes("Grade 7"));
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSbfpImport, type ImportCell, type ImportGrid } from "./sbfp-import.ts";
import type { School } from "./sbfp-domain.ts";

const school: School = {
  id: "es01",
  name: "Anonas East Elementary School",
  type: "Elementary",
  division: "Urdaneta City",
  cityMunicipalityBarangay: "",
  schoolIdNumber: "",
  spedSchoolIdNumber: "",
  principal: "",
  focalPerson: "",
  dateStartFeeding: "",
  lastMileSchool: "",
};

const HEADER: ImportCell[] = [
  "No.",
  "Name",
  "Sex",
  "Grade / Section",
  "Date of Birth (MM/DD/YYYY)",
  "Date of Weighing (MM/DD/YYYY)",
  "Age in Years / Months",
  "Weight (Kg)",
  "Height (cm)",
  "BMI for 6 y.o. and above",
  "BMI-A",
  "HFA",
  "Classification of Beneficiary (Primary or Secondary)",
];

function grid(rows: ImportCell[][]): ImportGrid {
  return { sheetName: "SBFP Master List", cells: [HEADER, [], ...rows] };
}

const validRow = (overrides: Partial<Record<number, ImportCell>> = {}): ImportCell[] => {
  const row: ImportCell[] = [
    1,
    "Dela Cruz, Ana",
    "F",
    "Grade 2",
    "01/15/2018",
    "06/10/2025",
    "7/4",
    20,
    115,
    "",
    "",
    "",
    "",
  ];
  for (const [index, value] of Object.entries(overrides)) {
    if (value !== undefined) row[Number(index)] = value;
  }
  return row;
};

describe("parseSbfpImport — imported Excel values", () => {
  it("keeps the BMI, BMI-A status, HFA status and classification written in the workbook", () => {
    const parsed = parseSbfpImport(
      grid([validRow({ 9: 16.2, 10: "Normal", 11: "Tall", 12: "Primary" })]),
      school,
    );
    assert.equal(parsed.issues.length, 0);
    assert.equal(parsed.rows.length, 1);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmi, "16.2");
    assert.equal(student.bmiStatus, "Normal");
    assert.equal(student.hfaStatus, "Tall");
    assert.equal(student.classificationOfBeneficiary, "Primary");
  });

  it("computes BMI and both statuses from the measurements when the workbook cells are blank", () => {
    const parsed = parseSbfpImport(grid([validRow()]), school);
    assert.equal(parsed.issues.length, 0);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmi, "15.12");
    assert.equal(student.bmiStatus, "Normal");
    assert.equal(student.hfaStatus, "Normal");
    assert.equal(student.nutritionalStatus, "Normal");
    assert.equal(student.classificationOfBeneficiary, "");
  });

  it("computes BMI and statuses when the workbook has no BMI columns at all", () => {
    const header: ImportCell[] = [
      "Name",
      "Sex",
      "Grade / Section",
      "Date of Birth",
      "Date of Weighing",
      "Weight (Kg)",
      "Height (cm)",
    ];
    const parsed = parseSbfpImport(
      {
        sheetName: "Learners",
        cells: [
          header,
          [],
          ["Dela Cruz, Ana", "F", "Grade 2", "01/15/2018", "06/10/2025", 20, 115],
        ],
      },
      school,
    );
    assert.equal(parsed.issues.length, 0);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmi, "15.12");
    assert.equal(student.bmiStatus, "Normal");
    assert.equal(student.hfaStatus, "Normal");
    assert.equal(student.classificationOfBeneficiary, "");
  });

  it("keeps a workbook classification while computing blank statuses", () => {
    const parsed = parseSbfpImport(grid([validRow({ 12: "Secondary" })]), school);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmiStatus, "Normal");
    assert.equal(student.hfaStatus, "Normal");
    assert.equal(student.classificationOfBeneficiary, "Secondary");
  });

  it("treats a dash or N/A status cell as blank and computes the status", () => {
    const parsed = parseSbfpImport(
      grid([validRow({ 10: "—", 11: "N/A", 12: "-" })]),
      school,
    );
    assert.equal(parsed.issues.length, 0);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmiStatus, "Normal");
    assert.equal(student.hfaStatus, "Normal");
    assert.equal(student.classificationOfBeneficiary, "");
  });

  it("leaves BMI and statuses blank below age 6 when the cells are blank", () => {
    const parsed = parseSbfpImport(
      grid([validRow({ 3: "Kinder", 4: "01/15/2021", 5: "06/10/2025", 6: "4/4", 7: 16, 8: 100 })]),
      school,
    );
    assert.equal(parsed.issues.length, 0);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmi, "");
    assert.equal(student.bmiStatus, "");
    assert.equal(student.hfaStatus, "");
    assert.equal(student.classificationOfBeneficiary, "Primary");
  });

  it("reports unknown BMI, HFA and classification text instead of blanking it", () => {
    const cases: [Partial<Record<number, ImportCell>>, RegExp, string][] = [
      [{ 10: "Severly Wasted" }, /BMI-A status/, "Severly Wasted"],
      [{ 11: "Stuned" }, /HFA status/, "Stuned"],
      [{ 12: "Primry" }, /Classification/, "Primry"],
      [{ 10: "Wastedd" }, /BMI-A status/, "Wastedd"],
      [{ 12: "Primarily" }, /Classification/, "Primarily"],
    ];
    for (const [overrides, pattern, raw] of cases) {
      const parsed = parseSbfpImport(grid([validRow(overrides)]), school);
      assert.equal(parsed.rows.length, 0);
      assert.equal(parsed.issues.length, 1);
      assert.match(parsed.issues[0]!.message, pattern);
      assert.ok(parsed.issues[0]!.message.includes(raw));
    }
  });

  it("accepts known status names followed by a code or note", () => {
    const parsed = parseSbfpImport(
      grid([validRow({ 10: "Severely Wasted (SW)", 11: "Normal (N)", 12: "Primary beneficiary" })]),
      school,
    );
    assert.equal(parsed.issues.length, 0);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmiStatus, "Severely Wasted");
    assert.equal(student.hfaStatus, "Normal");
    assert.equal(student.classificationOfBeneficiary, "Primary");
  });

  it("keeps the section printed after the grade in Grade / Section", () => {
    const cases: [string, string, string][] = [
      ["Grade 2 / Rizal", "Grade 2", "Rizal"],
      ["Grade 3 - Sampaguita", "Grade 3", "Sampaguita"],
      ["Kinder / Section Rose", "Kinder", "Rose"],
      ["Grade 4 / Acacia", "Grade 4", "Acacia"],
    ];
    for (const [raw, grade, section] of cases) {
      const parsed = parseSbfpImport(grid([validRow({ 3: raw })]), school);
      assert.equal(parsed.issues.length, 0);
      const student = parsed.rows[0]!.student;
      assert.equal(student.gradeLevel, grade);
      assert.equal(student.section, section);
    }
  });

  it("reads a separate Section column when the workbook has one", () => {
    const header: ImportCell[] = [...HEADER, "Section"];
    const row: ImportCell[] = [...validRow({ 3: "Grade 2" }), "Rizal"];
    const parsed = parseSbfpImport(
      { sheetName: "Learners", cells: [header, [], row] },
      school,
    );
    assert.equal(parsed.issues.length, 0);
    assert.equal(parsed.rows[0]!.student.gradeLevel, "Grade 2");
    assert.equal(parsed.rows[0]!.student.section, "Rizal");
  });
});

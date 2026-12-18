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

  it("leaves BMI and both statuses blank when the workbook cells are blank", () => {
    const parsed = parseSbfpImport(grid([validRow()]), school);
    assert.equal(parsed.issues.length, 0);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmi, "");
    assert.equal(student.bmiStatus, "");
    assert.equal(student.hfaStatus, "");
    assert.equal(student.nutritionalStatus, "");
    assert.equal(student.classificationOfBeneficiary, "");
  });

  it("leaves BMI blank when the workbook has no BMI columns at all", () => {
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
    assert.equal(student.bmi, "");
    assert.equal(student.bmiStatus, "");
    assert.equal(student.hfaStatus, "");
    assert.equal(student.classificationOfBeneficiary, "");
  });

  it("keeps a Primary or Secondary classification while leaving blank statuses blank", () => {
    const parsed = parseSbfpImport(grid([validRow({ 12: "Secondary" })]), school);
    const student = parsed.rows[0]!.student;
    assert.equal(student.bmiStatus, "");
    assert.equal(student.hfaStatus, "");
    assert.equal(student.classificationOfBeneficiary, "Secondary");
  });
});

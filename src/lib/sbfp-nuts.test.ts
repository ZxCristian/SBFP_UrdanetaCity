import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildNutsSchoolSummaries,
  combineNutsRows,
  hasNutsCounts,
  NUTS_GRAND_TOTAL,
  type NutsRecordSource,
} from "./sbfp-nuts.ts";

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

const schools = [
  { id: "es01", name: "Anonas East Elementary School", type: "Elementary" },
  { id: "hs01", name: "Anonas National High School", type: "High School" },
];

const find = (
  rows: ReturnType<typeof buildNutsSchoolSummaries>[number]["primary"],
  grade: string,
  sex: string,
) => rows.find((row) => row.grade === grade && row.sex === sex)!;

describe("NUTS stats aggregation", () => {
  it("counts stored BMI/HFA statuses and keeps Primary and Secondary apart", () => {
    const summaries = buildNutsSchoolSummaries(schools, [
      record({
        gradeLevel: "Grade 2",
        sex: "M",
        bmiStatus: "Wasted",
        hfaStatus: "Stunted",
        classificationOfBeneficiary: "Primary",
        fourPs: "Yes",
        sbfpPreviousYears: "Yes",
      }),
      record({
        gradeLevel: "Grade 3",
        sex: "F",
        bmiStatus: "Normal",
        hfaStatus: "Stunted",
        classificationOfBeneficiary: "Secondary",
        fourPs: "Yes",
      }),
      record({
        gradeLevel: "Grade 8",
        schoolId: "hs01",
        sex: "M",
        bmiStatus: "Severely Wasted",
        hfaStatus: "Normal",
        classificationOfBeneficiary: "Primary",
      }),
    ]);

    assert.deepEqual(
      summaries.map((summary) => summary.schoolName),
      ["Anonas East Elementary School", "Anonas National High School"],
    );

    const es = summaries[0]!;
    const grade2M = find(es.primary, "Grade 2", "M");
    assert.equal(grade2M.bmi[1], 1); // Wasted
    assert.equal(grade2M.hfa[1], 1); // Stunted
    assert.equal(grade2M.fourPs, 1);
    assert.equal(grade2M.repeaters, 1);
    assert.equal(grade2M.bmi.reduce((a, b) => a + b, 0), 1);
    const grade2Total = find(es.primary, "Grade 2", "Total");
    assert.equal(grade2Total.bmi[1], 1);
    assert.equal(grade2Total.hfa[1], 1);

    const grade3F = find(es.secondary, "Grade 3", "F");
    assert.equal(grade3F.bmi[2], 1); // Normal
    assert.equal(grade3F.hfa[1], 1); // Stunted
    assert.equal(grade3F.fourPs, 1);
    assert.equal(find(es.primary, "Grade 3", "F").bmi.reduce((a, b) => a + b, 0), 0);

    const hs = summaries[1]!;
    const grade8M = find(hs.primary, "Grade 8", "M");
    assert.equal(grade8M.bmi[0], 1); // Severely Wasted
    assert.equal(grade8M.hfa[2], 1); // Normal
    assert.equal(find(hs.primary, "Grade 7", "M").bmi.reduce((a, b) => a + b, 0), 0);
    assert.equal(find(hs.primary, NUTS_GRAND_TOTAL, "M").bmi[0], 1);
  });

  it("leaves blank BMI and HFA statuses out of every column instead of classifying them", () => {
    const summaries = buildNutsSchoolSummaries(schools, [
      record({
        gradeLevel: "Kinder",
        sex: "F",
        bmiStatus: "",
        hfaStatus: "",
        classificationOfBeneficiary: "Primary",
        fourPs: "Yes",
      }),
      record({
        gradeLevel: "Grade 4",
        sex: "M",
        bmiStatus: "",
        hfaStatus: "",
        classificationOfBeneficiary: "Primary",
      }),
    ]);
    const es = summaries[0]!;
    const kinderF = find(es.primary, "Kinder", "F");
    assert.deepEqual(kinderF.bmi, [0, 0, 0, 0, 0]);
    assert.deepEqual(kinderF.hfa, [0, 0, 0, 0]);
    assert.equal(kinderF.fourPs, 1);
    const grade4M = find(es.primary, "Grade 4", "M");
    assert.deepEqual(grade4M.bmi, [0, 0, 0, 0, 0]);
    assert.deepEqual(grade4M.hfa, [0, 0, 0, 0]);
    assert.equal(es.secondary.some((row) => row.bmi.some((n) => n > 0)), false);
    assert.equal(hasNutsCounts(es.primary), true);
    assert.equal(hasNutsCounts(es.secondary), false);
  });

  it("ignores records with no Primary or Secondary classification", () => {
    const summaries = buildNutsSchoolSummaries(schools, [
      record({ classificationOfBeneficiary: "" }),
      record({ classificationOfBeneficiary: "Other" }),
    ]);
    const es = summaries[0]!;
    assert.equal(es.primary.every((row) => row.bmi.every((n) => n === 0)), true);
    assert.equal(es.secondary.every((row) => row.bmi.every((n) => n === 0)), true);
  });

  it("combines several schools into one grand-total block", () => {
    const summaries = buildNutsSchoolSummaries(schools, [
      record({ gradeLevel: "Grade 2", sex: "M", classificationOfBeneficiary: "Primary" }),
      record({ schoolId: "hs01", gradeLevel: "Grade 8", sex: "M", classificationOfBeneficiary: "Primary" }),
    ]);
    const combined = combineNutsRows(summaries.map((summary) => summary.primary));
    assert.equal(find(combined, "Grade 2", "M").bmi[1], 1);
    assert.equal(find(combined, "Grade 8", "M").bmi[1], 1);
    assert.equal(find(combined, NUTS_GRAND_TOTAL, "Total").bmi[1], 2);
  });
});

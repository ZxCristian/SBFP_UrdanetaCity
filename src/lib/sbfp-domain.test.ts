import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EMPTY_STUDENT,
  classifyBeneficiary,
  classifyHFA,
  computeAge,
  formatDateMDY,
  getGrades,
  parseDateMDY,
  isSpedSchool,
  printedSchoolIdNumber,
  printedSchoolName,
  tallyRecords,
  type School,
} from "./sbfp-domain.ts";

describe("classifyBeneficiary", () => {
  it("makes wasted and severely wasted learners Primary from Grade 2", () => {
    assert.equal(classifyBeneficiary("Grade 2", "Wasted", "Normal"), "Primary");
    assert.equal(classifyBeneficiary("Grade 6", "Severely Wasted", "Normal"), "Primary");
  });

  it("makes stunted and severely stunted learners Secondary when not wasted", () => {
    assert.equal(classifyBeneficiary("Grade 3", "Normal", "Stunted"), "Secondary");
    assert.equal(classifyBeneficiary("Grade 10", "Normal", "Severely Stunted"), "Secondary");
  });

  it("keeps the wasted status as Primary when a learner is both wasted and stunted", () => {
    assert.equal(classifyBeneficiary("Grade 4", "Wasted", "Severely Stunted"), "Primary");
    assert.equal(classifyBeneficiary("Grade 5", "Severely Wasted", "Stunted"), "Primary");
  });

  it("keeps Kinder and Grade 1 Primary regardless of status", () => {
    assert.equal(classifyBeneficiary("Kinder", "Normal", "Severely Stunted"), "Primary");
    assert.equal(classifyBeneficiary("Grade 1", "", ""), "Primary");
    assert.equal(classifyBeneficiary("SPED Kinder", "Normal", "Stunted"), "Primary");
  });

  it("applies the same rule to SPED Grade 2–6", () => {
    assert.equal(classifyBeneficiary("SPED Grade 3", "Wasted", "Normal"), "Primary");
    assert.equal(classifyBeneficiary("SPED Grade 4", "Normal", "Stunted"), "Secondary");
  });

  it("leaves learners without a stunting or wasting status unclassified", () => {
    assert.equal(classifyBeneficiary("Grade 2", "Normal", "Normal"), "");
    assert.equal(classifyBeneficiary("Grade 2", "", ""), "");
  });
});

describe("isSpedSchool", () => {
  it("uses the stable seeded id, not the school name", () => {
    assert.equal(isSpedSchool({ id: "es44" }), true);
    assert.equal(isSpedSchool({ id: "es01" }), false);
    assert.equal(isSpedSchool(undefined), false);
    assert.ok(getGrades({ id: "es44", name: "Renamed Central", type: "Elementary" } as School).includes("SPED Kinder"));
  });
});

describe("printed form header", () => {
  const sped = {
    id: "es44",
    name: "Urdaneta I Central School",
    schoolIdNumber: "100044",
    spedSchoolIdNumber: "100444",
  };

  it("prints the SPED center's name and ID only for the SPED cohort", () => {
    assert.equal(printedSchoolName(sped, "SPED"), "URDANETA CITY SPED CENTER");
    assert.equal(printedSchoolIdNumber(sped, "SPED"), "100444");
    assert.equal(printedSchoolName(sped, "All"), "Urdaneta I Central School");
    assert.equal(printedSchoolName(sped, "Regular"), "Urdaneta I Central School");
    assert.equal(printedSchoolIdNumber(sped, "All"), "100044");
  });

  it("falls back to the host school ID when the SPED ID is blank", () => {
    assert.equal(printedSchoolIdNumber({ ...sped, spedSchoolIdNumber: "  " }, "SPED"), "100044");
  });

  it("leaves every other school's header untouched", () => {
    const other = { id: "es01", name: "Anonas East Elementary School", schoolIdNumber: "100001" };
    assert.equal(printedSchoolName(other, "SPED"), other.name);
    assert.equal(printedSchoolIdNumber(other, "SPED"), "100001");
  });
});

describe("tallyRecords", () => {
  const rows = [
    { ...EMPTY_STUDENT("es44", "Baseline"), id: "a", name: "A", sex: "M", gradeLevel: "Grade 1", bmiStatus: "Wasted", hfaStatus: "Normal", dewormed: "Yes", fourPs: "Yes" },
    { ...EMPTY_STUDENT("es44", "Baseline"), id: "b", name: "B", sex: "F", gradeLevel: "Grade 2", bmiStatus: "Normal", hfaStatus: "Stunted", hasYoungChildren: "Yes" },
  ] as const;

  it("counts one grade/sex cohort in a single pass", () => {
    const gradeOne = tallyRecords(rows, "Grade 1", null, (grade, rowGrade) => grade === rowGrade);
    assert.equal(gradeOne.learners, 1);
    assert.equal(gradeOne.bmi[1], 1);
    assert.equal(gradeOne.dewormed, 1);
    assert.equal(gradeOne.fourPs, 1);

    const all = tallyRecords(rows, null, null, (grade, rowGrade) => grade === rowGrade);
    assert.equal(all.learners, 2);
    assert.equal(all.hfa[1], 1);
    assert.equal(all.pregnantYoung, 1);
  });

  it("uses only the stored status and never fills a blank one from measurements", () => {
    const young = {
      ...EMPTY_STUDENT("es44", "Baseline"),
      id: "c", name: "C", sex: "M", gradeLevel: "Kinder",
      dateOfBirth: "2022-03-01", dateOfWeighing: "2026-07-10",
      ageYears: "4", ageMonths: "4",
      weight: "15", height: "100", bmi: "15.00",
    } as const;
    const counted = tallyRecords([young], null, null, () => true);
    assert.equal(counted.learners, 1);
    assert.equal(counted.bmiUnclassified, 1);
    assert.equal(counted.hfaUnclassified, 1);
    assert.deepEqual(counted.bmi, [0, 0, 0, 0, 0]);
    assert.deepEqual(counted.hfa, [0, 0, 0, 0]);
    // The WHO helper still classifies when a form asks for it directly.
    assert.equal(classifyHFA("100", "5", "M", "0"), "Stunted");
  });

  it("counts the saved status even when measurements would give another", () => {
    const saved = {
      ...EMPTY_STUDENT("es44", "Baseline"),
      id: "e", name: "E", sex: "M" as const, gradeLevel: "Grade 8" as const,
      dateOfBirth: "2012-01-01", dateOfWeighing: "2026-07-10",
      ageYears: "14", ageMonths: "6",
      weight: "40", height: "150", bmi: "17.8",
      bmiStatus: "Normal" as const, hfaStatus: "Tall" as const,
    };
    const counted = tallyRecords([saved], null, null, () => true);
    assert.equal(counted.bmi[2], 1);
    assert.equal(counted.hfa[3], 1);
    assert.equal(counted.bmiUnclassified, 0);
    assert.equal(counted.hfaUnclassified, 0);
  });

  it("leaves a record with no usable measurement unclassified", () => {
    const blank = {
      ...EMPTY_STUDENT("es44", "Baseline"),
      id: "d", name: "D", sex: "F", gradeLevel: "Grade 1", ageYears: "7",
    } as const;
    const counted = tallyRecords([blank], null, null, () => true);
    assert.equal(counted.learners, 1);
    assert.equal(counted.bmiUnclassified, 1);
    assert.equal(counted.hfaUnclassified, 1);
  });
});

describe("computeAge", () => {
  /** A birthday that makes the learner exactly `years` old today. */
  const dobForAge = (years: number) => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - years);
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  it("measures age at the weighing date, not today", () => {
    assert.deepEqual(computeAge("2016-04-02", "2026-07-10"), { years: "10", months: "3" });
    // The day before the fourth birthday: today's date would answer 10.
    assert.deepEqual(computeAge("2016-04-02", "2020-04-01"), { years: "3", months: "11" });
  });

  it("borrows a month before the birthday, and a year at the turn of the year", () => {
    assert.deepEqual(computeAge("2016-07-10", "2026-07-09"), { years: "9", months: "11" });
    assert.deepEqual(computeAge("2016-07-10", "2026-07-10"), { years: "10", months: "0" });
    // Turned 9 the day before the weighing, so 9 years and 0 months — not 10.
    assert.deepEqual(computeAge("2016-12-31", "2026-01-01"), { years: "9", months: "0" });
  });

  it("returns blanks for a missing, unreadable, or future date of birth", () => {
    assert.deepEqual(computeAge(""), { years: "", months: "" });
    assert.deepEqual(computeAge("not-a-date", "2026-07-10"), { years: "", months: "" });
    assert.deepEqual(computeAge("2026-07-11", "2026-07-10"), { years: "", months: "" });
  });

  it("still uses today when no weighing date is given", () => {
    assert.deepEqual(computeAge(dobForAge(9)), { years: "9", months: "0" });
  });
});

describe("MM/DD/YYYY date fields", () => {
  it("reads typed MM/DD/YYYY dates as ISO dates", () => {
    assert.equal(parseDateMDY("02/24/2021"), "2021-02-24");
    assert.equal(parseDateMDY("2/4/2021"), "2021-02-04");
  });

  it("rejects DD/MM/YYYY and impossible dates", () => {
    assert.equal(parseDateMDY("24/02/2021"), "");
    assert.equal(parseDateMDY("02/30/2021"), "");
    assert.equal(parseDateMDY("13/01/2021"), "");
  });

  it("formats ISO dates as MM/DD/YYYY and leaves a legacy stored value as-is", () => {
    assert.equal(formatDateMDY("2021-02-24"), "02/24/2021");
    assert.equal(formatDateMDY("24/02/2021"), "24/02/2021");
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attentionReasons, needsAttention } from "./sbfp-attention.ts";
import type { Student } from "./sbfp-domain.ts";

function student(overrides: Partial<Student> = {}): Student {
  return {
    id: "s1",
    schoolId: "es01",
    period: "Baseline",
    sy: "2026-2027",
    name: "SANTOS, MARIA C.",
    sex: "F",
    gradeLevel: "Grade 1",
    section: "",
    dateOfBirth: "2019-05-10",
    dateOfWeighing: "2026-09-15",
    ageYears: "7",
    ageMonths: "4",
    weight: "21.3",
    height: "115",
    bmi: "16.11",
    bmiStatus: "Normal",
    hfaStatus: "Normal",
    nutritionalStatus: "Normal",
    classificationOfBeneficiary: "Primary",
    pregnant: "No",
    hasYoungChildren: "No",
    dewormed: "Yes",
    parentConsentMilk: "Yes",
    fourPs: "Yes",
    sbfpPreviousYears: "No",
    ...overrides,
  };
}

describe("learner data attention checks", () => {
  it("finds nothing wrong with a complete record", () => {
    assert.deepEqual(attentionReasons(student()), []);
    assert.equal(needsAttention(student()), false);
  });

  it("flags a missing date of birth until the Division Office accepts it", () => {
    const row = student({ dateOfBirth: "", ageYears: "", ageMonths: "" });
    assert.ok(attentionReasons(row).includes("No date of birth."));
    assert.ok(attentionReasons(row).includes("Age is missing."));
    assert.equal(needsAttention(row), true);
    assert.equal(needsAttention({ ...row, dataReview: "correct" }), false);
    assert.equal(needsAttention({ ...row, dataReview: "not_correct" }), true);
  });

  it("flags impossible dates, unusual measures and missing fields", () => {
    const reasons = attentionReasons(
      student({
        dateOfWeighing: "2018-01-01",
        weight: "300",
        height: "20",
        bmi: "60",
        ageYears: "40",
        sex: "",
        gradeLevel: "",
      }),
    );
    for (const expected of [
      "Date of weighing is before the date of birth.",
      "Weight 300 kg looks unusual.",
      "Height 20 cm looks unusual.",
      "BMI 60 looks unusual.",
      "Age 40 looks unusual.",
      "Sex is missing.",
      "Grade is missing.",
    ]) {
      assert.ok(reasons.includes(expected), `missing reason: ${expected}`);
    }
  });

  it("flags a weighing date outside the school year", () => {
    const reasons = attentionReasons(student({ dateOfWeighing: "2024-09-15" }));
    assert.ok(reasons.includes("Date of weighing is outside the school year."));
  });

  it("flags future dates and a blank weighing date", () => {
    const future = attentionReasons(
      student({ dateOfBirth: "2099-01-01", dateOfWeighing: "2099-06-01" }),
    );
    assert.ok(future.includes("Date of birth is in the future."));
    assert.ok(future.includes("Date of weighing is in the future."));
    assert.ok(attentionReasons(student({ dateOfWeighing: "" })).includes("No date of weighing."));
  });

  it("accepts normal name orders, ñ and a III suffix in names", () => {
    for (const name of ["SANTOS, MARIA C.", "John Paul C. Santos", "Dela Cruz, Ma. Cristina", "Peña, Niño", "SANTOS III, JUAN"]) {
      assert.deepEqual(attentionReasons(student({ name })), [], `false flag for ${name}`);
    }
  });

  it("flags likely typos in the name, sex, grade, period and school year", () => {
    const reasons = attentionReasons(
      student({
        name: "SANT0S, MARIIIA MARIIIA",
        sex: "X" as Student["sex"],
        gradeLevel: "Grad 1" as Student["gradeLevel"],
        period: "Basline" as Student["period"],
        sy: "2026-26",
      }),
    );
    for (const expected of [
      "Name has a number or symbol that looks like a typo.",
      "Name has a letter repeated three or more times.",
      "Name repeats a word.",
      "Sex is not M or F.",
      "Grade looks misspelled.",
      "Period looks misspelled.",
      "School year looks misspelled.",
    ]) {
      assert.ok(reasons.includes(expected), `missing reason: ${expected}`);
    }
  });

  it("flags name spacing and punctuation mistakes", () => {
    const cases: [string, string][] = [
      ["SANTOS,  MARIA", "Name has extra spaces."],
      ["SANTOS,, MARIA", "Name has more than one comma."],
      ["SANTOS, ", "Name has a misplaced comma."],
      ["SANTOS, MA.RIA", "Name has a period inside a word."],
      ["---", "Name has no letters."],
    ];
    for (const [name, expected] of cases) {
      assert.ok(attentionReasons(student({ name })).includes(expected), `missing for “${name}”: ${expected}`);
    }
  });

  it("flags statuses, yes/no answers and numbers that do not agree", () => {
    const reasons = attentionReasons(
      student({
        weight: "21.3",
        height: "115",
        bmi: "24.00",
        ageYears: "8",
        bmiStatus: "Norml" as Student["bmiStatus"],
        hfaStatus: "Stuned" as Student["hfaStatus"],
        classificationOfBeneficiary: "Secondry" as Student["classificationOfBeneficiary"],
        dewormed: "Yse" as Student["dewormed"],
        fourPs: "N0" as Student["fourPs"],
      }),
    );
    for (const expected of [
      "BMI does not match the weight and height.",
      "Age does not match the dates of birth and weighing.",
      "BMI-A status looks misspelled.",
      "HFA status looks misspelled.",
      "Beneficiary classification looks misspelled.",
      "The Dewormed answer is not Yes or No.",
      "The 4Ps answer is not Yes or No.",
    ]) {
      assert.ok(reasons.includes(expected), `missing reason: ${expected}`);
    }
  });

  it("flags a height changed from metres, and a metre height not yet converted", () => {
    assert.ok(
      attentionReasons(student({ height: "145", heightFromMeters: true })).includes(
        "Height was converted from metres to cm. Check the value.",
      ),
    );
    assert.ok(
      attentionReasons(student({ height: "1.45" })).some((reason) =>
        reason.startsWith("Height 1.45 looks like metres."),
      ),
    );
  });

  it("accepts a rounded printed BMI and flags non-numeric digits", () => {
    assert.ok(!attentionReasons(student({ bmi: "16.1" })).includes("BMI does not match the weight and height."));
    assert.ok(attentionReasons(student({ bmi: "16,1" })).includes("BMI is not a number."));
    assert.ok(attentionReasons(student({ ageMonths: "four" })).includes("Age months is not a number."));
    assert.ok(attentionReasons(student({ ageMonths: "13" })).includes("Age months looks unusual."));
    assert.ok(!attentionReasons(student({ ageMonths: "0" })).includes("Age months looks unusual."));
  });
});

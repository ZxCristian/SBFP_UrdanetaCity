import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseForm1AFromOcr,
  rowDerived,
  rowProblems,
  rowToStudent,
  type OcrTextCell,
  type OcrTextLine,
} from "./form1a-ocr.ts";
import { getGrades, type School } from "./sbfp-domain.ts";

const school = {
  id: "es01",
  name: "Anonas Elementary School",
  type: "Elementary",
} as School;

function cell(x: number, y: number, text: string): OcrTextCell {
  return { text, x, y, width: Math.max(10, text.length * 6) };
}

function line(y: number, cells: [number, string][]): OcrTextLine {
  const items = cells.map(([x, text]) => cell(x, y, text));
  const first = items[0]!;
  const last = items[items.length - 1]!;
  return {
    text: items.map((item) => item.text).join(" "),
    x: first.x,
    y,
    width: last.x + last.width - first.x,
    cells: items,
  };
}

interface RowOptions {
  no: string;
  name: string;
  sex: string;
  grade: string;
  dob: string;
  dow: string;
  age: string;
  weight: string;
  height: string;
  bmi: string;
  bmiCode: string;
  hfaCode: string;
  classification: string;
}

const SAMPLE_ROW: RowOptions = {
  no: "1",
  name: "AQUINO, CARL ZJAN R.",
  sex: "M",
  grade: "Kindergarten",
  dob: "02/24/2021",
  dow: "12/04/2026",
  age: "0/69",
  weight: "14",
  height: "110",
  bmi: "14.6",
  bmiCode: "W",
  hfaCode: "S",
  classification: "Primary",
};

function sampleRow(overrides: Partial<RowOptions> = {}): OcrTextLine {
  const r = { ...SAMPLE_ROW, ...overrides };
  return line(60, [
    [10, r.no],
    [55, r.name],
    [285, r.sex],
    [305, r.grade],
    [420, r.dob],
    [500, r.dow],
    [575, r.age],
    [630, r.weight],
    [675, r.height],
    [720, r.bmi],
    [795, r.bmiCode],
    [850, r.hfaCode],
    [915, r.classification],
    [1000, "NO"],
    [1045, "NO"],
    [1090, "YES"],
    [1135, "YES"],
    [1180, "NO"],
    [1225, "NO"],
  ]);
}

function parseOne(input: OcrTextLine) {
  const rows = parseForm1AFromOcr([input], school).rows;
  assert.equal(rows.length, 1);
  return rows[0]!;
}

describe("Form 1A image parser status codes", () => {
  const cases: [string, string, string, string, string][] = [
    ["W", "S", "Primary", "Wasted", "Stunted"],
    ["N", "N", "Primary", "Normal", "Normal"],
    ["O", "N", "Primary", "Overweight", "Normal"],
    ["N", "S", "Primary", "Normal", "Stunted"],
    ["N", "T", "Primary", "Normal", "Tall"],
    ["W", "N", "Primary", "Wasted", "Normal"],
    ["SW", "SS", "Secondary", "Severely Wasted", "Severely Stunted"],
    ["OB", "T", "Secondary", "Obese", "Tall"],
    ["0", "5", "Primary", "Overweight", "Stunted"],
  ];

  for (const [bmiCode, hfaCode, classification, bmi, hfa] of cases) {
    it(`reads ${bmiCode}/${hfaCode} as ${bmi} and ${hfa}`, () => {
      const row = parseOne(sampleRow({ bmiCode, hfaCode, classification }));
      assert.equal(row.bmiStatus, bmi);
      assert.equal(row.hfaStatus, hfa);
      assert.equal(row.classificationOfBeneficiary, classification);
    });
  }

  it("reads lowercase and punctuated code cells", () => {
    const row = parseOne(sampleRow({ bmiCode: "o.", hfaCode: "s," }));
    assert.equal(row.bmiStatus, "Overweight");
    assert.equal(row.hfaStatus, "Stunted");
  });

  it("reads a row with a blank BMI cell", () => {
    const row = parseOne(sampleRow({ bmi: "" }));
    assert.equal(row.weight, "14");
    assert.equal(row.height, "110");
    assert.equal(row.bmiStatus, "Wasted");
    assert.equal(row.hfaStatus, "Stunted");
  });

  it("keeps printed Primary on a Grade 6 stunted learner", () => {
    const row = parseOne(
      sampleRow({
        grade: "Grade 6- Orchids",
        dob: "12/25/2014",
        dow: "12/04/2026",
        age: "11/11",
        weight: "25",
        height: "141",
        bmi: "13.6",
        bmiCode: "N",
        hfaCode: "S",
        classification: "Primary",
      }),
    );
    assert.equal(row.gradeLevel, "Grade 6");
    assert.equal(row.section, "Orchids");
    assert.equal(rowDerived(row).classification, "Primary");
  });

  it("keeps blank status and classification cells blank instead of guessing", () => {
    const row = parseOne(sampleRow({ bmiCode: "", hfaCode: "", classification: "" }));
    assert.equal(row.bmiStatus, "");
    assert.equal(row.hfaStatus, "");
    const derived = rowDerived(row);
    assert.equal(derived.bmiStatus, "");
    assert.equal(derived.hfaStatus, "");
    assert.equal(derived.classification, "");
    assert.notEqual(derived.bmi, "");
    const student = rowToStudent(row, school.id, "2026-2027", "Baseline", "img-blank");
    assert.equal(student.bmiStatus, "");
    assert.equal(student.hfaStatus, "");
    assert.equal(student.classificationOfBeneficiary, "");
  });

  it("reads word statuses from the older form", () => {
    const row = parseOne(
      sampleRow({
        grade: "Grade 2 - Cabrera",
        dob: "01/15/2018",
        dow: "06/10/2025",
        age: "6y5",
        weight: "16",
        height: "100",
        bmi: "16.0",
        bmiCode: "Wasted",
        hfaCode: "Severely Stunted",
        classification: "Secondary",
      }),
    );
    assert.equal(row.bmiStatus, "Wasted");
    assert.equal(row.hfaStatus, "Severely Stunted");
    assert.equal(row.classificationOfBeneficiary, "Secondary");
  });
});

describe("Form 1A image parser problems", () => {
  it("allows a row with no date of birth", () => {
    // Keep the weighing date fixed so this test does not depend on today's year.
    const row = {
      ...parseOne(sampleRow({ dob: "" })),
      dateOfBirth: "",
      dateOfWeighing: "2026-12-04",
    };
    assert.deepEqual(rowProblems(row, getGrades(school), "Baseline"), []);
    const student = rowToStudent(row, school.id, "2026-2027", "Baseline", "img-no-dob");
    assert.equal(student.dateOfBirth, "");
    assert.deepEqual([student.ageYears, student.ageMonths], ["", ""]);
  });

  it("still flags a date of birth in the future", () => {
    const row = { ...parseOne(sampleRow()), dateOfBirth: "2099-02-24" };
    const problems = rowProblems(row, getGrades(school), "Baseline");
    assert.ok(problems.includes("Date of birth is in the future."));
  });

  it("allows a row with no dates at all", () => {
    const parsed = parseOne(sampleRow({ dob: "", dow: "" }));
    assert.equal(parsed.dateOfBirth, "");
    assert.equal(parsed.dateOfWeighing, "");
    assert.deepEqual(rowProblems(parsed, getGrades(school), "Baseline"), []);
    const student = rowToStudent(parsed, school.id, "2026-2027", "Baseline", "img-no-dates");
    assert.equal(student.dateOfBirth, "");
    assert.equal(student.dateOfWeighing, "");
    assert.equal(student.heightFromMeters, false);
  });

  it("reads a text-only row with no dates and a bare grade number", () => {
    const rows = parseForm1AFromOcr(
      [
        {
          text: "1 AQUINO, CARL ZJAN R. M 1 0/69 14 110 14.6 W S Primary NO NO YES YES NO NO",
          x: 0,
          y: 60,
          width: 900,
        },
      ],
      school,
    ).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.name, "AQUINO, CARL ZJAN R");
    assert.equal(rows[0]!.weight, "14");
    assert.equal(rows[0]!.height, "110");
    assert.deepEqual(rowProblems(rows[0]!, getGrades(school), "Baseline"), []);
  });

  it("converts a height printed in metres and marks it for attention", () => {
    const row = parseOne(sampleRow({ height: "1.10", bmi: "11.6" }));
    assert.equal(row.height, "110");
    assert.equal(row.heightFromMeters, true);
    assert.equal(rowDerived(row).bmi, "11.57");
    const student = rowToStudent(row, school.id, "2026-2027", "Baseline", "img-metres");
    assert.equal(student.height, "110");
    assert.equal(student.heightFromMeters, true);
  });

  it("keeps a recent lone date as the date of weighing when the birth date is blank", () => {
    const year = new Date().getFullYear() - 1;
    const row = parseOne(sampleRow({ dob: "", dow: `09/01/${year}` }));
    assert.equal(row.dateOfBirth, "");
    assert.equal(row.dateOfWeighing, `${year}-09-01`);
    assert.deepEqual(rowProblems(row, getGrades(school), "Baseline"), []);
  });

  it("keeps an old lone date as the date of birth", () => {
    const row = parseOne(sampleRow({ dob: "02/24/2021", dow: "" }));
    assert.equal(row.dateOfBirth, "2021-02-24");
    assert.equal(row.dateOfWeighing, "");
  });
});

describe("Form 1A image parser age", () => {
  it("ignores the printed Age cell and uses the two dates", () => {
    const row = parseOne(sampleRow({ age: "9/11" }));
    assert.deepEqual([rowDerived(row).ageYears, rowDerived(row).ageMonths], ["5", "9"]);
    const student = rowToStudent(row, school.id, "2026-2027", "Midline", "img-1");
    assert.equal(student.ageYears, "5");
    assert.equal(student.ageMonths, "9");
  });

  it("reads sample row 41 dates as 7 years 0 months", () => {
    const row = parseOne(
      sampleRow({
        no: "41",
        name: "DAMASCO, ALEXIS ROSE MARILL VIAN C.",
        sex: "F",
        grade: "Grade 1- Daisy",
        dob: "11/11/2019",
        dow: "12/04/2026",
        age: "7/2",
        weight: "23",
        height: "132",
        bmi: "13.2",
        bmiCode: "N",
        hfaCode: "T",
        classification: "Primary",
      }),
    );
    assert.deepEqual([rowDerived(row).ageYears, rowDerived(row).ageMonths], ["7", "0"]);
  });

  it("reads a legacy DD/MM/YYYY birth date when MM/DD/YYYY is impossible", () => {
    const row = parseOne(sampleRow({ dob: "24/02/2021" }));
    assert.equal(row.dateOfBirth, "2021-02-24");
  });

  it("leaves age blank when a date is missing", () => {
    const row = parseOne(sampleRow());
    for (const missing of [{ dateOfWeighing: "" }, { dateOfBirth: "" }]) {
      const age = rowDerived({ ...row, ...missing });
      assert.deepEqual([age.ageYears, age.ageMonths], ["", ""]);
    }
  });

  it("skips an age printed as 9 , 5 and keeps the weight", () => {
    // Row 59 of the Form 1A picture: age "9 , 5", weight 20.5, height 1.20 m.
    const row = parseOne(
      sampleRow({
        no: "59",
        name: "PEREZ, ROWEL JR. F",
        sex: "M",
        grade: "Grade 4",
        dob: "06/14/2017",
        dow: "12/02/2026",
        age: "9 , 5",
        weight: "20.5",
        height: "1.20",
        bmi: "14.2",
        bmiCode: "N",
        hfaCode: "S",
        classification: "Secondary",
      }),
    );
    assert.equal(row.weight, "20.5");
    assert.equal(row.height, "120");
    assert.equal(row.heightFromMeters, true);
    assert.equal(row.bmiStatus, "Normal");
    assert.equal(row.hfaStatus, "Stunted");
    assert.equal(row.classificationOfBeneficiary, "Secondary");
  });

  it("keeps the weight when the age is read as 9,5 and the height cell is missing", () => {
    const row = parseOne(
      sampleRow({
        no: "59",
        name: "PEREZ, ROWEL JR. F",
        sex: "M",
        grade: "Grade 4",
        dob: "06/14/2017",
        dow: "12/02/2026",
        age: "9,5",
        weight: "20.5",
        height: "",
        bmi: "14.2",
        bmiCode: "N",
        hfaCode: "S",
        classification: "Secondary",
      }),
    );
    assert.equal(row.weight, "20.5");
    assert.equal(row.height, "");
    assert.ok(
      rowProblems(row, getGrades(school), "Baseline").includes(
        "Enter the learner's height in centimetres.",
      ),
    );
  });

  it("reads a height printed as 1 as 1 metre and changes it to 100 cm", () => {
    const row = parseOne(
      sampleRow({
        no: "59",
        name: "PEREZ, ROWEL JR. F",
        sex: "M",
        grade: "Grade 4",
        dob: "06/14/2017",
        dow: "12/02/2026",
        age: "9 , 5",
        weight: "20.5",
        height: "1",
        bmi: "14.2",
        bmiCode: "N",
        hfaCode: "S",
        classification: "Secondary",
      }),
    );
    assert.equal(row.weight, "20.5");
    assert.equal(row.height, "100");
    assert.equal(row.heightFromMeters, true);
    assert.deepEqual(rowProblems(row, getGrades(school), "Baseline"), []);
    const student = rowToStudent(row, school.id, "2026-2027", "Baseline", "img-1m");
    assert.equal(student.height, "100");
    assert.equal(student.heightFromMeters, true);
  });
});

describe("Form 1A image parser merged cells", () => {
  const headCells: [number, string][] = [
    [10, "1"],
    [55, "AQUINO, CARL ZJAN R."],
    [285, "M"],
    [305, "Kindergarten"],
    [420, "02/24/2021"],
    [500, "12/04/2026"],
  ];
  const answerCells: [number, string][] = [
    [1000, "NO"],
    [1045, "NO"],
    [1090, "YES"],
    [1135, "YES"],
    [1180, "NO"],
    [1225, "NO"],
  ];

  it("reads age, weight, height and BMI in one cell", () => {
    const row = parseOne(
      line(60, [
        ...headCells,
        [575, "0/69 14 110 14.6"],
        [795, "W"],
        [850, "S"],
        [915, "Primary"],
        ...answerCells,
      ]),
    );
    assert.equal(row.weight, "14");
    assert.equal(row.height, "110");
    assert.equal(row.bmiStatus, "Wasted");
    assert.equal(row.hfaStatus, "Stunted");
  });

  it("reads age merged with weight and height merged with BMI", () => {
    const row = parseOne(
      line(60, [
        ...headCells,
        [575, "0/69 14"],
        [675, "110 14.6"],
        [795, "W"],
        [850, "S"],
        [915, "Primary"],
        ...answerCells,
      ]),
    );
    assert.equal(row.weight, "14");
    assert.equal(row.height, "110");
    assert.equal(row.bmiStatus, "Wasted");
    assert.equal(row.hfaStatus, "Stunted");
  });

  it("reads a row whose whole tail is one cell", () => {
    const row = parseOne(
      line(60, [
        ...headCells,
        [575, "0/69 14 110 14.6 W S Primary NO NO YES YES NO NO"],
      ]),
    );
    assert.equal(row.weight, "14");
    assert.equal(row.height, "110");
    assert.equal(row.bmiStatus, "Wasted");
    assert.equal(row.hfaStatus, "Stunted");
    assert.equal(row.classificationOfBeneficiary, "Primary");
    assert.deepEqual(
      [row.pregnant, row.hasYoungChildren, row.dewormed, row.parentConsentMilk, row.fourPs, row.sbfpPreviousYears],
      ["No", "No", "Yes", "Yes", "No", "No"],
    );
  });

  it("reads a text-only line without cell positions", () => {
    const row = parseOne({
      text: "1 AQUINO, CARL ZJAN R. M Kindergarten 02/24/2021 12/04/2026 0/69 14 110 14.6 W S Primary NO NO YES YES NO NO",
      x: 0,
      y: 60,
      width: 900,
    });
    assert.equal(row.weight, "14");
    assert.equal(row.height, "110");
    assert.equal(row.bmiStatus, "Wasted");
    assert.equal(row.hfaStatus, "Stunted");
    assert.equal(row.classificationOfBeneficiary, "Primary");
  });

  it("reads a text-only row whose age is printed as 9 , 5", () => {
    const row = parseOne({
      text: "59 PEREZ, ROWEL JR. F M Grade 4 06/14/2017 12/02/2026 9 , 5 20.5 1.20 14.2 N S Secondary NO NO YES YES NO NO",
      x: 0,
      y: 60,
      width: 900,
    });
    assert.equal(row.name, "PEREZ, ROWEL JR. F");
    assert.equal(row.weight, "20.5");
    assert.equal(row.height, "120");
    assert.equal(row.heightFromMeters, true);
    assert.equal(row.bmiStatus, "Normal");
    assert.equal(row.hfaStatus, "Stunted");
    assert.equal(row.classificationOfBeneficiary, "Secondary");
  });

  it("reads a text-only row whose age is read as 9.5", () => {
    const row = parseOne({
      text: "59 PEREZ, ROWEL JR. F M Grade 4 06/14/2017 12/02/2026 9.5 20.5 1.20 14.2 Normal Stunted Secondary NO NO YES YES NO NO",
      x: 0,
      y: 60,
      width: 900,
    });
    assert.equal(row.weight, "20.5");
    assert.equal(row.height, "120");
  });

  it("reads a text-only row whose height is printed as 1", () => {
    const row = parseOne({
      text: "59 PEREZ, ROWEL JR. F M Grade 4 06/14/2017 12/02/2026 9 , 5 20.5 1 14.2 Normal Stunted Secondary NO NO YES YES NO NO",
      x: 0,
      y: 60,
      width: 900,
    });
    assert.equal(row.weight, "20.5");
    assert.equal(row.height, "100");
    assert.equal(row.heightFromMeters, true);
  });
});

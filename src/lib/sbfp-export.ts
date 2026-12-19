// SBFP Form 1A (.xlsx) export built on ExcelJS (Form 1A + Form 2) — real merges, styles and
// embedded logo images (DepEd left, OK sa DepEd right), matching the printed form.
import ExcelJS from "exceljs";
import type { Worksheet, Cell } from "exceljs";
import {
  BMI_STATUSES,
  FORM2_NOTE,
  FORM2_SECONDARY,
  HFA_STATUSES,
  formatDateMDY,
  printedSchoolIdNumber,
  printedSchoolName,
  sortRecords,
  uppercasePersonName,
  type School,
  type SchoolType,
  type Student,
  type SummaryMatrixRow,
} from "./sbfp-domain.ts";
import {
  NUTS_GRAND_TOTAL,
  combineNutsRows,
  hasNutsCounts,
  nutsSearchGrades,
  type NutsSchoolSummary,
  type NutsStatRow,
} from "./sbfp-nuts.ts";
import { currentSchoolYear } from "./sbfp-years.ts";

const { Workbook } = ExcelJS;
type WorkbookType = InstanceType<typeof Workbook>;

// ── Shared form types ──────────────────────────────────────────────────────────
export type {
  BMIStatus,
  GradeLevel,
  HFAStatus,
  Period,
  Sex,
  YesNo,
} from "./sbfp-domain.ts";
export type SchoolFormInfo = Omit<
  School,
  "id" | "type" | "dateStartFeeding" | "lastMileSchool"
> & {
  /** Archived exports build this block without a school id (see `formInfo`). */
  id?: string;
  type: string;
  dateStartFeeding?: string;
  lastMileSchool?: string;
};
export type StudentRecord = Student;

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Format date YYYY-MM-DD → "July 06, 2026", the printed form's wording. */
function formatDateLong(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[3]}, ${m[1]}`;
}

/** Form 2's "Last Mile School" line: "___Y ___N" with the chosen box ticked. */
function lastMileText(value?: string): string {
  return `${value === "Yes" ? "✓" : "___"}Y    ${value === "No" ? "✓" : "___"}N`;
}

// ── Styles ─────────────────────────────────────────────────────────────────────
const HEADER_FILL = "FFD9E1F2"; // light blue like the printed form
const FONT = "Calibri";

function setColWidths(ws: Worksheet) {
  // A–S (19 columns)
  const widths = [4, 22, 6, 14, 14, 14, 12, 10, 10, 12, 14, 12, 16, 12, 14, 12, 14, 12, 16];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
}

function styleHeaderCell(cell: Cell) {
  cell.font = { name: FONT, size: 8, bold: true };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
  cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
}

function borderCell(cell: Cell) {
  cell.border = {
    top: { style: "thin" }, left: { style: "thin" },
    bottom: { style: "thin" }, right: { style: "thin" },
  };
}

// ── Workbook builder ───────────────────────────────────────────────────────────
/**
 * Build the SBFP Form 1A workbook. `logoLeft` / `logoRight` are base64 data URLs
 * (no prefix) or undefined to skip the image.
 */
export async function buildSbfpWorkbook(
  school: SchoolFormInfo,
  rows: StudentRecord[],
  periodLabel: string,
  logoLeft?: string,
  logoRight?: string,
  sy = currentSchoolYear(),
  cohort?: string,
): Promise<ArrayBuffer> {
  const titlePeriod = periodLabel === "All" ? "ALL PERIODS" : periodLabel.toUpperCase();
  const printedName = printedSchoolName(school, cohort);
  const sorted = sortRecords(rows);
  const principal = uppercasePersonName(school.principal);
  const focalPerson = uppercasePersonName(school.focalPerson);

  const workbook = new Workbook();
  const ws = workbook.addWorksheet("SBFP Master List", {
    pageSetup: {
      paperSize: 9, // A4
      orientation: "landscape",
      horizontalCentered: true,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.2, right: 0.2, top: 0.2, bottom: 0.2, header: 0.3, footer: 0.3 },
    },
  });
  setColWidths(ws);

  // Logos — left over A2:B5, right anchored at S1 (same spots as the printed form).
  // The DepEd seal is square; the "OK sa DepEd" logo is wide (12:7), so each gets
  // its own box — a shared square `ext` would squash that one.
  if (logoLeft) {
    const id = workbook.addImage({ base64: logoLeft, extension: "png" });
    ws.addImage(id, { tl: { col: 0, row: 1 }, ext: { width: 80, height: 80 } });
  }
  if (logoRight) {
    const id = workbook.addImage({ base64: logoRight, extension: "png" });
    // Wide logo (12:7) — a square box would squash it, so it gets its own ext.
    ws.addImage(id, { tl: { col: 18, row: 1 }, ext: { width: 108, height: 63 } });
  }

  // Title block
  ws.getCell("A1").value = "SBFP Form 1A (2026)";
  ws.getCell("A1").font = { name: FONT, size: 11, bold: true };
  ws.getRow(3).height = 26;
  ws.mergeCells("A3:S3");
  ws.getCell("A3").value = "Department of Education";
  ws.getCell("A3").font = { name: FONT, size: 14, bold: true };
  ws.getCell("A3").alignment = { horizontal: "center", vertical: "middle" };
  ws.getRow(5).height = 20;
  ws.mergeCells("A5:S5");
  ws.getCell("A5").value =
    `Master List of Beneficiaries for School-Based Feeding Program (SBFP) | SY ${sy} — ${titlePeriod}`;
  ws.getCell("A5").font = { name: FONT, size: 12, bold: true };
  ws.getCell("A5").alignment = { horizontal: "center", vertical: "middle" };

  // Form details — bold label + value in adjacent cells (rows 7–11)
  const details: [string, string, string][] = [
    ["A7", "Division:", school.division || ""],
    ["H7", "Name of Principal / School Head:", principal],
    ["A8", "City/Municipality/Barangay:", school.cityMunicipalityBarangay || ""],
    ["H8", "Name of Feeding Focal Person:", focalPerson],
    ["A9", "Name of School / School District :", printedName || ""],
    ["A10", "School Type:", school.type || ""],
    ["A11", "School ID Number:", printedSchoolIdNumber(school, cohort) || ""],
  ];
  for (const [labelRef, label, value] of details) {
    // The value sits two columns right of its label: A# → C#, H# → K#.
    const valueRef = (labelRef[0] === "H" ? "K" : "C") + labelRef.slice(1);
    ws.getCell(labelRef).value = label;
    ws.getCell(labelRef).font = { name: FONT, size: 10, bold: true };
    ws.getCell(valueRef).value = value;
    ws.getCell(valueRef).font = { name: FONT, size: 10 };
  }

  // Table headers (rows 12–13)
  const headerRows: [string, string][] = [
    ["A12", "No."], ["B12", "Name"], ["C12", "Sex"], ["D12", "Grade / Section"],
    ["E12", "Date of Birth (MM/DD/YYYY)"], ["F12", "Date of Weighing (MM/DD/YYYY)"],
    ["G12", "Age in Years / Months"], ["H12", "Weight (Kg)"], ["I12", "Height (cm)"],
    ["J12", "BMI for 6 y.o. and above"], ["K12", "Nutritional Status (NS)"],
    ["M12", "Classification of Beneficiary (Primary or Secondary)"],
    ["N12", "Pregnant (Yes or No)"], ["O12", "With 0-1 year old children (Yes or No)"],
    ["P12", "Dewormed (Yes or No)"], ["Q12", "Parent's consent for milk (Yes or No)"],
    ["R12", "Participation in 4Ps (Yes or No)"],
    ["S12", "Beneficiary of SBFP in previous years (Yes or No)"],
  ];
  ws.getRow(12).height = 30;
  ws.getRow(13).height = 22;
  for (const [ref, text] of headerRows) {
    if (ref === "K12") {
      ws.mergeCells("K12:L12");
    } else if (ref !== "K12" && ref.startsWith("K")) continue;
    ws.getCell(ref).value = text;
  }
  ws.getCell("K13").value = "BMI-A";
  ws.getCell("L13").value = "HFA";
  for (let c = 1; c <= 19; c++) {
    if (c !== 11 && c !== 12) ws.mergeCells(`${ws.getCell(12, c).address}:${ws.getCell(13, c).address}`); // K/L: group header K12:L12 with sub-headers in row 13
    styleHeaderCell(ws.getCell(12, c));
    styleHeaderCell(ws.getCell(13, c));
    borderCell(ws.getCell(12, c));
    borderCell(ws.getCell(13, c));
  }

  // Student rows (from row 14)
  sorted.forEach((s, i) => {
    const r = 14 + i;
    const age = s.ageYears || s.ageMonths ? `${s.ageYears || "0"}/${s.ageMonths || "0"}` : "";
    const row = ws.getRow(r);
    const vals: (string | number)[] = [
      i + 1,
      s.name || "",
      s.sex || "",
      // One cell carries both, exactly as the printed Form 1A heads it.
      s.gradeLevel ? (s.section ? `${s.gradeLevel} / ${s.section}` : s.gradeLevel) : "",
      formatDateMDY(s.dateOfBirth),
      formatDateMDY(s.dateOfWeighing),
      age,
      s.weight ? parseFloat(s.weight) : "",
      s.height ? parseFloat(s.height) : "",
      s.bmi ? parseFloat(s.bmi) : "",
      s.bmiStatus || "",
      s.hfaStatus || "",
      s.classificationOfBeneficiary || "",
      s.pregnant || "",
      s.hasYoungChildren || "",
      s.dewormed || "",
      s.parentConsentMilk || "",
      s.fourPs || "",
      s.sbfpPreviousYears || "",
    ];
    vals.forEach((v, ci) => {
      const cell = row.getCell(ci + 1);
      cell.value = v === "" ? null : v;
      cell.font = { name: FONT, size: 9 };
      cell.alignment = ci === 1
        ? { horizontal: "left", vertical: "middle", wrapText: false }
        : { horizontal: "center", vertical: "middle", wrapText: true };
      borderCell(cell);
    });
  });

  // Signature block
  const lastData = 13 + sorted.length;
  const signRow = lastData + 2;
  ws.getCell(`B${signRow}`).value = "Approved by:";
  ws.getCell(`B${signRow}`).font = { name: FONT, size: 10, bold: true };
  // The name above the designation, matching Form 2's signature block — no
  // ruled line over the School Head / Principal.
  ws.getCell(`B${signRow + 3}`).value = principal;
  ws.getCell(`B${signRow + 3}`).font = { name: FONT, size: 11, bold: true };
  ws.getCell(`B${signRow + 4}`).value = "School Head / Principal";
  ws.getCell(`B${signRow + 4}`).font = { name: FONT, size: 10, bold: true };

  return (await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer;
}

// ── Summary Table (.xlsx) export — SBFP Form 2 (2026) ─────────────────────────
/**
 * One displayed row of the Summary Table: a grade (or "GRAND TOTAL") for one sex
 * bucket. The caller passes the numbers it already computed for the screen, so
 * the workbook can never drift from the table — including the SPED grade merge.
 */
export type { SummaryMatrixRow } from "./sbfp-domain.ts";

export interface SummaryExportInput {
  school: SchoolFormInfo;
  period: string;
  /** "All" | "Regular" | "SPED" — omitted for schools without SPED grade levels. */
  cohort?: string;
  /** School year printed on the form, e.g. "2025-2026". */
  sy?: string;
  bmiStatuses: string[];
  hfaStatuses: string[];
  rows: SummaryMatrixRow[];
}

// The printed form's WEIGHT block has ONE "Overweight + Obese" column, so the
// BMI statuses are bucketed by name instead of by index.
const WEIGHT_COLUMNS: { label: string; statuses: string[] }[] = [
  { label: "Severely Wasted", statuses: ["Severely Wasted"] },
  { label: "Wasted", statuses: ["Wasted"] },
  { label: "Normal", statuses: ["Normal"] },
  { label: "Overweight + Obese", statuses: ["Overweight", "Obese"] },
];
const HEIGHT_COLUMN_LABELS = ["Severely Stunted", "Stunted", "Normal", "Tall"];
/** The form's "No. of Stunted Learners" is the HFA stunted + severely stunted count. */
const STUNTED_STATUSES = ["Severely Stunted", "Stunted"];

// Column indices (1-based): A grade, B sex, then the two target groups.
const C_GRADE = 1;
const C_SEX = 2;
const C_WEIGHT = 3; // + 4 counts + Total
const C_HEIGHT = C_WEIGHT + WEIGHT_COLUMNS.length + 1; // + 4 counts + Total
const C_PREG = C_HEIGHT + HEIGHT_COLUMN_LABELS.length + 1; // secondary columns start
const C_ATRISK = C_PREG + 1;
const C_STUNTED = C_PREG + 2;
const C_IPS = C_PREG + 3;
const C_DEWORMED = C_PREG + 4;
const C_4PS = C_PREG + 5;
const C_REPEATERS = C_PREG + 6;
const C_DATE = C_PREG + 7;
const C_LAST = C_DATE;

/** The "No. of Secondary Targets" columns, merged down over the header rows. */
const SECONDARY_HEADERS: [number, string][] = FORM2_SECONDARY.map(
  (label, index): [number, string] => [C_PREG + index, label],
);

/** Sum the counts of the named statuses out of a status list + parallel counts. */
function countFor(counts: number[], statuses: string[], wanted: string[]): number {
  return wanted.reduce((sum, w) => {
    const i = statuses.indexOf(w);
    return sum + (i < 0 ? 0 : counts[i] ?? 0);
  }, 0);
}

/** Form 2's header cells: bold, wrapped, centred — no band fill, like the print. */
function styleForm2Header(cell: Cell) {
  cell.font = { name: FONT, size: 8, bold: true };
  cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
}

/**
 * Build the SBFP Form 2 (2026) workbook — "SUMMARY OF BENEFICIARIES & START OF
 * FEEDING" — from the numbers the Summary Table screen already computed.
 * `logoLeft` / `logoRight` are base64 PNG payloads (no `data:` prefix).
 */
export async function buildSummaryWorkbook(
  input: SummaryExportInput,
  logoLeft?: string,
  logoRight?: string,
): Promise<ArrayBuffer> {
  const { school, period, cohort, bmiStatuses, hfaStatuses, rows } = input;
  const sy = input.sy || currentSchoolYear();
  const principal = uppercasePersonName(school.principal);
  const focalPerson = uppercasePersonName(school.focalPerson);
  const workbook = new Workbook();
  const ws = workbook.addWorksheet("SBFP Form 2", {
    pageSetup: {
      paperSize: 9, // A4
      orientation: "landscape",
      horizontalCentered: true,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.2, right: 0.2, top: 0.2, bottom: 0.2, header: 0.3, footer: 0.3 },
    },
  });
  const L = (n: number) => ws.getColumn(n).letter;

  // NB: ExcelJS treats width 9 as "default" and drops the column record, so the
  // narrow columns are 9.5 — otherwise Excel falls back to its own width.
  const widths: [number, number][] = [
    [C_GRADE, 19], [C_SEX, 5],
    [C_WEIGHT, 10], [C_WEIGHT + 1, 9.5], [C_WEIGHT + 2, 9.5], [C_WEIGHT + 3, 12], [C_WEIGHT + 4, 7],
    [C_HEIGHT, 11], [C_HEIGHT + 1, 9.5], [C_HEIGHT + 2, 9.5], [C_HEIGHT + 3, 9.5], [C_HEIGHT + 4, 7],
    [C_PREG, 14], [C_ATRISK, 13], [C_STUNTED, 12], [C_IPS, 12],
    [C_DEWORMED, 12], [C_4PS, 12], [C_REPEATERS, 15], [C_DATE, 13],
  ];
  for (const [col, w] of widths) ws.getColumn(col).width = w;

  // ── Letterhead (rows 1–3): the form's name at the top left, then the two
  // centred lines — Department of Education, then the form's title — stacked
  // exactly as they are on the printed form.
  ws.getRow(1).height = 20;
  const formTitle = ws.getCell(1, C_GRADE);
  formTitle.value = "SBFP Form 2 (2026)";
  formTitle.font = { name: FONT, size: 12, bold: true };
  formTitle.alignment = { vertical: "middle" };

  ws.getRow(3).height = 20;
  ws.mergeCells(`${L(C_GRADE)}3:${L(C_LAST)}3`);
  const deptHead = ws.getCell(3, C_GRADE);
  deptHead.value = "Department of Education";
  deptHead.font = { name: FONT, size: 14, bold: true };
  deptHead.alignment = { horizontal: "center", vertical: "middle" };

  ws.getRow(5).height = 18;
  ws.mergeCells(`${L(C_GRADE)}5:${L(C_LAST)}5`);
  const formSubtitle = ws.getCell(5, C_GRADE);
  formSubtitle.value =
    `SCHOOL-BASED FEEDING PROGRAM (SBFP) SUMMARY OF BENEFICIARIES & START OF FEEDING (SY:${sy})`;
  formSubtitle.font = { name: FONT, size: 10, bold: true };
  formSubtitle.alignment = { horizontal: "center", vertical: "middle" };

  // Logos sit beside the two centred letterhead lines — the DepEd seal at the
  // left, the "OK sa DepEd" artwork at the right, as on the printed form.
  for (let r = 4; r <= 5; r++) ws.getRow(r).height = 10;
  if (logoLeft) {
    const id = workbook.addImage({ base64: logoLeft, extension: "png" });
    ws.addImage(id, { tl: { col: 0, row: 1 }, ext: { width: 68, height: 68 } });
  }
  if (logoRight) {
    const id = workbook.addImage({ base64: logoRight, extension: "png" });
    ws.addImage(id, { tl: { col: 19, row: 1 }, ext: { width: 87, height: 51 } });
  }

  // ── Field block (rows 6–11): label merged over A:C, value in D ─────────────
  const fields: [string, string][] = [
    ["School Division Office:", school.division || ""],
    ["City/Municipality/Barangay:", school.cityMunicipalityBarangay || ""],
    ["Name of School / School District :", printedSchoolName(school, cohort) || ""],
    ["School ID Number:", printedSchoolIdNumber(school, cohort) || ""],
    ["Date of Start of Feeding:", formatDateLong(school.dateStartFeeding || "")],
    ["Last Mile School:", lastMileText(school.lastMileSchool)],
  ];
  // On the print the labels are plain and the answers are the bold part.
  fields.forEach(([label, value], i) => {
    const r = 6 + i;
    ws.getRow(r).height = 14;
    ws.mergeCells(`${L(C_GRADE)}${r}:${L(C_WEIGHT)}${r}`);
    const labelCell = ws.getCell(r, C_GRADE);
    labelCell.value = label;
    labelCell.font = { name: FONT, size: 10 };
    const valueCell = ws.getCell(r, C_WEIGHT + 1);
    valueCell.value = value;
    valueCell.font = { name: FONT, size: 10, bold: true };
  });
  // Breathing room between the field block and the table, as on the print.
  ws.getRow(12).height = 12;
  ws.getRow(13).height = 8;

  // ── Table header (rows 14–17), the form's four levels ─────────────────────
  const HR = 14;
  const weightEnd = C_WEIGHT + WEIGHT_COLUMNS.length; // WEIGHT block Total
  const heightEnd = C_HEIGHT + HEIGHT_COLUMN_LABELS.length; // HEIGHT block Total
  ws.getRow(HR).height = 30;
  ws.getRow(HR + 1).height = 28;
  ws.getRow(HR + 2).height = 13;
  ws.getRow(HR + 3).height = 20;

  ws.mergeCells(`${L(C_GRADE)}${HR}:${L(C_GRADE)}${HR + 3}`);
  ws.getCell(HR, C_GRADE).value = "Number of School Children by Grade Level";
  ws.mergeCells(`${L(C_SEX)}${HR}:${L(C_SEX)}${HR + 3}`);
  ws.getCell(HR, C_SEX).value = "Sex";
  ws.mergeCells(`${L(C_WEIGHT)}${HR}:${L(heightEnd)}${HR}`);
  ws.getCell(HR, C_WEIGHT).value = "No. of Primary Targets";
  ws.mergeCells(`${L(C_PREG)}${HR}:${L(C_LAST)}${HR}`);
  ws.getCell(HR, C_PREG).value = "No. of Secondary Targets";

  ws.mergeCells(`${L(C_WEIGHT)}${HR + 1}:${L(heightEnd)}${HR + 1}`);
  ws.getCell(HR + 1, C_WEIGHT).value = "Nutritional Status at Start/End of Feeding*";
  for (const [col, text] of SECONDARY_HEADERS) {
    ws.mergeCells(`${L(col)}${HR + 1}:${L(col)}${HR + 3}`);
    ws.getCell(HR + 1, col).value = text;
  }

  ws.mergeCells(`${L(C_WEIGHT)}${HR + 2}:${L(weightEnd)}${HR + 2}`);
  ws.getCell(HR + 2, C_WEIGHT).value = "WEIGHT";
  ws.mergeCells(`${L(C_HEIGHT)}${HR + 2}:${L(heightEnd)}${HR + 2}`);
  ws.getCell(HR + 2, C_HEIGHT).value = "HEIGHT";

  WEIGHT_COLUMNS.forEach((c, i) => { ws.getCell(HR + 3, C_WEIGHT + i).value = c.label; });
  ws.getCell(HR + 3, weightEnd).value = "Total";
  HEIGHT_COLUMN_LABELS.forEach((label, i) => { ws.getCell(HR + 3, C_HEIGHT + i).value = label; });
  ws.getCell(HR + 3, heightEnd).value = "Total";
  for (let hr = HR; hr <= HR + 3; hr++) {
    for (let c = 1; c <= C_LAST; c++) {
      styleForm2Header(ws.getCell(hr, c));
      borderCell(ws.getCell(hr, c));
    }
  }

  // ── Data — M / F / Total per grade, the label merged down the group ───────
  let r = HR + 4;
  let i = 0;
  while (i < rows.length) {
    const grade = rows[i].grade;
    let j = i;
    while (j < rows.length && rows[j].grade === grade) j++;
    const isGrand = grade === "GRAND TOTAL";
    const first = r;
    if (j - i > 1) ws.mergeCells(`${L(C_GRADE)}${first}:${L(C_GRADE)}${first + (j - i) - 1}`);

    const gradeCell = ws.getCell(first, C_GRADE);
    // The summary screen and the printed sheet name the grade only; the old
    // `1. Kinder` prefixes were removed from the UI but survived here.
    gradeCell.value = isGrand ? "GRAND TOTAL" : grade;
    gradeCell.font = { name: FONT, size: 10, bold: true };
    gradeCell.alignment = { horizontal: "left", vertical: "top", wrapText: true };

    for (let k = i; k < j; k++, r++) {
      const row = rows[k];
      ws.getRow(r).height = 16;
      // Columns B–T only: in ExcelJS writing into a merged slave replaces the
      // master's value, which would blank the grade label written once above.
      const values: (string | number | null)[] = [
        row.sex,
        ...WEIGHT_COLUMNS.map(c => countFor(row.bmi, bmiStatuses, c.statuses)),
        row.bmi.reduce((a, b) => a + b, 0) + row.bmiUnclassified,
        ...HEIGHT_COLUMN_LABELS.map(label => countFor(row.hfa, hfaStatuses, [label])),
        row.hfa.reduce((a, b) => a + b, 0) + row.hfaUnclassified,
        row.pregnantYoung,
        row.atRisk,
        countFor(row.hfa, hfaStatuses, STUNTED_STATUSES),
        row.ips,
        row.dewormed,
        row.fourPs,
        row.sbfp,
        // The same date the on-screen Form 2 prints for this column.
        formatDateMDY(school.dateStartFeeding || ""),
      ];
      values.forEach((value, ci) => {
        const cell = ws.getCell(r, ci + 2);
        cell.value = value;
        cell.font = { name: FONT, size: 9, bold: isGrand };
        cell.alignment = { horizontal: "center", vertical: "middle" };
        borderCell(cell);
      });
    }
    for (let rr = first; rr < r; rr++) borderCell(ws.getCell(rr, C_GRADE));
    i = j;
  }

  // ── Signatures + footer, as on the printed form ───────────────────────────
  const preparedCol = 2; // B — indented clear of the grade column, like the print
  const approvedCol = 15; // O — about two thirds across
  const signRow = r + 2; // one blank row between the table and the labels
  const prepared = ws.getCell(signRow, preparedCol);
  prepared.value = "Prepared by:";
  prepared.font = { name: FONT, size: 10, bold: true };
  const approved = ws.getCell(signRow, approvedCol);
  approved.value = "Approved by:";
  approved.font = { name: FONT, size: 10, bold: true };

  const signatures: [number, number, string][] = [
    [signRow + 3, preparedCol, focalPerson],
    [signRow + 4, preparedCol, "SBFP DepEd Focal"],
    [signRow + 3, approvedCol, principal],
    [signRow + 4, approvedCol, "School Head / Principal"],
  ];
  for (const [rowNo, col, text] of signatures) {
    const cell = ws.getCell(rowNo, col);
    cell.value = text;
    cell.font = { name: FONT, size: 10, bold: true };
  }

  const noteRow = signRow + 6;
  ws.mergeCells(`${L(C_GRADE)}${noteRow}:${L(C_LAST)}${noteRow}`);
  const note = ws.getCell(noteRow, C_GRADE);
  note.value = FORM2_NOTE;
  note.font = { name: FONT, size: 9 };
  note.alignment = { horizontal: "left", vertical: "middle", wrapText: true };

  ws.mergeCells(`${L(C_GRADE)}${noteRow + 1}:${L(C_LAST)}${noteRow + 1}`);
  const scope = cohort && cohort !== "All" ? ` · ${cohort} only` : "";
  // Learners the Weight/Height Totals count but no WHO status column can hold.
  const unclassified =
    rows.find((row) => row.grade === "GRAND TOTAL" && row.sex === "Total")?.bmiUnclassified ?? 0;
  const printed = ws.getCell(noteRow + 1, C_GRADE);
  printed.value =
    `Generated ${new Date().toISOString().slice(0, 10)} · ${period} period${scope} · ` +
    `${school.type} · School Year ${sy}` +
    (unclassified > 0
      ? ` · ${unclassified} learner${unclassified === 1 ? "" : "s"} counted in the Totals without a saved BMI status`
      : "");
  printed.font = { name: FONT, size: 8, italic: true };

  return (await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer;
}

/**
 * One workbook download at a time, across the whole page.
 *
 * Export is a button in four places (both sites, Form 1A and Form 2) and the
 * build takes a moment; a second click while the first was still running
 * downloaded the same workbook twice (one 369 KB Form 2 arrived twice in QA).
 * The buttons disable themselves, but a click can also arrive from a double
 * tap, Enter, or a different tab of the console before the state reaches the
 * DOM — so the guard lives here, in front of every caller, not in each button.
 */
let exportInFlight = false;

async function singleFlight(job: () => Promise<void>): Promise<void> {
  if (exportInFlight) return;
  exportInFlight = true;
  try {
    await job();
  } finally {
    exportInFlight = false;
  }
}

/** Build the Form 2 workbook and trigger a browser download of the .xlsx file. */
export async function exportSummaryToExcel(input: SummaryExportInput) {
  await singleFlight(async () => {
    const [logoLeft, logoRight] = await Promise.all([
      fetchLogoBase64("/deped-logo.png"),
      fetchLogoBase64("/ok-sa-deped.png"),
    ]);
    const buffer = await buildSummaryWorkbook(input, logoLeft, logoRight);
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = printedSchoolName(input.school, input.cohort)
      .replace(/[^\w\s-]/g, "")
      .replace(/\s+/g, "_");
    const safePeriod = input.period.replace(/\s+/g, "_");
    a.href = url;
    a.download = `SBFP_Form_2_${safeName}_${safePeriod}_SY${input.sy || currentSchoolYear()}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
}

/**
 * Fetch the two DepEd logos from /public and return them as base64 payloads
 * (without the data: prefix — that is what ExcelJS.addImage expects).
 * Missing logos resolve to undefined so the export still works without them.
 */
async function fetchLogoBase64(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url);
    if (!res.ok) return undefined;
    const blob = await res.blob();
    if (!blob.type.includes("png") && !url.endsWith(".png")) return undefined;
    const buf = await blob.arrayBuffer();
    let binary = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  } catch {
    return undefined;
  }
}

/** Build the workbook and trigger a browser download of the .xlsx file. */
export async function exportStudentsToExcel(
  school: SchoolFormInfo,
  rows: StudentRecord[],
  periodLabel: string,
  sy = currentSchoolYear(),
  cohort?: string,
) {
  await singleFlight(async () => {
    const [logoLeft, logoRight] = await Promise.all([
      fetchLogoBase64("/deped-logo.png"),
      fetchLogoBase64("/ok-sa-deped.png"),
    ]);

    const buffer = await buildSbfpWorkbook(school, rows, periodLabel, logoLeft, logoRight, sy, cohort);
    const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = printedSchoolName(school, cohort).replace(/[^\w\s-]/g, "").replace(/\s+/g, "_");
    const safePeriod = periodLabel.replace(/\s+/g, "_");
    a.href = url;
    a.download = `SBFP_Form_1A_${safeName}_${safePeriod}_SY${sy}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
}

// ── School-level NUTS STATS (.xlsx) export — with Search sheet ────────────────
// Mirrors the Division Office's "NUTS STATS ... With Search Function" workbook:
// a Search sheet (school drop-down + live lookup), one stacked BMI & HFA table
// per school for Primary beneficiaries, one SECONDARY BENEFICIARIES sheet, and
// the DATABASE school list. Elementary and High School export as separate
// workbooks. Every figure comes from the stored/imported fields exactly — a
// blank BMI/HFA status stays blank.

export interface NutsWorkbookInput {
  period: string;
  sy: string;
  schools: NutsSchoolSummary[];
  /** Only this level's schools are written to the workbook. */
  schoolType: SchoolType;
  /** School id to show first on the Search sheet; defaults to the first school. */
  selectedSchool?: string;
}

interface NutsBlock {
  title: string;
  subtitle: string;
  rows: NutsStatRow[];
}

const NUTS_LAST_COLUMN = 16; // A..P (N is the blank spacer column)
const NUTS_BMI_COL = 3;
const NUTS_BMI_TOTAL_COL = 8;
const NUTS_HFA_COL = 9;
const NUTS_HFA_TOTAL_COL = 13;
const NUTS_4PS_COL = 15;
const NUTS_REPEATERS_COL = 16;
const NUTS_NOTE_FILL = "FFE7E6E6";
const NUTS_GRAND_FILL = "FFF2F2F2";
const NUTS_SEARCH_FILL = "FFFFF2CC";

function nutsPageSetup() {
  return {
    paperSize: 9, // A4
    orientation: "landscape" as const,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.25, right: 0.25, top: 0.35, bottom: 0.35, header: 0.2, footer: 0.2 },
  };
}

function setNutsColumns(ws: Worksheet) {
  const widths: [number, number][] = [
    [1, 22], [2, 6],
    [3, 12], [4, 9.5], [5, 9.5], [6, 9.5], [7, 9.5], [8, 8],
    [9, 12], [10, 9.5], [11, 9.5], [12, 9.5], [13, 8],
    [14, 2], [15, 8], [16, 11],
  ];
  for (const [col, width] of widths) ws.getColumn(col).width = width;
}

function addNutsSheet(workbook: WorkbookType, name: string): Worksheet {
  const ws = workbook.addWorksheet(name, { pageSetup: nutsPageSetup() });
  setNutsColumns(ws);
  return ws;
}

function paintCell(cell: Cell, argb: string) {
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function mergeNutsBox(ws: Worksheet, r1: number, c1: number, r2: number, c2: number) {
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) borderCell(ws.getCell(r, c));
  }
  if (r1 !== r2 || c1 !== c2) ws.mergeCells(r1, c1, r2, c2);
}

function styleNutsHeaderCell(cell: Cell) {
  cell.font = { name: FONT, size: 9, bold: true };
  paintCell(cell, HEADER_FILL);
  cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  borderCell(cell);
}

/** Three printed header rows: grade/sex, BMI & HFA groups, then status names. */
function writeNutsHeader(ws: Worksheet, startRow: number): number {
  const r = startRow;
  ws.getRow(r).height = 30;
  ws.getRow(r + 1).height = 20;
  ws.getRow(r + 2).height = 16;

  mergeNutsBox(ws, r, 1, r + 2, 1);
  mergeNutsBox(ws, r, 2, r + 2, 2);
  mergeNutsBox(ws, r, 3, r, 8);
  mergeNutsBox(ws, r, 9, r, 13);
  mergeNutsBox(ws, r, 14, r + 2, 14);
  mergeNutsBox(ws, r, 15, r + 2, 15);
  mergeNutsBox(ws, r, 16, r + 2, 16);

  ws.getCell(r, 1).value = "Grade Levels";
  ws.getCell(r, 2).value = "SEX";
  ws.getCell(r, 3).value = "BODY MASS INDEX (BMI)";
  ws.getCell(r, 9).value = "HEIGHT-FOR-AGE (HFA)";
  ws.getCell(r, 15).value = "4P'S";
  ws.getCell(r, 16).value = "REPEATERS";

  for (let i = 0; i < BMI_STATUSES.length; i++) {
    ws.getCell(r + 1, NUTS_BMI_COL + i).value = BMI_STATUSES[i];
    ws.getCell(r + 2, NUTS_BMI_COL + i).value = "No.";
  }
  ws.getCell(r + 1, NUTS_BMI_TOTAL_COL).value = "TOTAL";
  ws.getCell(r + 2, NUTS_BMI_TOTAL_COL).value = "TOTAL";

  for (let i = 0; i < HFA_STATUSES.length; i++) {
    ws.getCell(r + 1, NUTS_HFA_COL + i).value = HFA_STATUSES[i];
    ws.getCell(r + 2, NUTS_HFA_COL + i).value = "No.";
  }
  ws.getCell(r + 1, NUTS_HFA_TOTAL_COL).value = "TOTAL";
  ws.getCell(r + 2, NUTS_HFA_TOTAL_COL).value = "TOTAL";

  for (let row = r; row <= r + 2; row++) {
    for (let col = 1; col <= NUTS_LAST_COLUMN; col++) {
      const cell = ws.getCell(row, col);
      styleNutsHeaderCell(cell);
      if (col === 14) paintCell(cell, "FFFFFFFF");
    }
  }
  return r + 3;
}

/** Write one school block (title, period line, header, rows, one blank row). */
function writeNutsBlock(ws: Worksheet, startRow: number, block: NutsBlock): number {
  let row = startRow;
  mergeNutsBox(ws, row, 1, row, NUTS_LAST_COLUMN);
  const title = ws.getCell(row, 1);
  title.value = block.title;
  title.font = { name: FONT, size: 11, bold: true };
  title.alignment = { horizontal: "center", vertical: "middle" };
  ws.getRow(row).height = 20;
  for (let c = 1; c <= NUTS_LAST_COLUMN; c++) paintCell(ws.getCell(row, c), NUTS_NOTE_FILL);
  row++;

  mergeNutsBox(ws, row, 1, row, NUTS_LAST_COLUMN);
  const sub = ws.getCell(row, 1);
  sub.value = block.subtitle;
  sub.font = { name: FONT, size: 10, bold: true };
  sub.alignment = { horizontal: "center", vertical: "middle" };
  ws.getRow(row).height = 17;
  row++;

  const dataStart = writeNutsHeader(ws, row);
  const end = writeNutsRows(ws, dataStart, block.rows);
  return end + 1; // one blank row between school blocks
}

function writeNutsRows(ws: Worksheet, startRow: number, rows: NutsStatRow[]): number {
  let row = startRow;
  let i = 0;
  while (i < rows.length) {
    const grade = rows[i]!.grade;
    let j = i;
    while (j < rows.length && rows[j]!.grade === grade) j++;
    const first = row;
    const last = row + (j - i) - 1;
    const isGrand = grade === NUTS_GRAND_TOTAL;

    for (let r = first; r <= last; r++) borderCell(ws.getCell(r, 1));
    if (last > first) ws.mergeCells(first, 1, last, 1);
    const gradeCell = ws.getCell(first, 1);
    gradeCell.value = grade;
    gradeCell.font = { name: FONT, size: 10, bold: true };
    gradeCell.alignment = { horizontal: "left", vertical: "middle", wrapText: true };
    borderCell(gradeCell);
    if (isGrand) {
      for (let r = first; r <= last; r++) paintCell(ws.getCell(r, 1), NUTS_GRAND_FILL);
    }

    for (let k = i; k < j; k++, row++) {
      const data = rows[k]!;
      const bold = isGrand || data.sex === "Total";
      ws.getRow(row).height = 15;
      const set = (col: number, value: string | number | null) => {
        const cell = ws.getCell(row, col);
        cell.value = value === 0 ? null : value;
        cell.font = { name: FONT, size: 10, bold };
        cell.alignment = { horizontal: "center", vertical: "middle" };
        borderCell(cell);
        if (isGrand) paintCell(cell, NUTS_GRAND_FILL);
      };
      set(2, data.sex);
      for (let b = 0; b < BMI_STATUSES.length; b++) set(NUTS_BMI_COL + b, data.bmi[b] ?? 0);
      set(NUTS_BMI_TOTAL_COL, data.bmi.reduce((sum, n) => sum + n, 0));
      for (let h = 0; h < HFA_STATUSES.length; h++) set(NUTS_HFA_COL + h, data.hfa[h] ?? 0);
      set(NUTS_HFA_TOTAL_COL, data.hfa.reduce((sum, n) => sum + n, 0));
      set(14, null);
      set(NUTS_4PS_COL, data.fourPs);
      set(NUTS_REPEATERS_COL, data.repeaters);
    }
    i = j;
  }
  return row;
}

function writeNutsBlocks(ws: Worksheet, blocks: NutsBlock[]) {
  let row = 1;
  for (const block of blocks) row = writeNutsBlock(ws, row, block);
}

/** Display label for every school; duplicate names get their level appended. */
function nutsSchoolLabels(schools: NutsSchoolSummary[]): Array<{ summary: NutsSchoolSummary; label: string }> {
  const sorted = [...schools].sort(
    (a, b) =>
      a.schoolName.localeCompare(b.schoolName, "en", { sensitivity: "base" }) ||
      a.schoolType.localeCompare(b.schoolType) ||
      a.schoolId.localeCompare(b.schoolId),
  );
  const uppers = sorted.map((summary) =>
    summary.schoolName.trim().replace(/\s+/g, " ").toLocaleUpperCase("en-PH"),
  );
  const counts = new Map<string, number>();
  for (const upper of uppers) counts.set(upper, (counts.get(upper) ?? 0) + 1);
  return sorted.map((summary, index) => {
    const upper = uppers[index]!;
    const label = (counts.get(upper) ?? 0) > 1
      ? `${upper} (${summary.schoolType.toLocaleUpperCase("en-PH")})`
      : upper;
    return { summary, label };
  });
}

/** Build one school level's NUTS STATS workbook (Search, BMI & HFA, Secondary, Database). */
export async function buildNutsSummaryWorkbook(input: NutsWorkbookInput): Promise<ArrayBuffer> {
  const workbook = new Workbook();
  workbook.calcProperties.fullCalcOnLoad = true;
  const levelSchools = input.schools.filter((school) => school.schoolType === input.schoolType);
  const entries = nutsSchoolLabels(levelSchools);
  if (entries.length === 0) {
    const ws = addNutsSheet(workbook, "Search");
    ws.getCell(1, 1).value = `No ${input.schoolType === "High School" ? "high school" : "elementary"} schools are on file.`;
    ws.getCell(1, 1).font = { name: FONT, size: 11, bold: true };
    return (await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer;
  }
  const searchGrades = nutsSearchGrades(input.schoolType);

  const searchWs = addNutsSheet(workbook, "Search");
  const bmiWs = addNutsSheet(workbook, "BMI & HFA");
  const secondaryWs = addNutsSheet(workbook, "SECONDARY BENEFICIARIES");
  const databaseWs = workbook.addWorksheet("DATABASE");
  const lookupWs = workbook.addWorksheet("Lookup");
  databaseWs.getColumn(1).width = 60;
  lookupWs.state = "hidden";

  const periodLabel = `${input.period}  SY ${input.sy}`;
  const grandSubtitle = `SBFP ${input.period} SY ${input.sy}`;

  // DATABASE — the school list that feeds the Search sheet's drop-down.
  entries.forEach((entry, index) => {
    const cell = databaseWs.getCell(index + 1, 1);
    cell.value = entry.label;
    cell.font = { name: FONT, size: 10 };
  });

  // Lookup — one flat row per school / grade / sex, used by the Search formulas.
  const lookupHeader = [
    "KEY",
    ...BMI_STATUSES,
    "BMI TOTAL",
    ...HFA_STATUSES,
    "HFA TOTAL",
    "4P'S",
    "REPEATERS",
  ];
  lookupHeader.forEach((label, index) => {
    const cell = lookupWs.getCell(1, index + 1);
    cell.value = label;
    cell.font = { name: FONT, size: 9, bold: true };
  });
  let lookupRow = 2;
  for (const entry of entries) {
    for (const row of entry.summary.primary) {
      const key = `${entry.label}|${row.grade}|${row.sex}`;
      const values = [
        ...BMI_STATUSES.map((_, index) => row.bmi[index] ?? 0),
        row.bmi.reduce((sum, n) => sum + n, 0),
        ...HFA_STATUSES.map((_, index) => row.hfa[index] ?? 0),
        row.hfa.reduce((sum, n) => sum + n, 0),
        row.fourPs,
        row.repeaters,
      ];
      const keyCell = lookupWs.getCell(lookupRow, 1);
      keyCell.value = key;
      keyCell.font = { name: FONT, size: 9 };
      values.forEach((value, index) => {
        const cell = lookupWs.getCell(lookupRow, index + 2);
        cell.value = value;
        cell.font = { name: FONT, size: 9 };
      });
      lookupRow++;
    }
  }
  const lookupLastRow = Math.max(1, lookupRow - 1);

  // Search — school drop-down in E1, with formulas that follow the choice.
  const selectedEntry =
    entries.find(
      (entry) =>
        entry.summary.schoolId === input.selectedSchool ||
        entry.label === input.selectedSchool?.trim().toUpperCase(),
    ) ?? entries[0]!;
  const selectedLabel = selectedEntry.label;
  const selectedPrimary = new Map<string, NutsStatRow>();
  for (const row of selectedEntry.summary.primary) {
    selectedPrimary.set(`${row.grade}|${row.sex}`, row);
  }

  mergeNutsBox(searchWs, 1, 1, 1, 4);
  searchWs.getCell(1, 1).value = "SEARCH SCHOOL";
  searchWs.getCell(1, 1).font = { name: FONT, size: 11, bold: true };
  searchWs.getCell(1, 1).alignment = { horizontal: "center", vertical: "middle" };
  for (let c = 1; c <= 4; c++) {
    borderCell(searchWs.getCell(1, c));
    paintCell(searchWs.getCell(1, c), HEADER_FILL);
  }
  searchWs.getRow(1).height = 22;

  mergeNutsBox(searchWs, 1, 5, 1, NUTS_LAST_COLUMN);
  const searchCell = searchWs.getCell(1, 5);
  searchCell.value = selectedLabel;
  searchCell.font = { name: FONT, size: 11, bold: true };
  searchCell.alignment = { horizontal: "center", vertical: "middle" };
  for (let c = 5; c <= NUTS_LAST_COLUMN; c++) {
    borderCell(searchWs.getCell(1, c));
    paintCell(searchWs.getCell(1, c), NUTS_SEARCH_FILL);
  }
  searchCell.dataValidation = {
    type: "list",
    allowBlank: false,
    formulae: [`DATABASE!$A$1:$A$${entries.length}`],
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Choose a school",
    error: "Choose a school from the list in this cell.",
  };

  mergeNutsBox(searchWs, 2, 1, 2, NUTS_LAST_COLUMN);
  const showingCell = searchWs.getCell(2, 1);
  showingCell.value = {
    formula: '="Showing: "&$E$1',
    result: `Showing: ${selectedLabel}`,
  };
  showingCell.font = { name: FONT, size: 10, italic: true };
  showingCell.alignment = { horizontal: "left", vertical: "middle" };

  mergeNutsBox(searchWs, 4, 1, 4, NUTS_LAST_COLUMN);
  const selectedTitle = searchWs.getCell(4, 1);
  selectedTitle.value = { formula: "=$E$1", result: selectedLabel };
  selectedTitle.font = { name: FONT, size: 11, bold: true };
  selectedTitle.alignment = { horizontal: "center", vertical: "middle" };
  for (let c = 1; c <= NUTS_LAST_COLUMN; c++) borderCell(searchWs.getCell(4, c));
  searchWs.getRow(4).height = 20;

  mergeNutsBox(searchWs, 5, 1, 5, NUTS_LAST_COLUMN);
  const searchPeriod = searchWs.getCell(5, 1);
  searchPeriod.value = periodLabel;
  searchPeriod.font = { name: FONT, size: 10, bold: true };
  searchPeriod.alignment = { horizontal: "center", vertical: "middle" };
  for (let c = 1; c <= NUTS_LAST_COLUMN; c++) {
    borderCell(searchWs.getCell(5, c));
    paintCell(searchWs.getCell(5, c), NUTS_GRAND_FILL);
  }
  searchWs.getRow(5).height = 17;
  searchWs.getRow(3).height = 6;
  searchWs.getRow(6).height = 6;

  const searchDataStart = writeNutsHeader(searchWs, 7);
  const searchColumns: [number, number][] = [
    [3, 2], [4, 3], [5, 4], [6, 5], [7, 6], [8, 7],
    [9, 8], [10, 9], [11, 10], [12, 11], [13, 12],
    [15, 13], [16, 14],
  ];
  const lookupRange = `Lookup!$A$2:$N$${lookupLastRow}`;
  let searchRow = searchDataStart;
  for (const grade of [...searchGrades, NUTS_GRAND_TOTAL]) {
    const groupStart = searchRow;
    const isGrand = grade === NUTS_GRAND_TOTAL;
    for (let r = groupStart; r < groupStart + 3; r++) borderCell(searchWs.getCell(r, 1));
    searchWs.mergeCells(groupStart, 1, groupStart + 2, 1);
    const gradeCell = searchWs.getCell(groupStart, 1);
    gradeCell.value = grade;
    gradeCell.font = { name: FONT, size: 10, bold: true };
    gradeCell.alignment = { horizontal: "left", vertical: "middle", wrapText: true };
    borderCell(gradeCell);
    if (isGrand) {
      for (let r = groupStart; r < groupStart + 3; r++) paintCell(searchWs.getCell(r, 1), NUTS_GRAND_FILL);
    }

    for (const sex of ["M", "F", "Total"] as const) {
      const r = searchRow++;
      const bold = isGrand || sex === "Total";
      searchWs.getRow(r).height = 15;
      const setCell = (col: number, value: string | null) => {
        const cell = searchWs.getCell(r, col);
        cell.value = value;
        cell.font = { name: FONT, size: 10, bold };
        cell.alignment = { horizontal: "center", vertical: "middle" };
        borderCell(cell);
        if (isGrand) paintCell(cell, NUTS_GRAND_FILL);
      };
      setCell(2, sex);
      setCell(14, null);

      const data = selectedPrimary.get(`${grade}|${sex}`);
      const lookupValues = data
        ? [
            ...BMI_STATUSES.map((_, index) => data.bmi[index] ?? 0),
            data.bmi.reduce((sum, n) => sum + n, 0),
            ...HFA_STATUSES.map((_, index) => data.hfa[index] ?? 0),
            data.hfa.reduce((sum, n) => sum + n, 0),
            data.fourPs,
            data.repeaters,
          ]
        : null;

      for (const [col, lookupCol] of searchColumns) {
        const ref = `VLOOKUP($E$1&"|"&$A$${groupStart}&"|"&$B${r},${lookupRange},${lookupCol},FALSE)`;
        const cell = searchWs.getCell(r, col);
        // Store the value too, so apps that do not recalculate still show it.
        const value = lookupValues ? (lookupValues[lookupCol - 2] ?? 0) : 0;
        cell.value = {
          formula: `IFERROR(IF(${ref}=0,"",${ref}),"")`,
          result: value === 0 ? "" : value,
        };
        cell.font = { name: FONT, size: 10, bold };
        cell.alignment = { horizontal: "center", vertical: "middle" };
        borderCell(cell);
        if (isGrand) paintCell(cell, NUTS_GRAND_FILL);
      }
    }
  }

  // BMI & HFA — every school's Primary beneficiaries, then the grand total block.
  const primaryBlocks: NutsBlock[] = entries.map((entry) => ({
    title: entry.label,
    subtitle: periodLabel,
    rows: entry.summary.primary,
  }));
  primaryBlocks.push({
    title: "GRAND TOTAL OF PRIMARY BENEFICIARY",
    subtitle: grandSubtitle,
    rows: combineNutsRows(entries.map((entry) => entry.summary.primary), searchGrades),
  });
  writeNutsBlocks(bmiWs, primaryBlocks);

  // SECONDARY BENEFICIARIES — only schools with secondary learners on file.
  const secondaryBlocks: NutsBlock[] = entries
    .filter((entry) => hasNutsCounts(entry.summary.secondary))
    .map((entry) => ({
      title: entry.label,
      subtitle: periodLabel,
      rows: entry.summary.secondary,
    }));
  if (secondaryBlocks.length > 0) {
    secondaryBlocks.push({
      title: "GRAND TOTAL OF SECONDARY BENEFICIARY",
      subtitle: grandSubtitle,
      rows: combineNutsRows(entries.map((entry) => entry.summary.secondary), searchGrades),
    });
    writeNutsBlocks(secondaryWs, secondaryBlocks);
  } else {
    const cell = secondaryWs.getCell(1, 1);
    cell.value = "No secondary beneficiaries are on file for this period.";
    cell.font = { name: FONT, size: 10, italic: true };
  }

  return (await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer;
}

/** Build and download one school level's NUTS STATS workbook. */
export async function exportSchoolsSummaryToExcel(input: NutsWorkbookInput) {
  await singleFlight(async () => {
    const buffer = await buildNutsSummaryWorkbook(input);
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const level = input.schoolType === "High School" ? "HIGH SCHOOL" : "ELEMENTARY";
    a.download = `NUTS STATS (${level} ${input.period.toUpperCase()}) With Search Function.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
}

/** Build and download a blank Form 1A template with the printed headers. */
export async function exportForm1ATemplateToExcel(
  school: SchoolFormInfo,
  sy = currentSchoolYear(),
  cohort?: string,
) {
  await singleFlight(async () => {
    const [logoLeft, logoRight] = await Promise.all([
      fetchLogoBase64("/deped-logo.png"),
      fetchLogoBase64("/ok-sa-deped.png"),
    ]);
    const buffer = await buildSbfpWorkbook(school, [], "Template", logoLeft, logoRight, sy, cohort);
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const safeName = printedSchoolName(school, cohort).replace(/[^\w\s-]/g, "").replace(/\s+/g, "_");
    a.download = `SBFP_Form_1A_Template_${safeName}_SY${sy}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
}

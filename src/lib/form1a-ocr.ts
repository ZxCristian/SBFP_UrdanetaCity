/**
 * Read a Form 1A picture into learner rows for the Division Office to check.
 *
 * The browser does the reading with PaddleOCR (ONNX) on this device: the
 * picture is never uploaded, and the learner names never leave the computer.
 * The OCR result is only a starting point — paper photos blur, tilt and lose
 * a row — so every row comes back as an editable draft and nothing is saved
 * until the Division Office reviews it in the Data Entry dialog.
 *
 * The parser is plain data in / plain data out so it can be checked without
 * the OCR engine. The engine is imported only when a picture is read.
 */
import {
  calcBMI,
  computeAge,
  getGrades,
  mustNotBePregnant,
  type BMIStatus,
  type GradeLevel,
  type HFAStatus,
  type Period,
  type School,
  type Sex,
  type Student,
  type YesNo,
} from "./sbfp-domain.ts";
import { parseImportDate } from "./sbfp-import.ts";
import { learnerProblem, normalizeHeight } from "./sbfp-validation.ts";

/** One cell or word the OCR engine found, with its place on the picture. */
export interface OcrTextCell {
  text: string;
  x: number;
  y: number;
  width: number;
}

/** One text line the OCR engine found, with its place on the picture. */
export interface OcrTextLine {
  text: string;
  x: number;
  y: number;
  width: number;
  /** The separate cells on this line, left to right, when the engine kept them. */
  cells?: OcrTextCell[];
}

/** One learner row read from the picture, ready for the review form. */
export interface Form1ARow {
  key: string;
  name: string;
  sex: Sex | "";
  gradeLevel: GradeLevel | "";
  section: string;
  /** ISO date (YYYY-MM-DD), like a saved record. */
  dateOfBirth: string;
  dateOfWeighing: string;
  weight: string;
  height: string;
  /** True when the picture printed the height in metres and it was changed to cm. */
  heightFromMeters: boolean;
  /** Printed BMI-A, HFA and beneficiary class, when the picture shows them. */
  bmiStatus: BMIStatus;
  hfaStatus: HFAStatus;
  classificationOfBeneficiary: "Primary" | "Secondary" | "";
  pregnant: YesNo;
  hasYoungChildren: YesNo;
  dewormed: YesNo;
  parentConsentMilk: YesNo;
  fourPs: YesNo;
  sbfpPreviousYears: YesNo;
}

export interface Form1AExtraction {
  rows: Form1ARow[];
  detectedPeriod: Period | "";
  rawText: string;
}

// ── Text helpers ──────────────────────────────────────────────────────────────

/** OCR letters that stand in for digits inside a date or grade number. */
const OCR_DIGIT: Record<string, string> = {
  O: "0", o: "0", Q: "0", C: "0", c: "0",
  I: "1", l: "1", i: "1",
  S: "5", s: "5", B: "8",
};

function ocrDigits(text: string): string {
  return Array.from(text, (ch) => OCR_DIGIT[ch] ?? ch).join("");
}

const DATE_RE =
  /([0-9OoQIlSsBcC]{1,4})\s*[/|.-]\s*([0-9OoQIlSsBcC](?:\s?[0-9OoQIlSsBcC])?)\s*[/|.-]\s*([0-9OoQIlSsBcC](?:\s?[0-9OoQIlSsBcC]){1,3})(?![0-9A-Za-z])/g;

interface DateHit {
  start: number;
  end: number;
  iso: string;
}

/** Every plausible date in the row, in reading order, as ISO dates. */
function findDates(text: string): DateHit[] {
  const hits: DateHit[] = [];
  for (const match of text.matchAll(DATE_RE)) {
    const [g1, g2, g3] = [match[1]!, match[2]!, match[3]!].map((part) =>
      ocrDigits(part.replace(/\s+/g, "")),
    );
    const iso = parseImportDate(`${g1}/${g2}/${g3}`);
    if (!iso) continue;
    const year = Number(iso.slice(0, 4));
    if (year < 2000 || year > 2036) continue;
    hits.push({ start: match.index, end: match.index + match[0].length, iso });
  }
  return hits;
}

function detectPeriod(text: string): Period | "" {
  if (/all\s+periods/i.test(text)) return "";
  const match = text.match(/\b(base\s*line|mid\s*line|end\s*line|baseline|midline|endline)\b/i);
  if (!match) return "";
  const word = match[1]!.toLowerCase().replace(/\s+/g, "");
  if (word.startsWith("base")) return "Baseline";
  if (word.startsWith("mid")) return "Midline";
  return "Endline";
}

/** Tidy the name OCR read: no row number, no seam letters, one clear comma. */
function cleanName(raw: string): string {
  let text = raw.replace(/\|/g, " ");
  // The row number (sometimes glued to the first name letter, e.g. "17RAv05").
  text = text.replace(/^\s*\d{1,2}\s*[).:-]?\s*/, "");
  // A row number OCR read as a symbol ("Θ" for 9) stays in front of the name.
  text = text.replace(/^\s*[©®Θθ°•·]+\s*/, "");
  text = text
    .split(/\s+/)
    .filter((token) => token && token !== "b" && !/^[|.,;:_-]+$/.test(token))
    .join(" ");
  // "REYES,LOVE" or "CAGCO.ATHENA" → "REYES, LOVE" or "CAGCO, ATHENA".
  text = text.replace(/([A-Za-z])[.,](?=[A-Za-z])/g, "$1, ");
  return text
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "")
    .toUpperCase()
    .slice(0, 120);
}

/** "Grade 3", "Gr. 3", "Kinder", "SPED Grade 2" and the common OCR spellings. */
const GRADE_RE =
  /\b(?:(?:sped|5ped|spfd)\s*)?(?:(?:gr[a-z0-9]{0,5}|cr[a-z0-9]{0,5})\.?\s*[0-9lI]{1,2}\b|k\s*[i1l]?\s*n\s*d\s*[e3]?\s*r[a-z0-9]*)/i;

function parseGradeAndSection(
  raw: string,
  allowed: GradeLevel[],
): { gradeLevel: GradeLevel | ""; section: string } {
  const text = raw.replace(/\|/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return { gradeLevel: "", section: "" };

  // The new Form 1A prints just the grade number ("1", "2", …) or "KINDER"
  // in the Grade/Section column. Accept a bare grade at the start there too.
  const named = text.match(GRADE_RE);
  const bare = named
    ? null
    : text.match(
        /^(?:[.,;:-]+\s*)*(?:(?:sped|5ped|spfd)\s*)?([0-9lI]{1,2}|k(?:\s*[i1l]?\s*n\s*d\s*[e3]?\s*r[a-z0-9]*)?)(?=$|[\s,.;:|-])/i,
      );
  const match = named ?? bare;
  if (!match) return { gradeLevel: "", section: "" };
  const matched = match[0];
  const sped = /^(?:sped|5ped|spfd)\b/i.test(matched.trim());
  const kinder = /\bk\s*[i1l]?\s*n\s*d/i.test(matched) || /^\s*k\s*$/i.test(matched);

  let grade: GradeLevel | "" = "";
  if (kinder) {
    grade = (sped ? "SPED Kinder" : "Kinder") as GradeLevel;
  } else {
    const digits = matched.match(/([0-9lI]{1,2})\s*$/)?.[1];
    const number = digits ? Number(ocrDigits(digits)) : NaN;
    if (number >= 1 && number <= 12) {
      grade = (sped ? `SPED Grade ${number}` : `Grade ${number}`) as GradeLevel;
    }
  }
  if (!grade || !allowed.includes(grade)) return { gradeLevel: "", section: "" };

  const rest = `${text.slice(0, match.index)} ${text.slice(match.index! + matched.length)}`
    .replace(/\b(?:sped|5ped|spfd|section|sec\.?)\b/gi, " ")
    .trim();
  const section = rest
    .split(/\s+/)
    .filter((token) => {
      if (!/[A-Za-z]/.test(token)) return false;
      // A lone seam letter from the table rule is not a section name.
      return !/^[b|]+$/i.test(token);
    })
    .slice(0, 2)
    .join(" ")
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "")
    .slice(0, 40);
  return {
    gradeLevel: grade,
    section: section.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase()),
  };
}

/** A yes/no answer cell as OCR may spell it. */
function yesNoValue(token: string): YesNo | null {
  const word = token.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!word || word.length > 4) return null;
  if (/^(?:none|null|na)$/.test(word)) return null;
  if (/^[yt][a-z0-9]{0,2}$/.test(word)) return "Yes";
  if (/^n[a-z0-9]{0,2}$/.test(word)) return "No";
  // "No" in a narrow cell often loses its first stroke ("h", "he").
  if (/^h[eao]?$/.test(word)) return "No";
  return null;
}

/** The last six yes/no answers on the row, in printed order. */
function parseAnswers(text: string): YesNo[] {
  const answers: YesNo[] = [];
  const tokens = text.split(/\s+/);
  for (let i = tokens.length - 1; i >= 0 && answers.length < 6; i--) {
    const value = yesNoValue(tokens[i]!);
    if (value) answers.push(value);
  }
  return answers.reverse();
}

type StatusReading = Pick<Form1ARow, "bmiStatus" | "hfaStatus" | "classificationOfBeneficiary">;

/**
 * The printed BMI-A, HFA and Classification cells, with the common OCR
 * misspellings the parser already knows from the rest of the form.
 */
const STATUS_SCAN =
  /\b(?:(severe(?:ly)?|severelly|soverely|5everely)\s*)?(wast[a-z0-9]{1,5}|st(?:unt|urt)[a-z0-9]{0,4}|[o0]verweight|obese|tall)\b|\b(n[o0a]rma[l1]?|n[o0]rme?l)\b/gi;

/** Printed short codes used in the BMI-A and HFA columns. */
const BMI_STATUS_CODES: Record<string, BMIStatus> = {
  W: "Wasted",
  SW: "Severely Wasted",
  N: "Normal",
  O: "Overweight",
  OB: "Obese",
};
const HFA_STATUS_CODES: Record<string, HFAStatus> = {
  S: "Stunted",
  SS: "Severely Stunted",
  N: "Normal",
  T: "Tall",
};
const CLASSIFICATION_WORD = /\b(pr[il1]mary|primarv|[s5]econdary)\b/i;

/** A known BMI-A or HFA code in this token, or "" for any other token. */
function statusCodeOf(token: string): string {
  let code = token.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  // One-letter codes sometimes read as their look-alike digit.
  if (code === "0") code = "O";
  else if (code === "5") code = "S";
  return (BMI_STATUS_CODES[code] ?? HFA_STATUS_CODES[code]) ? code : "";
}

/** Fill the BMI-A or HFA status from one code token when its column is empty. */
function applyStatusCode(reading: StatusReading, token: string): void {
  const code = statusCodeOf(token);
  if (!code) return;
  const bmi = BMI_STATUS_CODES[code];
  const hfa = HFA_STATUS_CODES[code];
  if (bmi && !reading.bmiStatus) reading.bmiStatus = bmi;
  else if (hfa && !reading.hfaStatus) reading.hfaStatus = hfa;
}

/** Read the printed BMI-A, HFA and Primary/Secondary class from the row text. */
function parseStatusReading(text: string): StatusReading {
  const classMatch = CLASSIFICATION_WORD.exec(text);
  const reading: StatusReading = {
    bmiStatus: "",
    hfaStatus: "",
    classificationOfBeneficiary: classMatch
      ? /^[s5]/i.test(classMatch[1]!)
        ? "Secondary"
        : "Primary"
      : "",
  };
  // The short codes (W, S, N, O, T) sit before the Classification cell.
  const codeText = classMatch ? text.slice(0, classMatch.index) : text;
  for (const token of codeText.split(/\s+/)) applyStatusCode(reading, token);
  for (const match of text.matchAll(STATUS_SCAN)) {
    const [, severe, status, normal] = match;
    if (status) {
      const word = status.toLowerCase();
      const isSevere = Boolean(severe);
      if (word.startsWith("wast")) {
        reading.bmiStatus = isSevere ? "Severely Wasted" : "Wasted";
      } else if (/^st(?:unt|urt)/.test(word)) {
        reading.hfaStatus = isSevere ? "Severely Stunted" : "Stunted";
      } else if (/^[o0]verweight/.test(word)) {
        reading.bmiStatus = "Overweight";
      } else if (word.startsWith("obese")) {
        reading.bmiStatus = "Obese";
      } else if (word.startsWith("tall")) {
        reading.hfaStatus = "Tall";
      }
    } else if (normal) {
      // BMI-A comes before HFA, so the first Normal is the BMI class.
      if (!reading.bmiStatus) reading.bmiStatus = "Normal";
      else if (!reading.hfaStatus) reading.hfaStatus = "Normal";
    }
  }
  return reading;
}

/** A number cell as OCR may spell it, with stray seam letters removed. */
function parseNumericCell(text: string): number | null {
  let cleaned = text.trim().replace(/^[|:;]+|[|:;]+$/g, "");
  cleaned = cleaned.replace(/[.,]+$/g, "");
  if (!cleaned) return null;
  // A lone letter or digit ("O", "S", "0", "5") is a status code, not a measure,
  // except "1": a height of 1 is 1 metre.
  if (/^[A-Za-z0-9]$/.test(cleaned) && cleaned !== "1") return null;
  const match = cleaned.match(
    /^([0-9OoQIlSsBcC|]+(?:[.,][0-9OoQIlSsBcC|]+)?)(.*)$/,
  );
  if (!match) return null;
  const rest = match[2]!.trim();
  if (rest && !/^(?:[bBdD]|[.,][A-Za-z0-9]{1,2})$/.test(rest)) return null;
  const token = ocrDigits(match[1]!.replace(/,/g, "."));
  if (!/^\d+(?:\.\d+)?$/.test(token)) return null;
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
}

/** An age cell such as "5y10", "7.yi0", "0/69" or "67 months". */
function isAgeCell(text: string): boolean {
  return (
    /\d\s*[.,]?\s*[yYvV]/.test(text) ||
    /\bmonths?\b/i.test(text) ||
    /^[0-9OoQIlSsBcC]{1,2}\s*[/|]\s*[0-9OoQIlSsBcC]{1,2}$/.test(text.trim())
  );
}

/** Age in whole years and months worked out from the two printed dates. */
function ageFromDates(dates: DateHit[]): { years: number; months: number } | null {
  const { dateOfBirth, dateOfWeighing } = assignDates(dates);
  if (!dateOfBirth || !dateOfWeighing) return null;
  const age = computeAge(dateOfBirth, dateOfWeighing);
  if (age.years === "") return null;
  return { years: Number(age.years), months: Number(age.months) };
}

const LEADING_AGE = /^([0-9OoQIlSsBcC]{1,2})\s*([.,])\s*([0-9OoQIlSsBcC]{1,2})(?=\s|$)/;

/**
 * Drop the printed Age cell at the start of the measurements text, like
 * "9 , 5" or "9,5". The form prints the weight with a dot ("20.5"), so a dot
 * between two numbers is only the age when it agrees with the two dates.
 * Older forms ("6y5", "0/69") are already skipped by isAgeCell.
 */
function stripLeadingAge(text: string, dates: DateHit[]): string {
  const trimmed = text.trimStart();
  const age = trimmed.match(LEADING_AGE);
  if (!age) return text;
  if (age[2] === ".") {
    const years = Number(ocrDigits(age[1]!));
    const months = Number(ocrDigits(age[3]!));
    const expected = ageFromDates(dates);
    if (
      months > 11 ||
      (expected &&
        (Math.abs(years - expected.years) > 1 || Math.abs(months - expected.months) > 1))
    ) {
      return text;
    }
  }
  return trimmed.slice(age[0].length).trimStart();
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

/** Height may be printed in metres (1.12) or centimetres (112). */
function heightInCm(value: number): number | null {
  if (value >= 0.5 && value <= 2.5) return Math.round(value * 100);
  if (value >= 40 && value <= 220) return Math.round(value);
  return null;
}

function isWeight(value: number): boolean {
  return value >= 5 && value <= 150;
}

/**
 * Pick weight and height from the number cells after the weighing date.
 *
 * The columns are Age, Weight, Height, BMI. The Age column is only skipped,
 * never saved: the saved age is worked out from the birth date and the date
 * of weighing. The BMI cell is optional and is not kept because the app works
 * it out again.
 */
function chooseMeasurements(values: number[]): {
  weight: string;
  height: string;
  heightFromMeters: boolean;
} {
  let best: { wi: number; hi: number; score: number; height: number; fromMeters: boolean } | null = null;
  for (let hi = 0; hi < values.length; hi++) {
    const height = heightInCm(values[hi]!);
    if (height == null) continue;
    const fromMeters = values[hi]! >= 0.5 && values[hi]! <= 2.5;
    for (let wi = 0; wi < hi; wi++) {
      const weight = values[wi]!;
      if (!isWeight(weight)) continue;
      const between = hi - wi - 1;
      const before = wi;
      const after = values.length - 1 - hi;
      let score = 100 - between * 25;
      if (before > 1) score -= (before - 1) * 20;
      if (after > 1) score -= (after - 1) * 15;
      if (before === 1) {
        const first = values[0]!;
        score += Number.isInteger(first) && first >= 24 && first <= 240 ? 12 : -20;
      }
      if (after === 1) {
        const last = values[values.length - 1]!;
        score += last >= 8 && last <= 40 ? 8 : -10;
      }
      // The weight is the plausible number closest before the height.
      score += wi * 4;
      if (!best || score > best.score) best = { wi, hi, score, height, fromMeters };
    }
  }
  if (best) {
    return {
      weight: formatNumber(values[best.wi]!),
      height: String(best.height),
      heightFromMeters: best.fromMeters,
    };
  }

  // No usable height: keep a weight after a leading month-count age.
  const start =
    values.length >= 2 &&
    Number.isInteger(values[0]) &&
    values[0]! >= 24 &&
    values[0]! <= 240 &&
    isWeight(values[1]!)
      ? 1
      : 0;
  const weight = values.slice(start).find(isWeight);
  return { weight: weight == null ? "" : formatNumber(weight), height: "", heightFromMeters: false };
}

/** Numbers in a plain text tail (used when the engine did not keep cells). */
function numbersInText(text: string): number[] {
  const values: number[] = [];
  const withoutAge = text.replace(
    /\b\d{1,2}\s*[.,]?\s*[yYvV][a-zA-Z0-9/.]{0,5}/g,
    " ",
  );
  for (const token of withoutAge.split(/\s+/)) {
    if (statusCodeOf(token)) continue;
    const value = parseNumericCell(token);
    if (value != null) values.push(value);
  }
  return values;
}

/** Lines that are the letterhead, the column heads or the signature block. */
const NON_ROW =
  /department of education|master\s*[il1]st|school-based feeding|division\s*:|city\s*\/?\s*municipality|name of principal|name of feeding|school id|school type|approved by|school head|prepared by|date of birth|date of weighing|nutritional status|classification of benef|dewormed\s*\(|parent.?s consent|participation in 4ps|beneficiary of sbfp|pregnant\s*\(|0\s*[-–]\s*1\s*year\s*old/i;

/** The first status word after the measurements, where the numbers end. */
const STATUS_WORD =
  /\b(?:normal|narmal|norma[l1]?|norme?l|wasted|wast(?:6d|bd|od)|severely|soverely|stunted|sturtpd|overweight|obese|tall|primary|pr[il1]mary|secondary)\b/i;

function looksLikeLearnerRow(text: string, dates: DateHit[]): boolean {
  if (!text || text.length < 3 || NON_ROW.test(text)) return false;
  if (dates.length > 0) return true;
  if (GRADE_RE.test(text)) return true;
  // A row with no date still carries the weight and height numbers.
  return /\b\d{1,3}(?:\.\d+)?\s+\d{1,3}(?:\.\d+)?\b/.test(text);
}

/** Read the name, sex, grade and section from the part before the first date. */
function parseHeadText(
  head: string,
  school: School,
): { name: string; sex: Sex | ""; gradeLevel: GradeLevel | ""; section: string } {
  const grades = getGrades(school);
  // "REYES, LOVE M F Grade 1": a middle initial may sit before the sex, so the
  // last single M or F before the grade is the sex column.
  const gradeMatch = head.match(GRADE_RE);
  const gradeStart = gradeMatch?.index ?? -1;
  const beforeGrade = gradeStart >= 0 ? head.slice(0, gradeStart) : head;
  const sexHits = [...beforeGrade.matchAll(/(^|[\s,.])([MF])(?=[\s,.]|$)/g)];
  const sexHit = sexHits[sexHits.length - 1];
  let sex: Sex | "" = "";
  let nameRaw = head;
  let gradeRaw = "";
  if (sexHit) {
    sex = sexHit[2] as Sex;
    nameRaw = head.slice(0, sexHit.index);
    gradeRaw = head.slice(sexHit.index! + sexHit[0].length);
  } else if (gradeStart >= 0) {
    nameRaw = beforeGrade;
    gradeRaw = head.slice(gradeStart);
  }
  const { gradeLevel, section } = parseGradeAndSection(gradeRaw, grades);
  return { name: cleanName(nameRaw), sex, gradeLevel, section };
}

/**
 * Two dates are birth then weighing. With one, a recent year is the weighing
 * date and an older year is the birth date. The window spans past school years,
 * so a weighing date read in a later year still stays a weighing date.
 */
function assignDates(dates: DateHit[]): { dateOfBirth: string; dateOfWeighing: string } {
  if (dates.length >= 2) {
    return { dateOfBirth: dates[0]!.iso, dateOfWeighing: dates[1]!.iso };
  }
  if (dates.length === 1) {
    const iso = dates[0]!.iso;
    if (Number(iso.slice(0, 4)) >= new Date().getFullYear() - 3) {
      return { dateOfBirth: "", dateOfWeighing: iso };
    }
    return { dateOfBirth: iso, dateOfWeighing: "" };
  }
  return { dateOfBirth: "", dateOfWeighing: "" };
}

function rowFromParts(
  key: string,
  head: { name: string; sex: Sex | ""; gradeLevel: GradeLevel | ""; section: string },
  dates: DateHit[],
  measurements: { weight: string; height: string; heightFromMeters: boolean },
  answers: YesNo[],
  statuses: StatusReading,
): Form1ARow {
  const dateValues = assignDates(dates);
  return {
    key,
    name: head.name,
    sex: head.sex,
    gradeLevel: head.gradeLevel,
    section: head.section,
    dateOfBirth: dateValues.dateOfBirth,
    dateOfWeighing: dateValues.dateOfWeighing,
    weight: measurements.weight,
    height: measurements.height,
    heightFromMeters: measurements.heightFromMeters,
    ...statuses,
    pregnant: answers[0] ?? "",
    hasYoungChildren: answers[1] ?? "",
    dewormed: answers[2] ?? "",
    parentConsentMilk: answers[3] ?? "",
    fourPs: answers[4] ?? "",
    sbfpPreviousYears: answers[5] ?? "",
  };
}

function parseRowText(text: string, key: string, school: School): Form1ARow {
  const dates = findDates(text);
  const head = text.slice(0, dates[0]?.start ?? text.length);
  const parsedHead = parseHeadText(head, school);

  // Measurements sit between the second date and the status words. Without a
  // date, start after the grade or sex so the grade number is not read as a
  // weight.
  const gradeMatch = head.match(GRADE_RE);
  const gradeStart = gradeMatch?.index ?? -1;
  const sexHits = [...(gradeStart >= 0 ? head.slice(0, gradeStart) : head).matchAll(/(^|[\s,.])([MF])(?=[\s,.]|$)/g)];
  const sexHit = sexHits[sexHits.length - 1];
  const measureStart =
    dates[1]?.end ??
    dates[0]?.end ??
    (gradeMatch && gradeStart >= 0
      ? gradeStart + gradeMatch[0].length
      : sexHit
        ? sexHit.index! + sexHit[0].length
        : 0);
  const tail = text.slice(measureStart);
  const numbers = numbersInText(stripLeadingAge(tail, dates).split(STATUS_WORD)[0]!);
  const measurements = chooseMeasurements(numbers);
  const answers = parseAnswers(tail);
  return rowFromParts(key, parsedHead, dates, measurements, answers, parseStatusReading(tail));
}

/**
 * Read one learner row from the separate cells of the OCR line.
 *
 * Each cell keeps its x position, so the date, age, weight, height and answer
 * columns stay apart even when a cell is missed or has a stray seam letter.
 */
function parseRowFromCells(
  cells: readonly OcrTextCell[],
  text: string,
  key: string,
  school: School,
): Form1ARow {
  const ordered = cells
    .filter((cell) => cell.text.trim())
    .map((cell) => ({ ...cell, text: cell.text.replace(/\s+/g, " ").trim() }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (ordered.length < 2) return parseRowText(text, key, school);

  let firstDateCell = -1;
  let lastDateCell = -1;
  const dates: DateHit[] = [];
  ordered.forEach((cell, index) => {
    const hits = findDates(cell.text);
    if (hits.length === 0) return;
    if (firstDateCell < 0) firstDateCell = index;
    lastDateCell = index;
    dates.push(...hits);
  });
  // A single box holding the whole row has no column positions; use text.
  if (dates.length === 0 || firstDateCell <= 0) return parseRowText(text, key, school);

  const headCells = ordered.slice(0, firstDateCell);
  let head = parseHeadText(headCells.map((cell) => cell.text).join(" "), school);
  for (let i = headCells.length - 1; i >= 0; i--) {
    const word = headCells[i]!.text.replace(/[^A-Za-z]/g, "").toLowerCase();
    let cellSex: Sex | "" = "";
    if (word === "m" || word === "male") cellSex = "M";
    else if (word === "f" || word === "female") cellSex = "F";
    if (!cellSex) continue;
    const grade = parseGradeAndSection(
      headCells.slice(i + 1).map((cell) => cell.text).join(" "),
      getGrades(school),
    );
    if (grade.gradeLevel) {
      const nameCells = headCells.slice(0, i);
      const first = nameCells[0]?.text.trim() ?? "";
      const firstIsRowNumber =
        nameCells.length > 1 && /^[0-9OoQIlSs|©®Θθ°•·]{1,3}$/.test(first);
      head = {
        name: cleanName(
          nameCells.slice(firstIsRowNumber ? 1 : 0).map((cell) => cell.text).join(" "),
        ),
        sex: cellSex,
        gradeLevel: grade.gradeLevel,
        section: grade.section,
      };
    }
    break;
  }
  if (!head.name && !head.sex && !head.gradeLevel) return parseRowText(text, key, school);

  const afterDate = ordered.slice(lastDateCell + 1);
  const values: number[] = [];
  let statusStart = afterDate.length;
  for (let i = 0; i < afterDate.length; i++) {
    const cell = afterDate[i]!;
    // The first cell after the dates is the Age column: "9 , 5" or "60".
    const cellText = i === 0 ? stripLeadingAge(cell.text, dates) : cell.text;
    if (!cellText) continue;
    if (isAgeCell(cellText)) continue;
    if (statusCodeOf(cellText)) {
      statusStart = i;
      break;
    }
    const value = parseNumericCell(cellText);
    if (value != null) {
      values.push(value);
      continue;
    }
    // A merged number cell ("18 112" or "0/69 14") yields its numbers.
    const tokens = cellText
      .split(/\s+/)
      .filter((part) => !isAgeCell(part))
      .map(parseNumericCell);
    if (tokens.length > 0 && tokens.every((token) => token != null)) {
      values.push(...(tokens as number[]));
      continue;
    }
    // The first non-number cell starts the BMI-A, HFA and Classification columns.
    statusStart = i;
    break;
  }
  const tailText = afterDate.map((cell) => cell.text).join(" ");
  const statusText = afterDate
    .slice(statusStart)
    .map((cell) => cell.text)
    .join(" ");
  let measurements = chooseMeasurements(values);
  if (!measurements.weight || !measurements.height) {
    // A row whose tail is one merged cell still has its numbers in the text.
    const fromText = chooseMeasurements(
      numbersInText(stripLeadingAge(tailText, dates).split(STATUS_WORD)[0]!),
    );
    if (fromText.weight && fromText.height) measurements = fromText;
  }
  return rowFromParts(
    key,
    head,
    dates,
    measurements,
    parseAnswers(tailText),
    parseStatusReading(statusText),
  );
}

/**
 * Turn OCR lines into learner drafts.
 *
 * The engine sometimes reports one table row as two pieces (a name on the
 * left, the rest on the right). Pieces on nearly the same line that do not
 * overlap sideways are joined before the row is read.
 */
export function parseForm1AFromOcr(
  inputLines: readonly OcrTextLine[],
  school: School,
): Form1AExtraction {
  const lines = inputLines
    .map((line) => ({
      ...line,
      text: line.text.replace(/\s+/g, " ").trim(),
      cells: line.cells
        ?.map((cell) => ({ ...cell, text: cell.text.replace(/\s+/g, " ").trim() }))
        .filter((cell) => cell.text && cell.x >= 0 && cell.width > 0),
    }))
    .filter((line) => line.text);
  const rawText = lines.map((line) => line.text).join("\n");
  const detectedPeriod = detectPeriod(rawText);
  if (lines.length === 0) return { rows: [], detectedPeriod, rawText };

  // The row pitch: the typical gap between text lines in the table.
  const ys = lines.map((line) => line.y).sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < ys.length; i++) {
    const gap = ys[i]! - ys[i - 1]!;
    if (gap >= 10 && gap <= 70) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  const rowGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)]! : 22;
  const mergeTolerance = Math.max(8, rowGap * 1.15);

  interface Band {
    y: number;
    count: number;
    x0: number;
    x1: number;
    lines: OcrTextLine[];
  }
  const bands: Band[] = [];
  for (const line of [...lines].sort((a, b) => a.y - b.y)) {
    const x0 = line.x;
    const x1 = line.x + Math.max(line.width, 1);
    const target = bands.find(
      (band) =>
        Math.abs(band.y / band.count - line.y) <= mergeTolerance &&
        (x1 <= band.x0 || x0 >= band.x1),
    );
    if (target) {
      target.lines.push(line);
      target.y += line.y;
      target.count += 1;
      target.x0 = Math.min(target.x0, x0);
      target.x1 = Math.max(target.x1, x1);
    } else {
      bands.push({ y: line.y, count: 1, x0, x1, lines: [line] });
    }
  }

  const rows: Form1ARow[] = [];
  for (const band of bands.sort((a, b) => a.y / a.count - b.y / b.count)) {
    const orderedLines = [...band.lines].sort((a, b) => a.x - b.x);
    const text = orderedLines
      .map((line) => line.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const dates = findDates(text);
    if (!looksLikeLearnerRow(text, dates)) continue;
    const cells = orderedLines.flatMap((line) =>
      line.cells && line.cells.length > 0
        ? line.cells
        : [{ text: line.text, x: line.x, y: line.y, width: Math.max(line.width, 1) }],
    );
    const hasCells = orderedLines.some((line) => line.cells && line.cells.length > 1);
    const row = hasCells
      ? parseRowFromCells(cells, text, `row-${rows.length + 1}`, school)
      : parseRowText(text, `row-${rows.length + 1}`, school);
    if (!row.name && !row.dateOfBirth && !row.weight && !row.height && !row.gradeLevel) {
      continue;
    }
    rows.push(row);
  }
  // One form usually carries one weighing date. If a row lost that cell or one
  // digit was misread, use the date most rows agree on.
  const dowCounts = new Map<string, number>();
  for (const row of rows) {
    if (row.dateOfWeighing) {
      dowCounts.set(row.dateOfWeighing, (dowCounts.get(row.dateOfWeighing) ?? 0) + 1);
    }
  }
  let commonDow = "";
  let commonCount = 0;
  for (const [iso, count] of dowCounts) {
    if (count > commonCount) {
      commonDow = iso;
      commonCount = count;
    }
  }
  if (commonDow && commonCount >= 3 && commonCount * 3 >= rows.length * 2) {
    const digitsOf = (iso: string) => iso.replace(/\D/g, "");
    const commonDigits = digitsOf(commonDow);
    const oneDigitOff = (iso: string) => {
      const digits = digitsOf(iso);
      if (digits.length !== commonDigits.length) return false;
      let differences = 0;
      for (let i = 0; i < digits.length; i++) {
        if (digits[i] !== commonDigits[i] && ++differences > 1) return false;
      }
      return differences === 1;
    };
    for (const row of rows) {
      if (!row.dateOfWeighing || oneDigitOff(row.dateOfWeighing)) {
        row.dateOfWeighing = commonDow;
      }
    }
  }
  return { rows, detectedPeriod, rawText };
}

/** A blank draft for a learner the OCR missed, added by hand from the picture. */
export function blankForm1ARow(key: string): Form1ARow {
  return {
    key,
    name: "",
    sex: "",
    gradeLevel: "",
    section: "",
    dateOfBirth: "",
    dateOfWeighing: "",
    weight: "",
    height: "",
    heightFromMeters: false,
    bmiStatus: "",
    hfaStatus: "",
    classificationOfBeneficiary: "",
    pregnant: "",
    hasYoungChildren: "",
    dewormed: "",
    parentConsentMilk: "",
    fourPs: "",
    sbfpPreviousYears: "",
  };
}

/** What still stops a draft row from being imported. */
export function rowProblems(
  row: Form1ARow,
  allowedGrades: GradeLevel[],
  period: Period | null,
): string[] {
  const problems: string[] = [];
  const base = learnerProblem({
    name: row.name,
    period: period ?? "Baseline",
    weight: row.weight,
    height: row.height,
  });
  if (base) problems.push(base);
  if (!row.sex) problems.push("Sex is missing.");
  if (!row.gradeLevel || !allowedGrades.includes(row.gradeLevel)) {
    problems.push("Grade is missing or not offered by this school.");
  }
  const today = Date.now();
  // Both dates are optional. A row without a date of birth or a date of
  // weighing can still be imported; Student Records marks the missing date
  // for attention.
  if (row.dateOfBirth && Date.parse(`${row.dateOfBirth}T00:00:00`) > today) {
    problems.push("Date of birth is in the future.");
  }
  if (row.dateOfWeighing) {
    if (Date.parse(`${row.dateOfWeighing}T00:00:00`) > today) {
      problems.push("Date of weighing is in the future.");
    }
    if (row.dateOfBirth && row.dateOfWeighing < row.dateOfBirth) {
      problems.push("Date of weighing is before the date of birth.");
    }
  }
  return problems;
}

export interface RowDerived {
  bmi: string;
  ageYears: string;
  ageMonths: string;
  bmiStatus: BMIStatus;
  hfaStatus: HFAStatus;
  classification: "Primary" | "Secondary" | "";
}

/**
 * The BMI and age worked out from the draft row's measurements and dates.
 * The printed BMI-A, HFA and classification are kept exactly as read: a blank
 * stays blank, never guessed from measurements or the WHO tables.
 */
export function rowDerived(row: Form1ARow): RowDerived {
  const weight = row.weight.trim();
  const height = normalizeHeight(row.height).height;
  const bmi = calcBMI(weight, height);
  // Age comes from the birth date and the date of weighing, not the printed Age cell.
  const age =
    row.dateOfBirth && row.dateOfWeighing
      ? computeAge(row.dateOfBirth, row.dateOfWeighing)
      : { years: "", months: "" };
  return {
    bmi,
    ageYears: age.years,
    ageMonths: age.months,
    bmiStatus: row.bmiStatus,
    hfaStatus: row.hfaStatus,
    classification: row.classificationOfBeneficiary,
  };
}

/** The saved record a checked draft row becomes. */
export function rowToStudent(
  row: Form1ARow,
  schoolId: string,
  sy: string,
  period: Period,
  id: string,
): Student {
  const derived = rowDerived(row);
  const measuredHeight = normalizeHeight(row.height);
  return {
    id,
    schoolId,
    period,
    sy,
    name: row.name.trim(),
    sex: row.sex,
    gradeLevel: row.gradeLevel,
    section: row.section.trim(),
    dateOfBirth: row.dateOfBirth,
    dateOfWeighing: row.dateOfWeighing,
    ageYears: derived.ageYears,
    ageMonths: derived.ageMonths,
    weight: row.weight.trim(),
    height: measuredHeight.height,
    heightFromMeters: row.heightFromMeters || measuredHeight.fromMeters,
    bmi: derived.bmi,
    bmiStatus: derived.bmiStatus,
    hfaStatus: derived.hfaStatus,
    nutritionalStatus: derived.bmiStatus,
    classificationOfBeneficiary: derived.classification,
    pregnant: mustNotBePregnant(row.sex) ? "No" : row.pregnant,
    hasYoungChildren: row.hasYoungChildren,
    dewormed: row.dewormed,
    parentConsentMilk: row.parentConsentMilk,
    fourPs: row.fourPs,
    sbfpPreviousYears: row.sbfpPreviousYears,
  };
}

// ── The OCR engine (browser only, loaded on first use) ────────────────────────

const OCR_MODEL_PATH = "/ocr-models";
const MAX_SIDE = 2400;

interface RawOcrItem {
  text?: string;
  box?: { x: number; y: number; width: number; height: number };
}

interface OcrService {
  recognize(
    image: HTMLCanvasElement,
    options?: {
      minimumConfidence?: number;
      strategy?: "per-box" | "per-line" | "cross-line";
    },
  ): Promise<{ lines?: RawOcrItem[][] }>;
}

let ocrServicePromise: Promise<OcrService> | null = null;

/**
 * The reader, built once per page. The model files live in
 * `public/ocr-models`; the ONNX runtime is bundled from the package.
 */
async function getOcrService(): Promise<OcrService> {
  if (!ocrServicePromise) {
    ocrServicePromise = (async () => {
      const [{ default: gluUrl }, { default: wasmUrl }, ort] = await Promise.all([
        import("onnxruntime-web/ort-wasm-simd-threaded.mjs?url"),
        import("onnxruntime-web/ort-wasm-simd-threaded.wasm?url"),
        import("onnxruntime-web"),
      ]);
      // Vite `?url` imports give the served files in dev and hashed assets in
      // the build, so no copy of the runtime sits in `public/`.
      ort.env.wasm.wasmPaths = { mjs: gluUrl, wasm: wasmUrl };
      // One thread works without cross-origin isolation headers.
      ort.env.wasm.numThreads = 1;
      const { PaddleOcrService } = await import("ppu-paddle-ocr/web");
      const service = new PaddleOcrService({
        model: {
          detection: `${OCR_MODEL_PATH}/det.ort`,
          recognition: `${OCR_MODEL_PATH}/rec.ort`,
          charactersDictionary: `${OCR_MODEL_PATH}/dict.txt`,
        },
        detection: { maxSideLength: MAX_SIDE, minimumAreaThreshold: 8 },
        recognition: {
          // Each table cell is read on its own crop: narrow columns such as
          // Sex and Grade stay separate and the cell boxes stay in the result.
          strategy: "per-box",
          maxCropSourceSideLength: MAX_SIDE,
          charactersDictionary: [],
        },
        session: {
          executionProviders: ["wasm"],
          graphOptimizationLevel: "all",
        },
      });
      await service.initialize();
      return service as unknown as OcrService;
    })();
  }
  try {
    return await ocrServicePromise;
  } catch (error) {
    ocrServicePromise = null;
    throw error;
  }
}

/**
 * Make a grayscale, higher-contrast copy for the reader when the picture is
 * dim or has low contrast, like a phone photo. A bright, clean screenshot is
 * left alone because the extra contrast can blur fine strokes.
 */
function prepareOcrInput(source: HTMLCanvasElement): { canvas: HTMLCanvasElement; dim: boolean } {
  let image: ImageData;
  try {
    const sourceContext = source.getContext("2d", { willReadFrequently: true });
    if (!sourceContext) return { canvas: source, dim: false };
    image = sourceContext.getImageData(0, 0, source.width, source.height);
  } catch {
    return { canvas: source, dim: false };
  }
  const data = image.data;
  const pixels = data.length / 4;
  const step = Math.max(1, Math.floor(pixels / 120000));
  const histogram = new Uint32Array(256);
  let samples = 0;
  for (let px = 0; px < pixels; px += step) {
    const i = px * 4;
    const gray = Math.round(0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!);
    histogram[gray]!++;
    samples++;
  }
  let accumulated = 0;
  let p90 = 255;
  for (let i = 0; i < 256; i++) {
    accumulated += histogram[i]!;
    if (accumulated >= samples * 0.9) {
      p90 = i;
      break;
    }
  }
  if (p90 >= 225) return { canvas: source, dim: false };

  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
    const value = Math.max(0, Math.min(255, 128 + (gray - 128) * 1.6)) | 0;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (!context) return { canvas: source, dim: false };
  context.putImageData(image, 0, 0);
  return { canvas, dim: true };
}

/** Read the text lines out of a prepared (upright, scaled) picture canvas. */
export async function recognizeForm1A(canvas: HTMLCanvasElement): Promise<OcrTextLine[]> {
  const service = await getOcrService();
  const prepared = prepareOcrInput(canvas);
  const result = await service.recognize(prepared.canvas, {
    minimumConfidence: 0.3,
    // Clean tables read best cell by cell. A tilted, dim photo groups lines
    // together more reliably so one row does not break into several pieces.
    strategy: prepared.dim ? "per-line" : "per-box",
  });
  const out: OcrTextLine[] = [];
  for (const line of result.lines ?? []) {
    const items = line
      .filter((item) => item.text && item.text.trim() && item.box)
      .sort((a, b) => a.box!.x - b.box!.x);
    if (items.length === 0) continue;
    const cells: OcrTextCell[] = items.map((item) => ({
      text: item.text!.trim(),
      x: item.box!.x,
      y: item.box!.y + item.box!.height / 2,
      width: item.box!.width,
    }));
    const text = cells.map((cell) => cell.text).join(" ");
    const top = Math.min(...items.map((item) => item.box!.y));
    const bottom = Math.max(...items.map((item) => item.box!.y + item.box!.height));
    const left = Math.min(...items.map((item) => item.box!.x));
    const right = Math.max(...items.map((item) => item.box!.x + item.box!.width));
    out.push({ text, x: left, y: (top + bottom) / 2, width: right - left, cells });
  }
  return out;
}

/**
 * Draw the picture upright (quarter turns clockwise), bring small pictures up
 * to a readable size (at most 2x), and cap the long side.
 */
export function prepareForm1ACanvas(
  image: HTMLImageElement,
  quarterTurns: number,
  maxSide = MAX_SIDE,
): HTMLCanvasElement {
  const turns = ((quarterTurns % 4) + 4) % 4;
  const swap = turns % 2 === 1;
  const sourceWidth = swap ? image.naturalHeight : image.naturalWidth;
  const sourceHeight = swap ? image.naturalWidth : image.naturalHeight;
  const scale = Math.min(2, maxSide / Math.max(sourceWidth, sourceHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sourceWidth * scale));
  canvas.height = Math.max(1, Math.round(sourceHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot prepare the picture.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((turns * Math.PI) / 2);
  context.scale(scale, scale);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  return canvas;
}

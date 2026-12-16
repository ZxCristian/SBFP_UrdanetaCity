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
  classifyBeneficiary,
  classifyFromMeasurements,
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
import { learnerProblem } from "./sbfp-validation.ts";

/** One text line the OCR engine found, with its place on the picture. */
export interface OcrTextLine {
  text: string;
  x: number;
  y: number;
  width: number;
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
  /([0-9OoQIlSsBcC]{1,4})\s*[\/|.\-]\s*([0-9OoQIlSsBcC](?:\s?[0-9OoQIlSsBcC])?)\s*[\/|.\-]\s*([0-9OoQIlSsBcC](?:\s?[0-9OoQIlSsBcC]){1,3})(?![0-9A-Za-z])/g;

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
  const match = text.match(/\b(baseline|midline|endline)\b/i);
  if (!match) return "";
  const value = match[1]!.toLowerCase();
  return (value.charAt(0).toUpperCase() + value.slice(1)) as Period;
}

/** Tidy the name OCR read: no row number, no seam letters, one clear comma. */
function cleanName(raw: string): string {
  let text = raw.replace(/\|/g, " ");
  // The row number (sometimes glued to the first name letter, e.g. "17RAv05").
  text = text.replace(/^\s*\d{1,2}\s*[).:\-]?\s*/, "");
  text = text
    .split(/\s+/)
    .filter((token) => token && token !== "b" && !/^[|.,;:_\-]+$/.test(token))
    .join(" ");
  // "REYES,LOVE" or "CAGCO.ATHENA" → "REYES, LOVE" or "CAGCO, ATHENA".
  text = text.replace(/([A-Za-z])[.,](?=[A-Za-z])/g, "$1, ");
  return text
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:\-]+|[\s,.;:\-]+$/g, "")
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
  const match = text.match(GRADE_RE);
  if (!match) return { gradeLevel: "", section: "" };
  const matched = match[0];
  const sped = /^(?:sped|5ped|spfd)/i.test(matched.trim());
  const kinder = /\bk\s*[i1l]?\s*n\s*d/i.test(matched);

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
    .replace(/\b(?:sped|section|sec\.?)\b/gi, " ")
    .trim();
  const section = rest
    .split(/\s+/)
    .filter(Boolean)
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
  return null;
}

/** The first six yes/no answers after the measurements, in printed order. */
function parseAnswers(text: string): YesNo[] {
  const answers: YesNo[] = [];
  for (const token of text.split(/\s+/)) {
    const value = yesNoValue(token);
    if (!value) continue;
    answers.push(value);
    if (answers.length === 6) break;
  }
  return answers;
}

/** Lines that are the letterhead, the column heads or the signature block. */
const NON_ROW =
  /department of education|master\s*[il1]st|school-based feeding|division\s*:|city\s*\/?\s*municipality|name of principal|name of feeding|school id|school type|approved by|school head|prepared by|date of birth|date of weighing|nutritional status|classification of benef|dewormed\s*\(|parent.?s consent|participation in 4ps|beneficiary of sbfp|pregnant\s*\(|0\s*[-–]\s*1\s*year\s*old/i;

/** The first status word after the measurements, where the numbers end. */
const STATUS_WORD =
  /\b(?:normal|narmal|wasted|severely|soverely|stunted|overweight|obese|primary|secondary)\b/i;

function looksLikeLearnerRow(text: string, dates: DateHit[]): boolean {
  if (!text || text.length < 3 || NON_ROW.test(text)) return false;
  if (dates.length > 0) return true;
  if (GRADE_RE.test(text)) return true;
  return /\b\d{1,3}\s+\d{1,3}\b/.test(text);
}

function parseRowText(text: string, key: string, school: School): Form1ARow {
  const grades = getGrades(school);
  const dates = findDates(text);
  const head = text.slice(0, dates[0]?.start ?? text.length);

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

  // Measurements sit between the second date and the status words. Without a
  // date, start after the grade or sex so the grade number is not read as a
  // weight.
  const measureStart =
    dates[1]?.end ??
    dates[0]?.end ??
    (gradeMatch && gradeStart >= 0
      ? gradeStart + gradeMatch[0].length
      : sexHit
        ? sexHit.index! + sexHit[0].length
        : 0);
  const tail = text.slice(measureStart);
  const numbersText = tail
    .split(STATUS_WORD)[0]!
    .replace(/\b\d{1,2}\s*[.,]?\s*[yYvV][a-zA-Z0-9/.]{0,5}/g, " ");
  const numbers = (numbersText.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) =>
    n.replace(",", "."),
  );
  let weight = "";
  let height = "";
  for (const number of numbers) {
    const value = Number(number);
    if (!weight && value >= 5 && value <= 150) weight = number;
    else if (weight && !height && value >= 40 && value <= 220) {
      height = number;
      break;
    }
  }

  // Two dates are birth then weighing. With one date, a recent year is the
  // weighing date (the birth date was lost), an older year is the birth date.
  const thisYear = new Date().getFullYear();
  let dateOfBirth = "";
  let dateOfWeighing = "";
  if (dates.length >= 2) {
    dateOfBirth = dates[0]!.iso;
    dateOfWeighing = dates[1]!.iso;
  } else if (dates.length === 1) {
    const iso = dates[0]!.iso;
    if (Number(iso.slice(0, 4)) >= thisYear) dateOfWeighing = iso;
    else dateOfBirth = iso;
  }

  const answers = parseAnswers(tail);
  return {
    key,
    name: cleanName(nameRaw),
    sex,
    gradeLevel,
    section,
    dateOfBirth,
    dateOfWeighing,
    weight,
    height,
    pregnant: answers[0] ?? "",
    hasYoungChildren: answers[1] ?? "",
    dewormed: answers[2] ?? "",
    parentConsentMilk: answers[3] ?? "",
    fourPs: answers[4] ?? "",
    sbfpPreviousYears: answers[5] ?? "",
  };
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
    .map((line) => ({ ...line, text: line.text.replace(/\s+/g, " ").trim() }))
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
    const text = band.lines
      .sort((a, b) => a.x - b.x)
      .map((line) => line.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const dates = findDates(text);
    if (!looksLikeLearnerRow(text, dates)) continue;
    const row = parseRowText(text, `row-${rows.length + 1}`, school);
    if (!row.name && !row.dateOfBirth && !row.weight && !row.height && !row.gradeLevel) {
      continue;
    }
    rows.push(row);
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
  if (!row.dateOfBirth) {
    problems.push("Date of birth is missing.");
  } else if (Date.parse(`${row.dateOfBirth}T00:00:00`) > today) {
    problems.push("Date of birth is in the future.");
  }
  if (!row.dateOfWeighing) {
    problems.push("Date of weighing is missing.");
  } else {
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

/** What the measurements on this draft row work out to, as the review shows. */
export function rowDerived(row: Form1ARow): RowDerived {
  const weight = row.weight.trim();
  const height = row.height.trim();
  const bmi = calcBMI(weight, height);
  const age = computeAge(row.dateOfBirth, row.dateOfWeighing);
  const measured = classifyFromMeasurements({
    sex: row.sex,
    ageYears: age.years,
    ageMonths: age.months,
    dateOfBirth: row.dateOfBirth,
    dateOfWeighing: row.dateOfWeighing,
    weight,
    height,
    bmi,
  });
  return {
    bmi,
    ageYears: age.years,
    ageMonths: age.months,
    bmiStatus: measured.bmi,
    hfaStatus: measured.hfa,
    classification: classifyBeneficiary(row.gradeLevel, measured.bmi, measured.hfa),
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
    height: row.height.trim(),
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
const MAX_SIDE = 2300;

interface RawOcrItem {
  text?: string;
  box?: { x: number; y: number; width: number; height: number };
}

interface OcrService {
  recognize(
    image: HTMLCanvasElement,
    options?: { minimumConfidence?: number },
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
 * Make a grayscale, higher-contrast copy for the reader. Phone photos of a
 * form are soft and low in contrast; this helps the detector find more rows.
 */
function enhanceForm1ACanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return source;
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
    const value = Math.max(0, Math.min(255, 128 + (gray - 128) * 1.6)) | 0;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/** Read the text lines out of a prepared (upright, scaled) picture canvas. */
export async function recognizeForm1A(canvas: HTMLCanvasElement): Promise<OcrTextLine[]> {
  const service = await getOcrService();
  const result = await service.recognize(enhanceForm1ACanvas(canvas), {
    minimumConfidence: 0.3,
  });
  const out: OcrTextLine[] = [];
  for (const line of result.lines ?? []) {
    const items = line.filter((item) => item.text && item.text.trim() && item.box);
    if (items.length === 0) continue;
    const text = items.map((item) => item.text!.trim()).join(" ");
    const top = Math.min(...items.map((item) => item.box!.y));
    const bottom = Math.max(...items.map((item) => item.box!.y + item.box!.height));
    const left = Math.min(...items.map((item) => item.box!.x));
    const right = Math.max(...items.map((item) => item.box!.x + item.box!.width));
    out.push({ text, x: left, y: (top + bottom) / 2, width: right - left });
  }
  return out;
}

/** Draw the picture upright (quarter turns clockwise) and cap its long side. */
export function prepareForm1ACanvas(
  image: HTMLImageElement,
  quarterTurns: number,
  maxSide = MAX_SIDE,
): HTMLCanvasElement {
  const turns = ((quarterTurns % 4) + 4) % 4;
  const swap = turns % 2 === 1;
  const sourceWidth = swap ? image.naturalHeight : image.naturalWidth;
  const sourceHeight = swap ? image.naturalWidth : image.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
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
  context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  return canvas;
}

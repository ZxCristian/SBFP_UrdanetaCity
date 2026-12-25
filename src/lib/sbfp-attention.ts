/**
 * Which learner rows need a second look.
 *
 * The Division Office marks a record "Needs attention" when its values look
 * wrong, misspelled or missing: no birth date, dates in the future or out of
 * order, a weighing date outside the school year, missing identity fields, a
 * measurement far outside a school learner's range, likely typos in names and
 * statuses, or numbers that do not agree with each other. These are prompts to
 * check the record, not errors: the Division Office can accept the data as
 * correct, or mark it not correct so it stays flagged until it is fixed.
 *
 * Plain values in, a list of short sentences out, so the console table and the
 * View Student dialog use the same rules without pulling React or the server
 * into either.
 */
import type { DataReview, Student } from "./sbfp-domain.ts";
import { BMI_STATUSES, HFA_STATUSES, PERIODS, calcBMI, computeAge } from "./sbfp-domain.ts";

/** The fields the checks read; extra Student fields are fine. */
export type CheckableStudent = Pick<
  Student,
  | "name"
  | "sex"
  | "gradeLevel"
  | "period"
  | "sy"
  | "dateOfBirth"
  | "dateOfWeighing"
  | "ageYears"
  | "ageMonths"
  | "weight"
  | "height"
  | "heightFromMeters"
  | "bmi"
  | "bmiStatus"
  | "hfaStatus"
  | "classificationOfBeneficiary"
  | "pregnant"
  | "hasYoungChildren"
  | "dewormed"
  | "parentConsentMilk"
  | "fourPs"
  | "sbfpPreviousYears"
> & { dataReview?: DataReview };

/** Letters, marks, spaces and the punctuation used in learner names. */
const NAME_CHARS = /^[\p{L}\p{M} .,'’-]+$/u;
const GRADE_FORMAT =
  /^(?:Kinder|Grade (?:[1-9]|1[0-2])|SPED(?: (?:Kinder|Grade (?:[1-9]|1[0-2])))?)$/;
const SCHOOL_YEAR_FORMAT = /^(\d{4})-(\d{4})$/;
/** A printed BMI may be rounded differently, so allow half a point of slack. */
const BMI_MATCH_TOLERANCE = 0.5;

/** Read a stored value as trimmed text, even when old data holds a stray type. */
function text(value: unknown): string {
  return String(value ?? "").trim();
}

function isRealIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const parsed = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return false;
  const shown = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
  return shown === iso;
}

function numberFrom(value: string): number | null {
  const input = String(value ?? "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(input)) return null;
  return Number(input);
}

/** Short reasons a name may hold a typo. Both "Last, First M." and "First M. Last" are fine. */
function nameReasons(name: string): string[] {
  const reasons: string[] = [];
  if (!/\p{L}/u.test(name)) reasons.push("Name has no letters.");
  if (!NAME_CHARS.test(name)) reasons.push("Name has a number or symbol that looks like a typo.");
  if (/\s{2,}/.test(name)) reasons.push("Name has extra spaces.");
  const allWords = name.split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  // "III" is a real generational suffix, not a repeated letter typo.
  if (allWords.some((word) => !/^iii$/i.test(word) && /(\p{L})\1{2,}/iu.test(word))) {
    reasons.push("Name has a letter repeated three or more times.");
  }
  if (/\p{L}\.\p{L}/u.test(name)) reasons.push("Name has a period inside a word.");

  const words = allWords.filter((word) => word.length >= 2);
  for (let i = 1; i < words.length; i += 1) {
    if (words[i].toLowerCase() === words[i - 1].toLowerCase()) {
      reasons.push("Name repeats a word.");
      break;
    }
  }

  const commas = (name.match(/,/g) ?? []).length;
  if (commas > 1) reasons.push("Name has more than one comma.");
  else if (commas === 1) {
    const [last, first] = name.split(",");
    if (!last.trim() || !first.trim()) reasons.push("Name has a misplaced comma.");
  }
  return reasons;
}

/**
 * The short reasons a learner record looks suspicious. An empty list means the
 * record looks normal. The Division Office's "correct" answer does not hide a
 * reason here; `needsAttention` decides whether it still needs a look.
 */
export function attentionReasons(student: CheckableStudent): string[] {
  const reasons: string[] = [];
  const today = Date.now();

  const name = text(student.name);
  if (!name) reasons.push("Name is missing.");
  else reasons.push(...nameReasons(name));

  const sex = text(student.sex);
  if (!sex) reasons.push("Sex is missing.");
  else if (sex !== "M" && sex !== "F") reasons.push("Sex is not M or F.");

  const gradeLevel = text(student.gradeLevel);
  if (!gradeLevel) reasons.push("Grade is missing.");
  else if (!GRADE_FORMAT.test(gradeLevel)) reasons.push("Grade looks misspelled.");

  const period = text(student.period);
  if (!period) reasons.push("Period is missing.");
  else if (!(PERIODS as readonly string[]).includes(period)) reasons.push("Period looks misspelled.");

  const syMatch = SCHOOL_YEAR_FORMAT.exec(text(student.sy));
  if (!syMatch) reasons.push("School year looks misspelled.");
  else if (Number(syMatch[2]) !== Number(syMatch[1]) + 1) reasons.push("School year looks wrong.");

  const dob = text(student.dateOfBirth);
  const dobOk = dob ? isRealIsoDate(dob) : false;
  if (!dob) reasons.push("No date of birth.");
  else if (!dobOk) reasons.push("Date of birth is not a valid date.");
  else if (Date.parse(`${dob}T00:00:00`) > today) reasons.push("Date of birth is in the future.");

  const dow = text(student.dateOfWeighing);
  const dowOk = dow ? isRealIsoDate(dow) : false;
  if (!dow) reasons.push("No date of weighing.");
  else if (!dowOk) reasons.push("Date of weighing is not a valid date.");
  else {
    if (Date.parse(`${dow}T00:00:00`) > today) reasons.push("Date of weighing is in the future.");
    if (dobOk && dow < dob) reasons.push("Date of weighing is before the date of birth.");
    const year = Number(dow.slice(0, 4));
    if (syMatch && (year < Number(syMatch[1]) || year > Number(syMatch[2]))) {
      reasons.push("Date of weighing is outside the school year.");
    }
  }

  const weightText = text(student.weight);
  const weight = numberFrom(weightText);
  if (!weightText) reasons.push("Weight is missing.");
  else if (weight == null) reasons.push("Weight is not a number.");
  else if (weight < 5 || weight > 150) reasons.push(`Weight ${weightText} kg looks unusual.`);

  const heightText = text(student.height);
  const height = numberFrom(heightText);
  if (!heightText) reasons.push("Height is missing.");
  else if (height == null) reasons.push("Height is not a number.");
  else if (height >= 0.5 && height <= 2.5) {
    reasons.push(`Height ${heightText} looks like metres. Edit and save the row to convert it.`);
  } else if (height < 50 || height > 220) reasons.push(`Height ${heightText} cm looks unusual.`);
  if (student.heightFromMeters) {
    reasons.push("Height was converted from metres to cm. Check the value.");
  }

  const bmiText = text(student.bmi);
  const bmi = numberFrom(bmiText);
  if (bmiText && bmi == null) reasons.push("BMI is not a number.");
  else if (bmi != null && (bmi < 8 || bmi > 45)) reasons.push(`BMI ${bmiText} looks unusual.`);
  if (weight != null && height != null && bmi != null && height > 0) {
    const expected = numberFrom(calcBMI(weightText, heightText));
    if (expected != null && Math.abs(expected - bmi) > BMI_MATCH_TOLERANCE) {
      reasons.push("BMI does not match the weight and height.");
    }
  }

  const ageText = text(student.ageYears);
  const ageMonthsText = text(student.ageMonths);
  const age = ageText ? numberFrom(ageText) : null;
  if (!ageText) reasons.push("Age is missing.");
  else if (age == null || age < 2 || age > 25) reasons.push(`Age ${ageText} looks unusual.`);
  if (ageMonthsText) {
    const ageMonths = numberFrom(ageMonthsText);
    if (ageMonths == null) reasons.push("Age months is not a number.");
    else if (ageMonths > 11 || !Number.isInteger(ageMonths)) reasons.push("Age months looks unusual.");
  }
  if (dobOk && dowOk && age != null) {
    const expected = computeAge(dob, dow);
    if (expected.years !== "") {
      const storedMonths = ageMonthsText ? numberFrom(ageMonthsText) : null;
      const yearsMatch = age === Number(expected.years);
      const monthsMatch = storedMonths == null || storedMonths === Number(expected.months);
      if (!yearsMatch || !monthsMatch) {
        reasons.push("Age does not match the dates of birth and weighing.");
      }
    }
  }

  const bmiStatus = text(student.bmiStatus);
  if (bmiStatus && !(BMI_STATUSES as readonly string[]).includes(bmiStatus)) {
    reasons.push("BMI-A status looks misspelled.");
  }
  const hfaStatus = text(student.hfaStatus);
  if (hfaStatus && !(HFA_STATUSES as readonly string[]).includes(hfaStatus)) {
    reasons.push("HFA status looks misspelled.");
  }
  const classification = text(student.classificationOfBeneficiary);
  if (classification && classification !== "Primary" && classification !== "Secondary") {
    reasons.push("Beneficiary classification looks misspelled.");
  }
  const yesNo: [string, unknown][] = [
    ["Pregnant", student.pregnant],
    ["0–1 yr children", student.hasYoungChildren],
    ["Dewormed", student.dewormed],
    ["Milk consent", student.parentConsentMilk],
    ["4Ps", student.fourPs],
    ["SBFP previous years", student.sbfpPreviousYears],
  ];
  for (const [label, value] of yesNo) {
    const answer = text(value);
    if (answer && answer !== "Yes" && answer !== "No") {
      reasons.push(`The ${label} answer is not Yes or No.`);
    }
  }

  return reasons;
}

/**
 * True when a record has suspicious data and the Division Office has not
 * accepted it as correct yet. A "not_correct" answer keeps it flagged.
 */
export function needsAttention(student: CheckableStudent): boolean {
  return (student.dataReview ?? "") !== "correct" && attentionReasons(student).length > 0;
}

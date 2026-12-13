/**
 * The Form 1A learner table both portals show: the printed column order, the
 * width of each column, the short head text that fits it, and the printed
 * label behind that head. One list, so the School Portal's My Records and the
 * Division Office's Student Records cannot drift apart; each portal supplies
 * its own colours.
 */

/** A column a learner table can be sorted by when its head is clicked. */
export type LearnerSortKey =
  | "name" | "sex" | "grade" | "dob" | "weighed" | "age" | "weight" | "height"
  | "bmi" | "bmiStatus" | "hfaStatus"
  | "classification" | "pregnant" | "youngChildren" | "dewormed"
  | "milkConsent" | "fourPs" | "sbfpPrevious";

export interface LearnerColumn {
  /** `null` for a fixed head that does not sort (No., BMI-A, HFA, Period). */
  key: LearnerSortKey | null;
  /** The head text, short enough to fit the narrow column. */
  head: string;
  /** A fuller word on a second line, only where the short head loses meaning. */
  note?: string;
  /** The printed Form 1A label: the hover title, and the phone legend. */
  print: string;
  /** The column's share of the table width, so the table fits the screen. */
  width: number;
}

const col = (
  key: LearnerSortKey | null,
  head: string,
  width: number,
  print = head,
  note?: string,
): LearnerColumn => ({ key, head, width, print, note });

/** The sortable columns by name, so each head row reads like the printed form. */
export const COL = {
  name: col("name", "Name", 7.6),
  sex: col("sex", "Sex", 2.7),
  grade: col("grade", "Grade", 5.5, "Grade / Section", "Section"),
  dob: col("dob", "Birth", 7.6, "Date of Birth (MM/DD/YYYY)"),
  weighed: col("weighed", "Weighed", 7.6, "Date of Weighing (MM/DD/YYYY)"),
  age: col("age", "Age", 4.0, "Age in Years / Months", "Yrs / mos"),
  weight: col("weight", "Wt (kg)", 4.6, "Weight (Kg)"),
  height: col("height", "Ht (cm)", 4.6, "Height (cm)"),
  bmi: col("bmi", "BMI", 4.1, "BMI for 6 y.o. and above"),
  classification: col("classification", "Class", 4.8, "Classification of Beneficiary (Primary or Secondary)", "Beneficiary"),
  pregnant: col("pregnant", "Preg.", 4.0, "Pregnant (Yes or No)"),
  youngChildren: col("youngChildren", "Kids", 3.8, "With 0-1 year old children (Yes or No)", "0-1 yr old"),
  dewormed: col("dewormed", "Dewormed", 5.2, "Dewormed (Yes or No)"),
  milkConsent: col("milkConsent", "Milk", 4.2, "Parent's consent for milk (Yes or No)", "Consent"),
  fourPs: col("fourPs", "4Ps", 3.0, "Participation in 4Ps (Yes or No)"),
  sbfpPrevious: col("sbfpPrevious", "SBFP", 4.2, "Beneficiary of SBFP in previous years (Yes or No)", "Earlier years"),
};

/**
 * The table in printed order. The widths add up to 100, so the table fills a
 * wide screen without a horizontal scroll bar.
 */
export const LEARNER_TABLE_COLUMNS: readonly LearnerColumn[] = [
  col(null, "No.", 2.5),
  COL.name, COL.sex, COL.grade, COL.dob, COL.weighed, COL.age, COL.weight, COL.height, COL.bmi,
  col(null, "BMI-A", 6.4, "Nutritional Status (NS): BMI for age", "BMI for age"),
  col(null, "HFA", 6.4, "Nutritional Status (NS): height for age", "Ht for age"),
  COL.classification, COL.pregnant, COL.youngChildren, COL.dewormed,
  COL.milkConsent, COL.fourPs, COL.sbfpPrevious,
  col(null, "Period", 7.2, "Period / Actions", "Actions"),
];

/** Widths as a share of the table, in printed order. */
export const LEARNER_TABLE_WIDTHS = LEARNER_TABLE_COLUMNS.map(c => c.width);

/** The narrowest table. Below this the table scrolls inside its own box. */
export const LEARNER_TABLE_MIN_WIDTH = 960;

/**
 * SBFP Form 2 — the same paper sheet in the Division console and the School
 * Portal.
 *
 * The form is printed landscape: a letterhead, the school information block,
 * the Weight / Height / Secondary Target table, the signatures and the DepEd
 * note. The Weight and Height figures and the beneficiary columns are computed
 * from learner records; two Form 2 columns the records do not carry — pupils at
 * risk of dropping out and Indigenous Peoples (IPs) — are typed straight into
 * the paper, per grade and sex.
 *
 * The sheet keeps its own paper colours in both portals, so what a teacher sees
 * is exactly what the Division Office sees and what the .xlsx export prints.
 */
import { Fragment, useEffect, useState, type CSSProperties } from "react";
import type { Period, School, SummaryMatrixRow } from "@/lib/sbfp-shared";
import {
  FORM2_NOTE,
  FORM2_SECONDARY,
  printedSchoolIdNumber,
  printedSchoolName,
  uppercasePersonName,
  formatDateMDY,
} from "@/lib/sbfp-shared";
import { formatSchoolYear } from "@/lib/sbfp-years";

export type Form2Row = SummaryMatrixRow;
export type ExtraPatch = { atRisk?: number; ips?: number };

/** Form 2's weight and height columns, in printed order; each list ends in its Total. */
const WEIGHT_COLUMNS = ["Severely Wasted", "Wasted", "Normal", "Overweight + Obese", "Total"];
const HEIGHT_COLUMNS = ["Severely Stunted", "Stunted", "Normal", "Tall", "Total"];

/** One Form 2 figure: a printed column, and the number under it. */
type Form2Cell = {
  group: string;
  label: string;
  value: number;
  /** A column typed straight into the paper rather than counted from records. */
  manual?: "atRisk" | "ips";
};

/**
 * One sex row, column by column, in the sheet's printed order. The desktop table
 * prints this list across a line; a phone prints the same list down the page, one
 * grade level at a time. Both read this function, so the figures cannot drift.
 */
function rowCells(row: Form2Row): Form2Cell[] {
  const weight = [row.bmi[0] ?? 0, row.bmi[1] ?? 0, row.bmi[2] ?? 0, (row.bmi[3] ?? 0) + (row.bmi[4] ?? 0)];
  weight.push(weight.reduce((a, b) => a + b, 0) + row.bmiUnclassified);
  const height = [row.hfa[0] ?? 0, row.hfa[1] ?? 0, row.hfa[2] ?? 0, row.hfa[3] ?? 0];
  height.push(height.reduce((a, b) => a + b, 0) + row.hfaUnclassified);
  const secondary: Form2Cell[] = [
    // FORM2_SECONDARY, in printed order, with the shortest label a phone can print.
    { group: "Secondary targets", label: "Pregnant / 0–1 yr-old child", value: row.pregnantYoung },
    { group: "Secondary targets", label: "At risk of dropping out", value: row.atRisk, manual: "atRisk" },
    { group: "Secondary targets", label: "Stunted learners", value: (row.hfa[0] ?? 0) + (row.hfa[1] ?? 0) },
    { group: "Secondary targets", label: "Indigenous Peoples (IPs)", value: row.ips, manual: "ips" },
    { group: "Secondary targets", label: "Dewormed", value: row.dewormed },
    { group: "Secondary targets", label: "4Ps beneficiaries", value: row.fourPs },
    { group: "Secondary targets", label: "Previous-year beneficiaries", value: row.sbfp },
  ];
  return [
    ...weight.map((value, i) => ({ group: "Weight", label: WEIGHT_COLUMNS[i], value })),
    ...height.map((value, i) => ({ group: "Height", label: HEIGHT_COLUMNS[i], value })),
    ...secondary,
  ];
}

function PaperField({ text, value }: { text: string; value: string }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 6, fontSize: 11, minWidth: 0 }}>
      <span style={{ whiteSpace: "nowrap", color: "#222" }}>{text}</span>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          borderBottom: "1px solid #444",
          paddingBottom: 1,
          fontWeight: 600,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {value || "\u00A0"}
      </span>
    </div>
  );
}

/**
 * A hand-encoded Form 2 cell. Zero is drawn as an empty box, as on the printed
 * form, and the input accepts digits only. The parent debounces the save.
 */
function EditableCount({
  value,
  label,
  onChange,
}: {
  value: number;
  label: string;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(value > 0 ? String(value) : "");
  useEffect(() => {
    setText(value > 0 ? String(value) : "");
  }, [value]);

  return (
    <input
      aria-label={label}
      title={label}
      inputMode="numeric"
      pattern="[0-9]*"
      value={text}
      placeholder="0"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const digits = e.target.value.replace(/[^\d]/g, "").slice(0, 4);
        setText(digits);
        onChange(digits ? Number(digits) : 0);
      }}
      style={{
        width: "100%",
        minWidth: 34,
        border: "1px solid #c8b56a",
        borderRadius: 2,
        background: "#fff9dc",
        color: "#111",
        font: "inherit",
        fontSize: 10,
        fontWeight: 600,
        textAlign: "center",
        padding: "2px 1px",
        outlineColor: "#b8860b",
      }}
    />
  );
}

export function Form2Sheet({
  school,
  period,
  cohort,
  sy,
  rows,
  onExtraChange,
}: {
  school: School;
  period: Period;
  cohort: "All" | "Regular" | "SPED";
  sy: string;
  /** Grade rows followed by the three GRAND TOTAL rows. */
  rows: Form2Row[];
  /** Omit to render the two manual columns read-only. */
  onExtraChange?: (grade: string, sex: "M" | "F", patch: ExtraPatch) => void;
}) {
  const border = "1px solid #9a9a9a";
  const th: CSSProperties = {
    border,
    padding: "4px 5px",
    fontSize: 8.5,
    fontWeight: 700,
    lineHeight: 1.25,
    textAlign: "center",
    verticalAlign: "middle",
    background: "#e9ecef",
    color: "#111",
  };
  const td: CSSProperties = {
    border,
    padding: "5px 6px",
    fontSize: 10.5,
    textAlign: "center",
    verticalAlign: "middle",
    color: "#111",
  };
  const dateStart = formatDateMDY(school.dateStartFeeding);
  const printedName = printedSchoolName(school, cohort);
  /** Learners the form totals but a WHO status column cannot hold (under 5 at weighing). */
  const unclassified =
    rows.find((row) => row.grade === "GRAND TOTAL" && row.sex === "Total")?.bmiUnclassified ?? 0;

  const phoneTh: CSSProperties = {
    border,
    padding: "3px 2px",
    fontSize: 9,
    fontWeight: 700,
    background: "#f3f4f1",
    color: "#333",
    textAlign: "center",
  };
  const phoneGroup: CSSProperties = {
    border,
    padding: "4px 6px",
    fontSize: 8.5,
    fontWeight: 700,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    background: "#f7f7f3",
    color: "#444",
  };
  const phoneLabel: CSSProperties = {
    border,
    padding: "4px 6px",
    fontSize: 10,
    lineHeight: 1.25,
    textAlign: "left",
    color: "#111",
  };
  const phoneCell: CSSProperties = {
    border,
    padding: "3px 2px",
    fontSize: 10.5,
    textAlign: "center",
    color: "#111",
  };

  /** The row's columns as the sheet prints them, plus the feeding date every row repeats. */
  const cells = (row: Form2Row) => {
    const sex = row.sex === "Total" ? null : row.sex;
    const editable = row.grade !== "GRAND TOTAL" && sex !== null && Boolean(onExtraChange);
    return (
      <>
        {rowCells(row).map((cell) => (
          <td
            key={`${cell.group}-${cell.label}`}
            style={{
              ...td,
              ...(cell.label === "Total" ? { fontWeight: 700 } : null),
              ...(cell.manual ? { padding: "2px 3px" } : null),
            }}
          >
            {cell.manual && editable && sex ? (
              <EditableCount
                value={cell.value}
                label={`${
                  cell.manual === "atRisk" ? "Pupils at risk of dropping out" : "Indigenous Peoples (IPs)"
                }, ${row.grade}, ${sex === "M" ? "male" : "female"}`}
                onChange={(next) =>
                  onExtraChange?.(row.grade, sex, cell.manual === "atRisk" ? { atRisk: next } : { ips: next })
                }
              />
            ) : (
              cell.value
            )}
          </td>
        ))}
        <td style={{ ...td, fontSize: 9, whiteSpace: "nowrap" }}>{dateStart || "\u00A0"}</td>
      </>
    );
  };

  return (
    <div
      className="form2-paper"
      style={{
        background: "#fffdf8",
        border: "1px solid #d8d4c6",
        borderRadius: 6,
        boxShadow: "0 1px 3px rgba(27,36,48,0.10)",
        color: "#111",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 10, color: "#444" }}>
        <strong>SBFP Form 2 (2026)</strong>
        <span>
          Period: {period}{cohort !== "All" ? ` · ${cohort} only` : ""}
        </span>
      </div>

      <div style={{ textAlign: "center", marginTop: 4 }}>
        <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "0.02em" }}>Department of Education</div>
        <div style={{ fontSize: 11.5, fontWeight: 700, marginTop: 7 }}>SCHOOL-BASED FEEDING PROGRAM (SBFP)</div>
        <div style={{ fontSize: 11.5, fontWeight: 700 }}>SUMMARY OF BENEFICIARIES &amp; START OF FEEDING</div>
        <div style={{ fontSize: 11, marginTop: 2 }}>(SY: {formatSchoolYear(sy)})</div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
          gap: "9px 26px",
          marginTop: 18,
        }}
      >
        <PaperField text="School Division Office:" value={school.division} />
        <PaperField text="City/Municipality/Barangay:" value={school.cityMunicipalityBarangay} />
        <PaperField text="Name of School / School District:" value={printedName} />
        <PaperField text="School ID Number:" value={printedSchoolIdNumber(school, cohort)} />
        <PaperField text="Date of Start of Feeding:" value={dateStart} />
        <PaperField text="Last Mile School:" value={school.lastMileSchool} />
      </div>

      {onExtraChange && (
        <p style={{ fontSize: 9.5, color: "#5c4b13", background: "#fff9dc", border: "1px solid #e4d79a", borderRadius: 3, padding: "5px 8px", marginTop: 12 }}>
          The <strong>Pupils at risk of dropping out</strong> and <strong>Indigenous Peoples (IPs)</strong> cells are
          typed in — click a yellow box to change it. Total rows add the grade rows automatically.
        </p>
      )}

      {/* Phones: the same Form 2 figures, one block per grade level, so no column
          has to be reached by dragging the sheet sideways. */}
      <div className="md:hidden" style={{ marginTop: 14 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {rows
            .reduce<string[]>((acc, r) => (acc.includes(r.grade) ? acc : [...acc, r.grade]), [])
            .map((grade) => {
              const group = rows.filter((r) => r.grade === grade);
              const male = group.find((r) => r.sex === "M");
              const female = group.find((r) => r.sex === "F");
              const all = group.find((r) => r.sex === "Total");
              if (!male || !female || !all) return null;
              const perSex = { M: rowCells(male), F: rowCells(female), Total: rowCells(all) };
              const isGrand = grade === "GRAND TOTAL";
              return (
                <div
                  key={grade}
                  style={{
                    border: "1px solid #d8d4c6",
                    borderRadius: 4,
                    overflow: "hidden",
                    background: isGrand ? "#f3f6ef" : "#fff",
                  }}
                >
                  <div
                    style={{
                      background: isGrand ? "#e2e9db" : "#e9ecef",
                      padding: "5px 8px",
                      fontSize: 11,
                      fontWeight: 700,
                      color: "#111",
                    }}
                  >
                    {grade}
                  </div>
                  <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
                    <colgroup>
                      <col style={{ width: "46%" }} />
                      <col style={{ width: "18%" }} />
                      <col style={{ width: "18%" }} />
                      <col style={{ width: "18%" }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th style={phoneTh} aria-label="Form 2 figure" />
                        {(["M", "F", "Total"] as const).map((sex) => (
                          <th key={sex} scope="col" style={phoneTh}>
                            {sex}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {perSex.Total.map((cell, i) => (
                        <Fragment key={`${cell.group}-${cell.label}`}>
                          {cell.group !== perSex.Total[i - 1]?.group && (
                            <tr>
                              <td colSpan={4} style={phoneGroup}>
                                {cell.group}
                              </td>
                            </tr>
                          )}
                          <tr>
                            <td style={phoneLabel}>
                              {cell.label}
                              {cell.manual && <span style={{ color: "#8a6d00" }}> ✎</span>}
                            </td>
                            {(["M", "F", "Total"] as const).map((sex) => {
                              const editable = Boolean(cell.manual) && Boolean(onExtraChange) && sex !== "Total" && !isGrand;
                              return (
                                <td
                                  key={sex}
                                  style={{ ...phoneCell, fontWeight: sex === "Total" || isGrand ? 700 : 400 }}
                                >
                                  {editable && cell.manual ? (
                                    <EditableCount
                                      value={perSex[sex][i].value}
                                      label={`${cell.label}, ${grade}, ${sex === "M" ? "male" : "female"}`}
                                      onChange={(next) =>
                                        onExtraChange?.(
                                          grade,
                                          sex,
                                          cell.manual === "atRisk" ? { atRisk: next } : { ips: next },
                                        )
                                      }
                                    />
                                  ) : (
                                    perSex[sex][i].value
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
        </div>
      </div>

      <div className="hidden md:block overflow-x-auto" style={{ marginTop: 14 }}>
        <table style={{ width: "100%", minWidth: 1460, borderCollapse: "collapse", fontSize: 10.5 }}>
          <thead>
            <tr>
              <th rowSpan={4} style={{ ...th, width: 165 }}>Number of School Children by Grade Level</th>
              <th rowSpan={4} style={{ ...th, width: 44 }}>Sex</th>
              <th colSpan={10} style={th}>No. of Primary Targets</th>
              <th colSpan={8} style={th}>No. of Secondary Targets</th>
            </tr>
            <tr>
              <th colSpan={10} style={th}>Nutritional Status at Start/End of Feeding*</th>
              {FORM2_SECONDARY.map((label) => (
                <th key={label} rowSpan={3} style={{ ...th, width: label.startsWith("Date") ? 92 : 110, fontSize: 8 }}>
                  {label}
                  {(label.includes("at risk") || label.includes("Indigenous")) && (
                    <span title="Typed into the Summary" style={{ color: "#8a6d00" }}> ✎</span>
                  )}
                </th>
              ))}
            </tr>
            <tr>
              <th colSpan={5} style={th}>WEIGHT</th>
              <th colSpan={5} style={th}>HEIGHT</th>
            </tr>
            <tr>
              {[...WEIGHT_COLUMNS, ...HEIGHT_COLUMNS].map((h, i) => (
                <th key={`${h}${i}`} style={{ ...th, fontSize: 8, width: i === 4 || i === 9 ? 46 : 58 }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => {
              const isGrand = row.grade === "GRAND TOTAL";
              const isTotal = row.sex === "Total";
              const previous = rows[idx - 1];
              const first = !isGrand && (!previous || previous.grade !== row.grade);
              return (
                <tr
                  key={`${row.grade}-${row.sex}`}
                  style={{
                    background: isGrand ? "#eaf0e6" : isTotal ? "#f4f6f1" : "#fffdf8",
                    borderTop: isGrand && idx === rows.findIndex((r) => r.grade === "GRAND TOTAL")
                      ? "2px solid #6b6b6b"
                      : undefined,
                    fontWeight: isGrand ? 700 : undefined,
                  }}
                >
                  {first && (
                    <td
                      rowSpan={3}
                      style={{ ...td, textAlign: "left", fontWeight: 600, background: "#f7f7f3", verticalAlign: "top" }}
                    >
                      {row.grade}
                    </td>
                  )}
                  {isGrand && idx === rows.findIndex((r) => r.grade === "GRAND TOTAL") && (
                    <td rowSpan={3} style={{ ...td, textAlign: "left", fontWeight: 700, background: "#eaf0e6", verticalAlign: "middle" }}>
                      GRAND TOTAL
                    </td>
                  )}
                  <td style={{ ...td, fontWeight: isTotal || isGrand ? 700 : 500 }}>{row.sex}</td>
                  {cells(row)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {unclassified > 0 && (
        <p style={{ fontSize: 9, lineHeight: 1.5, color: "#5c4b13", background: "#fff9dc", border: "1px solid #e4d79a", borderRadius: 3, padding: "5px 8px", marginTop: 10 }}>
          {unclassified} learner{unclassified === 1 ? "" : "s"} in this period {unclassified === 1 ? "has" : "have"} no
          WHO 5–19 status — a record still missing a weight, height or date of birth. The Weight and Height Totals count
          {unclassified === 1 ? " that learner" : " them"}; the status columns do not.
        </p>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 36, marginTop: 26, fontSize: 10.5 }}>
        {[
          { role: "Prepared by:", name: uppercasePersonName(school.focalPerson), title: "SBFP DepEd Focal" },
          { role: "Approved by:", name: uppercasePersonName(school.principal), title: "School Head / Principal" },
        ].map((sig) => (
          <div key={sig.role}>
            <div style={{ fontWeight: 700 }}>{sig.role}</div>
            <div style={{ borderBottom: "1px solid #333", height: 32 }} />
            <div style={{ textAlign: "center", fontWeight: 600 }}>{sig.name || "\u00A0"}</div>
            <div style={{ textAlign: "center", color: "#444" }}>{sig.title}</div>
          </div>
        ))}
      </div>

      <p style={{ fontSize: 9, lineHeight: 1.5, color: "#333", marginTop: 20 }}>{FORM2_NOTE}</p>
      <p style={{ fontSize: 8.5, color: "#666", marginTop: 4 }}>
        Generated from {cohort === "SPED" ? "the School Portal" : "the SBFP Summary"} · {period} period · School Year {formatSchoolYear(sy)}
      </p>
    </div>
  );
}

/**
 * The read-only view of one learner, opened from the Division Office's Student
 * Records. It mirrors the Edit Student form — the student information, the
 * measurements, the classification and the yes/no block — but shows the saved
 * values, so a click on a row answers "who is this?" before anyone changes it.
 *
 * Keyboard: Escape closes, Tab stays inside the dialog, and focus returns to
 * the row that opened it. Clicking the dimmed backdrop closes too.
 *
 * Save and delete are not done here: Edit opens the form, and Delete opens the
 * shared confirmation, so a record never disappears on one click.
 */
import { useEffect, useId, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { attentionReasons } from "@/lib/sbfp-attention";
import { formatDateMDY, MISSING_BIRTH_DATE_NOTE } from "@/lib/sbfp-domain";
import type { DataReview, Student } from "@/lib/sbfp-domain";

export interface ViewPalette {
  surface: string;
  surface2: string;
  border: string;
  text: string;
  sub: string;
  dim: string;
  accent: string;
  accentBg: string;
  accentText: string;
  danger: string;
  warning: string;
  period: Record<string, string>;
  bmi: Record<string, string>;
  hfa: Record<string, string>;
  font?: string;
}

export interface ViewStudentDialogProps {
  /** The record to show. `null` keeps the dialog closed. */
  student: Student | null;
  /** The school the record belongs to, printed under the title. */
  schoolName: string;
  palette: ViewPalette;
  onClose: () => void;
  onEdit: (student: Student) => void;
  onDelete: (student: Student) => void;
  /** Save the Division Office's correct / not-correct answer for a flagged row. */
  onReview?: (choice: DataReview) => void;
  /** True while the answer is being saved. */
  reviewBusy?: boolean;
  /** A refusal from the review save, shown inside the dialog. */
  reviewError?: string;
}

export function ViewStudentDialog({
  student,
  schoolName,
  palette: p,
  onClose,
  onEdit,
  onDelete,
  onReview,
  reviewBusy = false,
  reviewError = "",
}: ViewStudentDialogProps) {
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  /** The open learner's id: a review change must not move focus back to Close. */
  const openId = student?.id ?? null;

  useEffect(() => {
    if (!openId) return;
    openerRef.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
      openerRef.current?.focus?.();
    };
  }, [openId]);

  if (!student) return null;

  const reasons = attentionReasons(student);
  const choice = student.dataReview ?? "";

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = cardRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const label: CSSProperties = {
    display: "block",
    fontSize: 9,
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    fontWeight: 600,
    color: p.dim,
    marginBottom: 6,
  };
  const value: CSSProperties = {
    display: "flex",
    alignItems: "center",
    minHeight: 37,
    padding: "8px 11px",
    fontSize: 13,
    lineHeight: 1.4,
    color: p.text,
    background: p.surface2,
    border: `1px solid ${p.border}`,
    borderRadius: 6,
    overflowWrap: "anywhere",
  };

  const field = (text: string, name: string, span = "", attention = false) => (
    <div className={span} key={name}>
      <span style={{ ...label, ...(attention ? { color: p.warning } : null) }}>{name}</span>
      <div
        style={
          attention
            ? {
                ...value,
                color: p.warning,
                background: `${p.warning}14`,
                border: `1px solid ${p.warning}`,
                fontWeight: 600,
              }
            : value
        }
        title={attention ? MISSING_BIRTH_DATE_NOTE : undefined}
      >
        {text || "—"}
      </div>
    </div>
  );

  const section = (title: string, children: ReactNode) => (
    <section
      style={{
        border: `1px solid ${p.border}`,
        background: p.surface,
        borderRadius: 10,
        padding: "16px 18px",
      }}
    >
      <div style={{ ...label, marginBottom: 14 }}>{title}</div>
      {children}
    </section>
  );

  const tag = (text: string, colour: string) => (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        fontSize: 11.5,
        fontWeight: 600,
        padding: "4px 10px",
        borderRadius: 999,
        color: colour,
        background: colour + "1f",
        border: `1px solid ${colour}55`,
      }}
    >
      {text}
    </span>
  );

  /** A yes/no pair with the saved answer filled in. */
  const answer = (name: string, text: string, span = "") => (
    <div className={span} key={name}>
      <span style={label}>{name}</span>
      <div className="flex gap-1.5">
        {(["Yes", "No"] as const).map(choice => {
          const chosen = text === choice;
          const colour = choice === "Yes" ? p.accent : p.danger;
          return (
            <span
              key={choice}
              className="flex-1 text-center"
              style={{
                fontSize: 12.5,
                fontWeight: chosen ? 600 : 500,
                padding: "8px 6px",
                borderRadius: 6,
                color: chosen ? colour : p.dim,
                background: chosen ? colour + "1a" : "transparent",
                border: `1px solid ${chosen ? colour + "55" : p.border}`,
                opacity: chosen ? 1 : 0.55,
              }}
            >
              {choice}
            </span>
          );
        })}
        {text !== "Yes" && text !== "No" ? (
          <span style={{ alignSelf: "center", fontSize: 11, color: p.dim }}>Not recorded</span>
        ) : null}
      </div>
    </div>
  );

  const sex = student.sex === "M" ? "Male" : student.sex === "F" ? "Female" : "";
  const bmiColour = student.bmiStatus ? p.bmi[student.bmiStatus] ?? p.dim : p.dim;
  const hfaColour = student.hfaStatus ? p.hfa[student.hfaStatus] ?? p.dim : p.dim;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 12,
        background: "rgba(6, 8, 10, 0.62)",
        backdropFilter: "blur(2px)",
      }}
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        style={{
          width: "100%",
          maxWidth: 1120,
          maxHeight: "calc(100vh - 24px)",
          overflowY: "auto",
          background: p.surface,
          border: `1px solid ${p.border}`,
          borderRadius: 14,
          padding: "20px 22px",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.4)",
          fontFamily: p.font,
          color: p.text,
        }}
      >
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 id={titleId} style={{ fontSize: 17, fontWeight: 600, color: p.text }}>
              View Student
            </h2>
            <p style={{ fontSize: 12, marginTop: 3, color: p.sub }}>{schoolName}</p>
          </div>
          <div className="flex items-center gap-2">
            {student.period ? tag(student.period, p.period[student.period] ?? p.accent) : null}
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close the student view"
              style={{
                width: 30,
                height: 30,
                display: "grid",
                placeItems: "center",
                borderRadius: 6,
                border: `1px solid ${p.border}`,
                background: p.surface2,
                color: p.sub,
                fontSize: 14,
                cursor: "pointer",
              }}
            >
              ✕
            </button>
          </div>
        </div>

        {(reasons.length > 0 || choice) && onReview && (
          <div
            style={{
              marginTop: 16,
              border: `1px solid ${choice === "correct" ? p.accent + "88" : choice === "not_correct" ? p.danger + "88" : p.warning + "88"}`,
              borderLeft: `3px solid ${choice === "correct" ? p.accent : choice === "not_correct" ? p.danger : p.warning}`,
              background: choice === "correct" ? `${p.accent}10` : choice === "not_correct" ? `${p.danger}12` : `${p.warning}12`,
              borderRadius: 8,
              padding: "11px 13px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ minWidth: 0, flex: "1 1 280px" }}>
              <div
                style={{
                  fontSize: 10,
                  letterSpacing: "0.12em",
                  textTransform: "uppercase",
                  fontWeight: 700,
                  color: choice === "correct" ? p.accent : choice === "not_correct" ? p.danger : p.warning,
                }}
              >
                {choice === "correct"
                  ? "Data checked — correct"
                  : choice === "not_correct"
                    ? "Data marked not correct"
                    : "Needs attention"}
              </div>
              {reasons.length > 0 && (
                <div style={{ fontSize: 12, marginTop: 4, lineHeight: 1.5, color: p.sub }}>
                  {reasons.join(" ")}
                </div>
              )}
              {reviewError && (
                <div role="alert" style={{ fontSize: 12, marginTop: 6, color: p.danger }}>
                  {reviewError}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Is the data correct?">
              <button
                type="button"
                aria-disabled={reviewBusy}
                aria-pressed={choice === "correct"}
                onClick={() => { if (!reviewBusy) onReview("correct"); }}
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  padding: "7px 12px",
                  borderRadius: 6,
                  cursor: reviewBusy ? "wait" : "pointer",
                  opacity: reviewBusy ? 0.6 : 1,
                  border: `1px solid ${p.accent}${choice === "correct" ? "" : "66"}`,
                  background: choice === "correct" ? p.accent : "transparent",
                  color: choice === "correct" ? p.accentText : p.accent,
                }}
              >
                Correct
              </button>
              <button
                type="button"
                aria-disabled={reviewBusy}
                aria-pressed={choice === "not_correct"}
                onClick={() => { if (!reviewBusy) onReview("not_correct"); }}
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  padding: "7px 12px",
                  borderRadius: 6,
                  cursor: reviewBusy ? "wait" : "pointer",
                  opacity: reviewBusy ? 0.6 : 1,
                  border: `1px solid ${p.danger}${choice === "not_correct" ? "" : "66"}`,
                  background: choice === "not_correct" ? `${p.danger}22` : "transparent",
                  color: p.danger,
                }}
              >
                Not correct
              </button>
              {choice && (
                <button
                  type="button"
                  aria-disabled={reviewBusy}
                  onClick={() => { if (!reviewBusy) onReview(""); }}
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    padding: "7px 10px",
                    borderRadius: 6,
                    cursor: reviewBusy ? "wait" : "pointer",
                    opacity: reviewBusy ? 0.6 : 1,
                    border: `1px solid ${p.border}`,
                    background: "transparent",
                    color: p.sub,
                  }}
                >
                  Clear check
                </button>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] gap-4" style={{ marginTop: 18 }}>
          <div className="flex flex-col gap-4">
            {section(
              "Student Information",
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {field(student.name, "Full name", "col-span-2 sm:col-span-3")}
                {field(sex, "Sex")}
                {field(student.gradeLevel, "Grade level")}
                {field(student.section, "Section")}
                {field(formatDateMDY(student.dateOfBirth), "Date of birth", "", !student.dateOfBirth && choice !== "correct")}
                {field(formatDateMDY(student.dateOfWeighing), "Date of weighing")}
                {field(student.sy, "School year")}
                {field(student.ageYears, "Age — years")}
                {field(student.ageMonths, "Age — months")}
              </div>,
            )}

            {section(
              "Anthropometric Measurements",
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {field(student.weight, "Weight (kg)")}
                {field(student.height, "Height (cm)")}
                {field(student.bmi, "BMI")}
                <div />
                <div>
                  <span style={label}>BMI status</span>
                  <div style={value}>
                    {student.bmiStatus ? tag(student.bmiStatus, bmiColour) : "—"}
                  </div>
                </div>
                <div>
                  <span style={label}>HFA status</span>
                  <div style={value}>
                    {student.hfaStatus ? tag(student.hfaStatus, hfaColour) : "—"}
                  </div>
                </div>
              </div>,
            )}
          </div>

          <div className="flex flex-col gap-4">
            {section(
              "Beneficiary Classification",
              <div className="flex gap-1.5">
                {(["Primary", "Secondary"] as const).map(choice => {
                  const chosen = student.classificationOfBeneficiary === choice;
                  return (
                    <span
                      key={choice}
                      className="flex-1 text-center"
                      style={{
                        fontSize: 13,
                        fontWeight: chosen ? 600 : 500,
                        padding: "9px 8px",
                        borderRadius: 6,
                        color: chosen ? p.accent : p.dim,
                        background: chosen ? p.accentBg : "transparent",
                        border: `1px solid ${chosen ? p.accent + "55" : p.border}`,
                        opacity: chosen ? 1 : 0.55,
                      }}
                    >
                      {choice}
                    </span>
                  );
                })}
              </div>,
            )}

            {section(
              "Additional Information",
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {answer("Pregnant?", student.pregnant)}
                {answer("With 0–1 year old children?", student.hasYoungChildren)}
                {answer("Dewormed?", student.dewormed)}
                {answer("Parent's consent for milk?", student.parentConsentMilk)}
                {answer("Participation in 4Ps?", student.fourPs)}
                {answer("Beneficiary of SBFP in previous years?", student.sbfpPreviousYears)}
              </div>,
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 18 }}>
          <button
            type="button"
            onClick={() => onEdit(student)}
            style={{
              fontSize: 13,
              fontWeight: 600,
              padding: "9px 16px",
              borderRadius: 6,
              border: `1px solid ${p.accent}`,
              background: p.accent,
              color: p.accentText,
              cursor: "pointer",
            }}
          >
            Edit student
          </button>
          <button
            type="button"
            onClick={() => onDelete(student)}
            style={{
              fontSize: 13,
              fontWeight: 600,
              padding: "9px 16px",
              borderRadius: 6,
              border: `1px solid ${p.danger}66`,
              background: "transparent",
              color: p.danger,
              cursor: "pointer",
            }}
          >
            Delete record
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto"
            style={{
              fontSize: 13,
              fontWeight: 500,
              padding: "9px 16px",
              borderRadius: 6,
              border: `1px solid ${p.border}`,
              background: p.surface2,
              color: p.sub,
              cursor: "pointer",
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

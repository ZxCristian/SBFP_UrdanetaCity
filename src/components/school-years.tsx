/**
 * School Years — the Division Office's year archive.
 *
 * The active year is the one every dashboard, table and teacher form works in.
 * Starting a new year closes it, keeps its learner records and feedback in the
 * archive, and resets the live school information (teacher accounts carry over).
 * The page reads a past year's rows by their `sy` stamp and can export any
 * school's Form 1A and Form 2 from the year's own form header and manual Form 2
 * counts. Archived years older than the five-year retention window are removed
 * automatically when a new year starts.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  fetchArchivedSchoolRecords,
  fetchSchoolYearArchive,
  fetchSchoolYears,
  startSchoolYear,
} from "@/lib/sbfp-api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ARCHIVE_RETENTION_YEARS, formatSchoolYear, nextSchoolYear, retentionCutoff, schoolYearProblem } from "@/lib/sbfp-years";
import type { ArchivedSchoolYear, SchoolYearSummary } from "@/lib/sbfp-years";
import {
  BMI_STATUSES,
  HFA_STATUSES,
  calcBMI,
  classifyBMI,
  classifyHFA,
  computeAge,
  getGrades,
  isSpedSchool,
  tallyRecords,
  type GradeLevel,
  type Period,
  type School,
  type Student,
  type SummaryExtra,
  type SummaryMatrixRow,
} from "@/lib/sbfp-domain";
import type { TC } from "@/sbfp-app";

const font = "'Outfit', sans-serif";
const mono = "'JetBrains Mono', monospace";

const fmt = (iso: string) => {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "—";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[Number(m[2]) - 1] ?? m[2]} ${m[3]}, ${m[1]}`;
};

/**
 * The archived year's Form 2 rows. This mirrors the live Summary Table: WHO
 * statuses are classified from the measurements when an older row has none,
 * and the SPED school's grades are folded together in the archive's all-school
 * view. The manual at-risk / IP figures come from the archived extras, not
 * from today's year.
 */
function archivedSummaryRows(
  school: School,
  rows: Student[],
  period: Period,
  extras: SummaryExtra[],
): SummaryMatrixRow[] {
  const isSpedGrade = (grade: string) => grade.startsWith("SPED");
  const allGrades = getGrades(school);
  const mergeSped = isSpedSchool(school);
  const grades = mergeSped ? allGrades.filter((grade) => !isSpedGrade(grade)) : allGrades;
  const inGrade = (grade: string, rowGrade: GradeLevel) =>
    mergeSped ? grade.replace(/^SPED /, "") === rowGrade : grade === rowGrade;

  const classified = rows.map((student) => {
    // The saved age fields win; an older record without them is read from its
    // two dates, months included, so a learner under five lands in the WHO
    // 0–60 month table instead of the five-year row.
    const age = student.ageYears
      ? { years: student.ageYears, months: student.ageMonths }
      : computeAge(student.dateOfBirth, student.dateOfWeighing);
    return {
      ...student,
      bmiStatus:
        student.bmiStatus ||
        classifyBMI(
          student.bmi || calcBMI(student.weight, student.height),
          age.years,
          student.sex,
          age.months,
        ),
      hfaStatus:
        student.hfaStatus ||
        classifyHFA(student.height, age.years, student.sex, age.months),
    };
  });

  const extraMap = new Map<string, { atRisk: number; ips: number }>();
  for (const extra of extras) {
    if (extra.schoolId !== school.id || extra.period !== period) continue;
    extraMap.set(`${extra.grade}|${extra.sex}`, {
      atRisk: extra.atRisk,
      ips: extra.ips,
    });
  }
  const extraFor = (grade: GradeLevel, sex: "M" | "F", field: "atRisk" | "ips") => {
    const keys = mergeSped && !isSpedGrade(grade) ? [grade, `SPED ${grade}`] : [grade];
    return keys.reduce(
      (sum, key) => sum + (extraMap.get(`${key}|${sex}`)?.[field] ?? 0),
      0,
    );
  };
  const manual = (
    grade: GradeLevel | null,
    sex: "M" | "F" | "Total",
    field: "atRisk" | "ips",
  ): number => {
    if (grade === null) {
      return grades.reduce((sum, rowGrade) => sum + manual(rowGrade, sex, field), 0);
    }
    if (sex === "Total") return manual(grade, "M", field) + manual(grade, "F", field);
    return extraFor(grade, sex, field);
  };

  const perGrade = (grade: GradeLevel | null, label: string): SummaryMatrixRow[] =>
    (["M", "F", "Total"] as const).map((sexLabel) => {
      const sex = sexLabel === "Total" ? null : sexLabel;
      const counts = tallyRecords(classified, grade, sex, inGrade);
      return {
        grade: label,
        sex: sexLabel,
        bmi: counts.bmi,
        hfa: counts.hfa,
        bmiUnclassified: counts.bmiUnclassified,
        hfaUnclassified: counts.hfaUnclassified,
        pregnantYoung: counts.pregnantYoung,
        dewormed: counts.dewormed,
        fourPs: counts.fourPs,
        sbfp: counts.sbfp,
        atRisk: manual(grade, sexLabel, "atRisk"),
        ips: manual(grade, sexLabel, "ips"),
      };
    });

  return [
    ...grades.flatMap((grade) => perGrade(grade, grade)),
    ...perGrade(null, "GRAND TOTAL"),
  ];
}

function Stat({ label, value, accent, t }: { label: string; value: number; accent?: boolean; t: TC }) {
  return (
    <div style={{ border: `1px solid ${t.border}`, background: t.surface }} className="p-4">
      <div className="text-[9px] tracking-widest uppercase" style={{ color: t.dim }}>{label}</div>
      <div
        className="text-xl font-semibold mt-1"
        style={{ fontFamily: mono, color: accent ? t.accent : t.text }}
      >
        {value.toLocaleString()}
      </div>
    </div>
  );
}

function Pill({ label, color }: { label: string; color: string }) {
  return (
    <span
      className="text-[9px] px-1.5 py-0.5 rounded-sm whitespace-nowrap"
      style={{ background: color + "20", color, border: `1px solid ${color}40` }}
    >
      {label}
    </span>
  );
}

function FilterButton({
  label,
  active,
  onClick,
  t,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  t: TC;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="px-2.5 py-1 text-[10px] rounded-sm cursor-pointer border transition-colors"
      style={
        active
          ? { background: t.accentBg, color: t.accent, borderColor: t.accent + "40" }
          : { background: t.surface, color: t.dim, borderColor: t.border }
      }
    >
      {label}
    </button>
  );
}

/**
 * One archived-year export button.
 *
 * Only the period lock uses `disabled`: a natively disabled button cannot say
 * why a click did nothing. A busy button reads "Exporting…"; while another
 * export holds the lock every button dims and announces `aria-disabled` but
 * stays clickable, so the caller can report the refusal.
 */
function ExportButton({
  t,
  tone,
  busy,
  locked,
  disabled,
  onClick,
  label,
  titles,
}: {
  t: TC;
  tone: "accent" | "blue";
  busy: boolean;
  locked: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  titles: { idle: string; busy: string; locked: string; disabled?: string };
}) {
  const color = tone === "accent" ? t.accent : t.blue;
  const background = tone === "accent" ? t.accentBg : t.blue + "14";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy || undefined}
      aria-disabled={(disabled || locked) || undefined}
      className="px-2.5 py-1 text-[10px] rounded-sm border"
      style={
        disabled || locked
          ? { color: t.faint, borderColor: t.border, background: t.surface2, cursor: "not-allowed" }
          : { color, borderColor: color + "40", background, cursor: busy ? "progress" : "pointer" }
      }
      title={disabled ? titles.disabled : busy ? titles.busy : locked ? titles.locked : titles.idle}
    >
      {busy ? "Exporting…" : label}
    </button>
  );
}

/**
 * One school's learners, opened from the archive table.
 *
 * A modal instead of a table that expanded below the fold: the list is read on
 * its own, scrolls inside the dialog, and never grows the page. It shows every
 * feeding period and learner type for the school by default, with filters for
 * the SPED center's two cohorts.
 */
function LearnersDialog({
  t,
  school,
  sy,
  rows,
  loading,
  error,
  onClose,
}: {
  t: TC;
  school: School;
  sy: string;
  rows: Student[];
  loading: boolean;
  error: string;
  onClose: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [periodFilter, setPeriodFilter] = useState<Period | "All">("All");
  const [cohortFilter, setCohortFilter] = useState<"All" | "SPED" | "Regular">("All");
  /** Only Urdaneta I Central School (the SPED center) encodes a SPED cohort. */
  const hasCohortFilter = isSpedSchool(school);

  const filteredRows = useMemo(
    () =>
      rows.filter((row) => {
        if (periodFilter !== "All" && row.period !== periodFilter) return false;
        if (!hasCohortFilter || cohortFilter === "All") return true;
        const isSped = row.gradeLevel.startsWith("SPED");
        return cohortFilter === "SPED" ? isSped : !isSped;
      }),
    [rows, periodFilter, cohortFilter, hasCohortFilter],
  );

  const learnerCount = useMemo(
    () =>
      // Same identity the archived stats use: name + birth date + sex.
      new Set(filteredRows.map((row) => `${row.name}|${row.dateOfBirth}|${row.sex}`)).size,
    [filteredRows],
  );

  const filterLabel = [
    periodFilter === "All" ? "all feeding periods" : periodFilter,
    ...(hasCohortFilter && cohortFilter !== "All" ? [cohortFilter] : []),
  ].join(" · ");

  const resetFilters = () => {
    setPeriodFilter("All");
    setCohortFilter("All");
  };

  useEffect(() => {
    openerRef.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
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

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      openerRef.current?.focus?.();
    };
  }, []);

  const th: CSSProperties = {
    position: "sticky",
    top: 0,
    zIndex: 1,
    background: t.surfaceDeep,
    borderBottom: `1px solid ${t.border}`,
    padding: "9px 12px",
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 70,
        display: "grid",
        placeItems: "center",
        padding: 12,
        background: "rgba(4, 8, 6, 0.68)",
        backdropFilter: "blur(3px)",
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        style={{
          width: "100%",
          maxWidth: 1040,
          maxHeight: "min(90dvh, 900px)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          background: t.surface,
          border: `1px solid ${t.border}`,
          borderRadius: 14,
          boxShadow: "0 28px 80px rgba(0,0,0,0.5)",
          fontFamily: font,
          color: t.text,
        }}
      >
        <header
          className="flex items-start gap-3 px-4 sm:px-5 py-4"
          style={{ borderBottom: `1px solid ${t.border}`, flexShrink: 0 }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 34,
              height: 34,
              flex: "none",
              display: "grid",
              placeItems: "center",
              borderRadius: 7,
              background: t.accentBg,
              color: t.accent,
              fontSize: 16,
              fontWeight: 700,
              fontFamily: mono,
            }}
          >
            {loading ? "…" : learnerCount.toLocaleString()}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] tracking-widest uppercase" style={{ color: t.accent }}>
              Learners · SY {formatSchoolYear(sy)}
            </div>
            <h2 id={titleId} className="text-base font-semibold mt-0.5" style={{ color: t.text }}>
              {school.name}
            </h2>
            <p id={descriptionId} className="text-[11px] mt-1" style={{ color: t.dim }}>
              {loading
                ? `Loading ${school.name}'s learners…`
                : `${learnerCount.toLocaleString()} learner${learnerCount === 1 ? "" : "s"} · ${filteredRows.length.toLocaleString()} period record${filteredRows.length === 1 ? "" : "s"} · ${filterLabel}`}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close learners"
            onClick={onClose}
            className="text-sm px-2 py-1 rounded-sm cursor-pointer"
            style={{ color: t.dim, background: "transparent", border: "none" }}
          >
            ✕
          </button>
        </header>

        <div
          className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 sm:px-5 py-3"
          style={{ borderBottom: `1px solid ${t.border}`, flexShrink: 0 }}
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[9px] tracking-widest uppercase mr-1" style={{ color: t.dim }}>
              Period
            </span>
            {(["All", "Baseline", "Midline", "Endline"] as const).map((p) => (
              <FilterButton
                key={p}
                label={p}
                active={periodFilter === p}
                onClick={() => setPeriodFilter(p)}
                t={t}
              />
            ))}
          </div>
          {hasCohortFilter && (
            <div className="flex items-center gap-1.5 flex-wrap sm:ml-auto">
              <span className="text-[9px] tracking-widest uppercase mr-1" style={{ color: t.dim }}>
                Learner type
              </span>
              {(["All", "SPED", "Regular"] as const).map((c) => (
                <FilterButton
                  key={c}
                  label={c}
                  active={cohortFilter === c}
                  onClick={() => setCohortFilter(c)}
                  t={t}
                />
              ))}
            </div>
          )}
        </div>

        <div className="overflow-auto" style={{ flex: "1 1 auto", minHeight: 0 }}>
          {error ? (
            <div className="p-5">
              <div
                className="p-4"
                style={{ border: `1px solid ${t.danger}40`, background: t.danger + "14" }}
              >
                <p className="text-xs leading-relaxed" style={{ color: t.danger }}>{error}</p>
              </div>
            </div>
          ) : loading ? (
            <p className="p-8 text-center text-xs" style={{ color: t.dim }}>
              Loading {school.name}&apos;s learners…
            </p>
          ) : rows.length === 0 ? (
            <p className="p-8 text-center text-xs" style={{ color: t.dim }}>
              No learner records were encoded for this school this year.
            </p>
          ) : filteredRows.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-xs" style={{ color: t.dim }}>
                No learners match this filter.
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="mt-3 px-3 py-1.5 text-[10px] rounded-sm cursor-pointer border"
                style={{ color: t.accent, borderColor: t.accent + "40", background: t.accentBg }}
              >
                Show all learners
              </button>
            </div>
          ) : (
            <div>
              <table className="w-full text-xs min-w-[680px]">
                <thead>
                  <tr>
                    {["Learner", "Grade", "Sex", "Period", "BMI", "HFA", "Status"].map((h) => (
                      <th
                        key={h}
                        className={`text-[8px] tracking-widest uppercase ${h === "Learner" ? "text-left" : "text-center"}`}
                        style={{ ...th, color: t.dim }}
                        scope="col"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((r) => (
                    <tr key={r.id} style={{ borderBottom: `1px solid ${t.surfaceDeep}` }}>
                      <td className="px-3 py-2" style={{ color: t.text }}>{r.name || "—"}</td>
                      <td className="px-3 py-2 text-center" style={{ color: t.sub }}>{r.gradeLevel || "—"}</td>
                      <td className="px-3 py-2 text-center" style={{ color: t.sub }}>{r.sex || "—"}</td>
                      <td className="px-3 py-2 text-center" style={{ color: t.period[r.period] ?? t.sub }}>{r.period}</td>
                      <td className="px-3 py-2 text-center" style={{ fontFamily: mono, color: t.sub }}>{r.bmi || "—"}</td>
                      <td className="px-3 py-2 text-center" style={{ fontFamily: mono, color: t.sub }}>{r.hfaStatus || "—"}</td>
                      <td className="px-3 py-2 text-center" style={{ color: t.sub }}>{r.nutritionalStatus || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function SchoolYears({
  theme: t,
  schools,
  activeSy,
  onChanged,
}: {
  theme: TC;
  schools: School[];
  activeSy: string;
  onChanged: () => void;
}) {
  const [years, setYears] = useState<SchoolYearSummary[] | null>(null);
  const [listError, setListError] = useState("");
  const [openSy, setOpenSy] = useState<string | null>(null);
  const [archive, setArchive] = useState<ArchivedSchoolYear | null>(null);
  const [loadingArchive, setLoadingArchive] = useState(false);
  const [period, setPeriod] = useState<Period | "All">("All");
  const [schoolFocus, setSchoolFocus] = useState<string | null>(null);
  /** The focused school's rows, fetched on demand — never the whole district. */
  const [focusRecords, setFocusRecords] = useState<Student[]>([]);
  const [focusLoading, setFocusLoading] = useState(false);
  const [focusError, setFocusError] = useState("");
  const recordsCache = useRef(new Map<string, Student[]>());
  const [showStart, setShowStart] = useState(false);
  const [nextSy, setNextSy] = useState(() => nextSchoolYear(activeSy));
  const [starting, setStarting] = useState(false);
  /** The final confirmation before a year is closed — this is not undoable. */
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  /** The archive export currently being built; `exportLock` is its synchronous copy. */
  const [exporting, setExporting] = useState<{
    schoolId: string;
    form: "form1" | "form2";
    label: string;
  } | null>(null);
  const exportLock = useRef(false);
  /** Why a click did nothing, when another export already held the lock. */
  const [exportNote, setExportNote] = useState("");

  const loadYears = async () => {
    try {
      const result = await fetchSchoolYears();
      setYears(result.years);
      setListError("");
    } catch (err) {
      setListError(err instanceof Error ? err.message : "The school years could not be loaded.");
    }
  };

  useEffect(() => {
    void loadYears();
  }, []);

  useEffect(() => {
    setNextSy(nextSchoolYear(activeSy));
  }, [activeSy]);

  const openYear = async (sy: string) => {
    setOpenSy(sy);
    setArchive(null);
    setSchoolFocus(null);
    setFocusRecords([]);
    setFocusError("");
    recordsCache.current.clear();
    setPeriod("All");
    setError("");
    setLoadingArchive(true);
    try {
      const result = await fetchSchoolYearArchive({ data: { sy } });
      if (result.ok) setArchive(result.archive);
      else setError(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That year's archive could not be opened.");
    } finally {
      setLoadingArchive(false);
    }
  };

  /** One school's rows, cached for the open year so exports do not reload them. */
  const recordsFor = async (sy: string, schoolId: string) => {
    const key = `${sy}:${schoolId}`;
    const cached = recordsCache.current.get(key);
    if (cached) return cached;
    const result = await fetchArchivedSchoolRecords({ data: { sy, schoolId } });
    if (!result.ok) throw new Error(result.message);
    recordsCache.current.set(key, result.records);
    return result.records;
  };

  useEffect(() => {
    if (!openSy || !schoolFocus) {
      setFocusRecords([]);
      setFocusLoading(false);
      setFocusError("");
      return;
    }
    let cancelled = false;
    setFocusLoading(true);
    setFocusError("");
    setFocusRecords([]);
    void recordsFor(openSy, schoolFocus)
      .then((rows) => {
        if (!cancelled) setFocusRecords(rows);
      })
      .catch((err) => {
        if (!cancelled) setFocusError(err instanceof Error ? err.message : "That school's rows could not be loaded.");
      })
      .finally(() => {
        if (!cancelled) setFocusLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [openSy, schoolFocus]);

  const startYear = async () => {
    setError("");
    setNotice("");
    const problem = schoolYearProblem(nextSy);
    if (problem) {
      setError(problem);
      return;
    }
    setStarting(true);
    try {
      const result = await startSchoolYear({ data: { sy: nextSy.trim() } });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setShowStart(false);
      setConfirming(false);
      setOpenSy(null);
      setArchive(null);
      setSchoolFocus(null);
      setNotice(
        `${formatSchoolYear(result.sy)} is now the active school year. ` +
          `${formatSchoolYear(result.closedSy)} is archived and read-only.`,
      );
      await loadYears();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The new school year could not be started.");
    } finally {
      setStarting(false);
    }
  };

  /** The open year's totals — what the confirmation is about to archive. */
  const activeYear = useMemo(() => years?.find((year) => year.active) ?? null, [years]);
  const oldestKept = retentionCutoff(activeSy);

  const archivedLearners = archive?.stats.learners ?? 0;

  const schoolRows = useMemo(() => {
    if (!archive) return [];
    return archive.schoolStats
      .map((stat) => {
        const school = schools.find((entry) => entry.id === stat.schoolId);
        return school
          ? {
              school,
              records: stat.records,
              learners: stat.learners,
              feedback: stat.feedback,
            }
          : null;
      })
      .filter((row): row is NonNullable<typeof row> => row !== null)
      .sort((a, b) => b.learners - a.learners || a.school.name.localeCompare(b.school.name));
  }, [archive, schools]);

  /** Every period for the focused school, so the popup lists all its learners. */
  const learnerRows = useMemo(() => {
    if (!archive || !schoolFocus) return [];
    return [...focusRecords].sort(
      (a, b) =>
        a.gradeLevel.localeCompare(b.gradeLevel) ||
        a.name.localeCompare(b.name) ||
        a.period.localeCompare(b.period),
    );
  }, [archive, focusRecords, schoolFocus]);

  const focusedSchool = schoolFocus ? schools.find((s) => s.id === schoolFocus) ?? null : null;

  const formInfo = (schoolId: string) => {
    if (!archive) return null;
    const school = schools.find((s) => s.id === schoolId);
    const form = archive.profiles[schoolId];
    return {
      id: schoolId,
      name: school?.name ?? schoolId,
      type: school?.type ?? "",
      division: form?.division ?? "Urdaneta City",
      cityMunicipalityBarangay: form?.cityMunicipalityBarangay ?? "",
      schoolIdNumber: form?.schoolIdNumber ?? "",
      spedSchoolIdNumber: form?.spedSchoolIdNumber ?? "",
      principal: form?.principal ?? "",
      focalPerson: form?.focalPerson ?? "",
      dateStartFeeding: form?.dateStartFeeding ?? "",
      lastMileSchool: form?.lastMileSchool ?? "",
    };
  };

  /** Whether this row's button is the export currently being built. */
  const isExporting = (schoolId: string, form: "form1" | "form2") =>
    exporting?.schoolId === schoolId && exporting.form === form;

  /**
   * Run one archive export under a synchronous lock.
   *
   * The ref is claimed before the first await, so a second click in the same
   * tick is refused instead of clearing the first export's state in its own
   * `finally` and flipping the button back to enabled mid-export.
   */
  const runExport = async (
    job: { schoolId: string; form: "form1" | "form2"; label: string },
    build: () => Promise<void>,
  ) => {
    if (exportLock.current) {
      setExportNote("Another export is still being built — wait for it to finish.");
      return;
    }
    exportLock.current = true;
    setExporting(job);
    try {
      await build();
    } catch (err) {
      setError(err instanceof Error ? err.message : `The ${job.label} export could not be built.`);
    } finally {
      exportLock.current = false;
      setExporting(null);
      // The "wait for it to finish" refusal refers to the export that just
      // ended, so it must not outlive it.
      setExportNote("");
    }
  };

  const exportForm1 = async (schoolId: string) => {
    const year = archive;
    if (!year) return;
    await runExport({ schoolId, form: "form1", label: "Form 1A" }, async () => {
      const rows = (await recordsFor(year.sy, schoolId)).filter(
        (r) => period === "All" || r.period === period,
      );
      if (rows.length === 0) {
        setError("That school has no learner records in this period.");
        return;
      }
      const info = formInfo(schoolId);
      if (!info) return;
      const { exportStudentsToExcel } = await import("@/lib/sbfp-export");
      await exportStudentsToExcel(info, rows, period, year.sy);
    });
  };

  const exportForm2 = async (schoolId: string) => {
    const year = archive;
    if (!year) return;
    if (period === "All") {
      setError("Choose Baseline, Midline, or Endline to export Form 2 — it covers one feeding period.");
      return;
    }
    const school = schools.find((s) => s.id === schoolId);
    if (!school) {
      setError("That school is no longer in the school list.");
      return;
    }
    await runExport({ schoolId, form: "form2", label: "Form 2" }, async () => {
      const rows = (await recordsFor(year.sy, schoolId)).filter((r) => r.period === period);
      if (rows.length === 0) {
        setError("That school has no learner records in this period.");
        return;
      }
      const info = formInfo(schoolId);
      if (!info) return;
      const { exportSummaryToExcel } = await import("@/lib/sbfp-export");
      await exportSummaryToExcel({
        school: info,
        period,
        cohort: "All",
        sy: year.sy,
        bmiStatuses: BMI_STATUSES,
        hfaStatuses: HFA_STATUSES,
        rows: archivedSummaryRows(school, rows, period, year.summaryExtras),
      });
    });
  };

  const inp: CSSProperties = {
    background: t.surface2,
    color: t.text,
    border: `1px solid ${t.border}`,
    fontFamily: font,
  };
  const panel: CSSProperties = { border: `1px solid ${t.border}`, background: t.surface };
  const schoolName = (id: string) => schools.find((s) => s.id === id)?.name ?? id;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-lg font-semibold" style={{ color: t.text }}>School Years</h1>
          <p className="text-xs mt-1 max-w-2xl leading-relaxed" style={{ color: t.dim }}>
            {oldestKept && (
              <span className="block mb-1" style={{ color: t.sub }}>
                Retention: keeping {formatSchoolYear(oldestKept)} and newer.
              </span>
            )}
            The archive of every school year. Starting a new year keeps the old one here, read-only,
            and resets the working data for the new one. Only the latest {ARCHIVE_RETENTION_YEARS} school
            years are kept; older archived learner data is deleted automatically.
          </p>
        </div>
        <button
          onClick={() => {
            setShowStart((v) => !v);
            setError("");
            setNotice("");
          }}
          className="px-3 py-1.5 text-xs rounded-sm cursor-pointer font-semibold border transition-colors"
          style={
            showStart
              ? { background: t.surface2, color: t.sub, borderColor: t.border }
              : { background: t.accent, color: t.accentText, borderColor: t.accent }
          }
        >
          {showStart ? "Cancel" : "Start new school year"}
        </button>
      </div>

      {notice && (
        <div className="p-4" style={{ border: `1px solid ${t.accent}40`, background: t.accentBg }}>
          <p className="text-xs leading-relaxed" style={{ color: t.accent }}>{notice}</p>
        </div>
      )}
      {error && (
        <div className="p-4" style={{ border: `1px solid ${t.danger}40`, background: t.danger + "14" }}>
          <p className="text-xs leading-relaxed" style={{ color: t.danger }}>{error}</p>
        </div>
      )}
      {listError && (
        <div className="p-4" style={{ border: `1px solid ${t.danger}40`, background: t.danger + "14" }}>
          <p className="text-xs leading-relaxed" style={{ color: t.danger }}>{listError}</p>
        </div>
      )}

      {showStart && (
        <div className="p-5 flex flex-col gap-4" style={{ border: `1px solid ${t.accent}40`, background: t.surface }}>
          <div>
            <div className="text-[9px] tracking-widest uppercase" style={{ color: t.accent }}>
              Close {formatSchoolYear(activeSy)} and open the next year
            </div>
            <p className="text-xs mt-2 leading-relaxed" style={{ color: t.sub }}>
              This year's learners, feedback and school information move into the archive and become
              read-only. Teacher accounts, passwords and the school list are kept. The new year starts
              with no learner records, no feedback and blank school information, so each school fills
              its form header in again.
            </p>
          </div>
          <label className="flex flex-col gap-1.5 max-w-xs">
            <span className="text-[9px] tracking-widest uppercase" style={{ color: t.dim }}>
              New school year
            </span>
            <input
              value={nextSy}
              onChange={(e) => setNextSy(e.target.value)}
              placeholder="2026-2027"
              className="text-sm px-3 py-2 rounded-sm outline-none"
              style={inp}
            />
          </label>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => {
                // The year field is prefilled and one click used to start it.
                // Show exactly what this closes before anything is written.
                const problem = schoolYearProblem(nextSy);
                if (problem) {
                  setError(problem);
                  return;
                }
                setError("");
                setConfirming(true);
              }}
              disabled={starting}
              className="px-4 py-2 text-xs rounded-sm font-semibold border"
              style={{
                background: starting ? t.surface2 : t.accent,
                color: starting ? t.faint : t.accentText,
                borderColor: t.accent,
                cursor: starting ? "wait" : "pointer",
              }}
            >
              {starting ? "Starting…" : `Start ${formatSchoolYear(nextSy) || "the new year"}`}
            </button>
            <span className="text-[10px]" style={{ color: t.dim }}>
              The current year stays in the archive. Archives older than {ARCHIVE_RETENTION_YEARS} school
              years are removed automatically.
            </span>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        title={`Start ${formatSchoolYear(nextSy) || "the new school year"}?`}
        confirmLabel={`Start ${formatSchoolYear(nextSy) || "the new year"}`}
        cancelLabel="Keep working in this year"
        palette={{
          surface: t.surface,
          surface2: t.surface2,
          border: t.border,
          text: t.text,
          sub: t.sub,
          danger: t.warning,
          dangerSoft: `${t.warning}22`,
          dangerText: t.isDark ? "#0b0b0b" : "#ffffff",
          font,
        }}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void startYear()}
      >
        <div className="flex flex-col gap-2">
          <p>
            <strong style={{ color: t.text }}>{formatSchoolYear(activeSy)}</strong> closes and{" "}
            <strong style={{ color: t.text }}>{formatSchoolYear(nextSy)}</strong> becomes the working year.
          </p>
          <p>
            Into the {formatSchoolYear(activeSy)} archive:{" "}
            <strong style={{ color: t.text }}>
              {(activeYear?.records ?? 0).toLocaleString()} learner record{(activeYear?.records ?? 0) === 1 ? "" : "s"}
            </strong>{" "}
            from {activeYear?.schools ?? 0} school{(activeYear?.schools ?? 0) === 1 ? "" : "s"}, and{" "}
            <strong style={{ color: t.text }}>
              {(activeYear?.feedback ?? 0).toLocaleString()} feedback entr{(activeYear?.feedback ?? 0) === 1 ? "y" : "ies"}
            </strong>.
          </p>
          <p>
            Every school's form header (principal, focal person, school ID) is snapshotted
            and cleared, so each school fills it in again. Teacher accounts, passwords and the
            school list are kept. Archived years older than {ARCHIVE_RETENTION_YEARS} school years
            are deleted automatically; newer archives stay readable and exportable.
          </p>
          {starting && <p style={{ color: t.warning }}>Starting the new year…</p>}
        </div>
      </ConfirmDialog>

      {years === null ? (
        <p className="text-xs" style={{ color: t.dim }}>Loading school years…</p>
      ) : years.length === 0 ? (
        <div className="p-6" style={{ ...panel, borderStyle: "dashed" }}>
          <p className="text-sm" style={{ color: t.sub }}>No school year is set up yet.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {years.map((year) => (
            <article
              key={year.sy}
              style={{
                ...panel,
                borderColor: year.active ? t.accent + "70" : t.border,
                background: year.active ? t.accentBg : t.surface,
              }}
              className="p-5 flex flex-col gap-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[9px] tracking-widest uppercase" style={{ color: t.dim }}>
                    School year
                  </div>
                  <div className="text-xl font-semibold mt-1" style={{ color: t.text, fontFamily: mono }}>
                    {formatSchoolYear(year.sy)}
                  </div>
                </div>
                <Pill
                  label={year.active ? "Active" : "Archived"}
                  color={year.active ? t.accent : t.dim}
                />
              </div>

              <div className="grid grid-cols-3 gap-px" style={{ background: t.border }}>
                {[
                  ["Learners", year.learners],
                  ["Records", year.records],
                  ["Feedback", year.feedback],
                ].map(([label, value]) => (
                  <div key={String(label)} className="p-2.5" style={{ background: t.surface }}>
                    <div className="text-[8px] tracking-widest uppercase" style={{ color: t.dim }}>{label}</div>
                    <div className="text-sm mt-0.5" style={{ fontFamily: mono, color: t.text }}>
                      {Number(value).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[10px]" style={{ color: t.dim }}>
                  {year.active
                    ? `Started ${fmt(year.startedAt)}`
                    : year.closedAt
                      ? `Closed ${fmt(year.closedAt)}`
                      : "Archived"}
                </span>
                <button
                  onClick={() => void openYear(year.sy)}
                  className="px-3 py-1.5 text-[11px] rounded-sm cursor-pointer border transition-colors"
                  style={{ color: t.text, borderColor: t.border, background: t.surface2 }}
                >
                  {openSy === year.sy ? "Reload archive" : year.active ? "View current data" : "Open archive"}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {openSy && (
        <div style={panel} className="p-5 flex flex-col gap-5">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <div className="text-[9px] tracking-widest uppercase" style={{ color: t.dim }}>
                {openSy === activeSy ? "Current year" : "Archived year"} · read-only
              </div>
              <div className="text-lg font-semibold mt-1" style={{ color: t.text }}>
                SY {formatSchoolYear(openSy)}
              </div>
            </div>
            <button
              onClick={() => {
                setOpenSy(null);
                setArchive(null);
                setSchoolFocus(null);
              }}
              className="text-[11px] cursor-pointer"
              style={{ color: t.dim }}
            >
              ✕ close
            </button>
          </div>

          {loadingArchive && <p className="text-xs" style={{ color: t.dim }}>Loading the archive…</p>}

          {archive && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <Stat label="Learners" value={archivedLearners} accent t={t} />
                <Stat label="Period records" value={archive.stats.records} t={t} />
                <Stat label="Schools with data" value={schoolRows.length} t={t} />
                <Stat label="Feedback" value={archive.stats.feedback} t={t} />
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[9px] tracking-widest uppercase" style={{ color: t.dim }}>Period</span>
                {(["All", "Baseline", "Midline", "Endline"] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setPeriod(p)}
                    className="px-3 py-1.5 text-[11px] rounded-sm cursor-pointer border"
                    style={
                      period === p
                        ? { background: t.accentBg, color: t.accent, borderColor: t.accent + "40" }
                        : { background: t.surface, color: t.dim, borderColor: t.border }
                    }
                  >
                    {p}
                  </button>
                ))}
                {period === "All" && (
                  <span className="text-[10px]" style={{ color: t.faint }}>
                    Form 2 exports one period — choose Baseline, Midline, or Endline.
                  </span>
                )}
              </div>

              {(exporting || exportNote) && (
                <p
                  role="status"
                  aria-live="polite"
                  className="text-[10px] leading-relaxed"
                  style={{ color: exporting ? t.accent : t.warning }}
                >
                  {exporting
                    ? `Building ${exporting.label} for ${schoolName(exporting.schoolId)} — keep this page open until the download starts.`
                    : exportNote}
                </p>
              )}

              {schoolRows.length === 0 ? (
                <div className="p-6 text-center" style={{ border: `1px dashed ${t.border}` }}>
                  <p className="text-sm" style={{ color: t.sub }}>No learner records were encoded this year.</p>
                  <p className="text-xs mt-1" style={{ color: t.dim }}>
                    {archive.feedbacks.length > 0
                      ? "The feedback below was still sent up."
                      : "Nothing was submitted through the School Portal."}
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto" style={{ border: `1px solid ${t.border}` }}>
                  <table className="w-full text-sm min-w-[720px]">
                    <thead>
                      <tr style={{ borderBottom: `1px solid ${t.border}`, background: t.surfaceDeep }}>
                        {["School", "Learners", "Records", "Feedback", ""].map((h) => (
                          <th
                            key={h}
                            className={`px-4 py-2.5 text-[9px] tracking-widest uppercase ${h === "School" ? "text-left" : "text-center"}`}
                            style={{ color: t.dim }}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {schoolRows.map((row) => (
                        <tr key={row.school.id} style={{ borderBottom: `1px solid ${t.border}` }}>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2 min-w-0">
                              <Pill
                                label={row.school.type === "Elementary" ? "ES" : "HS"}
                                color={row.school.type === "Elementary" ? t.blue : t.lime}
                              />
                              <span style={{ color: t.text }}>{row.school.name}</span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-center" style={{ fontFamily: mono, color: t.text }}>
                            {row.learners}
                          </td>
                          <td className="px-4 py-2.5 text-center" style={{ fontFamily: mono, color: t.sub }}>
                            {row.records}
                          </td>
                          <td className="px-4 py-2.5 text-center" style={{ fontFamily: mono, color: t.sub }}>
                            {row.feedback}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => setSchoolFocus(row.school.id)}
                                className="px-2.5 py-1 text-[10px] rounded-sm cursor-pointer border"
                                style={{ color: t.text, borderColor: t.border, background: t.surface2 }}
                                title={`Open ${row.school.name}'s learners`}
                              >
                                View learners
                              </button>
                              <ExportButton
                                t={t}
                                tone="accent"
                                busy={isExporting(row.school.id, "form1")}
                                locked={exporting !== null && !isExporting(row.school.id, "form1")}
                                onClick={() => void exportForm1(row.school.id)}
                                label="↓ Form 1"
                                titles={{
                                  idle: "SBFP Form 1A — Master List",
                                  busy: "Building the Form 1A workbook — keep this page open",
                                  locked: "Another export is running — wait for it to finish",
                                }}
                              />
                              <ExportButton
                                t={t}
                                tone="blue"
                                busy={isExporting(row.school.id, "form2")}
                                locked={exporting !== null && !isExporting(row.school.id, "form2")}
                                disabled={period === "All"}
                                onClick={() => void exportForm2(row.school.id)}
                                label="↓ Form 2"
                                titles={{
                                  idle: "SBFP Form 2 — Summary of Beneficiaries",
                                  busy: "Building the Form 2 workbook — keep this page open",
                                  locked: "Another export is running — wait for it to finish",
                                  disabled: "Choose a period above to export Form 2",
                                }}
                              />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}


              <div>
                <div className="text-[9px] tracking-widest uppercase mb-3" style={{ color: t.dim }}>
                  Feedback sent up that year
                </div>
                {archive.feedbacks.length === 0 ? (
                  <p className="text-xs" style={{ color: t.dim }}>No feedback was recorded this year.</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {archive.feedbacks.slice(0, 8).map((f) => (
                      <div key={f.id} className="p-3.5" style={{ border: `1px solid ${t.border}`, background: t.surface2 }}>
                        <div className="flex items-center gap-2 flex-wrap text-[10px]" style={{ color: t.dim }}>
                          <span className="text-xs font-medium" style={{ color: t.text }}>{schoolName(f.schoolId)}</span>
                          <Pill label={f.category} color={t.blue} />
                          <Pill label={f.status} color={f.status === "Resolved" ? t.accent : f.status === "New" ? t.orange : t.blue} />
                          <span className="ml-auto" style={{ color: t.faint }}>{fmt(f.createdAt)}</span>
                        </div>
                        <p className="text-xs mt-2 leading-relaxed" style={{ color: t.sub }}>{f.message}</p>
                        <p className="text-[10px] mt-1.5" style={{ color: t.faint }}>{f.author}{f.role ? ` · ${f.role}` : ""}</p>
                        {f.response && (
                          <p className="text-[11px] mt-2 pl-2 leading-relaxed" style={{ color: t.accent, borderLeft: `2px solid ${t.accent}` }}>
                            {f.response}
                          </p>
                        )}
                      </div>
                    ))}
                    {archive.feedbacks.length > 8 && (
                      <p className="text-[10px]" style={{ color: t.dim }}>
                        Showing the 8 most recent of {archive.feedbacks.length}.
                      </p>
                    )}
                  </div>
                )}
              </div>

              <p className="text-[10px] leading-relaxed" style={{ color: t.faint }}>
                Form 1 and Form 2 exports use the school information block as it stood in SY {formatSchoolYear(archive.sy)}.
                The current school profile is always the one on the console's All Schools page.
              </p>
            </>
          )}
        </div>
      )}

      {focusedSchool && (
        <LearnersDialog
          t={t}
          school={focusedSchool}
          sy={openSy ?? activeSy}
          rows={learnerRows}
          loading={focusLoading}
          error={focusError}
          onClose={() => setSchoolFocus(null)}
        />
      )}
    </div>
  );
}

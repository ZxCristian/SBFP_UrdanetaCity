/**
 * The Admin Data Entry picture import for a filled Form 1A.
 *
 * The Division Office chooses a photo or screenshot, turns it upright and
 * presses Read the form. The OCR runs in this browser, then every row it read
 * is shown as an editable draft with its problems marked. Nothing is saved
 * until the Division Office checks the rows and presses Import — the same
 * bulk path the Excel import uses.
 */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";
import type { TC } from "@/sbfp-app";
import { DateMDYInput } from "@/components/date-mdy-input";
import {
  BMI_STATUSES,
  HFA_STATUSES,
  MISSING_BIRTH_DATE_NOTE,
  PERIODS,
  getGrades,
  type GradeLevel,
  type Period,
  type School,
  type Student,
  type YesNo,
} from "@/lib/sbfp-domain";
import { learnerImportKey, type SbfpImportSummary } from "@/lib/sbfp-import";
import { normalizeHeight } from "@/lib/sbfp-validation";
import {
  blankForm1ARow,
  parseForm1AFromOcr,
  prepareForm1ACanvas,
  recognizeForm1A,
  rowDerived,
  rowProblems,
  rowToStudent,
  type Form1ARow,
} from "@/lib/form1a-ocr";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** The six yes/no columns, in printed order. */
type YesNoKey =
  | "pregnant"
  | "hasYoungChildren"
  | "dewormed"
  | "parentConsentMilk"
  | "fourPs"
  | "sbfpPreviousYears";
const YES_NO_FIELDS: { key: YesNoKey; label: string }[] = [
  { key: "pregnant", label: "Pregnant" },
  { key: "hasYoungChildren", label: "0–1 yr children" },
  { key: "dewormed", label: "Dewormed" },
  { key: "parentConsentMilk", label: "Milk consent" },
  { key: "fourPs", label: "4Ps" },
  { key: "sbfpPreviousYears", label: "SBFP previous years" },
];

export interface ImportFormImageDialogProps {
  t: TC;
  school: School;
  sy: string;
  /** Existing records for this school, all periods; used for duplicate checks. */
  existing: Student[];
  initialPeriod: Period | null;
  onClose: () => void;
  onImported: (
    rows: Student[],
    period: Period,
    summary: SbfpImportSummary,
  ) => Promise<void> | void;
}

interface PictureItem {
  id: string;
  fileName: string;
  objectUrl: string;
  previewUrl: string;
  image: HTMLImageElement;
  turns: number;
  hasRead: boolean;
  rowCount: number;
  rawText: string;
  detectedPeriod: Period | "";
  readError: string;
}

interface ReadJob {
  id: string;
  fileName: string;
  image: HTMLImageElement;
  turns: number;
}

/** A draft row with the picture it came from, so a re-read can replace it. */
type DialogRow = Form1ARow & { pictureId?: string; source?: string };

function loadPicture(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The picture could not be opened."));
    image.src = url;
  });
}

function previewFor(image: HTMLImageElement, quarterTurns: number): string {
  return prepareForm1ACanvas(image, quarterTurns).toDataURL("image/jpeg", 0.72);
}

export function ImportFormImageDialog({
  t,
  school,
  sy,
  existing,
  initialPeriod,
  onClose,
  onImported,
}: ImportFormImageDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const picturesRef = useRef<PictureItem[]>([]);
  const pictureSeq = useRef(0);
  const runToken = useRef(0);
  const readingRef = useRef(false);
  const addingRef = useRef(false);
  const periodPickedByHand = useRef(false);
  const importingRef = useRef(false);

  const [period, setPeriod] = useState<Period | null>(initialPeriod);
  const [pictures, setPictures] = useState<PictureItem[]>([]);
  const [activeId, setActiveId] = useState("");
  const [hasRead, setHasRead] = useState(false);
  const [readingId, setReadingId] = useState<string | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<DialogRow[]>([]);

  const busy = readingId !== null || loadingFiles || importing;
  const activePicture = pictures.find((picture) => picture.id === activeId) ?? pictures[0];

  useEffect(() => {
    picturesRef.current = pictures;
  }, [pictures]);

  // Mount: lock the page, focus the dialog, and restore the opener on close.
  useEffect(() => {
    openerRef.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      runToken.current += 1;
      readingRef.current = false;
      addingRef.current = false;
      for (const picture of picturesRef.current) {
        URL.revokeObjectURL(picture.objectUrl);
      }
      picturesRef.current = [];
      document.body.style.overflow = previousOverflow;
      openerRef.current?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!busy) onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = cardRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), summary, [href], [tabindex]:not([tabindex="-1"])',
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
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, busy]);

  const grades = useMemo(() => getGrades(school), [school]);

  const detectedPeriods = useMemo(
    () =>
      Array.from(
        new Set(
          pictures
            .map((picture) => picture.detectedPeriod)
            .filter((value): value is Period => Boolean(value)),
        ),
      ),
    [pictures],
  );
  const detectedPeriod = detectedPeriods.length === 1 ? detectedPeriods[0]! : "";
  const periodConflict = detectedPeriods.length > 1;
  const combinedRawText = useMemo(() => {
    const read = pictures.filter((picture) => picture.rawText);
    if (read.length === 0) return "";
    return read
      .map((picture) =>
        pictures.length > 1 ? `--- ${picture.fileName} ---\n${picture.rawText}` : picture.rawText,
      )
      .join("\n\n");
  }, [pictures]);

  useEffect(() => {
    if (periodPickedByHand.current) return;
    if (periodConflict) {
      setPeriod(null);
      return;
    }
    setPeriod(detectedPeriod || initialPeriod);
  }, [detectedPeriod, periodConflict, initialPeriod]);

  const readPictures = async (jobs: ReadJob[]) => {
    if (jobs.length === 0 || readingRef.current || addingRef.current || importingRef.current) return;
    const token = ++runToken.current;
    readingRef.current = true;
    setError("");
    const failed: string[] = [];
    const empty: string[] = [];
    try {
      for (const job of jobs) {
        if (token !== runToken.current) return;
        setReadingId(job.id);
        try {
          const canvas = prepareForm1ACanvas(job.image, job.turns);
          const lines = await recognizeForm1A(canvas);
          if (token !== runToken.current) return;
          const extraction = parseForm1AFromOcr(lines, school);
          const stamp = Date.now();
          const freshRows: DialogRow[] = extraction.rows.map((row, index) => ({
            ...row,
            key: `ocr-${job.id}-${stamp}-${index}`,
            pictureId: job.id,
            source: job.fileName,
          }));
          setRows((previous) => [
            ...previous.filter((row) => row.pictureId !== job.id),
            ...freshRows,
          ]);
          setPictures((previous) =>
            previous.map((picture) =>
              picture.id === job.id
                ? {
                    ...picture,
                    hasRead: true,
                    rowCount: freshRows.length,
                    rawText: extraction.rawText,
                    detectedPeriod: extraction.detectedPeriod,
                    readError: "",
                  }
                : picture,
            ),
          );
          setHasRead(true);
          if (freshRows.length === 0) empty.push(job.fileName);
        } catch (err) {
          if (token !== runToken.current) return;
          console.error("[form1a-ocr] picture read failed", job.fileName, err);
          failed.push(job.fileName);
          setPictures((previous) =>
            previous.map((picture) =>
              picture.id === job.id
                ? { ...picture, readError: "Could not read this picture." }
                : picture,
            ),
          );
        }
      }
      if (token !== runToken.current) return;
      const notes: string[] = [];
      if (failed.length > 0) {
        notes.push(
          `Could not read ${failed.join(", ")} in this browser. Reload the page and try again.`,
        );
      }
      if (empty.length > 0) {
        notes.push(
          `No learner rows were found in ${empty.join(", ")}. Check that each form reads left to right, rotate it if needed, or add a learner row by hand below.`,
        );
      }
      if (notes.length > 0) setError(notes.join(" "));
    } finally {
      if (token === runToken.current) {
        readingRef.current = false;
        setReadingId(null);
      }
    }
  };

  const readAllPictures = () => {
    const unread = pictures.filter((picture) => !picture.hasRead);
    const targets = unread.length > 0 ? unread : pictures;
    if (targets.length === 0) return;
    void readPictures(
      targets.map((picture) => ({
        id: picture.id,
        fileName: picture.fileName,
        image: picture.image,
        turns: picture.turns,
      })),
    );
  };

  const addFiles = async (fileList: File[]) => {
    if (
      fileList.length === 0 ||
      readingRef.current ||
      addingRef.current ||
      importingRef.current
    ) {
      return;
    }
    addingRef.current = true;
    setLoadingFiles(true);
    const token = ++runToken.current;
    setError("");
    const firstBatch = pictures.length === 0;
    const loaded: PictureItem[] = [];
    const problems: string[] = [];
    try {
      for (const file of fileList) {
        if (token !== runToken.current) {
          for (const picture of loaded) URL.revokeObjectURL(picture.objectUrl);
          return;
        }
        const looksLikeImage =
          /^image\/(?:png|jpeg|jpg|webp|bmp)$/i.test(file.type) ||
          /\.(?:png|jpe?g|webp|bmp)$/i.test(file.name);
        if (!looksLikeImage) {
          problems.push(`"${file.name}" is not a JPG, PNG, WebP or BMP picture.`);
          continue;
        }
        if (file.size > MAX_IMAGE_BYTES) {
          problems.push(`"${file.name}" is over 15 MB. Use a smaller photo, or crop it to the table.`);
          continue;
        }
        const objectUrl = URL.createObjectURL(file);
        try {
          const image = await loadPicture(objectUrl);
          if (token !== runToken.current) {
            URL.revokeObjectURL(objectUrl);
            for (const picture of loaded) URL.revokeObjectURL(picture.objectUrl);
            return;
          }
          loaded.push({
            id: `pic-${Date.now()}-${pictureSeq.current++}`,
            fileName: file.name || "Form 1A picture",
            objectUrl,
            previewUrl: previewFor(image, 0),
            image,
            turns: 0,
            hasRead: false,
            rowCount: 0,
            rawText: "",
            detectedPeriod: "",
            readError: "",
          });
        } catch {
          URL.revokeObjectURL(objectUrl);
          if (token !== runToken.current) {
            for (const picture of loaded) URL.revokeObjectURL(picture.objectUrl);
            return;
          }
          problems.push(
            `"${file.name}" could not be opened. Save it as a JPG or PNG and choose it again.`,
          );
        }
      }
      if (token !== runToken.current) {
        for (const picture of loaded) URL.revokeObjectURL(picture.objectUrl);
        return;
      }
      if (loaded.length > 0) {
        if (firstBatch) {
          periodPickedByHand.current = false;
          setPeriod(initialPeriod);
          setHasRead(false);
          setRows([]);
        }
        setPictures((previous) => [...previous, ...loaded]);
        setActiveId((current) => current || loaded[0]!.id);
      }
      if (problems.length > 0) setError(problems.join(" "));
    } finally {
      if (token === runToken.current) {
        addingRef.current = false;
        setLoadingFiles(false);
      }
    }
  };

  const rotatePicture = (delta: number) => {
    if (!activePicture || busy) return;
    const next = (((activePicture.turns + delta) % 4) + 4) % 4;
    let nextPreview = activePicture.previewUrl;
    try {
      nextPreview = previewFor(activePicture.image, next);
    } catch {
      setError("The picture could not be turned.");
      return;
    }
    setPictures((previous) =>
      previous.map((picture) =>
        picture.id === activePicture.id
          ? { ...picture, turns: next, previewUrl: nextPreview }
          : picture,
      ),
    );
    // Once this picture has been read, turning it upright reads it again.
    if (activePicture.hasRead) {
      void readPictures([
        {
          id: activePicture.id,
          fileName: activePicture.fileName,
          image: activePicture.image,
          turns: next,
        },
      ]);
    }
  };

  const removePicture = (id: string) => {
    if (busy) return;
    const target = pictures.find((picture) => picture.id === id);
    if (!target) return;
    const remaining = pictures.filter((picture) => picture.id !== id);
    URL.revokeObjectURL(target.objectUrl);
    setPictures(remaining);
    setRows((previous) => previous.filter((row) => row.pictureId !== id));
    if (activeId === id) setActiveId(remaining[0]?.id ?? "");
    if (remaining.length === 0) {
      setRows([]);
      setHasRead(false);
      periodPickedByHand.current = false;
      setPeriod(initialPeriod);
      setError("");
    }
  };

  const patchRow = (key: string, patch: Partial<Form1ARow>) => {
    setError("");
    setRows((previous) => previous.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const removeRow = (key: string) =>
    setRows((previous) => previous.filter((row) => row.key !== key));

  const addRow = () => {
    setError("");
    setRows((previous) => [
      ...previous,
      blankForm1ARow(`manual-${Date.now()}-${previous.length}`),
    ]);
    setHasRead(true);
  };

  const analysis = useMemo(() => {
    const seen = new Set(
      period ? existing.filter((student) => student.period === period).map(learnerImportKey) : [],
    );
    const items = rows.map((row) => {
      const problems = rowProblems(row, grades, period);
      let duplicate = false;
      if (problems.length === 0) {
        const key = learnerImportKey(row);
        if (seen.has(key)) duplicate = true;
        else seen.add(key);
      }
      return { row, problems, duplicate };
    });
    return {
      items,
      ready: items.filter((item) => item.problems.length === 0 && !item.duplicate).map((item) => item.row),
      invalid: items.filter((item) => item.problems.length > 0).length,
      duplicates: items.filter((item) => item.duplicate).length,
    };
  }, [rows, period, existing, grades]);

  const canImport = Boolean(period) && analysis.ready.length > 0 && !busy;

  const doImport = async () => {
    if (!period) {
      setError("Choose the measurement period for this import.");
      return;
    }
    if (analysis.ready.length === 0 || importingRef.current) return;
    const stamp = Date.now();
    const records = analysis.ready.map((row, index) =>
      rowToStudent(row, school.id, sy, period, `img-${stamp}-${index}`),
    );
    const importSource =
      pictures.length > 1
        ? `${pictures.length} Form 1A pictures`
        : pictures[0]?.fileName || "Form 1A picture";
    setError("");
    importingRef.current = true;
    setImporting(true);
    try {
      await onImported(records, period, {
        invalid: analysis.invalid,
        duplicates: analysis.duplicates,
        added: records.length,
        updated: 0,
        unchanged: 0,
        fileName: importSource,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "The learner records could not be imported. Try again.",
      );
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  };

  const buttonStyle = (primary = false): CSSProperties => ({
    fontFamily: "'Outfit',sans-serif",
    fontSize: 13,
    fontWeight: primary ? 700 : 500,
    padding: "9px 16px",
    borderRadius: 4,
    cursor: "pointer",
    border: `1px solid ${primary ? t.accent : t.border}`,
    background: primary ? t.accent : t.surface,
    color: primary ? t.accentText : t.text,
  });

  const inputStyle: CSSProperties = {
    width: "100%",
    fontFamily: "'Outfit',sans-serif",
    fontSize: 12,
    padding: "6px 7px",
    borderRadius: 4,
    background: t.surface,
    color: t.text,
    border: `1px solid ${t.border}`,
    outline: "none",
    minWidth: 0,
  };
  const selectStyle: CSSProperties = { ...inputStyle, cursor: "pointer" };

  const field = (label: string, node: ReactNode, spanClass = "", key?: string) => (
    <label key={key} className={`block min-w-0 ${spanClass}`}>
      <span className="block text-[8px] tracking-widest uppercase mb-1" style={{ color: t.dim }}>
        {label}
      </span>
      {node}
    </label>
  );

  /** A status select matching the picture. A blank choice stays blank. */
  const statusField = (
    label: string,
    value: string,
    options: readonly string[],
    onChange: (value: string) => void,
    ariaLabel: string,
  ) =>
    field(
      label,
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        style={selectStyle}
        aria-label={ariaLabel}
      >
        <option value="">— Leave blank —</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>,
    );

  const yesNoOptions = (
    <>
      <option value="">—</option>
      <option value="Yes">Yes</option>
      <option value="No">No</option>
    </>
  );

  const periodNote = periodConflict
    ? `The pictures name different periods (${detectedPeriods.join(", ")}). Pick the one this import belongs to.`
    : detectedPeriod
      ? `Detected “${detectedPeriod}” in the form title — change it if these pictures are for another period.`
      : "The pictures do not name a period. Pick the one they belong to.";

  const activeIndex = activePicture ? pictures.indexOf(activePicture) : -1;
  const readingPicture = readingId ? pictures.find((picture) => picture.id === readingId) : undefined;
  const readingIndex = readingPicture ? pictures.indexOf(readingPicture) : -1;
  const unreadCount = pictures.filter((picture) => !picture.hasRead).length;
  const readLabel = readingPicture
    ? pictures.length > 1
      ? `Reading picture ${readingIndex + 1} of ${pictures.length}…`
      : "Reading the form…"
    : pictures.length === 0
      ? "Read the form"
      : pictures.length === 1
        ? unreadCount > 0
          ? "Read the form"
          : "Read the form again"
        : unreadCount === pictures.length
          ? "Read all pictures"
          : unreadCount > 0
            ? `Read ${unreadCount} more picture${unreadCount === 1 ? "" : "s"}`
            : "Read all pictures again";

  const importLabel = importing
    ? `Importing ${analysis.ready.length} record${analysis.ready.length === 1 ? "" : "s"}…`
    : !period
      ? "Choose a period"
      : analysis.ready.length === 0
        ? "Nothing ready to import"
        : `Import ${analysis.ready.length} record${analysis.ready.length === 1 ? "" : "s"}`;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 70,
        display: "grid",
        placeItems: "center",
        padding: 16,
        background: "rgba(4, 8, 6, 0.68)",
        backdropFilter: "blur(3px)",
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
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
          maxWidth: 1020,
          maxHeight: "min(94dvh, 940px)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          background: t.surface,
          border: `1px solid ${t.border}`,
          borderRadius: 12,
          boxShadow: "0 28px 80px rgba(0,0,0,0.5)",
          fontFamily: "'Outfit',sans-serif",
          color: t.text,
        }}
      >
        <header
          className="flex items-start gap-3 px-5 py-4"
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
              fontSize: 17,
              fontWeight: 700,
            }}
          >
            ▣
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] tracking-widest uppercase" style={{ color: t.accent }}>
              Admin · Data Entry
            </div>
            <h2 id={titleId} className="text-base font-semibold mt-0.5" style={{ color: t.text }}>
              Import learners from Form 1A pictures
            </h2>
            <p id={descriptionId} className="text-[11px] mt-1" style={{ color: t.dim }}>
              {school.name} · SY {sy} · pictures are read on this device, not uploaded
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close picture import"
            onClick={onClose}
            disabled={busy}
            className="text-sm px-2 py-1 rounded-sm"
            style={{
              color: t.dim,
              background: "transparent",
              border: "none",
              cursor: busy ? "wait" : "pointer",
              opacity: busy ? 0.6 : 1,
            }}
          >
            ✕
          </button>
        </header>

        <div className="overflow-y-auto p-5 flex flex-col gap-4" style={{ flex: "1 1 auto", minHeight: 0 }}>
          <div
            className="text-[11px]"
            style={{
              color: t.sub,
              background: t.surface2,
              border: `1px solid ${t.border}`,
              borderLeft: `3px solid ${t.accent}`,
              borderRadius: 5,
              padding: "10px 12px",
              lineHeight: 1.6,
            }}
          >
            <strong style={{ color: t.text }}>Use clear photos or screenshots of a filled Form 1A.</strong>{" "}
            You can choose more than one picture — for example, page 1 and page 2. For each picture,
            turn it until the text reads left to right. Rows from all pictures join one review list. The
            text is read on this device. Every row is a draft you can change or remove, and the reader
            can miss a row — check the rows against the pictures before you import. BMI, BMI status,
            HFA status and classification are kept from the picture; a blank cell stays blank.
          </div>

          <div
            onDragOver={(event) => {
              event.preventDefault();
              if (!busy) setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event: DragEvent<HTMLDivElement>) => {
              event.preventDefault();
              setDragOver(false);
              if (!busy) void addFiles(Array.from(event.dataTransfer.files));
            }}
            style={{
              border: `1px dashed ${dragOver ? t.accent : t.border}`,
              background: dragOver ? t.accentBg : t.surface2,
              borderRadius: 7,
              padding: "14px 16px",
              textAlign: "center",
            }}
          >
            <input
              ref={fileRef}
              type="file"
              multiple
              tabIndex={-1}
              accept="image/png,image/jpeg,image/webp,image/bmp"
              className="sr-only"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void addFiles(files);
              }}
            />
            {activePicture ? (
              <div className="flex flex-col items-center gap-3">
                {pictures.length > 1 && (
                  <div
                    className="flex items-center justify-center gap-1.5 flex-wrap"
                    role="group"
                    aria-label="Chosen pictures"
                  >
                    {pictures.map((picture, index) => (
                      <button
                        key={picture.id}
                        type="button"
                        disabled={busy}
                        onClick={() => setActiveId(picture.id)}
                        aria-pressed={picture.id === activePicture.id}
                        aria-label={`Show picture ${index + 1} of ${pictures.length}: ${picture.fileName}`}
                        title={picture.fileName}
                        className="flex items-center gap-1.5 px-2.5 py-1 text-[10px] rounded-sm border cursor-pointer max-w-[260px]"
                        style={
                          picture.id === activePicture.id
                            ? {
                                background: t.accentBg,
                                color: t.accent,
                                borderColor: `${t.accent}66`,
                              }
                            : {
                                background: t.surface,
                                color: t.sub,
                                borderColor: t.border,
                                opacity: busy ? 0.6 : 1,
                              }
                        }
                      >
                        <span className="font-semibold" style={{ flex: "none" }}>
                          {index + 1}
                        </span>
                        <span className="truncate">{picture.fileName}</span>
                        <span
                          style={{
                            flex: "none",
                            color: picture.readError
                              ? t.danger
                              : picture.hasRead
                                ? t.accent
                                : t.dim,
                          }}
                        >
                          {picture.readError
                            ? "· failed"
                            : picture.hasRead
                              ? `· ${picture.rowCount} row${picture.rowCount === 1 ? "" : "s"}`
                              : "· not read"}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                <img
                  src={activePicture.previewUrl}
                  alt={`Preview of ${activePicture.fileName || "the chosen Form 1A picture"}`}
                  style={{
                    display: "block",
                    maxWidth: "100%",
                    maxHeight: 250,
                    width: "auto",
                    height: "auto",
                    borderRadius: 5,
                    border: `1px solid ${t.border}`,
                  }}
                />
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  <span
                    className="text-[11px] font-semibold"
                    style={{
                      color: t.sub,
                      maxWidth: 280,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={activePicture.fileName}
                  >
                    {pictures.length > 1 ? `Picture ${activeIndex + 1} of ${pictures.length}: ` : ""}
                    {activePicture.fileName}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => rotatePicture(-1)}
                    style={{ ...buttonStyle(), padding: "6px 11px", fontSize: 12, opacity: busy ? 0.6 : 1 }}
                    aria-label="Rotate this picture a quarter turn left"
                  >
                    ↺ Rotate left
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => rotatePicture(1)}
                    style={{ ...buttonStyle(), padding: "6px 11px", fontSize: 12, opacity: busy ? 0.6 : 1 }}
                    aria-label="Rotate this picture a quarter turn right"
                  >
                    ↻ Rotate right
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => fileRef.current?.click()}
                    style={{ ...buttonStyle(), padding: "6px 11px", fontSize: 12, opacity: busy ? 0.6 : 1 }}
                  >
                    {pictures.length === 1 ? "Add another picture" : "Add more pictures"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => removePicture(activePicture.id)}
                    style={{
                      ...buttonStyle(),
                      padding: "6px 11px",
                      fontSize: 12,
                      color: t.danger,
                      borderColor: `${t.danger}45`,
                      opacity: busy ? 0.6 : 1,
                    }}
                    aria-label={`Remove ${activePicture.fileName}`}
                  >
                    Remove picture
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={readAllPictures}
                    style={{
                      ...buttonStyle(true),
                      padding: "6px 12px",
                      fontSize: 12,
                      opacity: busy ? 0.7 : 1,
                      cursor: busy ? "wait" : "pointer",
                    }}
                  >
                    {readLabel}
                  </button>
                </div>
                <p className="text-[10px]" style={{ color: t.dim }}>
                  {readingPicture
                    ? `Reading ${readingPicture.fileName} (${readingIndex + 1} of ${pictures.length})… the first read can take 10–30 seconds per picture. Keep this tab open.`
                    : `Turn ${(activePicture.turns % 4) + 1} of 4 quarter turns clockwise — the title should read left to right.${pictures.length > 1 ? " Check each picture before you press Read." : ""}`}
                </p>
              </div>
            ) : (
              <>
                <div className="text-lg" aria-hidden="true" style={{ color: t.accent }}>
                  ▣
                </div>
                <div className="text-sm font-semibold mt-1" style={{ color: t.text }}>
                  Drop Form 1A pictures here
                </div>
                <p className="text-[10px] mt-1" style={{ color: t.dim }}>
                  JPG, PNG, WebP or BMP · up to 15 MB each · choose one or more pictures
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileRef.current?.click()}
                  className="mt-3 px-4 py-2 text-xs font-semibold rounded-sm"
                  style={{
                    cursor: busy ? "wait" : "pointer",
                    background: t.surface,
                    color: t.accent,
                    border: `1px solid ${t.accent}66`,
                    fontFamily: "'Outfit',sans-serif",
                  }}
                >
                  {loadingFiles ? "Opening pictures…" : "Choose pictures"}
                </button>
              </>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="text-xs"
              style={{
                color: t.danger,
                background: `${t.danger}12`,
                border: `1px solid ${t.danger}45`,
                borderRadius: 5,
                padding: "9px 11px",
                lineHeight: 1.55,
              }}
            >
              {error}
            </div>
          )}

          {hasRead && (
            <>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: "Ready", value: analysis.ready.length, color: t.accent },
                  {
                    label: "Need attention",
                    value: analysis.invalid,
                    color: analysis.invalid ? t.warning : t.dim,
                  },
                  {
                    label: "Skipped duplicates",
                    value: analysis.duplicates,
                    color: analysis.duplicates ? t.blue : t.dim,
                  },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    style={{
                      border: `1px solid ${t.border}`,
                      background: t.surface2,
                      borderRadius: 5,
                      padding: "8px 10px",
                    }}
                  >
                    <div
                      className="text-lg font-semibold leading-none"
                      style={{ color: stat.color, fontFamily: "'JetBrains Mono',monospace" }}
                    >
                      {stat.value}
                    </div>
                    <div className="text-[9px] tracking-widest uppercase mt-1" style={{ color: t.dim }}>
                      {stat.label}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div style={{ minWidth: 0 }}>
                  <div className="text-[9px] tracking-widest uppercase" style={{ color: t.dim }}>
                    Measurement period for this import
                  </div>
                  <p className="text-[10px] mt-1" style={{ color: t.dim, lineHeight: 1.5 }}>
                    {periodNote} It does not change the Data Entry period.
                  </p>
                </div>
                <div className="flex gap-1.5 flex-wrap">
                  {PERIODS.map((candidate) => (
                    <button
                      key={candidate}
                      type="button"
                      onClick={() => {
                        periodPickedByHand.current = true;
                        setPeriod(candidate);
                        setError("");
                      }}
                      className="px-3 py-1.5 text-xs rounded-sm cursor-pointer border transition-colors"
                      style={
                        period === candidate
                          ? {
                              background: t.period[candidate] + "20",
                              color: t.period[candidate],
                              borderColor: t.period[candidate] + "55",
                            }
                          : { background: t.surface, color: t.dim, borderColor: t.border }
                      }
                    >
                      {candidate}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="text-[9px] tracking-widest uppercase" style={{ color: t.dim }}>
                  Check the learner rows ({rows.length})
                </div>
                <button
                  type="button"
                  onClick={addRow}
                  disabled={busy}
                  style={{ ...buttonStyle(), padding: "6px 11px", fontSize: 12 }}
                >
                  + Add a learner row
                </button>
              </div>

              {rows.length === 0 ? (
                <div
                  className="text-xs text-center"
                  style={{
                    border: `1px dashed ${t.border}`,
                    borderRadius: 5,
                    padding: "18px 12px",
                    color: t.sub,
                    lineHeight: 1.6,
                  }}
                >
                  No learner rows are in the list yet. Read the pictures again, or add a learner row by
                  hand from a picture.
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {analysis.items.map(({ row, problems, duplicate }, index) => {
                    const derived = rowDerived(row);
                    const measuredHeight = normalizeHeight(row.height);
                    const heightNote = row.heightFromMeters
                      ? `Height was read in metres and changed to ${row.height} cm. It will be marked Needs attention.`
                      : measuredHeight.fromMeters
                        ? `Height ${row.height.trim()} looks like metres. It will be saved as ${measuredHeight.height} cm and marked Needs attention.`
                        : "";
                    const borderColor =
                      problems.length > 0
                        ? t.warning + "66"
                        : duplicate
                          ? t.blue + "55"
                          : t.border;
                    return (
                      <div
                        key={row.key}
                        style={{
                          border: `1px solid ${borderColor}`,
                          background: t.surface2,
                          borderRadius: 6,
                          overflow: "hidden",
                        }}
                      >
                        <div
                          className="flex items-center gap-2 flex-wrap px-3 py-2"
                          style={{ borderBottom: `1px solid ${t.border}` }}
                        >
                          <span className="text-[10px] font-semibold" style={{ color: t.text }}>
                            Row {index + 1}
                          </span>
                          {row.source && pictures.length > 1 && (
                            <span
                              className="text-[9px] truncate"
                              title={row.source}
                              style={{ color: t.dim, maxWidth: 220 }}
                            >
                              {row.source}
                            </span>
                          )}
                          {problems.length === 0 && !duplicate && (
                            <span className="text-[10px] font-semibold" style={{ color: t.accent }}>
                              ✓ Ready
                            </span>
                          )}
                          {problems.length > 0 && (
                            <span className="text-[10px] font-semibold" style={{ color: t.warning }}>
                              Needs attention
                            </span>
                          )}
                          {duplicate && (
                            <span className="text-[10px] font-semibold" style={{ color: t.blue }}>
                              Already on file for {period} — will be skipped
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => removeRow(row.key)}
                            aria-label={`Remove row ${index + 1}`}
                            className="ml-auto text-[10px] cursor-pointer px-2 py-1 rounded-sm border"
                            style={{
                              background: "transparent",
                              color: t.danger,
                              borderColor: t.danger + "45",
                            }}
                          >
                            Remove
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5 px-3 py-3">
                          {field(
                            "Full name",
                            <input
                              value={row.name}
                              onChange={(event) => patchRow(row.key, { name: event.target.value })}
                              placeholder="Last, First Middle"
                              style={inputStyle}
                              aria-label={`Row ${index + 1} full name`}
                            />,
                            "col-span-2",
                          )}
                          {field(
                            "Sex",
                            <select
                              value={row.sex}
                              onChange={(event) =>
                                patchRow(row.key, { sex: event.target.value as Form1ARow["sex"] })
                              }
                              style={selectStyle}
                              aria-label={`Row ${index + 1} sex`}
                            >
                              <option value="">—</option>
                              <option value="M">Male</option>
                              <option value="F">Female</option>
                            </select>,
                          )}
                          {field(
                            "Grade level",
                            <select
                              value={row.gradeLevel}
                              onChange={(event) =>
                                patchRow(row.key, {
                                  gradeLevel: event.target.value as GradeLevel | "",
                                })
                              }
                              style={selectStyle}
                              aria-label={`Row ${index + 1} grade level`}
                            >
                              <option value="">—</option>
                              {grades.map((grade) => (
                                <option key={grade} value={grade}>
                                  {grade}
                                </option>
                              ))}
                            </select>,
                          )}
                          {field(
                            "Section",
                            <input
                              value={row.section}
                              onChange={(event) => patchRow(row.key, { section: event.target.value })}
                              placeholder="e.g. Rose"
                              style={inputStyle}
                              aria-label={`Row ${index + 1} section`}
                            />,
                          )}
                          {field(
                            "Date of birth",
                            <DateMDYInput
                              value={row.dateOfBirth}
                              onChange={(iso) => patchRow(row.key, { dateOfBirth: iso })}
                              style={
                                row.dateOfBirth
                                  ? inputStyle
                                  : {
                                      ...inputStyle,
                                      border: `1px solid ${t.warning}`,
                                      background: t.isDark ? `${t.warning}1f` : "#fdf1e3",
                                      boxShadow: `0 0 0 2px ${t.warning}22`,
                                    }
                              }
                              title={row.dateOfBirth ? undefined : MISSING_BIRTH_DATE_NOTE}
                              aria-label={`Row ${index + 1} date of birth`}
                            />,
                          )}
                          {field(
                            "Date of weighing",
                            <DateMDYInput
                              value={row.dateOfWeighing}
                              onChange={(iso) => patchRow(row.key, { dateOfWeighing: iso })}
                              style={inputStyle}
                              aria-label={`Row ${index + 1} date of weighing`}
                            />,
                          )}
                          {field(
                            "Weight (kg)",
                            <input
                              inputMode="decimal"
                              value={row.weight}
                              onChange={(event) => patchRow(row.key, { weight: event.target.value })}
                              placeholder="kg"
                              style={inputStyle}
                              aria-label={`Row ${index + 1} weight`}
                            />,
                          )}
                          {field(
                            "Height (cm)",
                            <input
                              inputMode="decimal"
                              value={row.height}
                              onChange={(event) =>
                                patchRow(row.key, { height: event.target.value, heightFromMeters: false })
                              }
                              placeholder="cm"
                              style={inputStyle}
                              aria-label={`Row ${index + 1} height`}
                            />,
                          )}
                          {statusField(
                            "BMI-A status",
                            derived.bmiStatus,
                            BMI_STATUSES,
                            (value) =>
                              patchRow(row.key, { bmiStatus: value as Form1ARow["bmiStatus"] }),
                            `Row ${index + 1} BMI-A status`,
                          )}
                          {statusField(
                            "HFA status",
                            derived.hfaStatus,
                            HFA_STATUSES,
                            (value) =>
                              patchRow(row.key, { hfaStatus: value as Form1ARow["hfaStatus"] }),
                            `Row ${index + 1} HFA status`,
                          )}
                          {statusField(
                            "Classification",
                            derived.classification,
                            ["Primary", "Secondary"],
                            (value) =>
                              patchRow(row.key, {
                                classificationOfBeneficiary: value as Form1ARow["classificationOfBeneficiary"],
                              }),
                            `Row ${index + 1} beneficiary classification`,
                          )}
                          {YES_NO_FIELDS.map(({ key, label }) =>
                            field(
                              label,
                              <select
                                value={row[key]}
                                onChange={(event) =>
                                  patchRow(row.key, { [key]: event.target.value as YesNo })
                                }
                                style={selectStyle}
                                aria-label={`Row ${index + 1} ${label.toLowerCase()}`}
                              >
                                {yesNoOptions}
                              </select>,
                              "",
                              key,
                            ),
                          )}
                        </div>

                        <div
                          className="px-3 pb-2.5 text-[10px]"
                          style={{ color: t.dim, lineHeight: 1.55 }}
                        >
                          Worked out from weight, height and dates: BMI {derived.bmi || "—"}
                          {derived.ageYears
                            ? ` · Age ${derived.ageYears} yrs ${derived.ageMonths || "0"} mos`
                            : ""}{" "}
                          · BMI-A, HFA and Classification stay as shown; blank stays blank. Check them against the picture.
                        </div>

                        {heightNote && (
                          <div
                            className="px-3 pb-2.5 text-[10px]"
                            style={{ color: t.warning, lineHeight: 1.55 }}
                          >
                            {heightNote}
                          </div>
                        )}

                        {problems.length > 0 && (
                          <div
                            className="px-3 pb-2.5 text-[10px]"
                            style={{ color: t.warning, lineHeight: 1.55 }}
                          >
                            {problems.join(" ")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {analysis.duplicates > 0 && (
                <div
                  className="text-[11px]"
                  style={{
                    color: t.sub,
                    background: `${t.blue}0d`,
                    border: `1px solid ${t.blue}35`,
                    borderRadius: 5,
                    padding: "8px 10px",
                    lineHeight: 1.55,
                  }}
                >
                  {analysis.duplicates} row{analysis.duplicates === 1 ? " duplicates" : "s duplicate"} a learner
                  already on file for {period ?? "the chosen period"} in this school, or another row
                  above. {analysis.duplicates === 1 ? "It" : "They"} will not be added again.
                </div>
              )}

              <details
                style={{
                  border: `1px solid ${t.border}`,
                  borderRadius: 5,
                  background: t.surface2,
                }}
              >
                <summary className="px-3 py-2 text-[10px] cursor-pointer" style={{ color: t.sub }}>
                  Text read from the pictures — check for rows the reader missed
                </summary>
                <pre
                  className="px-3 pb-3 text-[10px] whitespace-pre-wrap"
                  style={{
                    color: t.sub,
                    fontFamily: "'JetBrains Mono',monospace",
                    maxHeight: 190,
                    overflowY: "auto",
                    lineHeight: 1.5,
                  }}
                >
                  {combinedRawText || "No text was read."}
                </pre>
              </details>
            </>
          )}
        </div>

        <footer
          className="flex items-center justify-between gap-3 flex-wrap px-5 py-3.5"
          style={{ borderTop: `1px solid ${t.border}`, flexShrink: 0, background: t.surface }}
        >
          <div className="text-[10px]" style={{ color: t.dim, lineHeight: 1.45 }}>
            {hasRead && period
              ? `${analysis.ready.length} ready · ${analysis.invalid} need attention · ${analysis.duplicates} duplicate${analysis.duplicates === 1 ? "" : "s"}`
              : "Nothing is saved until you check the rows and press Import."}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              style={{
                ...buttonStyle(),
                opacity: busy ? 0.6 : 1,
                cursor: busy ? "wait" : "pointer",
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canImport}
              onClick={doImport}
              style={{
                ...buttonStyle(true),
                background: canImport ? t.accent : t.surface2,
                color: canImport ? t.accentText : t.faint,
                borderColor: canImport ? t.accent : t.border,
                cursor: canImport ? "pointer" : "not-allowed",
              }}
            >
              {importLabel}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

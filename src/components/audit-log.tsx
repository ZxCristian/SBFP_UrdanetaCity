/**
 * Audit log — the Division Office's own trail.
 *
 * Every account change, school-year closing, school list edit and one-time-code
 * change writes one line to `sbfp_events` (see `@/lib/sbfp-events`). This page
 * reads the newest 200 and shows who did what. It is read-only on purpose: the
 * log is the record, not a to-do list.
 */
import { useEffect, useState } from "react";
import { fetchAuditEvents } from "@/lib/sbfp-api";
import type { AuditEvent } from "@/lib/sbfp-events";
import type { TC } from "@/sbfp-app";

const mono = "'JetBrains Mono', monospace";

/** A verb the console can read, without exposing the internal code. */
const LABELS: Record<string, string> = {
  "account.create": "Account created",
  "account.claim": "First-run admin claimed",
  "account.update": "Account changed",
  "account.password_reset": "Password reset",
  "account.remove": "Account removed",
  "year.close": "School year closed",
  "school.create": "School added",
  "school.update": "School changed",
  "school.remove": "School removed",
  "records.import": "Learner rows imported",
  "mfa.enable": "One-time code turned on",
  "mfa.disable": "One-time code turned off",
};

/** ISO timestamp → "Oct 02, 2026 · 09:41". */
function stamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return `${months[date.getMonth()]} ${String(date.getDate()).padStart(2, "0")}, ${date.getFullYear()} · ${time}`;
}

export default function AuditLog({ theme: t }: { theme: TC }) {
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void fetchAuditEvents()
      .then((result) => {
        if (live) setEvents(result.events);
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : "The log could not be read.");
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 style={{ fontSize: 19, fontWeight: 600, color: t.text }}>Audit log</h2>
        <p style={{ fontSize: 12.5, color: t.dim, marginTop: 6, maxWidth: 760, lineHeight: 1.6 }}>
          Account changes, school-year closing, school list edits and one-time-code changes, newest
          first. Learner rows keep their own who-encoded and who-deleted stamps.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            border: `1px solid ${t.danger}55`,
            background: `${t.danger}14`,
            color: t.danger,
            borderRadius: 8,
            padding: "10px 12px",
            fontSize: 12.5,
          }}
        >
          {error}
        </div>
      )}

      {events === null && !error && (
        <p style={{ fontSize: 12.5, color: t.dim }}>Reading the log…</p>
      )}

      {events !== null && events.length === 0 && (
        <p style={{ fontSize: 13, color: t.sub, lineHeight: 1.6 }}>
          Nothing yet. Account changes and school-year closings will appear here.
        </p>
      )}

      {events !== null && events.length > 0 && (
        <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.surface, overflowX: "auto" }}>
          <table className="w-full text-left" style={{ borderCollapse: "collapse", minWidth: 640 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${t.border}` }}>
                {["When", "What", "Who", "Target", "Note"].map((heading) => (
                  <th
                    key={heading}
                    className="px-3 py-2 text-[8px] tracking-widest uppercase"
                    style={{ color: t.dim }}
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} style={{ borderBottom: `1px solid ${t.surfaceDeep}` }}>
                  <td className="px-3 py-2" style={{ fontSize: 11, color: t.sub, whiteSpace: "nowrap", fontFamily: mono }}>
                    {stamp(event.at)}
                  </td>
                  <td className="px-3 py-2" style={{ fontSize: 11.5, color: t.text, whiteSpace: "nowrap" }}>
                    {LABELS[event.action] ?? event.action}
                  </td>
                  <td className="px-3 py-2" style={{ fontSize: 11, color: t.sub, fontFamily: mono, wordBreak: "break-all" }}>
                    {event.actorEmail ?? "—"}
                  </td>
                  <td className="px-3 py-2" style={{ fontSize: 11, color: t.sub, fontFamily: mono, wordBreak: "break-all" }}>
                    {event.target ?? "—"}
                  </td>
                  <td className="px-3 py-2" style={{ fontSize: 11, color: t.dim }}>
                    {event.detail ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

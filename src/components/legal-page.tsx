/**
 * The shell shared by the public information pages: `/privacy`, `/terms` and
 * `/guide`.
 *
 * These pages are read by people who are not signed in — a school head, a
 * parent, a data protection officer — so they wear the School Portal's paper
 * look rather than the console's dark one, and they carry no data of their own.
 * Every page ends on the same small footer, so a reader can move between the
 * three without going back through the sign-in screen.
 *
 * The palette below is the portal's (see `teacher-app.tsx`), repeated here so a
 * public page does not pull the whole portal bundle into its first load.
 */
import type { ReactNode } from "react";

const C = {
  bg: "#f3f1eb",
  surface: "#ffffff",
  surface2: "#f8f6f0",
  border: "#e0dccf",
  border2: "#cfc9b8",
  text: "#1b2430",
  sub: "#4c5664",
  dim: "#616b78",
  navy: "#123a6b",
  gold: "#8b5e0e",
};

const font = "'Outfit', system-ui, sans-serif";

/** One white card on the paper background — shared by sections and custom blocks. */
export const portalCard = {
  background: C.surface,
  border: `1px solid ${C.border}`,
  borderRadius: 14,
  padding: 20,
} as const;

export interface LegalSection {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
}

function Footer() {
  return (
    <footer
      className="flex items-center justify-between gap-3 flex-wrap"
      style={{
        marginTop: 34,
        paddingTop: 16,
        borderTop: `1px solid ${C.border}`,
        fontSize: 11.5,
        color: C.dim,
      }}
    >
      <span>SBFP School Portal · Urdaneta City Schools Division</span>
      <nav aria-label="Information pages" className="flex items-center gap-3 flex-wrap">
        <a href="/guide" style={{ color: C.navy, textDecoration: "none" }}>
          Guide
        </a>
        <a href="/privacy" style={{ color: C.navy, textDecoration: "none" }}>
          Privacy
        </a>
        <a href="/terms" style={{ color: C.navy, textDecoration: "none" }}>
          Terms
        </a>
      </nav>
    </footer>
  );
}

export function LegalPage({
  title,
  lede,
  updated,
  sections = [],
  children,
}: {
  title: string;
  lede: string;
  /** Month and year the text was last changed. */
  updated: string;
  sections?: LegalSection[];
  children?: ReactNode;
}) {
  return (
    <div style={{ minHeight: "100dvh", background: C.bg, color: C.text, fontFamily: font }}>
      <header style={{ background: C.surface, borderBottom: `1px solid ${C.border}` }}>
        <div className="mx-auto px-5 py-3 flex items-center gap-3" style={{ maxWidth: 780 }}>
          <img src="/school-health-wheel.svg" alt="" width={36} height={36} />
          <span>
            <a
              href="/"
              style={{ display: "block", fontSize: 15, fontWeight: 600, color: C.text, textDecoration: "none" }}
            >
              SBFP School Portal
            </a>
            <span style={{ display: "block", fontSize: 11, color: C.dim }}>
              Urdaneta City Schools Division
            </span>
          </span>
        </div>
      </header>

      <main className="mx-auto px-5 py-8 md:py-10" style={{ maxWidth: 780 }}>
        <p
          style={{
            fontSize: 10.5,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            fontWeight: 700,
            color: C.gold,
          }}
        >
          Information
        </p>
        <h1 style={{ fontSize: "clamp(24px, 6vw, 32px)", lineHeight: 1.2, fontWeight: 600, marginTop: 8 }}>
          {title}
        </h1>
        <p style={{ fontSize: 14.5, color: C.sub, marginTop: 10, lineHeight: 1.65 }}>{lede}</p>
        <p style={{ fontSize: 12, color: C.dim, marginTop: 8 }}>Last updated: {updated}</p>

        {sections.length > 0 && (
          <div className="flex flex-col gap-4 mt-6">
          {sections.map((section) => (
            <section key={section.heading} style={portalCard}>
              <h2 style={{ fontSize: 15.5, fontWeight: 600 }}>{section.heading}</h2>
              {section.paragraphs?.map((text) => (
                <p key={text} style={{ fontSize: 13.5, color: C.sub, lineHeight: 1.7, marginTop: 8 }}>
                  {text}
                </p>
              ))}
              {section.bullets && (
                <ul style={{ marginTop: 10, paddingLeft: 18, listStyleType: "disc" }}>
                  {section.bullets.map((item) => (
                    <li key={item} style={{ fontSize: 13.5, color: C.sub, lineHeight: 1.7, marginTop: 4 }}>
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
          </div>
        )}

        {children}

        <p style={{ marginTop: 22, fontSize: 12.5 }}>
          <a href="/" style={{ color: C.navy, textDecoration: "none" }}>
            ← Back to the School Portal
          </a>
        </p>

        <Footer />
      </main>
    </div>
  );
}

/** A callout inside a page, for the one sentence a reader must not miss. */
export function LegalNote({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div
      style={{
        background: C.surface2,
        border: `1px solid ${C.border2}`,
        borderRadius: 12,
        padding: "12px 14px",
        marginTop: 16,
        fontSize: 13,
        color: C.sub,
        lineHeight: 1.7,
      }}
    >
      <strong style={{ color: C.text }}>{title}</strong> {children}
    </div>
  );
}

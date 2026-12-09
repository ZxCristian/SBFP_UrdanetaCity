/**
 * The cookie notice on the public School Portal.
 *
 * This is a notice, not a consent gate: the site sets one essential cookie (the
 * sign-in session) and nothing else, so there is nothing to opt in to and the
 * notice never blocks the page. It names the one cookie, says where the rest of
 * the stored settings live, and links to the Privacy Notice. "Got it" remembers
 * the answer on this device.
 */
import { useEffect, useState } from "react";

const KEY = "sbfp.cookieNotice.v1";

const C = {
  surface: "#ffffff",
  border: "#cfc9b8",
  text: "#1b2430",
  sub: "#4c5664",
  navy: "#123a6b",
};

export function CookieNotice() {
  // Starts closed so the server and the first client render agree; the stored
  // answer is read right after mount, and only a first-time visitor sees it.
  const [open, setOpen] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(KEY) !== "dismissed") setOpen(true);
    } catch {
      // Private mode with storage blocked: show it once per visit rather than never.
      setOpen(true);
    }
  }, []);

  if (!open) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(KEY, "dismissed");
    } catch {
      /* storage blocked — the notice simply returns on the next visit */
    }
    setOpen(false);
  };

  return (
    <div
      role="region"
      aria-label="Cookie notice"
      style={{
        position: "fixed",
        left: 12,
        right: 12,
        bottom: 12,
        zIndex: 40,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          pointerEvents: "auto",
          width: "100%",
          maxWidth: 620,
          background: C.surface,
          border: `1px solid ${C.border}`,
          borderRadius: 12,
          boxShadow: "0 6px 24px rgba(27,36,48,0.12)",
          padding: "12px 14px",
          display: "flex",
          gap: 12,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <p style={{ flex: "1 1 260px", fontSize: 12.5, color: C.sub, lineHeight: 1.55, margin: 0 }}>
          This site uses one cookie — the session cookie that keeps you signed in — plus a few
          settings saved in your own browser. No advertising or tracking cookies.{" "}
          <a href="/privacy" style={{ color: C.navy, textDecoration: "underline" }}>
            Privacy Notice
          </a>
        </p>
        <button
          type="button"
          onClick={dismiss}
          style={{
            minHeight: 36,
            padding: "8px 16px",
            fontSize: 12.5,
            fontWeight: 600,
            borderRadius: 9,
            border: `1px solid ${C.navy}`,
            background: C.navy,
            color: "#fff",
            cursor: "pointer",
            fontFamily: "'Outfit', system-ui, sans-serif",
          }}
        >
          Got it
        </button>
      </div>
    </div>
  );
}

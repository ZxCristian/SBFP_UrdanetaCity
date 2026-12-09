/**
 * `/guide` — the page a new user is pointed at.
 *
 * The portal already walks a new school through four steps on its Overview tab,
 * but that help lived only behind a sign-in. This page says the same thing to
 * someone who is not signed in yet, in the order the work happens, and names
 * the tab to open for each step.
 */
import { createFileRoute } from "@tanstack/react-router";
import { LegalNote, LegalPage, portalCard } from "@/components/legal-page";

export const Route = createFileRoute("/guide")({
  component: GuidePage,
  head: () => ({
    meta: [
      { title: "How to use the portal · SBFP School Portal" },
      {
        name: "description",
        content:
          "A short guide for a new SBFP user: sign in, fill in the school profile, encode learners, read the Summary Table and send feedback.",
      },
    ],
  }),
});

const STEPS: { title: string; body: string; tab: string }[] = [
  {
    title: "Get your school's account",
    body: "The Division Office issues one account per school: a sign-in email and a temporary password. Ask the Technical Assistant of the School-Based Feeding Program if your school has none yet.",
    tab: "Before you start",
  },
  {
    title: "Sign in and change the password",
    body: "Open the School Portal and sign in with the email and temporary password. Then set a password only you know. If the school loses its password, ask the Technical Assistant of the School-Based Feeding Program for a new temporary password.",
    tab: "My Profile → Account",
  },
  {
    title: "Fill in the school information",
    body: "The school name, School ID, district, city or municipality, barangay, principal and feeding focal person are printed on Form 1A and Form 2, so they must be right before any learner is encoded.",
    tab: "My Profile",
  },
  {
    title: "Encode a learner",
    body: "Choose the period, then type the learner's name, sex, grade, section, birth date, date of weighing, weight and height. The body mass index and status appear as you type. Check them, then save.",
    tab: "Data Entry",
  },
  {
    title: "Check what you saved",
    body: "My Records lists every learner of the period; open one to edit it. A deleted record waits in Trash, so a wrong delete can be undone.",
    tab: "My Records · Trash",
  },
  {
    title: "Print the forms",
    body: "The Summary Table totals the period per grade level and prints Form 2. The school's own Form 1A and Form 2 exports come from the same records you just checked.",
    tab: "Summary Table",
  },
  {
    title: "Send feedback",
    body: "A question, a problem or a correction for the Division Office goes through Feedback. The Division Office's reply comes back onto the same card.",
    tab: "Feedback",
  },
];

const TIPS = [
  "Forgot the password: use Forgot your password? on the sign-in form. The emailed link works once, for 30 minutes.",
  "No reset email: check the spam folder, then wait one minute — only one link a minute is sent, and a new link replaces the old one.",
  "A learner is missing from the list: check the school year and the period at the top of Data Entry.",
  "A figure you typed is wrong: open the record in My Records and edit it. Nothing is final until you print the form.",
  "The screen will not load: reload once, then tell the SBFP Technical Assistant. Do not re-encode until it works.",
];

function GuidePage() {
  return (
    <LegalPage
      title="How to use the portal"
      lede="Seven steps from a new account to a printed form. The grey label above each step names the screen to open after you sign in."
      updated="December 2026"
    >
      <ol className="flex flex-col gap-3" style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {STEPS.map((step, i) => (
          <li key={step.title} style={{ ...portalCard, padding: 18, display: "flex", gap: 14, alignItems: "flex-start" }}>
            <span
              aria-hidden="true"
              style={{
                width: 28,
                height: 28,
                flex: "0 0 28px",
                borderRadius: 999,
                background: "#e7edf6",
                color: "#123a6b",
                display: "grid",
                placeItems: "center",
                fontSize: 12.5,
                fontWeight: 700,
              }}
            >
              {i + 1}
            </span>
            <div>
              <p style={{ fontSize: 10.5, letterSpacing: "0.14em", textTransform: "uppercase", color: "#616b78", fontWeight: 600 }}>
                {step.tab}
              </p>
              <h2 style={{ fontSize: 15, fontWeight: 600, color: "#1b2430", marginTop: 3 }}>{step.title}</h2>
              <p style={{ fontSize: 13.5, color: "#4c5664", lineHeight: 1.7, marginTop: 6 }}>{step.body}</p>
            </div>
          </li>
        ))}
      </ol>

      <section style={{ ...portalCard, marginTop: 16 }}>
        <h2 style={{ fontSize: 15.5, fontWeight: 600, color: "#1b2430" }}>When something goes wrong</h2>
        <ul style={{ marginTop: 10, paddingLeft: 18, listStyleType: "disc" }}>
          {TIPS.map((tip) => (
            <li key={tip} style={{ fontSize: 13.5, color: "#4c5664", lineHeight: 1.7, marginTop: 4 }}>
              {tip}
            </li>
          ))}
        </ul>
      </section>

      <LegalNote title="Still stuck?">
        Contact the Technical Assistant of the School-Based Feeding Program at the Urdaneta City
        Schools Division Office. Say which school, which tab and what you expected to see.
      </LegalNote>
    </LegalPage>
  );
}

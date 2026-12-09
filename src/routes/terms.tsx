/**
 * `/terms` — the rules for using the portal.
 *
 * These terms describe how the site is really handed out: the Division Office
 * issues one account per school, the school keeps its own records correct, and
 * the Division Office can put an account on hold. Nothing here claims more than
 * the app does.
 */
import { createFileRoute } from "@tanstack/react-router";
import { LegalNote, LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/terms")({
  component: TermsPage,
  head: () => ({
    meta: [
      { title: "Terms of Use · SBFP School Portal" },
      {
        name: "description",
        content:
          "The rules for using the SBFP School Portal: who may sign in, what a school must keep correct, and what the Division Office may change.",
      },
    ],
  }),
});

function TermsPage() {
  return (
    <LegalPage
      title="Terms of Use"
      lede="These terms cover the SBFP School Portal and the Division Console. By signing in you accept them."
      updated="December 2026"
      sections={[
        {
          heading: "Who may use the site",
          bullets: [
            "School personnel that the Division Office has given an account to. The Division Office issues one account per school.",
            "The Division Office account, which reads the division's records and issues the school accounts.",
            "An account is for its own school. Do not share the sign-in email or password, and do not let one school encode another school's learners.",
          ],
        },
        {
          heading: "Your side of the deal",
          bullets: [
            "Keep the school information correct — principal, feeding focal person, School ID, district and barangay — because it is printed on the SBFP forms.",
            "Encode the weights and heights you actually measured, and use the learner's real name and birth date.",
            "Change the temporary password after the first sign-in, and keep the new one to yourself.",
            "Send feedback through the Feedback tab. Do not use it to send unlawful, abusive or unrelated content.",
          ],
        },
        {
          heading: "What the site does with your entries",
          paragraphs: [
            "What you encode is saved to the division's records server, so the Division Office reads the same figures you do, on any device you sign in from. An export you download is your copy; the record on the server stays.",
            "The site is a working tool for the program, not an official certificate. The signed Form 1A, Form 2 and Summary Table that the school prints and signs remain the official documents.",
          ],
        },
        {
          heading: "Accounts that are put on hold",
          paragraphs: [
            "The Division Office may put an account on hold, for example when a school changes its feeding focal person or when an account is used for another school. A held account can still be restored from School Accounts by the Division Office.",
            "A password-reset link works once and stops working after 30 minutes. Repeated wrong passwords start a short cooldown; that is a protection, not a punishment.",
          ],
        },
        {
          heading: "Availability and changes",
          paragraphs: [
            "The site is offered as it is. The Division Office may change a form, a rule or a screen when the SBFP guidelines change, and may stop the service. It aims to warn schools before a change that needs re-encoding.",
            "If a page fails, reload it once. If it still fails, tell the SBFP Technical Assistant and encode nothing further until it works — a saved record is better than a lost one.",
          ],
        },
        {
          heading: "Data and privacy",
          paragraphs: [
            "The Privacy Notice explains what the site keeps, who can read it and how to ask for a correction or a removal. It is part of these terms.",
          ],
        },
      ]}
    >
      <LegalNote title="Questions about these terms?">
        Ask the Technical Assistant of the School-Based Feeding Program at the Urdaneta City
        Schools Division Office.
      </LegalNote>
    </LegalPage>
  );
}

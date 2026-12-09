/**
 * `/privacy` — what the site keeps, why, and who can read it.
 *
 * Written from what the app actually stores (see `src/lib/sbfp-domain.ts` for
 * the learner fields and `src/lib/sbfp-store.ts` for the school profile), so a
 * school or a parent gets a true answer instead of a template. The Division
 * Office's own Data Privacy notice stays the official document; this page says
 * so.
 */
import { createFileRoute } from "@tanstack/react-router";
import { LegalNote, LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/privacy")({
  component: PrivacyPage,
  head: () => ({
    meta: [
      { title: "Privacy Notice · SBFP School Portal" },
      {
        name: "description",
        content:
          "What the SBFP School Portal keeps, why it keeps it, who can read it, and how a school can correct or remove it.",
      },
    ],
  }),
});

function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Notice"
      lede="The School-Based Feeding Program portal holds school information and learner records for the Urdaneta City Schools Division. This page says what is kept, why, and who can read it."
      updated="December 2026"
      sections={[
        {
          heading: "Who looks after the data",
          paragraphs: [
            "The Urdaneta City Schools Division Office runs this site for the School-Based Feeding Program (SBFP). Each school holds the account the Division Office issues to it, and the Division Office reads what the schools encode.",
            "For a question about this page, or about the records of one school, contact the Technical Assistant of the School-Based Feeding Program at the Division Office.",
          ],
        },
        {
          heading: "What the site keeps",
          bullets: [
            "Account details: the name on the account, the sign-in email, and the school the account belongs to. The password is stored only as a protected hash — nobody, including the Division Office, can read it.",
            "School information printed on the SBFP forms: school name, School ID, district, city or municipality, barangay, principal, feeding focal person and the other profile fields.",
            "Learner records that the school encodes: name, sex, grade and section, date of birth, date of weighing, weight, height, the computed body mass index and nutritional status, and the yes/no answers Form 2 asks for (dewormed, 4Ps, previous SBFP years and so on).",
            "Feedback the school sends to the Division Office, the reply to it, and the rating attached to it.",
            "Error reports: if a page crashes, the app records the error message and the address of the page. It does not record what you typed into a form.",
          ],
        },
        {
          heading: "Why it is kept",
          paragraphs: [
            "The records are used to run the feeding program: to weigh and classify learners, to print Form 1A, Form 2 and the Summary Table, to report to the Division Office, and to answer a school's feedback.",
            "Learner records are personal data about children, so the site holds them only for this purpose. They are not sold, and they are not used for advertising.",
          ],
        },
        {
          heading: "Who can read it",
          bullets: [
            "The account of the school that encoded the record.",
            "The Division Office account, which reads every school's records for the division's report.",
            "The hosting provider (Vercel) and the database that stores the records, as the technical operators of the site.",
            "The email provider (Mailjet), which delivers a password-reset message when one is requested.",
          ],
          paragraphs: ["No other person or organisation is given the data."],
        },
        {
          heading: "Cookies and browser storage",
          bullets: [
            "One essential cookie: the session cookie that keeps you signed in. It is not used for tracking and it is removed when you sign out.",
            "Browser storage that remembers small settings on your own device, such as which tabs you have opened and whether you closed the cookie notice. It stays on your device.",
            "Anonymous speed and page-view counts from Vercel Analytics and Vercel Speed Insights. These use no cookies and do not identify a person.",
          ],
          paragraphs: ["There are no advertising cookies and no third-party trackers."],
        },
        {
          heading: "How long it is kept",
          paragraphs: [
            "Records stay while the school year and the program run, and while the Division Office keeps its SBFP reports. A school can ask the Division Office to correct a wrong record or to remove a learner who should no longer be listed.",
          ],
        },
        {
          heading: "Your rights",
          paragraphs: [
            "Under the Data Privacy Act of 2012 (Republic Act 10173) a person may be told what is kept about them, ask for it to be corrected, object to its use, and ask for it to be removed. For a learner, the request comes from the parent, guardian or the school.",
            "Send the request to the Division Office through the SBFP Technical Assistant. If it is not answered, a complaint can go to the National Privacy Commission.",
          ],
        },
      ]}
    >
      <LegalNote title="This page is a plain-language summary.">
        The official privacy notice of the Urdaneta City Schools Division Office, and the DepEd
        data privacy rules, apply in full.
      </LegalNote>
    </LegalPage>
  );
}

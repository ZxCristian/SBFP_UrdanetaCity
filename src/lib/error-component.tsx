import { useEffect } from "react";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { reportClientError } from "@/lib/report-client-error";

const FALLBACK_MESSAGE = "An unexpected error occurred. Try reloading the page.";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return FALLBACK_MESSAGE;
}

/**
 * The page a signed-in user sees for a URL the app does not have.
 *
 * Without this the router printed its own bare "Not Found", which looked like
 * a crash beside the rest of the console. It is deliberately not an error:
 * nothing failed, so nothing is reported, and the way back is one click.
 */
export function AppNotFoundComponent() {
  return (
    <main
      className={
        "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
        "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
      }
    >
      <span className="text-zinc-400 dark:text-zinc-500" aria-hidden="true">
        <TriangleAlert className="size-10" strokeWidth={2} />
      </span>
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="max-w-md text-sm text-zinc-500 dark:text-zinc-400">
        That address is not part of the SBFP app. Check the link, or go back to the sign-in page.
      </p>
      <a
        href="/"
        className={
          "mt-2 rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium " +
          "hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
        }
      >
        Back to the app
      </a>
    </main>
  );
}

export function AppErrorComponent({ error }: ErrorComponentProps) {
  // One report per crash, not one per render. The server route logs it with the
  // rest of the app's failures and forwards it to the optional webhook.
  useEffect(() => {
    reportClientError(error);
  }, [error]);

  return (
    <main
      className={
        "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
        "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
      }
    >
      <span className="text-red-500" aria-hidden="true">
        <TriangleAlert className="size-10" strokeWidth={2} />
      </span>
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="max-w-md text-sm break-words text-zinc-500 dark:text-zinc-400">
        {errorMessage(error)}
      </p>
    </main>
  );
}

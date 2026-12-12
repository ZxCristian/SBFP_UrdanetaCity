import { useEffect, useState } from "react";
import { syncWorkspace } from "@/lib/sbfp-store";
import { authClient } from "./client";
import { signInErrorMessage } from "./sign-in-error";

/** "1:05" / "0:42" for the lockout countdown. */
export function formatRetryAfter(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * The behavior both sign-in screens share: submit credentials, map the error,
 * wait for the identity's workspace, and expose busy/error state. The two
 * portals keep their own visual forms and copy.
 */
export function useEmailSignIn(options: {
  /** The School Portal requires both fields before calling Better Auth. */
  requireCredentials?: boolean;
  /** Extra guidance appended to a rejected email/password pair. */
  invalidCredentialsHint?: string;
  /**
   * The form has a one-time-code field (the Division Console). Without it, a
   * correct password on a protected account answers "Use the Division console"
   * instead of asking for a code the form cannot take.
   */
  supportsCode?: boolean;
} = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retryAfter, setRetryAfter] = useState(0);
  /** True once the password was right and the account wants its six digits. */
  const [codeRequired, setCodeRequired] = useState(false);
  const coolingDown = retryAfter > 0;

  // The server owns the durable cooldown; this is only its visible countdown.
  // Re-render once a second while it is running and stop as soon as it reaches
  // zero, so the form can be tried again without a reload.
  useEffect(() => {
    if (!coolingDown) return;
    const timer = window.setInterval(() => {
      setRetryAfter((seconds) => Math.max(0, seconds - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [coolingDown]);

  const signIn = async (
    email: string,
    password: string,
    code?: string,
  ): Promise<boolean> => {
    setError("");
    if (retryAfter > 0) return false;
    if (options.requireCredentials && (!email.trim() || !password)) {
      setError("Enter the email and password the Division Office gave you.");
      return false;
    }
    setBusy(true);
    try {
      const payload: { email: string; password: string; code?: string } = {
        email,
        password,
      };
      if (code) payload.code = code;
      const { data, error: authError } = await authClient.signIn.email(payload);
      if (!authError) {
        if ((data as { mfaRequired?: boolean } | null)?.mfaRequired === true) {
          if (options.supportsCode) {
            setCodeRequired(true);
            return false;
          }
          setError("This account needs its one-time code. Sign in at the Division console.");
          return false;
        }
        setRetryAfter(0);
        setCodeRequired(false);
        // Wait for this identity's workspace before handing the button back: the
        // page can then open with its data already on screen instead of flashing
        // the form again while the first read is in flight.
        await syncWorkspace(email.trim().toLowerCase(), true);
        return true;
      }
      {
        const failure = authError as typeof authError & {
          retryAfterSeconds?: number | null;
          code?: string | null;
        };
        const wait = Math.max(0, Math.ceil(Number(failure.retryAfterSeconds ?? 0) || 0));
        if (wait > 0) {
          setRetryAfter(wait);
          setError("");
          return false;
        }
        if (failure.code !== "INVALID_CODE") setCodeRequired(false);
        const message = signInErrorMessage(authError);
        setError(
          message === "That email and password do not match an account." &&
            options.invalidCredentialsHint
            ? `${message} ${options.invalidCredentialsHint}`
            : message,
        );
        return false;
      }
    } catch (err) {
      // A transport failure is not a credential problem, and its internal name
      // ("HTTPError", "Failed to fetch") tells the person at the form nothing.
      // Keep the real error in the console for whoever is debugging, and say
      // something usable here.
      console.error("[sign-in] the request failed", err);
      const raw = err instanceof Error ? err.message.trim() : "";
      setError(
        !raw || /^(HTTPError|Failed to fetch|Load failed|NetworkError)$/i.test(raw)
          ? "The sign-in service could not be reached. Try again in a moment."
          : raw,
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { busy, error, setError, retryAfter, codeRequired, signIn };
}

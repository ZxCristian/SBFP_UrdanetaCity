/**
 * Per-request Content-Security-Policy for the SSR pages.
 *
 * The browser receives one random nonce per request. TanStack Start puts the
 * same nonce on its hydration scripts (`router.options.ssr.nonce`), so the
 * policy can forbid inline scripts (`'unsafe-inline'` is gone from
 * `script-src`) while still letting the framework boot. Inline event handlers
 * stay blocked by `script-src-attr 'none'`.
 *
 * External scripts that already have an origin allowlist keep working:
 * `self` (Vercel Analytics and Speed Insights, dynamically added), grok.com
 * (the platform banner script) and va.vercel-scripts.com (debug builds). Do
 * not add `'strict-dynamic'` here: it ignores the host allowlist and would
 * block the platform script that has no nonce.
 *
 * Only the server imports this module. Request state lives in a WeakMap keyed
 * by the Request object, so concurrent requests never share a nonce.
 */
import { randomBytes } from "node:crypto";

const nonces = new WeakMap<Request, string>();

/** Make a fresh nonce for this request and remember it until the route renders. */
export function beginRequestNonce(request: Request): string {
  const nonce = randomBytes(16).toString("hex");
  nonces.set(request, nonce);
  return nonce;
}

/** The nonce created for this request, or undefined (server functions, health checks). */
export function nonceForRequest(request: Request): string | undefined {
  return nonces.get(request);
}

/**
 * The CSP string for one request's nonce.
 *
 * `development` adds the Vite hot-reload socket and drops the HTTPS upgrade
 * that would break plain http://localhost. Scripts are nonced in both modes.
 */
export function contentSecurityPolicy(
  nonce: string,
  { development = false }: { development?: boolean } = {},
): string {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self' https://grok.com https://*.grok.com https://*.grok-sandbox.com https://freebuff.com https://*.freebuff.com",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' https://grok.com https://va.vercel-scripts.com`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self'${development ? " ws: wss:" : ""} https://grok.com https://*.grok.com https://vitals.vercel-insights.com`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "form-action 'self'",
    ...(development ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

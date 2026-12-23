/**
 * Browser-side crash reports.
 *
 * The router's error boundary (`AppErrorComponent`) posts here so a client
 * crash is visible in the hosting logs (and the optional `ERROR_WEBHOOK_URL`),
 * instead of being confined to one visitor's console. This endpoint stores
 * nothing and touches no database; it only formats and forwards the report.
 *
 * Anyone can post here, so the address is rate limited: one address gets 20
 * reports a minute, and the rest are dropped with a 429. That keeps a stranger
 * from filling the log with noise while a real crash — which arrives once per
 * broken page load, not hundreds of times a second — still gets through. The
 * counter lives in memory, so on a serverless host the budget is per instance;
 * that is enough to turn a flood into a trickle.
 */
import { createFileRoute } from "@tanstack/react-router";
import { reportServerError } from "@/lib/report-error.server";

const MAX_BODY_BYTES = 8_000;
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;
/** Keeps a flood from growing the counter map without limit. */
const MAX_TRACKED_ADDRESSES = 5_000;

const hits = new Map<string, { count: number; resetAt: number }>();

function addressOf(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

/** Count this post against its address. True means "too many, drop it". */
function tooMany(request: Request): boolean {
  const now = Date.now();
  if (hits.size > MAX_TRACKED_ADDRESSES) {
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }
  const address = addressOf(request);
  const entry = hits.get(address);
  if (!entry || entry.resetAt <= now) {
    hits.set(address, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_PER_WINDOW;
}

export const Route = createFileRoute("/api/client-error")({
  server: {
    handlers: {
      // Only POST is accepted. Without GET and ANY, other methods fell
      // through to the HTML router and returned the app page with status 200.
      GET: async () => methodNotAllowed(),
      ANY: async () => methodNotAllowed(),
      POST: async ({ request }) => handleClientError(request),
    },
  },
});

/** A non-POST call gets a JSON 405 that names the one allowed method. */
function methodNotAllowed(): Response {
  return new Response(
    JSON.stringify({ ok: false, error: "Method Not Allowed. Use POST." }),
    {
      status: 405,
      headers: {
        "content-type": "application/json; charset=utf-8",
        Allow: "POST",
      },
    },
  );
}

async function handleClientError(request: Request): Promise<Response> {
  if (tooMany(request)) {
    return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
  }

  const body = await request.text().catch(() => "");
  if (!body || body.length > MAX_BODY_BYTES) {
    return new Response(null, { status: 204 });
  }

  let report: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(body) as unknown;
    if (parsed && typeof parsed === "object") report = parsed as Record<string, unknown>;
  } catch {
    report = { message: body.slice(0, 500) };
  }

  const message = typeof report.message === "string" ? report.message : "Client error";
  const error = new Error(message.slice(0, 500));
  if (typeof report.stack === "string") error.stack = report.stack.slice(0, 2000);

  reportServerError("client", error, {
    url: typeof report.url === "string" ? report.url.slice(0, 500) : undefined,
    source: "AppErrorComponent",
  });

  return new Response(null, { status: 204 });
}

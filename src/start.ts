/**
 * Server request setup for TanStack Start.
 *
 * - Creates a CSP nonce before the router renders, so `src/router.tsx` can
 *   pass it to TanStack Start and every hydration script carries it.
 * - Writes the strict `Content-Security-Policy` header on the response. The
 *   dev variant only adds the Vite hot-reload socket.
 * - Keeps the CSRF check on server functions. Defining a start instance turns
 *   off the framework's automatic default, so the same middleware is added
 *   here explicitly.
 */
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import {
  beginRequestNonce,
  contentSecurityPolicy,
} from "@/lib/security-headers.server";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

const securityHeaders = createMiddleware().server(async ({ request, next }) => {
  const nonce = beginRequestNonce(request);
  const result = await next();

  const isProduction =
    process.env.NODE_ENV === "production" || import.meta.env.PROD;
  const csp = contentSecurityPolicy(nonce, { development: !isProduction });
  if (result instanceof Response) {
    const headers = new Headers(result.headers);
    headers.set("Content-Security-Policy", csp);
    return new Response(result.body, {
      status: result.status,
      statusText: result.statusText,
      headers,
    });
  }
  result.response.headers.set("Content-Security-Policy", csp);
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [securityHeaders, csrfMiddleware],
}));

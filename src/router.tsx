import { createIsomorphicFn } from "@tanstack/react-start";
import { createRouter } from "@tanstack/react-router";
import { AppErrorComponent, AppNotFoundComponent } from "@/lib/error-component";
import { routeTree } from "./routeTree.gen";

/**
 * The CSP nonce for the current request. `src/start.ts` creates it before the
 * router renders; the browser has no nonce to read here.
 */
const currentNonce = createIsomorphicFn()
  .client(() => undefined)
  .server(async (): Promise<string | undefined> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { nonceForRequest } = await import("@/lib/security-headers.server");
    return nonceForRequest(getRequest());
  });

export async function getRouter() {
  const nonce = await currentNonce();
  return createRouter({
    routeTree,
    defaultErrorComponent: AppErrorComponent,
    defaultNotFoundComponent: AppNotFoundComponent,
    ...(nonce ? { ssr: { nonce } } : {}),
  });
}

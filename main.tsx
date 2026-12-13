import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import superjson from "superjson";

import { App } from "./App";
import { SessionProvider } from "./components/SessionProvider";
import { copy } from "./data/copy";
import type { AppRouter } from "./server/src/router.ts";
import { TRPCProvider } from "./trpc";
import { classifyError } from "./utils/apiError";
import { apiUrl } from "./utils/apiUrl";
import { businessHeaders } from "./utils/chosenBusiness";
import { isFramed, mountFramedRefusal } from "./utils/framing";

import "./assets/main.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");

if (isFramed()) {
  mountFramedRefusal(root, copy.framedRefusal);
} else {
  // No retries: an unreachable API (the static site, or the server not started) should say so at once.
  // A call that answers "signed out" (the session ended, or the approval was removed) asks the
  // server again who this is, which sends the person to the sign-in page. One that answers
  // "suspended" does too, so the business's pages give way to the suspended page.
  const queryClient: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    queryCache: new QueryCache({
      onError: (error) => {
        const problem = classifyError(error);
        if (problem === "signedOut" || problem === "suspended")
          void queryClient.invalidateQueries({ queryKey: [["session"]] });
      },
    }),
  });
  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: apiUrl("/trpc"),
        transformer: superjson,
        headers: businessHeaders,
        // The session cookie goes along when the API is on another origin of this site.
        fetch: (url, options) => fetch(url, { ...options, credentials: "include" }),
      }),
    ],
  });

  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          <SessionProvider>
            <App />
          </SessionProvider>
        </TRPCProvider>
      </QueryClientProvider>
    </StrictMode>
  );
}

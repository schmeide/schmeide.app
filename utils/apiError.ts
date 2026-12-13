import { TRPCClientError } from "@trpc/client";

export type ApiProblem =
  | "unreachable"
  | "signedOut"
  | "notFound"
  | "forbidden"
  | "conflict"
  | "badRequest"
  | "tooMany"
  | "unavailable"
  | "suspended"
  | "other";

// An error with no tRPC code never reached the server: it is down, or this is the static site.
export const classifyError = (error: unknown): ApiProblem => {
  if (!(error instanceof TRPCClientError)) return "other";
  const data: unknown = error.data;
  const code = typeof data === "object" && data && "code" in data ? data.code : undefined;
  if (!code) return "unreachable";
  if (code === "UNAUTHORIZED") return "signedOut";
  if (code === "NOT_FOUND") return "notFound";
  if (code === "FORBIDDEN") return "forbidden";
  if (code === "CONFLICT") return "conflict";
  if (code === "BAD_REQUEST") return "badRequest";
  if (code === "TOO_MANY_REQUESTS") return "tooMany";
  // The server answered, but something it relies on (the model) did not.
  if (code === "SERVICE_UNAVAILABLE") return "unavailable";
  // The business is suspended (server/src/router.ts `callerOf`).
  if (code === "PRECONDITION_FAILED") return "suspended";
  return "other";
};

// Client-side entry point to the generative design engine (#345).
// Re-exports pure TypeScript directly from the server module with zero duplication.
export * from "../server/src/services/designSpace.ts";
export type { Colors, Theme } from "../server/src/services/designStyles.ts";

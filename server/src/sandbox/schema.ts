// The database schema tier check in a checks pod (SCHMEIDE_RUNNER=kubernetes), after make build
// in the project's clone: prints what runChecks reports on the host and exits with the number of
// problems, or prints the extracted schema marker when passing (#265).
// SCHMEIDE_TIER is the project's allowed tier (defaulting to "build").
import { schemaMarker } from "../kube/jobs.ts";
import {
  extractWorkspaceSchema,
  schemaReport,
  schemaTierProblems,
} from "../services/schemaCheck.ts";
import { PROJECT_TIERS, type ProjectTier } from "../services/tierRules.ts";

const rawTier = process.env.SCHMEIDE_TIER;
const allowedTier: ProjectTier =
  rawTier && (PROJECT_TIERS as readonly string[]).includes(rawTier)
    ? (rawTier as ProjectTier)
    : "build";

const tables = await extractWorkspaceSchema(process.cwd());
const problems = schemaTierProblems({ tables, allowedTier });
if (problems.length > 0) {
  console.log(schemaReport(problems));
  process.exitCode = Math.min(problems.length, 255);
} else {
  console.log(schemaMarker(tables));
}

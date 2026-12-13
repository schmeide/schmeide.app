import { useQueryClient } from "@tanstack/react-query";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { inferRouterOutputs } from "@trpc/server";

import type { AppRouter } from "./server/src/router.ts";

export const { TRPCProvider, useTRPC, useTRPCClient } = createTRPCContext<AppRouter>();

type Outputs = inferRouterOutputs<AppRouter>;
export type Project = Outputs["projects"]["get"]["project"];
export type ListedProject = Outputs["projects"]["list"][number];
export type ServerAttentionItem = Outputs["projects"]["needsAttention"][number];
export type TenantSecurityNotice = Outputs["projects"]["securityNotices"][number];
export type ProjectLook = Outputs["projects"]["look"];
export type Build = NonNullable<Outputs["projects"]["get"]["latestBuild"]>;
export type BuildEvent = Outputs["builds"]["events"][number];
export type BuildSummary = Outputs["builds"]["summaries"][number];
export type ListedBuild = Outputs["builds"]["list"]["builds"][number];
export type BuiltChange = Outputs["projects"]["get"]["changes"][number];
export type LeftOutVersion = Outputs["projects"]["get"]["leftOut"][number];
export type Usage = Outputs["projects"]["get"]["usage"];
export type TimeTotals = Outputs["projects"]["get"]["time"];
export type SpecSections = NonNullable<Outputs["projects"]["get"]["specSections"]>;
export type SpecLine = SpecSections["whatItDoes"][number];
export type BuildEstimate = NonNullable<Outputs["projects"]["get"]["estimate"]>;
export type ProjectTierInfo = Outputs["projects"]["tier"];
export type ProjectTier = ProjectTierInfo["tier"];
export type TierCause = ProjectTierInfo["causes"][number];
export type ProjectHeadsUps = Outputs["projects"]["headsUps"];
export type HeadsUpItem = ProjectHeadsUps["headsUps"][number];
export type ProjectConfirmation = ProjectHeadsUps["confirmations"][number];
export type HeadsUpLevel = HeadsUpItem["level"];
export type ProjectLifecycle = Outputs["projects"]["get"]["lifecycle"];
export type ProjectStatus = Project["status"];
export type PlannedFeature = Outputs["projects"]["checks"][number];
export type VersionFeature = Outputs["builds"]["acceptance"][number];
export type StagingFeatures = Outputs["projects"]["acceptance"];
export type Interview = Outputs["interview"]["get"];
export type AnswerChangePreview = Outputs["interview"]["previewChange"];
export type ReadBack = Outputs["readBack"]["get"];
export type Design = Outputs["design"]["get"];
export type MockupsState = Outputs["mockups"]["get"];
export type MockupScreen = MockupsState["screens"][number];
export type PlanItem = Interview["items"][number];
export type Question = Interview["questions"][number];
export type Account = Outputs["account"]["get"];
export type EmailPreference = Outputs["account"]["getEmailPreferences"]["preferences"][number];
export type Answer = NonNullable<Question["answer"]>;
export type AuditEntry = Outputs["admin"]["audit"]["list"]["entries"][number];
export type ReviewItem = Outputs["admin"]["review"]["list"]["entries"][number];
export type ReviewOpen = Outputs["admin"]["review"]["open"];
export type OrphanListData = Outputs["admin"]["orphans"]["list"];
export type OrphanItem = OrphanListData["orphans"][number];
export type OrphanKindConfig = OrphanListData["config"][number];
export type AffectedProjectMatch = Outputs["admin"]["incidents"]["previewAffected"][number];
export type SecurityIncidentEntry = Outputs["admin"]["incidents"]["list"][number];
export type BusinessEntry = Outputs["admin"]["businesses"]["list"]["entries"][number];
export type BusinessPage = Outputs["admin"]["businesses"]["get"];
export type PersonEntry = Outputs["admin"]["people"]["list"]["entries"][number];
export type HostedProject = Outputs["admin"]["projects"]["list"]["entries"][number];
export type ProjectResources = Outputs["admin"]["projects"]["resources"][number];
export type BehindTemplateData = Outputs["admin"]["templates"]["behind"];
export type BehindTemplateProject = BehindTemplateData["behind"][number];
export type UsageSummaryData = Outputs["admin"]["usage"]["summary"];
export type TenantUsageSummary = Outputs["usage"]["summary"];
export type ProjectUsageSummary = TenantUsageSummary["byProject"][number];
export type BuildUsageSummary = ProjectUsageSummary["builds"][number];
export type BusinessDetails = Outputs["business"]["get"];
export type BusinessActivity = Outputs["business"]["activity"];
export type BusinessClosureStatus = Outputs["business"]["closure"];
export type BusinessExitReason = NonNullable<
  NonNullable<BusinessClosureStatus["closure"]>["reason"]
>;
export type Member = BusinessDetails["members"][number];
export type Invitation = BusinessDetails["invitations"][number];
export type MemberRole = Member["role"];
export type SupportNotice = Outputs["support"]["notice"];
export type AnnualReportStats = Outputs["support"]["reportStats"];
export type ProjectModeration = Outputs["projects"]["moderation"];
export type AdminModerationItem = Outputs["admin"]["moderation"]["list"][number];
export type AskList = Outputs["ask"]["list"];
export type ProjectQuestion = AskList["questions"][number];
export type MovingOverState = Outputs["projects"]["movingOver"];
export type MovingOverStepId = MovingOverState["applicableSteps"][number];
export type MovingOverStepStatus = MovingOverState["steps"][number]["status"];
export type MovingOverSummary = NonNullable<ListedProject["movingOver"]>;
export type ProjectStatsResult = Outputs["projects"]["stats"];
export type AppStatsDay = ProjectStatsResult["days"][number];
export type ProjectAccess = Outputs["projects"]["access"];
export type AppAccessMode = ProjectAccess["mode"];
export type AppInvite = ProjectAccess["invites"][number];
export type ProjectDomainInfo = NonNullable<Outputs["projects"]["domain"]>;
export type SharedDomainSteps = Outputs["domains"]["sharedSteps"];
export type DomainState = ProjectDomainInfo["state"];
export type DnsProvider = ProjectDomainInfo["provider"];
export type DnsRecordSpec = ProjectDomainInfo["expectedRecords"][number];
export type AppTableDescription = Outputs["projects"]["dataTables"]["tables"][number];
export type AppImportPreview = Outputs["projects"]["previewImport"];
export type AppImportResult = Outputs["projects"]["runImport"];
export type AppUndoImportResult = Outputs["projects"]["undoImport"];
export type AppBrowseResult = Outputs["projects"]["browseTable"];
export type AppDatabaseCopy = Outputs["projects"]["databaseCopies"][number];
export type PersonSearchResult = Outputs["projects"]["searchPersonData"];
export type PersonTableMatch = PersonSearchResult["matches"][number];
export type UnsearchableTable = PersonSearchResult["unsearchableTables"][number];
export type PersonExportResult = Outputs["projects"]["exportPersonData"];
export type PersonDeleteResult = Outputs["projects"]["deletePersonData"];
export type PersonSearchKind = "any" | "email" | "name" | "phone";
export type PersonTableAction = "delete" | "blank";
export type PlanSection = PlanItem["section"];
export type ProjectFile = Outputs["files"]["list"][number];
export type FileReadResult = Outputs["files"]["read"];
export type WebsiteReadResult = Outputs["website"]["read"];

// How often a spec in progress, a running build, or its log is checked.
export const POLL_MS = 2000;

export const useRefreshBusiness = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: trpc.business.pathKey() });
};

// Refetches every projects.* query after a change.
export const useRefreshProjects = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() });
};

import type { ReactNode } from "react";

import { copy } from "../data/copy";
import type { RouteName, RouteParams } from "../utils/routes";
import { AccountPage } from "./AccountPage";
import { AdminAdminsPage } from "./AdminAdminsPage";
import { AdminAuditPage } from "./AdminAuditPage";
import { AdminBusinessPage } from "./AdminBusinessPage";
import { AdminBusinessesPage } from "./AdminBusinessesPage";
import { AdminIncidentsPage } from "./AdminIncidentsPage";
import { AdminOrphansPage } from "./AdminOrphansPage";
import { AdminPage } from "./AdminPage";
import { AdminPeoplePage } from "./AdminPeoplePage";
import { AdminProjectsPage } from "./AdminProjectsPage";
import { AdminReviewPage } from "./AdminReviewPage";
import { AdminUsagePage } from "./AdminUsagePage";
import { BusinessPage } from "./BusinessPage";
import { EmailPreviewPage } from "./EmailPreviewPage";
import { FirstRun } from "./FirstRun";
import { HelpPage } from "./HelpPage";
import { NotFoundPage } from "./NotFoundPage";
import { PlaceholderPage } from "./PlaceholderPage";
import { ProjectList } from "./ProjectList";
import { ProjectPage } from "./ProjectPage";
import { ReportStatsPanel } from "./ReportStatsPanel";
import { SetPasswordPage } from "./SetPasswordPage";
import { SharedDomainPage } from "./SharedDomainPage";
import { SignInPage } from "./SignInPage";
import { SignUpPage } from "./SignUpPage";
import { StartPage } from "./StartPage";
import { TodayPage } from "./TodayPage";
import { UsagePage } from "./UsagePage";

const placeholder = (name: RouteName) => () => <PlaceholderPage title={copy.routes[name]} />;

// The page of every route. A route added to utils/routes.ts does not compile until it has one.
const pages: Readonly<Record<RouteName, (params: RouteParams) => ReactNode>> = {
  apps: () => <ProjectList />,
  start: () => <StartPage />,
  startExisting: () => <TodayPage />,
  // One key for the six views, so moving between them keeps the page and what was typed.
  project: ({ id }) => <ProjectPage key={id} id={Number(id)} view="overview" />,
  projectChanges: ({ id }) => <ProjectPage key={id} id={Number(id)} view="changes" />,
  projectVersions: ({ id }) => <ProjectPage key={id} id={Number(id)} view="versions" />,
  projectUsers: ({ id }) => <ProjectPage key={id} id={Number(id)} view="users" />,
  projectInformation: ({ id }) => <ProjectPage key={id} id={Number(id)} view="information" />,
  projectSettings: ({ id }) => <ProjectPage key={id} id={Number(id)} view="settings" />,
  usage: () => <UsagePage />,
  billing: placeholder("billing"),
  business: () => <BusinessPage />,
  account: () => <AccountPage />,
  welcome: () => <FirstRun />,
  admin: () => <AdminPage />,
  adminBusinesses: () => <AdminBusinessesPage />,
  adminBusiness: ({ id }) => <AdminBusinessPage key={id} id={Number(id)} />,
  adminPeople: () => <AdminPeoplePage />,
  adminAdmins: () => <AdminAdminsPage />,
  adminProjects: () => <AdminProjectsPage />,
  adminUsage: () => <AdminUsagePage />,
  adminAudit: () => <AdminAuditPage />,
  adminReview: () => <AdminReviewPage />,
  adminOrphans: () => <AdminOrphansPage />,
  adminIncidents: () => <AdminIncidentsPage />,
  help: () => <HelpPage />,
  go: () => null,
  signIn: () => <SignInPage />,
  signUp: () => <SignUpPage />,
  setPassword: () => <SetPasswordPage />,
  terms: placeholder("terms"),
  privacy: placeholder("privacy"),
  acceptableUse: placeholder("acceptableUse"),
  report: () => (
    <>
      <PlaceholderPage title={copy.routes.report} note={copy.report.lookedAt} />
      <ReportStatsPanel />
    </>
  ),
  domainSetup: ({ token }) => <SharedDomainPage token={String(token ?? "")} />,
  devEmails: () => (import.meta.env.DEV ? <EmailPreviewPage /> : <NotFoundPage />),
};

type Props = { readonly name: RouteName; readonly params: RouteParams };

export function RoutePage({ name, params }: Props) {
  return pages[name](params);
}

import { copy } from "../data/copy";
import { PLANS, RENAMED_PLANS } from "./plans";
import { isAdmin, type Session } from "./session";

// Who may open a route: anyone, a signed-in person, a signed-in person with a business, or a
// person with the platform admin role. The server checks again; this only picks the page.
export type Access = "public" | "signedIn" | "business" | "admin";

// The one route table. `:id` is a numeric id; `:token` is a non-empty string token. Paths, not
// hashes: sign-in links, invitations, and payment returns arrive as full addresses with query values.
const table = {
  apps: { path: "/", access: "business" },
  start: { path: "/new", access: "business" },
  startExisting: { path: "/new/existing", access: "business" },
  project: { path: "/projects/:id", access: "business" },
  projectChanges: { path: "/projects/:id/changes", access: "business" },
  projectVersions: { path: "/projects/:id/versions", access: "business" },
  projectUsers: { path: "/projects/:id/users", access: "business" },
  projectInformation: { path: "/projects/:id/information", access: "business" },
  projectSettings: { path: "/projects/:id/settings", access: "business" },
  usage: { path: "/usage", access: "business" },
  billing: { path: "/billing", access: "business" },
  business: { path: "/business", access: "business" },
  account: { path: "/account", access: "signedIn" },
  welcome: { path: "/welcome", access: "signedIn" },
  admin: { path: "/admin", access: "admin" },
  adminBusinesses: { path: "/admin/businesses", access: "admin" },
  adminBusiness: { path: "/admin/businesses/:id", access: "admin" },
  adminPeople: { path: "/admin/people", access: "admin" },
  adminAdmins: { path: "/admin/admins", access: "admin" },
  adminProjects: { path: "/admin/projects", access: "admin" },
  adminUsage: { path: "/admin/usage", access: "admin" },
  adminAudit: { path: "/admin/audit", access: "admin" },
  adminReview: { path: "/admin/review", access: "admin" },
  adminOrphans: { path: "/admin/orphans", access: "admin" },
  adminIncidents: { path: "/admin/incidents", access: "admin" },
  help: { path: "/help", access: "public" },
  // The front door from schmeide.com. It renders nothing: `goTo` sends the person on.
  go: { path: "/go", access: "public" },
  signIn: { path: "/sign-in", access: "public" },
  signUp: { path: "/sign-up", access: "public" },
  setPassword: { path: "/set-password", access: "public" },
  terms: { path: "/terms", access: "public" },
  privacy: { path: "/privacy", access: "public" },
  acceptableUse: { path: "/acceptable-use", access: "public" },
  report: { path: "/report", access: "public" },
  domainSetup: { path: "/domain-setup/:token", access: "public" },
  devEmails: { path: "/dev/emails", access: "public" },
} as const satisfies Record<string, { readonly path: string; readonly access: Access }>;

export type RouteName = keyof typeof table;
export type Route = {
  readonly name: RouteName;
  readonly path: string;
  readonly access: Access;
  readonly title: string;
};
export type RouteParams = Readonly<Record<string, number | string>>;
export type RouteMatch = { readonly route: Route; readonly params: RouteParams };

// The pages a person arriving from schmeide.com sees before they have a business. They sit in the
// entry frame, not the app shell: no app navigation, and the logo leads back to schmeide.com.
export const entryRoutes: ReadonlySet<RouteName> = new Set<RouteName>([
  "signIn",
  "signUp",
  "setPassword",
  "welcome",
]);

// Routes that exist only in development builds; production treats them as not found.
export const devRoutes: ReadonlySet<RouteName> = new Set<RouteName>(["devEmails"]);

const names = Object.keys(table) as RouteName[];

export const routes: readonly Route[] = names.map((name) => ({
  name,
  ...table[name],
  title: copy.routes[name],
}));

const segments = (path: string) => path.split("/").filter(Boolean);
const ID = /^\d+$/;
const TOKEN = /^[A-Za-z0-9._~-]+$/;

// The route a pathname names, or null when it names none. A trailing slash is ignored.
export const matchRoute = (pathname: string, dev = import.meta.env.DEV): RouteMatch | null => {
  const parts = segments(pathname);
  for (const route of routes) {
    if (!dev && devRoutes.has(route.name)) continue;
    const pattern = segments(route.path);
    if (pattern.length !== parts.length) continue;
    const params: Record<string, number | string> = {};
    const fits = pattern.every((segment, index) => {
      if (!segment.startsWith(":")) return segment === parts[index];
      const key = segment.slice(1);
      if (key === "token") {
        const raw = parts[index];
        if (!TOKEN.test(raw)) return false;
        params[key] = raw;
        return true;
      }
      if (!ID.test(parts[index])) return false;
      params[key] = Number(parts[index]);
      return true;
    });
    if (fits) return { route, params };
  }
  return null;
};

export const pathTo = (name: RouteName, params: RouteParams = {}): string =>
  table[name].path.replace(/:(\w+)/g, (_, key: string) => {
    const value = params[key];
    return typeof value === "string" ? encodeURIComponent(value) : String(value);
  });

// The longest help subject the server accepts (HELP_SUBJECT_MAX in server/src/db/schema.ts).
export const HELP_SUBJECT_MAX = 200;
// Cap pre-filled help message in query strings so links stay short and safe.
export const HELP_MESSAGE_PREFILL_MAX = 1500;

// Builds a `/help` link with optional pre-filled app, subject, and message query parameters.
export const helpPath = (
  options: {
    readonly projectId?: number;
    readonly subject?: string;
    readonly message?: string;
  } = {}
): string => {
  const params = new URLSearchParams();
  if (options.projectId !== undefined) params.set("project", String(options.projectId));
  const subject = options.subject?.trim();
  if (subject) params.set("subject", subject.slice(0, HELP_SUBJECT_MAX));
  const message = options.message?.trim();
  if (message) params.set("message", message.slice(0, HELP_MESSAGE_PREFILL_MAX));
  const query = params.toString();
  return query ? `${pathTo("help")}?${query}` : pathTo("help");
};

// Reads pre-filled app, subject, and message from `/help` query parameters, ignoring invalid values.
export const helpPrefillFrom = (
  search: string
): { readonly projectId: number | null; readonly subject: string; readonly message: string } => {
  const params = new URLSearchParams(search);
  const rawProject = params.get("project");
  const projectId =
    rawProject && ID.test(rawProject) && Number(rawProject) > 0 ? Number(rawProject) : null;
  const subject = (params.get("subject") ?? "").trim().slice(0, HELP_SUBJECT_MAX);
  const message = (params.get("message") ?? "").trim().slice(0, HELP_MESSAGE_PREFILL_MAX);
  return { projectId, subject, message };
};

// A path on this site, or null. Rejects another origin and a protocol-relative path (`//evil`).
export const sitePath = (value: string | null): string | null =>
  value && /^\/(?![/\\])/.test(value) ? value : null;

// Where sign-in returns to: only a path on this site, never another origin.
export const nextPath = (search: string): string =>
  sitePath(new URLSearchParams(search).get("next")) ?? pathTo("apps");

// The plan ids schmeide.com's pricing page may send with `?plan=<id>`: the ones `GET /plans` answers.
export const KNOWN_PLANS: readonly string[] = PLANS.map((plan) => plan.id);

// The plan a person chose on schmeide.com: only a known id, or a renamed one resolved to its
// replacement, otherwise null without an error. It is never put into the page.
export const planFrom = (
  search: string,
  known: readonly string[] = KNOWN_PLANS,
  renamed: ReadonlyMap<string, string> = RENAMED_PLANS
): string | null => {
  const asked = new URLSearchParams(search).get("plan");
  const plan = asked && (renamed.get(asked) ?? asked);
  return plan && known.includes(plan) ? plan : null;
};

// `path` with the known plan from `search` added to its query, so the plan travels with the
// person: through a redirect, a provider sign-in (inside `next`), and the set-password link, on to
// checkout (#61). Nothing is stored. A path that already names a plan keeps its own.
export const carryPlan = (
  path: string,
  search: string,
  known: readonly string[] = KNOWN_PLANS
): string => {
  const plan = planFrom(search, known);
  if (!plan) return path;
  const [pathname, query = ""] = path.split("?");
  const params = new URLSearchParams(query);
  if (params.has("plan")) return path;
  params.set("plan", plan);
  return `${pathname}?${params.toString()}`;
};

// Invitation-only until the sign-up screen (#46) replaces the placeholder. `/go` sends a
// signed-out person to sign-in until this is true.
export const SIGN_UP_OPEN = false;

// What schmeide.com may put in `intent` on `/go`. Anything else is dropped. The site's helper
// keeps this same list.
export const GO_INTENTS = ["describe", "pricing", "sign-in"] as const;
export type GoIntent = (typeof GO_INTENTS)[number];

// The intent on an address: only one of `GO_INTENTS`, otherwise null without an error.
export const intentFrom = (search: string): GoIntent | null => {
  const intent = new URLSearchParams(search).get("intent");
  return intent !== null && (GO_INTENTS as readonly string[]).includes(intent)
    ? (intent as GoIntent)
    : null;
};

// `/go` with only the plan and intent that are trusted, so both can ride inside `next`. An idea
// never belongs here: it stays in the fragment and then in this tab.
const goReturn = (search: string, known: readonly string[]): string => {
  const params = new URLSearchParams();
  const plan = planFrom(search, known);
  const intent = intentFrom(search);
  if (plan) params.set("plan", plan);
  if (intent) params.set("intent", intent);
  const query = params.toString();
  return query ? `${pathTo("go")}?${query}` : pathTo("go");
};

const withNext = (path: string, next: string): string => `${path}?next=${encodeURIComponent(next)}`;

// Where `/go` sends this person. A pure function of the session and the address, like `guard`.
// `hasIdea` is whether this tab is carrying a sentence; the sentence itself stays out of the URL.
// Checkout (#61) is not in the app yet, so a known plan ends at home once they have a business.
export const goTo = (
  session: Session,
  location: { readonly search: string; readonly hasIdea: boolean },
  signUpOpen = SIGN_UP_OPEN,
  known: readonly string[] = KNOWN_PLANS
): string => {
  const back = goReturn(location.search, known);
  if (!session.person) return withNext(pathTo(signUpOpen ? "signUp" : "signIn"), back);
  if (session.businesses.length === 0) return withNext(pathTo("welcome"), back);
  if (location.hasIdea) return pathTo("start");
  return pathTo("apps");
};

// Where an approval sends someone. While no provider is configured, it is the set-password link
// with `next` pointing at `/go`. Once a provider is on, it is `/go?intent=sign-in`, so a person
// with Google or Microsoft is not pushed into a password (#147).
export const approvalEntryUrl = (origin: string, token: string, providersOn: boolean): string => {
  const root = origin.replace(/\/+$/, "");
  if (providersOn) return `${root}${pathTo("go")}?intent=sign-in`;
  return `${root}${pathTo("setPassword")}?token=${encodeURIComponent(token)}&next=${encodeURIComponent(pathTo("go"))}`;
};

export type Guarded =
  { readonly kind: "page" } | { readonly kind: "redirect"; readonly to: string };

const redirect = (to: string): Guarded => ({ kind: "redirect", to });

// Decides whether this session may see the route, and where it goes instead when it may not.
export const guard = (
  route: Route,
  session: Session,
  location: { readonly pathname: string; readonly search: string },
  known: readonly string[] = KNOWN_PLANS
): Guarded => {
  const carried = (path: string) => carryPlan(path, location.search, known);
  const asked = location.pathname + location.search;
  if (!session.person) {
    if (route.access === "public") return { kind: "page" };
    const home = asked === pathTo("apps");
    return redirect(
      home ? pathTo("signIn") : `${pathTo("signIn")}?next=${encodeURIComponent(asked)}`
    );
  }
  if (route.name === "signIn" || route.name === "signUp")
    return redirect(carried(nextPath(location.search)));
  if (route.access === "admin" && !isAdmin(session)) return redirect(pathTo("apps"));
  const hasBusiness = session.businesses.length > 0;
  if (route.access === "business" && !hasBusiness) {
    if (isAdmin(session)) return redirect(pathTo("admin"));
    // First-run setup, then on to the page they asked for: an app they began describing on
    // schmeide.com before signing up, say.
    const home = location.pathname === pathTo("apps");
    const welcome = pathTo("welcome");
    return redirect(carried(home ? welcome : `${welcome}?next=${encodeURIComponent(asked)}`));
  }
  if (route.name === "welcome" && hasBusiness) return redirect(carried(nextPath(location.search)));
  return { kind: "page" };
};

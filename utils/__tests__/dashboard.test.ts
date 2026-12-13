import { copy } from "../../data/copy";
import { aListedProject, aUsageSummary } from "../../components/__tests__/fakeApi";
import {
  buildAttentionItems,
  canOpenApp,
  displayAddress,
  formatAttentionItems,
  isCanceledBuild,
  isFailedBuild,
  monthlySpendTotalUsd,
  partitionProjects,
} from "../dashboard";

describe("partitionProjects", () => {
  it("separates built, building, offline, and failed apps from apps not built yet", () => {
    const projects = [
      aListedProject({ id: 1, name: "Live app", status: "live" }),
      aListedProject({ id: 2, name: "Draft app", status: "draft" }),
      aListedProject({ id: 3, name: "Writing spec", status: "spec_generating" }),
      aListedProject({ id: 4, name: "Spec ready", status: "spec_ready" }),
      aListedProject({ id: 5, name: "Failed spec", status: "draft", specError: "timed_out" }),
      aListedProject({ id: 6, name: "Building app", status: "building" }),
      aListedProject({ id: 7, name: "Offline app", status: "stopped" }),
      aListedProject({ id: 8, name: "Failed app", status: "failed", latestBuildStatus: "failed" }),
      aListedProject({
        id: 9,
        name: "Canceled app",
        status: "failed",
        latestBuildStatus: "canceled",
      }),
    ];

    const { built, unbuilt } = partitionProjects(projects);

    expect(built.map((project) => project.id)).toEqual([1, 6, 7, 8, 9]);
    expect(unbuilt.map((project) => project.id)).toEqual([2, 3, 4, 5]);
  });
});

describe("build status helpers", () => {
  it("distinguishes a canceled build from a failed build", () => {
    const canceled = aListedProject({ status: "failed", latestBuildStatus: "canceled" });
    const failed = aListedProject({ status: "failed", latestBuildStatus: "failed" });
    const failedUnknown = aListedProject({ status: "failed", latestBuildStatus: null });
    const live = aListedProject({ status: "live", latestBuildStatus: "passed" });

    expect(isCanceledBuild(canceled)).toBe(true);
    expect(isFailedBuild(canceled)).toBe(false);

    expect(isCanceledBuild(failed)).toBe(false);
    expect(isFailedBuild(failed)).toBe(true);

    expect(isCanceledBuild(failedUnknown)).toBe(false);
    expect(isFailedBuild(failedUnknown)).toBe(true);

    expect(isCanceledBuild(live)).toBe(false);
    expect(isFailedBuild(live)).toBe(false);
  });
});

describe("canOpenApp", () => {
  it("is true only when an app is live and has a previewUrl", () => {
    expect(canOpenApp({ status: "live", previewUrl: "https://invoices.schmeide.app" })).toBe(true);
    expect(canOpenApp({ status: "live", previewUrl: null })).toBe(false);
    expect(canOpenApp({ status: "stopped", previewUrl: "https://invoices.schmeide.app" })).toBe(
      false
    );
    expect(canOpenApp({ status: "building", previewUrl: "https://invoices.schmeide.app" })).toBe(
      false
    );
    expect(canOpenApp({ status: "failed", previewUrl: "https://invoices.schmeide.app" })).toBe(
      false
    );
  });
});

describe("displayAddress", () => {
  it.each([
    ["https://invoices-abc123.schmeide.app/", "invoices-abc123.schmeide.app"],
    ["https://invoices-abc123.schmeide.app", "invoices-abc123.schmeide.app"],
    ["http://localhost:8100/", "localhost:8100"],
    ["https://apps.example.com/invoices/", "apps.example.com/invoices"],
    ["not-a-url", "not-a-url"],
  ])("formats %j as %j", (input, expected) => {
    expect(displayAddress(input)).toBe(expected);
  });
});

describe("monthlySpendTotalUsd", () => {
  it("adds building and hosting spend without floating-point drift", () => {
    expect(
      monthlySpendTotalUsd(aUsageSummary({ buildingUsedUsd: 0.1, hostingTotalUsd: 0.2 }))
    ).toBe(0.3);
    expect(
      monthlySpendTotalUsd(aUsageSummary({ buildingUsedUsd: 12.45, hostingTotalUsd: 10 }))
    ).toBe(22.45);
  });
});

describe("buildAttentionItems", () => {
  it("returns nothing when all apps are healthy and spending is below the warning threshold", () => {
    const projects = [
      aListedProject({ id: 1, name: "Invoices", status: "live" }),
      aListedProject({ id: 2, name: "Canceled", status: "failed", latestBuildStatus: "canceled" }),
    ];
    const usage = aUsageSummary({
      buildingUsedUsd: 5,
      monthlyLimitUsd: 25,
      limitRemainingUsd: 20,
      atLimit: false,
    });

    expect(buildAttentionItems(projects, usage)).toEqual([]);
    expect(buildAttentionItems(projects, null)).toEqual([]);
  });

  it("includes failed builds using the app's display name and linking to the app", () => {
    const projects = [
      aListedProject({
        id: 4,
        name: "Invoices",
        pageTitle: "Maple Invoices",
        status: "failed",
        latestBuildStatus: "failed",
      }),
      aListedProject({
        id: 5,
        name: "Bookings",
        status: "failed",
        latestBuildStatus: "canceled",
      }),
    ];

    const items = buildAttentionItems(projects, null);

    expect(items).toEqual([
      {
        id: "failed-build-4",
        tone: "danger",
        summary: copy.list.attention.failedBuildSummary("Maple Invoices"),
        instruction: copy.list.attention.failedBuildAction,
        actionLabel: copy.list.attention.openFailedApp("Maple Invoices"),
        to: "/projects/4",
      },
    ]);
  });

  it("includes an at-limit item linking to /usage when the monthly spending limit is reached", () => {
    const usage = aUsageSummary({
      buildingUsedUsd: 25,
      monthlyLimitUsd: 25,
      limitRemainingUsd: 0,
      atLimit: true,
    });

    const items = buildAttentionItems([], usage);

    expect(items).toEqual([
      {
        id: "spending-at-limit",
        tone: "danger",
        summary: copy.list.attention.atLimitSummary("$25.00"),
        instruction: copy.list.attention.atLimitAction,
        actionLabel: copy.list.attention.reviewUsage,
        to: "/usage",
      },
    ]);
  });

  it("includes a near-limit warning item linking to /usage at 80% or more of the monthly limit", () => {
    const usage = aUsageSummary({
      buildingUsedUsd: 21,
      monthlyLimitUsd: 25,
      limitRemainingUsd: 4,
      atLimit: false,
    });

    const items = buildAttentionItems([], usage);

    expect(items).toEqual([
      {
        id: "spending-near-limit",
        tone: "warning",
        summary: copy.list.attention.nearLimitSummary("$21.00", "$25.00"),
        instruction: copy.list.attention.nearLimitAction("$4.00"),
        actionLabel: copy.list.attention.reviewUsage,
        to: "/usage",
      },
    ]);
  });
});

describe("formatAttentionItems", () => {
  it("maps server attention items for failed builds and spending limits/warnings", () => {
    const items = formatAttentionItems([
      {
        kind: "spending_limit",
        monthCostUsd: 25,
        effectiveLimitUsd: 25,
        remainingUsd: 0,
        hasHardLimit: true,
      },
      {
        kind: "spending_warning",
        monthCostUsd: 21,
        effectiveLimitUsd: 25,
        remainingUsd: 4,
        hasHardLimit: false,
      },
      {
        kind: "failed_build",
        projectId: 4,
        projectName: "Invoices",
        projectPageTitle: "Maple Invoices",
        projectSlug: "invoices",
        failedAt: new Date("2026-12-10T14:30:00Z"),
      },
      {
        kind: "checks_waiting",
        projectId: 8,
        projectName: "Bakery Portal",
        projectPageTitle: null,
        projectSlug: "bakery-portal",
        count: 2,
      },
      {
        kind: "domain_needs_attention",
        projectId: 9,
        projectName: "Orders",
        projectPageTitle: "Maple Orders",
        projectSlug: "orders",
        domain: "orders.maple.example",
        domainState: "stopped_working",
        lastError: "The CNAME record is missing.",
      },
      {
        kind: "domain_needs_attention",
        projectId: 10,
        projectName: "Invoices",
        projectPageTitle: null,
        projectSlug: "invoices",
        domain: "invoices.maple.example",
        domainState: "records_wrong",
        lastError: null,
      },
    ]);

    expect(items).toEqual([
      {
        id: "spending-at-limit",
        tone: "danger",
        summary: copy.list.attention.atLimitSummary("$25.00"),
        instruction: copy.list.attention.atLimitAction,
        actionLabel: copy.list.attention.reviewUsage,
        to: "/usage",
      },
      {
        id: "spending-near-limit",
        tone: "warning",
        summary: copy.list.attention.allowanceNearLimitSummary("$21.00", "$25.00"),
        instruction: copy.list.attention.allowanceNearLimitAction("$4.00"),
        actionLabel: copy.list.attention.reviewUsage,
        to: "/usage",
      },
      {
        id: "failed-build-4",
        tone: "danger",
        summary: copy.list.attention.failedBuildSummary("Maple Invoices"),
        instruction: copy.list.attention.failedBuildAction,
        actionLabel: copy.list.attention.openFailedApp("Maple Invoices"),
        to: "/projects/4",
      },
      {
        id: "checks-waiting-8",
        tone: "warning",
        summary: copy.list.attention.checksWaitingSummary("Bakery Portal", 2),
        instruction: copy.list.attention.checksWaitingAction,
        actionLabel: copy.list.attention.openChecksApp("Bakery Portal"),
        to: "/projects/8",
      },
      {
        id: "domain-attention-9",
        tone: "danger",
        summary: copy.list.attention.domainStoppedSummary("Maple Orders", "orders.maple.example"),
        instruction: "The CNAME record is missing.",
        actionLabel: copy.list.attention.openDomainSettings("Maple Orders"),
        to: "/projects/9/settings",
      },
      {
        id: "domain-attention-10",
        tone: "warning",
        summary: copy.list.attention.domainRecordsWrongSummary(
          "Invoices",
          "invoices.maple.example"
        ),
        instruction: copy.list.attention.domainRecordsWrongAction,
        actionLabel: copy.list.attention.openDomainSettings("Invoices"),
        to: "/projects/10/settings",
      },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { buildNeedsAttention } from "../attention.ts";

const FAILED_AT = new Date("2026-12-10T15:30:00Z");

describe("buildNeedsAttention", () => {
  it("returns nothing when all projects are healthy and spend is under 80%", () => {
    const items = buildNeedsAttention({
      projects: [
        {
          id: 1,
          name: "Invoices",
          pageTitle: null,
          slug: "invoices",
          status: "live",
          latestBuildStatus: "passed",
          failedAt: null,
        },
        {
          id: 2,
          name: "Bookings",
          pageTitle: null,
          slug: "bookings",
          status: "failed",
          latestBuildStatus: "canceled",
          failedAt: FAILED_AT,
        },
      ],
      monthCostUsd: 19.99,
      allowanceUsd: 25,
      monthlyLimitUsd: 25,
    });

    expect(items).toEqual([]);
  });

  it("flags failed builds (ignoring canceled builds) with project metadata and timestamp", () => {
    const items = buildNeedsAttention({
      projects: [
        {
          id: 5,
          name: "Invoices",
          pageTitle: "Maple Invoices",
          slug: "invoices",
          status: "failed",
          latestBuildStatus: "failed",
          failedAt: FAILED_AT,
        },
        {
          id: 4,
          name: "Canceled App",
          pageTitle: null,
          slug: "canceled-app",
          status: "failed",
          latestBuildStatus: "canceled",
          failedAt: FAILED_AT,
        },
        {
          id: 3,
          name: "Unknown Failure",
          pageTitle: null,
          slug: "unknown-failure",
          status: "failed",
          latestBuildStatus: null,
          failedAt: null,
        },
      ],
      monthCostUsd: 0,
      allowanceUsd: 25,
      monthlyLimitUsd: null,
    });

    expect(items).toEqual([
      {
        kind: "failed_build",
        projectId: 5,
        projectName: "Invoices",
        projectPageTitle: "Maple Invoices",
        projectSlug: "invoices",
        failedAt: FAILED_AT,
      },
      {
        kind: "failed_build",
        projectId: 3,
        projectName: "Unknown Failure",
        projectPageTitle: null,
        projectSlug: "unknown-failure",
        failedAt: null,
      },
    ]);
  });

  it("emits spending_warning at 80% of a custom monthly limit", () => {
    const items = buildNeedsAttention({
      projects: [],
      monthCostUsd: 20,
      allowanceUsd: 25,
      monthlyLimitUsd: 25,
    });

    expect(items).toEqual([
      {
        kind: "spending_warning",
        monthCostUsd: 20,
        effectiveLimitUsd: 25,
        remainingUsd: 5,
        hasHardLimit: true,
      },
    ]);
  });

  it("emits spending_limit at 100% or more of a custom monthly limit, ahead of failed builds", () => {
    const items = buildNeedsAttention({
      projects: [
        {
          id: 1,
          name: "Invoices",
          pageTitle: null,
          slug: "invoices",
          status: "failed",
          latestBuildStatus: "failed",
          failedAt: FAILED_AT,
        },
      ],
      monthCostUsd: 40,
      allowanceUsd: 25,
      monthlyLimitUsd: 40,
    });

    expect(items).toEqual([
      {
        kind: "spending_limit",
        monthCostUsd: 40,
        effectiveLimitUsd: 40,
        remainingUsd: 0,
        hasHardLimit: true,
      },
      {
        kind: "failed_build",
        projectId: 1,
        projectName: "Invoices",
        projectPageTitle: null,
        projectSlug: "invoices",
        failedAt: FAILED_AT,
      },
    ]);
  });

  it("falls back to monthly allowance when no custom monthly limit is configured", () => {
    expect(
      buildNeedsAttention({
        projects: [],
        monthCostUsd: 21,
        allowanceUsd: 25,
        monthlyLimitUsd: null,
      })
    ).toEqual([
      {
        kind: "spending_warning",
        monthCostUsd: 21,
        effectiveLimitUsd: 25,
        remainingUsd: 4,
        hasHardLimit: false,
      },
    ]);

    expect(
      buildNeedsAttention({
        projects: [],
        monthCostUsd: 25,
        allowanceUsd: 25,
        monthlyLimitUsd: null,
      })
    ).toEqual([
      {
        kind: "spending_limit",
        monthCostUsd: 25,
        effectiveLimitUsd: 25,
        remainingUsd: 0,
        hasHardLimit: false,
      },
    ]);
  });

  it("handles a zero monthly limit as spending_limit and ignores zero allowance with no limit", () => {
    expect(
      buildNeedsAttention({
        projects: [],
        monthCostUsd: 0,
        allowanceUsd: 25,
        monthlyLimitUsd: 0,
      })
    ).toEqual([
      {
        kind: "spending_limit",
        monthCostUsd: 0,
        effectiveLimitUsd: 0,
        remainingUsd: 0,
        hasHardLimit: true,
      },
    ]);

    expect(
      buildNeedsAttention({
        projects: [],
        monthCostUsd: 0,
        allowanceUsd: 0,
        monthlyLimitUsd: null,
      })
    ).toEqual([]);
  });

  it("emits checks_waiting for spec_ready projects with unconfirmed checks only", () => {
    const items = buildNeedsAttention({
      projects: [
        {
          id: 9,
          name: "Bakery Portal",
          pageTitle: "Maple Portal",
          slug: "bakery-portal",
          status: "spec_ready",
          latestBuildStatus: null,
          failedAt: null,
          unconfirmedChecksCount: 2,
        },
        {
          id: 10,
          name: "Draft App",
          pageTitle: null,
          slug: "draft-app",
          status: "draft",
          latestBuildStatus: null,
          failedAt: null,
          unconfirmedChecksCount: 1,
        },
        {
          id: 11,
          name: "Confirmed Ready App",
          pageTitle: null,
          slug: "confirmed-ready-app",
          status: "spec_ready",
          latestBuildStatus: null,
          failedAt: null,
          unconfirmedChecksCount: 0,
        },
      ],
      monthCostUsd: 0,
      allowanceUsd: 25,
      monthlyLimitUsd: null,
    });

    expect(items).toEqual([
      {
        kind: "checks_waiting",
        projectId: 9,
        projectName: "Bakery Portal",
        projectPageTitle: "Maple Portal",
        projectSlug: "bakery-portal",
        count: 2,
      },
    ]);
  });

  it("emits domain_needs_attention only for domains in records_wrong or stopped_working", () => {
    const items = buildNeedsAttention({
      projects: [
        {
          id: 12,
          name: "Orders",
          pageTitle: "Maple Orders",
          slug: "orders",
          status: "live",
          latestBuildStatus: "passed",
          failedAt: null,
          domain: {
            domain: "orders.maple.example",
            state: "stopped_working",
            lastError: "The CNAME record is missing.",
          },
        },
        {
          id: 13,
          name: "Invoices",
          pageTitle: null,
          slug: "invoices",
          status: "live",
          latestBuildStatus: "passed",
          failedAt: null,
          domain: {
            domain: "invoices.maple.example",
            state: "records_wrong",
            lastError: "The CNAME points elsewhere.",
          },
        },
        {
          id: 14,
          name: "Healthy Domain",
          pageTitle: null,
          slug: "healthy-domain",
          status: "live",
          latestBuildStatus: "passed",
          failedAt: null,
          domain: {
            domain: "app.maple.example",
            state: "connected",
            lastError: null,
          },
        },
        {
          id: 15,
          name: "Waiting Domain",
          pageTitle: null,
          slug: "waiting-domain",
          status: "live",
          latestBuildStatus: "passed",
          failedAt: null,
          domain: {
            domain: "wait.maple.example",
            state: "waiting_records",
            lastError: null,
          },
        },
      ],
      monthCostUsd: 0,
      allowanceUsd: 25,
      monthlyLimitUsd: null,
    });

    expect(items).toEqual([
      {
        kind: "domain_needs_attention",
        projectId: 12,
        projectName: "Orders",
        projectPageTitle: "Maple Orders",
        projectSlug: "orders",
        domain: "orders.maple.example",
        domainState: "stopped_working",
        lastError: "The CNAME record is missing.",
      },
      {
        kind: "domain_needs_attention",
        projectId: 13,
        projectName: "Invoices",
        projectPageTitle: null,
        projectSlug: "invoices",
        domain: "invoices.maple.example",
        domainState: "records_wrong",
        lastError: "The CNAME points elsewhere.",
      },
    ]);
  });
});

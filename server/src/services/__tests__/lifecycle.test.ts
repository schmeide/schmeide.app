import { ScheduleAlreadyRunning } from "@temporalio/client";
import { describe, expect, it, vi } from "vitest";
import {
  LIFECYCLE_POLICY,
  LIFECYCLE_SCHEDULE_ID,
  ensureLifecycleSchedule,
  evaluateProjectLifecycle,
  runLifecycleSweepWithStore,
  type LifecycleClosureInput,
  type LifecycleProjectInput,
  type LifecycleRecordInput,
  type LifecycleSweepStore,
  type SweepProjectCandidate,
} from "../lifecycle.ts";

const DAY_MS = 86_400_000;
const BASE = new Date("2026-01-01T00:00:00Z");
const plusDays = (days: number, from: Date = BASE): Date =>
  new Date(from.getTime() + days * DAY_MS);

const aProject = (overrides: Partial<LifecycleProjectInput> = {}): LifecycleProjectInput => ({
  id: 10,
  tenantId: 1,
  name: "Order book",
  slug: "order-book",
  status: "live",
  createdAt: BASE,
  ...overrides,
});

const aLifecycle = (overrides: Partial<LifecycleRecordInput> = {}): LifecycleRecordInput => ({
  state: "active",
  offlineReason: null,
  offlineSince: null,
  offlineWarnedAt: null,
  deleteWarnedAt: null,
  ...overrides,
});

const aClosure = (overrides: Partial<LifecycleClosureInput> = {}): LifecycleClosureInput => ({
  state: "closing",
  requestedAt: BASE,
  offlineAt: plusDays(15),
  deleteAt: plusDays(45),
  ...overrides,
});

describe("LIFECYCLE_POLICY", () => {
  it("exports the expected default day thresholds", () => {
    expect(LIFECYCLE_POLICY).toMatchObject({
      inactivityWarnDays: 150,
      inactivityOfflineDays: 180,
      inactivityWarnBeforeDeleteDays: 30,
      offlineDeleteWarnDays: 60,
      offlineDeleteDays: 90,
    });
  });
});

describe("evaluateProjectLifecycle", () => {
  it("steps through every inactivity boundary day in order", () => {
    const project = aProject();

    // Day 149: still active, no action.
    expect(
      evaluateProjectLifecycle({ project, lastActivityAt: BASE, now: plusDays(149) })
    ).toMatchObject({ action: "none", state: "active", idleDays: 149 });

    // Day 150: warn before taking offline.
    expect(
      evaluateProjectLifecycle({ project, lastActivityAt: BASE, now: plusDays(150) })
    ).toMatchObject({
      action: "warn_offline",
      state: "warned_offline",
      reason: "inactive",
      idleDays: 150,
    });

    // Day 179 (29 days after warning on day 150): wait until day 180.
    const warnedAt150 = aLifecycle({ state: "warned_offline", offlineWarnedAt: plusDays(150) });
    expect(
      evaluateProjectLifecycle({
        project,
        lastActivityAt: BASE,
        lifecycle: warnedAt150,
        now: plusDays(179),
      })
    ).toMatchObject({
      action: "none",
      state: "warned_offline",
      reason: "waiting_offline_warning",
      idleDays: 179,
    });

    // Day 180 (30 days after warning on day 150): take offline with reason "inactive".
    expect(
      evaluateProjectLifecycle({
        project,
        lastActivityAt: BASE,
        lifecycle: warnedAt150,
        now: plusDays(180),
      })
    ).toMatchObject({
      action: "take_offline",
      state: "offline_inactive",
      reason: "inactive",
      idleDays: 180,
    });

    // Stopped due to inactivity at day 180.
    const offlineProject = aProject({ status: "stopped" });
    const offlineAt180 = aLifecycle({
      state: "offline_inactive",
      offlineReason: "inactive",
      offlineSince: plusDays(180),
      offlineWarnedAt: plusDays(150),
    });

    // 59 days offline (day 239): wait.
    expect(
      evaluateProjectLifecycle({
        project: offlineProject,
        lifecycle: offlineAt180,
        now: plusDays(239),
      })
    ).toMatchObject({ action: "none", state: "offline_inactive", offlineDays: 59 });

    // 60 days offline (day 240): send deletion warning.
    expect(
      evaluateProjectLifecycle({
        project: offlineProject,
        lifecycle: offlineAt180,
        now: plusDays(240),
      })
    ).toMatchObject({
      action: "warn_delete",
      state: "warned_delete",
      reason: "inactive",
      offlineDays: 60,
    });

    // 89 days offline (29 days after delete warning on day 240): wait.
    const deleteWarnedAt240 = aLifecycle({
      ...offlineAt180,
      state: "warned_delete",
      deleteWarnedAt: plusDays(240),
    });
    expect(
      evaluateProjectLifecycle({
        project: offlineProject,
        lifecycle: deleteWarnedAt240,
        now: plusDays(269),
      })
    ).toMatchObject({
      action: "none",
      state: "warned_delete",
      reason: "waiting_delete_warning",
      offlineDays: 89,
    });

    // 90 days offline (30 days after delete warning on day 240): eligible for deletion.
    expect(
      evaluateProjectLifecycle({
        project: offlineProject,
        lifecycle: deleteWarnedAt240,
        now: plusDays(270),
      })
    ).toMatchObject({
      action: "delete_project",
      state: "due_delete",
      reason: "inactive",
      offlineDays: 90,
    });
  });

  it("never takes offline or deletes without a timely prior warning", () => {
    // Live app idle 220 days with no prior warning must warn first, never jump straight to offline.
    expect(
      evaluateProjectLifecycle({
        project: aProject(),
        lastActivityAt: BASE,
        lifecycle: null,
        now: plusDays(220),
      })
    ).toMatchObject({ action: "warn_offline", state: "warned_offline", reason: "inactive" });

    // Live app idle 220 days warned only 10 days ago must wait for the full 30-day warning window.
    expect(
      evaluateProjectLifecycle({
        project: aProject(),
        lastActivityAt: BASE,
        lifecycle: aLifecycle({ state: "warned_offline", offlineWarnedAt: plusDays(210) }),
        now: plusDays(220),
      })
    ).toMatchObject({ action: "none", state: "warned_offline", reason: "waiting_offline_warning" });

    // Offline app at 120 days offline with no delete warning must warn first, never delete.
    const offlineProject = aProject({ status: "stopped" });
    expect(
      evaluateProjectLifecycle({
        project: offlineProject,
        lifecycle: aLifecycle({
          state: "offline_inactive",
          offlineReason: "inactive",
          offlineSince: BASE,
        }),
        now: plusDays(120),
      })
    ).toMatchObject({ action: "warn_delete", state: "warned_delete", reason: "inactive" });

    // Offline app at 120 days offline warned only 29 days ago must still wait.
    expect(
      evaluateProjectLifecycle({
        project: offlineProject,
        lifecycle: aLifecycle({
          state: "warned_delete",
          offlineReason: "inactive",
          offlineSince: BASE,
          deleteWarnedAt: plusDays(91),
        }),
        now: plusDays(120),
      })
    ).toMatchObject({ action: "none", state: "warned_delete", reason: "waiting_delete_warning" });
  });

  it("uses the latest of lastVisitAt, lastChangeAt, and createdAt, and ignores stale warnings", () => {
    // Warned on day 150, then visited on day 160 -> active on day 250.
    const staleWarn = aLifecycle({ state: "warned_offline", offlineWarnedAt: plusDays(150) });
    expect(
      evaluateProjectLifecycle({
        project: aProject({ createdAt: BASE }),
        lastVisitAt: plusDays(160),
        lastChangeAt: plusDays(100),
        lifecycle: staleWarn,
        now: plusDays(250),
      })
    ).toMatchObject({ action: "none", state: "active", idleDays: 90 });

    // 180 days after the day-160 visit (day 340), the day-150 warning is stale and does not count!
    expect(
      evaluateProjectLifecycle({
        project: aProject({ createdAt: BASE }),
        lastVisitAt: plusDays(160),
        lifecycle: staleWarn,
        now: plusDays(340),
      })
    ).toMatchObject({ action: "warn_offline", state: "warned_offline", idleDays: 180 });
  });

  it("skips exempt businesses completely", () => {
    expect(
      evaluateProjectLifecycle({
        project: aProject(),
        lastActivityAt: BASE,
        lifecycle: aLifecycle({ state: "warned_offline", offlineWarnedAt: plusDays(150) }),
        exempt: true,
        now: plusDays(300),
      })
    ).toMatchObject({ action: "none", state: "active", reason: "exempt" });

    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "stopped" }),
        closure: aClosure(),
        lifecycle: aLifecycle({ state: "warned_delete", deleteWarnedAt: plusDays(40) }),
        exempt: true,
        now: plusDays(60),
      })
    ).toMatchObject({ action: "none", state: "active", reason: "exempt" });
  });

  it("ignores draft, moderation taken_offline, and manually stopped apps", () => {
    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "draft" }),
        now: plusDays(300),
      })
    ).toMatchObject({ action: "none", reason: "not_applicable" });

    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "taken_offline" }),
        now: plusDays(300),
      })
    ).toMatchObject({ action: "none", reason: "not_applicable" });

    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "stopped" }),
        lifecycle: null,
        now: plusDays(300),
      })
    ).toMatchObject({ action: "none", reason: "not_applicable" });
  });

  it("enforces closing business offlineAt and deleteAt with prior warning", () => {
    const closure = aClosure({ offlineAt: plusDays(15), deleteAt: plusDays(45) });

    // Before offlineAt: paid_until / none.
    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "live" }),
        closure,
        now: plusDays(14),
      })
    ).toMatchObject({ action: "none", reason: "paid_until" });

    // At offlineAt while live: take offline with reason "canceled".
    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "live" }),
        closure,
        now: plusDays(15),
      })
    ).toMatchObject({ action: "take_offline", state: "offline_canceled", reason: "canceled" });

    // Between offlineAt and deleteAt while already offline: wait.
    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "stopped" }),
        closure,
        lifecycle: aLifecycle({
          state: "offline_canceled",
          offlineReason: "canceled",
          offlineSince: plusDays(15),
        }),
        now: plusDays(30),
      })
    ).toMatchObject({ action: "none", state: "offline_canceled" });

    // At deleteAt without prior delete warning: warn_delete first!
    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "stopped" }),
        closure,
        lifecycle: aLifecycle({
          state: "offline_canceled",
          offlineReason: "canceled",
          offlineSince: plusDays(15),
        }),
        now: plusDays(45),
      })
    ).toMatchObject({ action: "warn_delete", state: "warned_delete", reason: "canceled" });

    // Less than 1 day after delete warning: wait.
    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "stopped" }),
        closure,
        lifecycle: aLifecycle({
          state: "warned_delete",
          offlineReason: "canceled",
          offlineSince: plusDays(15),
          deleteWarnedAt: plusDays(45),
        }),
        now: new Date(plusDays(45).getTime() + 12 * 3_600_000),
      })
    ).toMatchObject({ action: "none", state: "warned_delete", reason: "waiting_delete_warning" });

    // 1+ day after delete warning at/past deleteAt: delete_project!
    expect(
      evaluateProjectLifecycle({
        project: aProject({ status: "stopped" }),
        closure,
        lifecycle: aLifecycle({
          state: "warned_delete",
          offlineReason: "canceled",
          offlineSince: plusDays(15),
          deleteWarnedAt: plusDays(45),
        }),
        now: plusDays(46),
      })
    ).toMatchObject({ action: "delete_project", state: "due_delete", reason: "canceled" });
  });
});

const createMemoryStore = (seed: {
  readonly candidates: SweepProjectCandidate[];
  readonly ownersByTenant?: Readonly<
    Record<
      number,
      readonly { readonly userId: string; readonly email: string; readonly name: string }[]
    >
  >;
  readonly closingBusinesses?: readonly {
    readonly tenantId: number;
    readonly tenantName: string;
    readonly requestedBy: string;
    readonly deleteAt: Date;
    readonly exempt: boolean;
  }[];
}) => {
  const candidates = seed.candidates.map((c) => ({
    ...c,
    project: { ...c.project },
    lifecycle: c.lifecycle ? { ...c.lifecycle } : null,
  }));
  const closingBusinesses = [...(seed.closingBusinesses ?? [])];
  const audits: {
    readonly action: string;
    readonly targetTenantId: number | null;
    readonly detail: string;
  }[] = [];
  const stopped: number[] = [];
  const deletedProjects: number[] = [];
  const deletedBusinesses: number[] = [];

  const store: LifecycleSweepStore = {
    listProjectCandidates: async () =>
      candidates.map((c) => ({
        ...c,
        project: { ...c.project },
        lifecycle: c.lifecycle ? { ...c.lifecycle } : null,
      })),
    listClosingBusinessesPastDelete: async (now) =>
      closingBusinesses
        .filter((b) => !b.exempt && b.deleteAt.getTime() <= now.getTime())
        .map((b) => ({
          ...b,
          remainingProjects: candidates.filter((c) => c.project.tenantId === b.tenantId).length,
        })),
    findOwners: async (tenantId) => seed.ownersByTenant?.[tenantId] ?? [],
    upsertLifecycle: async (projectId, patch) => {
      const target = candidates.find((c) => c.project.id === projectId);
      if (!target) return;
      target.lifecycle = {
        state: patch.state,
        offlineReason:
          patch.offlineReason !== undefined
            ? patch.offlineReason
            : (target.lifecycle?.offlineReason ?? null),
        offlineSince:
          patch.offlineSince !== undefined
            ? patch.offlineSince
            : (target.lifecycle?.offlineSince ?? null),
        offlineWarnedAt:
          patch.offlineWarnedAt !== undefined
            ? patch.offlineWarnedAt
            : (target.lifecycle?.offlineWarnedAt ?? null),
        deleteWarnedAt:
          patch.deleteWarnedAt !== undefined
            ? patch.deleteWarnedAt
            : (target.lifecycle?.deleteWarnedAt ?? null),
      };
    },
    markProjectStopped: async (projectId) => {
      const target = candidates.find((c) => c.project.id === projectId);
      if (target) target.project = { ...target.project, status: "stopped" };
    },
    recordAudit: async (entry) => {
      audits.push({
        action: entry.action,
        targetTenantId: entry.targetTenantId ?? null,
        detail: entry.detail ?? "",
      });
    },
  };

  const stopProject = vi.fn(async (projectId: number) => {
    stopped.push(projectId);
  });
  const deleteProject = vi.fn(async (projectId: number) => {
    deletedProjects.push(projectId);
    const idx = candidates.findIndex((c) => c.project.id === projectId);
    if (idx >= 0) candidates.splice(idx, 1);
  });
  const deleteBusiness = vi.fn(async ({ tenantId }: { readonly tenantId: number }) => {
    deletedBusinesses.push(tenantId);
    const idx = closingBusinesses.findIndex((b) => b.tenantId === tenantId);
    if (idx >= 0) closingBusinesses.splice(idx, 1);
  });

  return {
    store,
    candidates,
    audits,
    stopped,
    deletedProjects,
    deletedBusinesses,
    stopProject,
    deleteProject,
    deleteBusiness,
  };
};

describe("runLifecycleSweepWithStore", () => {
  const owners = {
    1: [{ userId: "u-ada", email: "ada@bakery.example", name: "Ada" }],
  };

  it("changes nothing in dry-run mode (zero DB updates, zero emails, zero stops/deletes, zero audits)", async () => {
    const mem = createMemoryStore({
      candidates: [
        {
          project: aProject({ id: 10, tenantId: 1 }),
          tenantName: "Ada's bakery",
          lastVisitAt: null,
          lastChangeAt: null,
          closure: null,
          lifecycle: null,
          exempt: false,
        },
        {
          project: aProject({ id: 11, tenantId: 1, name: "Catalog" }),
          tenantName: "Ada's bakery",
          lastVisitAt: null,
          lastChangeAt: null,
          closure: null,
          lifecycle: aLifecycle({ state: "warned_offline", offlineWarnedAt: plusDays(150) }),
          exempt: false,
        },
      ],
      ownersByTenant: owners,
    });
    const sendEmail = vi.fn(async () => ({ status: "sent" as const }));

    const result = await runLifecycleSweepWithStore(
      mem.store,
      {
        email: { send: sendEmail as never },
        publicUrl: "https://schmeide.app",
        stopProject: mem.stopProject,
        deleteProject: mem.deleteProject,
        deleteBusiness: mem.deleteBusiness,
      },
      { dryRun: true, now: plusDays(180) }
    );

    expect(result.dryRun).toBe(true);
    expect(result.planned.map((item) => [item.projectId, item.action])).toEqual([
      [10, "warn_offline"],
      [11, "take_offline"],
    ]);
    expect(result.executed).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(mem.stopProject).not.toHaveBeenCalled();
    expect(mem.deleteProject).not.toHaveBeenCalled();
    expect(mem.audits).toEqual([]);
    expect(mem.candidates[0].lifecycle).toBeNull();
    expect(mem.candidates[1].project.status).toBe("live");
  });

  it("does not record warning timestamp when warning email fails, so offline and deletion wait", async () => {
    const mem = createMemoryStore({
      candidates: [
        {
          project: aProject({ id: 10, tenantId: 1 }),
          tenantName: "Ada's bakery",
          lastVisitAt: null,
          lastChangeAt: null,
          closure: null,
          lifecycle: null,
          exempt: false,
        },
        {
          project: aProject({ id: 11, tenantId: 1, status: "stopped", name: "Old app" }),
          tenantName: "Ada's bakery",
          lastVisitAt: null,
          lastChangeAt: null,
          closure: null,
          lifecycle: aLifecycle({
            state: "offline_inactive",
            offlineReason: "inactive",
            offlineSince: plusDays(100),
          }),
          exempt: false,
        },
      ],
      ownersByTenant: owners,
    });
    const failingEmail = vi.fn(async () => {
      throw new Error("SMTP timeout");
    });

    // Day 200: both warn_offline (id 10) and warn_delete (id 11) fail email delivery.
    const first = await runLifecycleSweepWithStore(
      mem.store,
      {
        email: { send: failingEmail as never },
        publicUrl: "https://schmeide.app",
        stopProject: mem.stopProject,
        deleteProject: mem.deleteProject,
      },
      { dryRun: false, now: plusDays(200) }
    );

    expect(first.executed).toEqual([]);
    expect(first.errors).toHaveLength(2);
    expect(first.errors[0].message).toContain("SMTP timeout");
    expect(mem.candidates[0].lifecycle).toBeNull();
    expect(mem.candidates[1].lifecycle?.deleteWarnedAt).toBeNull();

    // 40 days later (day 240): because warnings never delivered, neither goes offline nor deletes —
    // both retry warning first!
    const workingEmail = vi.fn(async () => ({ status: "sent" as const }));
    const second = await runLifecycleSweepWithStore(
      mem.store,
      {
        email: { send: workingEmail as never },
        publicUrl: "https://schmeide.app",
        stopProject: mem.stopProject,
        deleteProject: mem.deleteProject,
      },
      { dryRun: false, now: plusDays(240) }
    );

    expect(second.executed.map((item) => [item.projectId, item.action])).toEqual([
      [10, "warn_offline"],
      [11, "warn_delete"],
    ]);
    expect(mem.stopProject).not.toHaveBeenCalled();
    expect(mem.deleteProject).not.toHaveBeenCalled();
    expect(mem.candidates[0].lifecycle?.offlineWarnedAt).toEqual(plusDays(240));
    expect(mem.candidates[1].lifecycle?.deleteWarnedAt).toEqual(plusDays(240));
  });

  it("is idempotent when run twice on the same day and skips exempt businesses", async () => {
    const mem = createMemoryStore({
      candidates: [
        {
          project: aProject({ id: 10, tenantId: 1 }),
          tenantName: "Ada's bakery",
          lastVisitAt: null,
          lastChangeAt: null,
          closure: null,
          lifecycle: null,
          exempt: false,
        },
        {
          project: aProject({ id: 20, tenantId: 2, name: "VIP app" }),
          tenantName: "VIP Co",
          lastVisitAt: null,
          lastChangeAt: null,
          closure: null,
          lifecycle: null,
          exempt: true,
        },
      ],
      ownersByTenant: {
        ...owners,
        2: [{ userId: "u-vip", email: "vip@example.com", name: "VIP" }],
      },
    });
    const sendEmail = vi.fn(async () => ({ status: "sent" as const }));
    const deps = {
      email: { send: sendEmail as never },
      publicUrl: "https://schmeide.app",
      stopProject: mem.stopProject,
      deleteProject: mem.deleteProject,
    };

    const run1 = await runLifecycleSweepWithStore(mem.store, deps, { now: plusDays(150) });
    const run2 = await runLifecycleSweepWithStore(mem.store, deps, { now: plusDays(150) });

    expect(run1.executed).toHaveLength(1);
    expect(run1.executed[0]).toMatchObject({ projectId: 10, action: "warn_offline" });
    expect(run2.planned).toEqual([]);
    expect(run2.executed).toEqual([]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(mem.audits).toHaveLength(1);
    expect(mem.audits[0].action).toBe("lifecycle.warn_offline");
  });

  it("takes closing business apps offline, warns before delete, deletes projects, then deletes the business", async () => {
    const closure = aClosure({ offlineAt: plusDays(15), deleteAt: plusDays(45) });
    const mem = createMemoryStore({
      candidates: [
        {
          project: aProject({ id: 30, tenantId: 1, status: "live" }),
          tenantName: "Ada's bakery",
          lastVisitAt: plusDays(10),
          lastChangeAt: null,
          closure,
          lifecycle: null,
          exempt: false,
        },
      ],
      ownersByTenant: owners,
      closingBusinesses: [
        {
          tenantId: 1,
          tenantName: "Ada's bakery",
          requestedBy: "u-ada",
          deleteAt: plusDays(45),
          exempt: false,
        },
      ],
    });
    const sendEmail = vi.fn(async () => ({ status: "sent" as const }));
    const deps = {
      email: { send: sendEmail as never },
      publicUrl: "https://schmeide.app",
      stopProject: mem.stopProject,
      deleteProject: mem.deleteProject,
      deleteBusiness: mem.deleteBusiness,
    };

    // Day 15: takes app offline with reason "canceled".
    const atOffline = await runLifecycleSweepWithStore(mem.store, deps, { now: plusDays(15) });
    expect(atOffline.executed).toHaveLength(1);
    expect(atOffline.executed[0]).toMatchObject({
      projectId: 30,
      action: "take_offline",
      reason: "canceled",
    });
    expect(mem.stopped).toEqual([30]);
    expect(mem.candidates[0].lifecycle?.offlineReason).toBe("canceled");

    // Day 45: sends deletion warning first (does NOT delete business yet because app still exists).
    const atDeleteWarn = await runLifecycleSweepWithStore(mem.store, deps, { now: plusDays(45) });
    expect(atDeleteWarn.executed).toHaveLength(1);
    expect(atDeleteWarn.executed[0]).toMatchObject({
      projectId: 30,
      action: "warn_delete",
      reason: "canceled",
    });
    expect(mem.deletedProjects).toEqual([]);
    expect(mem.deletedBusinesses).toEqual([]);

    // Day 46: deletes app, then deletes the closing business once 0 projects remain!
    const atDelete = await runLifecycleSweepWithStore(mem.store, deps, { now: plusDays(46) });
    expect(atDelete.executed.map((item) => item.action)).toEqual([
      "delete_project",
      "delete_business",
    ]);
    expect(mem.deletedProjects).toEqual([30]);
    expect(mem.deletedBusinesses).toEqual([1]);
  });
});

describe("ensureLifecycleSchedule", () => {
  it("registers a daily lifecycleSweepWorkflow schedule and tolerates ScheduleAlreadyRunning", async () => {
    const create = vi.fn(async () => ({}));
    await expect(ensureLifecycleSchedule({ create }, "schmeide")).resolves.toBe("created");
    expect(create).toHaveBeenCalledWith({
      scheduleId: LIFECYCLE_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "lifecycleSweepWorkflow",
        taskQueue: "schmeide",
      },
    });

    const alreadyRunning = vi.fn(async () => {
      throw new ScheduleAlreadyRunning("already exists", LIFECYCLE_SCHEDULE_ID);
    });
    await expect(ensureLifecycleSchedule({ create: alreadyRunning }, "schmeide")).resolves.toBe(
      "exists"
    );
  });
});

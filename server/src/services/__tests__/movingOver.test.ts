import { describe, expect, it } from "vitest";
import {
  MOVING_OVER_STEPS,
  applicableMovingOverSteps,
  applyStepStatus,
  computeMovingOverState,
  summarizeMovingOver,
  type StoredMovingOverSteps,
} from "../movingOver.ts";

describe("applicableMovingOverSteps", () => {
  it("returns all six steps in order when the project replaces something", () => {
    expect(applicableMovingOverSteps(["A product I pay for"])).toEqual([
      "try_app",
      "import_data",
      "choose_users",
      "run_alongside",
      "switch_over",
      "connect_domain",
    ]);
    expect(applicableMovingOverSteps(["A spreadsheet", "Paper"])).toEqual(MOVING_OVER_STEPS);
  });

  it("returns only the three applicable steps for a project started from a new idea", () => {
    expect(applicableMovingOverSteps([])).toEqual(["try_app", "choose_users", "connect_domain"]);
  });
});

describe("applyStepStatus", () => {
  it("marks a step done or skipped without mutating the previous object", () => {
    const initial: StoredMovingOverSteps = {};
    const afterDone = applyStepStatus(initial, "try_app", "done");
    expect(initial).toEqual({});
    expect(afterDone).toEqual({ try_app: "done" });

    const afterSkipped = applyStepStatus(afterDone, "connect_domain", "skipped");
    expect(afterDone).toEqual({ try_app: "done" });
    expect(afterSkipped).toEqual({ try_app: "done", connect_domain: "skipped" });
  });

  it("removes a step when reopened to pending", () => {
    const current: StoredMovingOverSteps = { try_app: "done", choose_users: "skipped" };
    const next = applyStepStatus(current, "try_app", "pending");
    expect(next).toEqual({ choose_users: "skipped" });
    expect("try_app" in next).toBe(false);
    expect(current).toEqual({ try_app: "done", choose_users: "skipped" });
  });
});

describe("computeMovingOverState", () => {
  it("starts in just_built state with 0 of 6 done when replacing an existing tool", () => {
    const state = computeMovingOverState({ replaces: ["A product I pay for"] });
    expect(state).toEqual({
      applicableSteps: [
        "try_app",
        "import_data",
        "choose_users",
        "run_alongside",
        "switch_over",
        "connect_domain",
      ],
      replaces: ["A product I pay for"],
      steps: [
        { id: "try_app", status: "pending" },
        { id: "import_data", status: "pending" },
        { id: "choose_users", status: "pending" },
        { id: "run_alongside", status: "pending" },
        { id: "switch_over", status: "pending" },
        { id: "connect_domain", status: "pending" },
      ],
      completedCount: 0,
      totalCount: 6,
      status: "just_built",
      dismissed: false,
    });
  });

  it("starts in just_built state with 0 of 3 done for a new idea", () => {
    const state = computeMovingOverState({ replaces: [] });
    expect(state.totalCount).toBe(3);
    expect(state.completedCount).toBe(0);
    expect(state.status).toBe("just_built");
    expect(state.steps).toEqual([
      { id: "try_app", status: "pending" },
      { id: "choose_users", status: "pending" },
      { id: "connect_domain", status: "pending" },
    ]);
  });

  it("counts both done and skipped applicable steps toward part_done progress", () => {
    const state = computeMovingOverState({
      replaces: ["A spreadsheet"],
      storedSteps: {
        try_app: "done",
        import_data: "skipped",
        choose_users: "done",
      },
    });
    expect(state.completedCount).toBe(3);
    expect(state.totalCount).toBe(6);
    expect(state.status).toBe("part_done");
  });

  it("ignores stored statuses for steps that do not apply to the project", () => {
    const state = computeMovingOverState({
      replaces: [],
      storedSteps: {
        try_app: "done",
        import_data: "done",
        run_alongside: "skipped",
      },
    });
    expect(state.completedCount).toBe(1);
    expect(state.totalCount).toBe(3);
    expect(state.status).toBe("part_done");
  });

  it("reports all_done once every applicable step is done or skipped", () => {
    const state = computeMovingOverState({
      replaces: [],
      storedSteps: {
        try_app: "done",
        choose_users: "done",
        connect_domain: "skipped",
      },
    });
    expect(state.completedCount).toBe(3);
    expect(state.totalCount).toBe(3);
    expect(state.status).toBe("all_done");
    expect(state.dismissed).toBe(false);
  });

  it("reports dismissed when dismissed is true regardless of completion progress", () => {
    const state = computeMovingOverState({
      replaces: ["Paper"],
      storedSteps: { try_app: "done" },
      dismissed: true,
    });
    expect(state.completedCount).toBe(1);
    expect(state.totalCount).toBe(6);
    expect(state.status).toBe("dismissed");
    expect(state.dismissed).toBe(true);
  });

  it("summarizes moving-over state cleanly for dashboard cards", () => {
    const state = computeMovingOverState({
      replaces: ["A product I pay for"],
      storedSteps: { try_app: "done", import_data: "skipped", choose_users: "done" },
    });
    expect(summarizeMovingOver(state)).toEqual({
      completedCount: 3,
      totalCount: 6,
      status: "part_done",
      dismissed: false,
    });
  });
});

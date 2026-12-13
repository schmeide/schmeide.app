import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { designBrief, stylesheetTokens, type Lead } from "../../services/designBrief.ts";
import {
  BUILDER_PLUGIN,
  DESIGN_SKILLS,
  buildPrompt,
  interfacePassPrompt,
  type Activities,
} from "../activities.ts";
import { buildWorkflow } from "../workflows.ts";

const LEAD: Lead = {
  region: {
    axes: {
      shape: { center: 0.7, spread: 0.1 },
      chroma: { center: 0.35, spread: 0.1 },
      warmth: { center: 0.5, spread: 0.1 },
      mood: { center: 0.15, spread: 0.1 },
      density: { center: 0.3, spread: 0.1 },
      weight: { center: 0.35, spread: 0.1 },
      depth: { center: 0.2, spread: 0.1 },
      voice: { center: 0.15, spread: 0.1 },
      energy: { center: 0.2, spread: 0.1 },
      play: { center: 0.05, spread: 0.05 },
    },
    hue: { center: 210, spread: 20 },
    harmonies: ["analogous"],
  },
  reason: "Orders need clear structure and quick scanning.",
  screens: [
    { name: "Orders", layout: "A table of open orders with New order top right." },
    { name: "New order", layout: "A one-column form with Save at the bottom." },
  ],
};

const REQUIRED_INTERFACE_SKILLS = [
  "build-design",
  "better-layout",
  "better-typography",
  "better-colors",
  "better-ui",
  "better-writing",
  "interface-review",
] as const;

describe("DESIGN_SKILLS", () => {
  it("includes build-design and every skill named by the prompts, all present in builder-plugin", () => {
    for (const skill of REQUIRED_INTERFACE_SKILLS) {
      expect(DESIGN_SKILLS).toContain(`schmeide:${skill}`);
    }
    expect(DESIGN_SKILLS).toContain("schmeide:mobile-first");
    expect(DESIGN_SKILLS).toContain("schmeide:better-motion");
    expect(DESIGN_SKILLS).toContain("schmeide:better-accessibility");
    for (const full of DESIGN_SKILLS) {
      const name = full.replace(/^schmeide:/, "");
      expect(existsSync(join(BUILDER_PLUGIN, "skills", name, "SKILL.md"))).toBe(true);
    }
  });
});

describe("function-first buildPrompt", () => {
  it.each(["initial", "change"] as const)(
    "focuses a %s run on function, tests, and plain screens before the interface pass",
    (kind) => {
      const prompt = buildPrompt(kind, "## Features\n- Track orders", "Add due dates");

      expect(prompt).toContain("schmeide:mobile-first");
      expect(prompt).toContain("360px");
      expect(prompt).toMatch(/stylesheet/);
      expect(prompt).toMatch(/plain is fine at this stage/i);
      expect(prompt).toMatch(/interface pass/i);
      expect(prompt).not.toContain("schmeide:better-layout");
      expect(prompt).not.toContain("schmeide:interface-review");
    }
  );
});

describe("interfacePassPrompt", () => {
  it("lists all required design skills and ends with interface-review before committing", () => {
    const brief = designBrief(LEAD, [], { seed: 42 });
    const prompt = interfacePassPrompt({
      kind: "initial",
      spec: "## Screens\n- Orders\n- New order",
      brief,
    });

    for (const skill of REQUIRED_INTERFACE_SKILLS) {
      expect(prompt).toContain(`schmeide:${skill}`);
    }
    expect(prompt).toContain("schmeide:better-motion");
    expect(prompt).toContain("schmeide:better-accessibility");
    expect(prompt).toMatch(/schmeide:better-accessibility[^]*schmeide:interface-review[^]*commit/);

    const mentioned = [...prompt.matchAll(/schmeide:([a-z-]+)/g)].map(([, name]) => name);
    expect(
      mentioned.filter((name) => !existsSync(join(BUILDER_PLUGIN, "skills", name, "SKILL.md")))
    ).toEqual([]);
  });

  it("forbids changing server code, database schema or migrations, and test expectations", () => {
    const prompt = interfacePassPrompt({
      kind: "initial",
      spec: "## Screens\n- Orders",
    });

    expect(prompt).toMatch(/frontend markup, styles, and copy/i);
    expect(prompt).toMatch(/must not change.*server/i);
    expect(prompt).toMatch(/migrations|schema/i);
    expect(prompt).toMatch(/test expectations/i);
    expect(prompt).toContain("`make check`, `make test`, and `make build`");
  });

  it("includes the design brief tokens, screen layouts, and optional design context", () => {
    const brief = designBrief(LEAD, [], { seed: 42 });
    const prompt = interfacePassPrompt({
      kind: "initial",
      spec: "## Screens\n- Orders",
      brief,
      designContext: "Mockup: keep the primary action pinned at the bottom on 360px screens.",
    });

    expect(prompt).toContain(stylesheetTokens(brief.tokens));
    expect(prompt).toContain("Orders: A table of open orders with New order top right.");
    expect(prompt).toContain("Mockup: keep the primary action pinned at the bottom");
  });

  it("includes the change request on change builds", () => {
    const prompt = interfacePassPrompt({
      kind: "change",
      spec: "## Screens\n- Orders",
      request: "Add a status filter bar to the Orders screen",
    });

    expect(prompt).toContain("Add a status filter bar to the Orders screen");
  });

  it("adds a prominent skill reminder when retrying after zero design skills", () => {
    const first = interfacePassPrompt({
      kind: "initial",
      spec: "## Screens\n- Orders",
    });
    const retry = interfacePassPrompt({
      kind: "initial",
      spec: "## Screens\n- Orders",
      retryWithoutSkills: true,
    });

    expect(first).not.toMatch(/zero design skills/i);
    expect(retry).toMatch(/zero design skills/i);
    for (const skill of REQUIRED_INTERFACE_SKILLS) {
      expect(retry).toContain(`schmeide:${skill}`);
    }
  });
});

describe("buildWorkflow interface pass orchestration", () => {
  let env: TestWorkflowEnvironment;

  beforeAll(async () => {
    env = await TestWorkflowEnvironment.createLocal();
  }, 120_000);

  afterAll(async () => {
    await env?.teardown();
  });

  type StepLog = {
    readonly calls: string[];
    readonly agentInputs: Parameters<Activities["runAgent"]>[0][];
    readonly checkInputs: Parameters<Activities["runChecks"]>[];
  };

  const runStubbedWorkflow = async (options: {
    readonly kind: "initial" | "change" | "template";
    readonly designEnabled?: boolean;
    readonly touchesUi?: boolean;
    readonly skillChecks?: readonly boolean[];
    readonly failInterfaceCheckOnce?: boolean;
  }): Promise<StepLog> => {
    const taskQueue = `iface-test-${randomUUID()}`;
    const calls: string[] = [];
    const agentInputs: Parameters<Activities["runAgent"]>[0][] = [];
    const checkInputs: Parameters<Activities["runChecks"]>[] = [];
    const skillChecks = [...(options.skillChecks ?? [true])];
    let failedInterfaceCheck = false;
    let sessionSeq = 0;

    const activities: Partial<Activities> = {
      prepareWorkspace: async () => {
        calls.push("prepareWorkspace");
      },
      planDesign: async () => {
        calls.push("planDesign");
        if (options.kind === "template" || options.designEnabled === false) return null;
        return { base: "0".repeat(40) };
      },
      planAcceptance: async () => {
        calls.push("planAcceptance");
      },
      runAgent: async (input) => {
        agentInputs.push(input);
        const label =
          input.runKind === "interface"
            ? input.retryWithoutSkills
              ? "runAgent:interface:retry"
              : input.feedback
                ? "runAgent:interface:fix"
                : "runAgent:interface"
            : input.review
              ? "runAgent:review-fix"
              : input.feedback
                ? "runAgent:fix"
                : "runAgent:function";
        calls.push(label);
        sessionSeq++;
        return `${input.runKind ?? "function"}-session-${sessionSeq}`;
      },
      runChecks: async (buildId, round, checkOptions) => {
        checkInputs.push([buildId, round, checkOptions]);
        calls.push(checkOptions?.skipSkillWarning ? "runChecks:skipSkillWarning" : "runChecks");
        if (
          options.failInterfaceCheckOnce &&
          !checkOptions?.skipSkillWarning &&
          !failedInterfaceCheck
        ) {
          failedInterfaceCheck = true;
          return { ok: false, output: "make check failed" };
        }
        return { ok: true, output: "" };
      },
      shouldRunInterfacePass: async () => {
        calls.push("shouldRunInterfacePass");
        if (options.kind === "initial") return true;
        if (options.kind === "change") return Boolean(options.touchesUi);
        return false;
      },
      checkInterfacePassSkills: async () => {
        calls.push("checkInterfacePassSkills");
        return skillChecks.shift() ?? false;
      },
      reviewDesign: async () => {
        calls.push("reviewDesign");
        return { ok: true, output: "" };
      },
      applySite: async () => {
        calls.push("applySite");
      },
      deploy: async () => {
        calls.push("deploy");
      },
      checkAcceptance: async () => ({ ok: true, output: "" }),
      goLive: async () => {
        calls.push("goLive");
      },
      finishBuild: async () => {
        calls.push("finishBuild");
      },
    };

    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../workflows.ts", import.meta.url).pathname,
      activities,
    });

    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(buildWorkflow, {
        taskQueue,
        workflowId: `iface-${randomUUID()}`,
        args: [1, 42, options.kind],
      });
      await handle.result();
    });

    return { calls, agentInputs, checkInputs };
  };

  it("runs function -> checks -> interface pass -> checks -> design review on an initial build", async () => {
    const { calls, agentInputs } = await runStubbedWorkflow({
      kind: "initial",
      skillChecks: [true],
    });

    expect(calls).toEqual([
      "prepareWorkspace",
      "planDesign",
      "planAcceptance",
      "runAgent:function",
      "runChecks:skipSkillWarning",
      "shouldRunInterfacePass",
      "runAgent:interface",
      "checkInterfacePassSkills",
      "runChecks",
      "reviewDesign",
      "applySite",
      "deploy",
      "goLive",
      "finishBuild",
    ]);
    expect(agentInputs[0]).toEqual({ buildId: 42, round: 0 });
    expect(agentInputs[1]).toEqual({ buildId: 42, round: 1, runKind: "interface" });
  }, 60_000);

  it("retries the interface pass once when zero design skills were recorded, then proceeds", async () => {
    const { calls, agentInputs } = await runStubbedWorkflow({
      kind: "initial",
      skillChecks: [false, false],
    });

    expect(calls.filter((call) => call.startsWith("runAgent:interface"))).toEqual([
      "runAgent:interface",
      "runAgent:interface:retry",
    ]);
    expect(calls.filter((call) => call === "checkInterfacePassSkills")).toHaveLength(1);
    expect(agentInputs[1]).toEqual({ buildId: 42, round: 1, runKind: "interface" });
    expect(agentInputs[2]).toEqual({
      buildId: 42,
      round: 2,
      runKind: "interface",
      retryWithoutSkills: true,
    });
    expect(calls.indexOf("runChecks")).toBeGreaterThan(calls.indexOf("runAgent:interface:retry"));
    expect(calls.indexOf("reviewDesign")).toBeGreaterThan(calls.indexOf("runChecks"));
  }, 60_000);

  it("runs the interface pass on a change build that touches the interface", async () => {
    const { calls } = await runStubbedWorkflow({
      kind: "change",
      touchesUi: true,
      skillChecks: [true],
    });

    expect(calls).toContain("runAgent:interface");
    expect(calls).toContain("checkInterfacePassSkills");
  }, 60_000);

  it("skips the interface pass on a server-only change build", async () => {
    const { calls } = await runStubbedWorkflow({
      kind: "change",
      touchesUi: false,
    });

    expect(calls).toContain("shouldRunInterfacePass");
    expect(calls).not.toContain("runAgent:interface");
    expect(calls).not.toContain("checkInterfacePassSkills");
    expect(calls.filter((call) => call.startsWith("runChecks"))).toHaveLength(1);
  }, 60_000);

  it("skips the interface pass on a template update build", async () => {
    const { calls } = await runStubbedWorkflow({
      kind: "template",
    });

    expect(calls).not.toContain("shouldRunInterfacePass");
    expect(calls).not.toContain("runAgent:interface");
    expect(calls).not.toContain("reviewDesign");
  }, 60_000);

  it("fixes failed post-interface checks on the interface session and runKind", async () => {
    const { calls, agentInputs } = await runStubbedWorkflow({
      kind: "initial",
      skillChecks: [true],
      failInterfaceCheckOnce: true,
    });

    expect(calls).toContain("runAgent:interface:fix");
    expect(agentInputs[2]).toEqual({
      buildId: 42,
      round: 2,
      resume: "interface-session-2",
      feedback: "make check failed",
      runKind: "interface",
    });
  }, 60_000);
});

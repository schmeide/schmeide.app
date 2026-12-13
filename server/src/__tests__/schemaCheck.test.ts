import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockActivityEnvironment } from "@temporalio/testing";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../db/client.ts";
import { buildEvents, buildSchemas, builds } from "../db/schema.ts";
import { recordBuildSchema } from "../services/builds.ts";
import { createProject, deleteProjectRows, transition, type Deps } from "../services/projects.ts";
import { CHECKING_SCHEMA, SCHEMA_OK, schemaNotOk } from "../services/schemaCheck.ts";
import {
  BUILDER_PLUGIN,
  GIT_CONFIG,
  createActivities,
  gitConfigFile,
  shimDir,
  type Config,
} from "../temporal/activities.ts";
import { DEMO_TENANT_ID } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const deps: Deps = {
  db,
  workflows: { start: vi.fn(), getHandle: vi.fn() } as never,
  taskQueue: "test",
};

const tempRoots: string[] = [];
afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: join(cwd, "..", "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });

const setupHost = () => {
  const root = mkdtempSync(join(tmpdir(), "schmeide-schema-it-"));
  tempRoots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(shimDir(dataDir), { recursive: true });
  writeFileSync(gitConfigFile(dataDir), GIT_CONFIG);
  writeFileSync(gitConfigFile(root), GIT_CONFIG);
  const template = join(root, "template");
  mkdirSync(join(template, "frontend"), { recursive: true });
  writeFileSync(join(template, "AGENTS.md"), "# rules\n");
  writeFileSync(
    join(template, "frontend", "index.html"),
    '<html><head><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>App</title></head></html>\n'
  );
  writeFileSync(
    join(template, "Makefile"),
    [
      "check:\n\t@echo ok",
      "test:\n\t@echo ok",
      "build:\n\t@mkdir -p frontend/dist/assets; cp frontend/index.html frontend/dist/; echo 'body{margin:0}' > frontend/dist/assets/app.css",
      "",
    ].join("\n")
  );
  git(template, "init", "-q");
  git(template, "add", "-A");
  git(template, "commit", "-q", "-m", "template");
  const config: Config = {
    dataDir,
    template,
    agentModels: { fallback: "opus", byKind: {} },
    claudeBin: undefined,
    makeBin: "make",
    fetch: async () => new Response("ok"),
    audit: async () => "{}",
    builderPlugin: BUILDER_PLUGIN,
  };
  return { config, dataDir };
};

describe("build_schemas storage and cascade (#265)", () => {
  it("stores and updates build_schemas per build and cascades cleanly on build and project delete", async () => {
    const project = await createProject(db, {
      name: `Schema cascade ${randomUUID().slice(0, 8)}`,
      tenantId: DEMO_TENANT_ID,
    });
    const [build1] = await db
      .insert(builds)
      .values({ projectId: project.id, kind: "initial", request: "spec", status: "passed" })
      .returning();
    const [build2] = await db
      .insert(builds)
      .values({ projectId: project.id, kind: "change", request: "add field", status: "passed" })
      .returning();

    const firstTables = [
      {
        name: "items",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "sku", dataType: "varchar(64)" },
        ],
      },
    ] as const;
    await recordBuildSchema(db, build1.id, firstTables);

    const [stored] = await db
      .select()
      .from(buildSchemas)
      .where(eq(buildSchemas.buildId, build1.id));
    expect(stored.tables).toEqual(firstTables);
    expect(stored.recordedAt).toBeInstanceOf(Date);

    // Later round updates existing row via onConflictDoUpdate.
    const updatedTables = [
      {
        name: "items",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "sku", dataType: "varchar(64)" },
          { name: "stock", dataType: "integer" },
        ],
      },
    ] as const;
    await recordBuildSchema(db, build1.id, updatedTables);
    const [afterUpdate] = await db
      .select()
      .from(buildSchemas)
      .where(eq(buildSchemas.buildId, build1.id));
    expect(afterUpdate.tables).toEqual(updatedTables);

    await recordBuildSchema(db, build2.id, updatedTables);

    // Deleting a single build cascades its build_schemas row.
    await db.delete(builds).where(eq(builds.id, build1.id));
    expect(await db.select().from(buildSchemas).where(eq(buildSchemas.buildId, build1.id))).toEqual(
      []
    );
    expect(
      await db.select().from(buildSchemas).where(eq(buildSchemas.buildId, build2.id))
    ).toHaveLength(1);

    // Deleting the project cascades remaining build_schemas rows cleanly.
    await deleteProjectRows(db, project.id);
    expect(await db.select().from(buildSchemas).where(eq(buildSchemas.buildId, build2.id))).toEqual(
      []
    );
  });
});

describe("runChecks schema tier enforcement (#265)", () => {
  it("fails a fixture workspace with a refused migration column, names it, and passes & records once fixed", async () => {
    const { config, dataDir } = setupHost();
    const project = await createProject(db, {
      name: `Inventory ${randomUUID().slice(0, 8)}`,
      tenantId: DEMO_TENANT_ID,
    });
    await transition(db, project.id, ["draft"], {
      status: "building",
      spec: "## What it keeps\n- Inventory items and stock quantities",
    });
    const [build] = await db
      .insert(builds)
      .values({ projectId: project.id, kind: "initial", request: "spec", status: "running" })
      .returning();

    try {
      const activities = createActivities(deps, config);
      const env = new MockActivityEnvironment();
      await env.run(activities.prepareWorkspace, build.id);

      const migrationDir = join(dataDir, "projects", project.slug, "backend", "drizzle");
      mkdirSync(migrationDir, { recursive: true });
      const migrationFile = join(migrationDir, "0000_init.sql");

      // Fixture adds a refused cant_build column (`medical_notes`) and an unrequested personal
      // column (`date_of_birth`) in a build-tier inventory app.
      writeFileSync(
        migrationFile,
        `CREATE TABLE "items" (
          "id" serial PRIMARY KEY NOT NULL,
          "sku" varchar(64) NOT NULL,
          "medical_notes" text,
          "date_of_birth" date
        );`
      );

      const failing = (await env.run(activities.runChecks, build.id)) as {
        ok: boolean;
        output: string;
      };
      expect(failing.ok).toBe(false);
      expect(failing.output).toContain("items.medical_notes");
      expect(failing.output).toContain("items.date_of_birth");
      expect(
        await db.select().from(buildSchemas).where(eq(buildSchemas.buildId, build.id))
      ).toEqual([]);

      // Fix round removes the disallowed columns -> passes and records build_schemas!
      writeFileSync(
        migrationFile,
        `CREATE TABLE "items" (
          "id" serial PRIMARY KEY NOT NULL,
          "sku" varchar(64) NOT NULL,
          "quantity" integer NOT NULL
        );`
      );

      const passing = await env.run(activities.runChecks, build.id);
      expect(passing).toEqual({ ok: true, output: "" });

      const [recorded] = await db
        .select()
        .from(buildSchemas)
        .where(eq(buildSchemas.buildId, build.id));
      expect(recorded.tables).toEqual([
        {
          name: "items",
          columns: [
            { name: "id", dataType: "serial" },
            { name: "quantity", dataType: "integer" },
            { name: "sku", dataType: "varchar(64)" },
          ],
        },
      ]);

      const events = await db
        .select({ message: buildEvents.message })
        .from(buildEvents)
        .where(eq(buildEvents.buildId, build.id));
      const messages = events.map((e) => e.message);
      expect(messages).toEqual(
        expect.arrayContaining([CHECKING_SCHEMA, schemaNotOk(2), SCHEMA_OK])
      );
    } finally {
      await deleteProjectRows(db, project.id);
    }
  });
});

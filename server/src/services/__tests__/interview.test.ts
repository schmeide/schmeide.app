import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../../db/client.ts";
import { interviewQuestions, planItems, usage } from "../../db/schema.ts";
import { ConflictError, InterviewUnavailableError, NotFoundError } from "../errors.ts";
import {
  CHECKLIST,
  MAX_QUESTIONS,
  QUESTION_LIMITS,
  addNote,
  addPlanItem,
  answerQuestion,
  applyAnswerChange,
  getInterview,
  planBrief,
  previewAnswerChange,
  removePlanItem,
  restartInterview,
  setInterviewDepth,
  startInterview,
  updatePlanItem,
  type Interviewer,
  type Turn,
} from "../interview.ts";
import {
  createProject,
  deleteProjectRows,
  findProject,
  generateSpec,
  transition,
} from "../projects.ts";
import { DEMO_TENANT_ID } from "../../__tests__/testAuth.ts";

// Tests share one database, so they assert only on rows they created.
const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const turn = (partial: Partial<Turn> = {}): Turn => ({
  add: [],
  update: [],
  remove: [],
  covered: [],
  question: null,
  ...partial,
});

type Asked = NonNullable<Turn["question"]>;
const WHO: Asked = {
  text: "Who sends the invoices?",
  why: "So the right people can send them.",
  kind: "pick_one",
  choices: ["Just me", "Me and my staff"],
};
const WHEN: Asked = {
  text: "Do invoices have a due date?",
  why: "Late payers are easier to chase with one.",
  kind: "yes_no",
  choices: [],
};

// Stands in for the model: hands back the given turns in order, one per call.
const scripted = (...turns: readonly Turn[]) => {
  const interviewer = vi.fn<Interviewer>();
  turns.forEach((next) => interviewer.mockResolvedValueOnce({ turn: next, usage: null }));
  return { deps: { db, interviewer }, interviewer };
};

const newProject = () =>
  createProject(db, { name: `Invoices ${randomUUID()}`, tenantId: DEMO_TENANT_ID });

describe("startInterview", () => {
  it("asks the first question and stores what the model already put in the plan", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(
      turn({
        add: [{ section: "does", text: "Create an invoice", phase: "day_one" }],
        question: WHO,
      })
    );

    const interview = await startInterview(deps, project.id);

    expect(interviewer).toHaveBeenCalledWith({
      project: expect.objectContaining({ id: project.id, name: project.name }),
      items: [],
      trail: [],
      depth: "thorough",
      covered: [],
    });
    expect(interview.current).toMatchObject({ ...WHO, answer: null });
    expect(interview.questions).toEqual([]);
    expect(interview.items).toEqual([
      expect.objectContaining({
        section: "does",
        text: "Create an invoice",
        phase: "day_one",
        source: "schmeide",
      }),
    ]);
    expect(interview.sections).toEqual({
      business: "not_started",
      who: "not_started",
      does: "sketched",
      rules: "not_started",
      screens: "not_started",
      keeps: "not_started",
      replaces: "not_started",
    });
    expect(interview).toMatchObject({ depth: "thorough", limit: 30, stage: "business" });
    expect(interview.finished).toBe(false);
    expect(await getInterview(db, project.id)).toEqual(interview);
  });

  it("does not ask the model again while a question is waiting or once it has finished", async () => {
    const waiting = await newProject();
    const first = scripted(turn({ question: WHO }));
    await startInterview(first.deps, waiting.id);
    await startInterview(first.deps, waiting.id);
    expect(first.interviewer).toHaveBeenCalledTimes(1);

    const done = await newProject();
    const second = scripted(turn());
    expect((await startInterview(second.deps, done.id)).finished).toBe(true);
    await startInterview(second.deps, done.id);
    expect(second.interviewer).toHaveBeenCalledTimes(1);
  });

  it("records what the model call cost against the project", async () => {
    const project = await newProject();
    const interviewer = vi.fn<Interviewer>(async ({ project: asked }) => ({
      turn: turn({ question: WHO }),
      usage: {
        run: { projectId: asked.id, buildId: null, runKind: "interview", durationMs: 4000 },
        models: [
          {
            projectId: asked.id,
            buildId: null,
            runKind: "interview",
            model: "claude-test",
            inputTokens: 1,
            outputTokens: 2,
            cacheReadTokens: 3,
            cacheCreationTokens: 4,
            costUsd: 0.01,
          },
        ],
      },
    }));

    await startInterview({ db, interviewer }, project.id);

    expect(await db.select().from(usage).where(eq(usage.projectId, project.id))).toEqual([
      expect.objectContaining({ model: "claude-test", buildId: null, costUsd: 0.01 }),
    ]);
  });

  it("reports the interview as unavailable when the model fails, and can be tried again", async () => {
    const project = await newProject();
    const interviewer = vi
      .fn<Interviewer>()
      .mockRejectedValueOnce(new InterviewUnavailableError("no answer"))
      .mockResolvedValueOnce({ turn: turn({ question: WHO }), usage: null });

    await expect(startInterview({ db, interviewer }, project.id)).rejects.toBeInstanceOf(
      InterviewUnavailableError
    );

    expect((await startInterview({ db, interviewer }, project.id)).current).toMatchObject(WHO);
  });

  it("refuses a project that is being built", async () => {
    const project = await newProject();
    await transition(db, project.id, ["draft"], { status: "building" });
    const { deps, interviewer } = scripted(turn({ question: WHO }));

    await expect(startInterview(deps, project.id)).rejects.toThrow(
      "The plan can only change before the app is built, and it is “Building” now."
    );
    expect(interviewer).not.toHaveBeenCalled();
  });

  it("answers not found for a project that does not exist", async () => {
    const { deps } = scripted();

    await expect(startInterview(deps, 2_000_000_000)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("restartInterview", () => {
  it("changes the prompt, clears the questions and the plan, and asks a new first question", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(
      turn({ add: [{ section: "does", text: "Send invoices", phase: "day_one" }], question: WHO }),
      turn({ add: [{ section: "who", text: "Just me", phase: "day_one" }], question: WHEN }),
      turn({ question: WHEN })
    );
    const first = await startInterview(deps, project.id);
    if (!first.current) throw new Error("expected a question");
    await answerQuestion(deps, {
      id: project.id,
      questionId: first.current.id,
      answer: { type: "choices", values: ["Just me"] },
    });

    const interview = await restartInterview(deps, { id: project.id, need: "  Book my lessons  " });

    expect((await findProject(db, project.id)).need).toBe("Book my lessons");
    expect(interviewer).toHaveBeenLastCalledWith({
      project: expect.objectContaining({ id: project.id, need: "Book my lessons" }),
      items: [],
      trail: [],
      depth: "thorough",
      covered: [],
    });
    expect(interview.questions).toEqual([]);
    expect(interview.items).toEqual([]);
    expect(interview.finished).toBe(false);
    expect(interview.current).toMatchObject({ ...WHEN, answer: null });
    expect(
      await db.select().from(interviewQuestions).where(eq(interviewQuestions.projectId, project.id))
    ).toHaveLength(1);
  });

  it("refuses once the project has left draft, and changes nothing", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn({ question: WHO }));
    await startInterview(deps, project.id);
    await transition(db, project.id, ["draft"], { status: "spec_ready" });

    await expect(
      restartInterview(deps, { id: project.id, need: "Something else" })
    ).rejects.toThrow(
      "The questions can only start over while the app is “Describing”, and it is “Spec ready to review” now. Start a new project to describe it from the beginning."
    );
    expect(interviewer).toHaveBeenCalledTimes(1);
    expect((await getInterview(db, project.id)).current).toMatchObject(WHO);
  });
});

describe("answerQuestion", () => {
  it("stores the answer, changes the plan, and asks the next question", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(
      turn({
        add: [
          { section: "does", text: "Create an invoice", phase: "day_one" },
          { section: "does", text: "Print an invoice", phase: "day_one" },
        ],
        question: WHO,
      })
    );
    const started = await startInterview(deps, project.id);
    const [create, print] = started.items;
    interviewer.mockResolvedValueOnce({
      turn: turn({
        add: [{ section: "who", text: "Only the owner", phase: "day_one" }],
        update: [{ id: create.id, text: "Create and send an invoice" }],
        remove: [print.id],
        covered: ["people.roles", "people.access"],
        question: WHEN,
      }),
      usage: null,
    });

    const interview = await answerQuestion(deps, {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "choices", values: ["Just me"] },
    });

    expect(interviewer).toHaveBeenLastCalledWith({
      project: expect.objectContaining({ id: project.id }),
      items: started.items,
      trail: [
        {
          question: expect.objectContaining(WHO),
          answer: { type: "choices", values: ["Just me"] },
        },
      ],
      depth: "thorough",
      covered: [],
    });
    expect(interview.questions).toEqual([
      expect.objectContaining({ ...WHO, answer: { type: "choices", values: ["Just me"] } }),
    ]);
    expect(interview.current).toMatchObject(WHEN);
    expect(interview.items.map((item) => [item.section, item.text, item.source])).toEqual([
      ["does", "Create and send an invoice", "schmeide"],
      ["who", "Only the owner", "you"],
    ]);
    expect(interview.sections).toMatchObject({ who: "ready", does: "sketched" });
  });

  it("marks what Schmeide chose when the answer is “you decide”", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn({ question: WHEN }));
    const started = await startInterview(deps, project.id);
    interviewer.mockResolvedValueOnce({
      turn: turn({ add: [{ section: "keeps", text: "A due date", phase: "day_one" }] }),
      usage: null,
    });

    const interview = await answerQuestion(deps, {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "you_decide" },
    });

    expect(interview.items).toEqual([expect.objectContaining({ source: "schmeide" })]);
    expect(interview.current).toBeNull();
    expect(interview.finished).toBe(true);
  });

  it("refuses an answer that does not fit the question, without asking the model", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn({ question: WHO }));
    const started = await startInterview(deps, project.id);
    const answer = (value: Parameters<typeof answerQuestion>[1]["answer"]) =>
      answerQuestion(deps, { id: project.id, questionId: started.current?.id ?? 0, answer: value });

    await expect(answer({ type: "choices", values: ["Nobody"] })).rejects.toBeInstanceOf(
      ConflictError
    );
    await expect(
      answer({ type: "choices", values: ["Just me", "Me and my staff"] })
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(answer({ type: "yes_no", value: true })).rejects.toBeInstanceOf(ConflictError);
    expect(interviewer).toHaveBeenCalledTimes(1);
  });

  it("accepts the person's own words on any question", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn({ question: WHO }));
    const started = await startInterview(deps, project.id);
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });

    const interview = await answerQuestion(deps, {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "text", value: "My bookkeeper" },
    });

    expect(interview.questions[0].answer).toEqual({ type: "text", value: "My bookkeeper" });
  });

  it("answers a question once", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn({ question: WHO }), turn({ question: WHEN }));
    const started = await startInterview(deps, project.id);
    const input = {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "text", value: "Me" },
    } as const;
    await answerQuestion(deps, input);

    await expect(answerQuestion(deps, input)).rejects.toBeInstanceOf(ConflictError);
    expect(interviewer).toHaveBeenCalledTimes(2);
  });

  it("answers not found for a question of another project", async () => {
    const mine = await newProject();
    const theirs = await newProject();
    const { deps } = scripted(turn({ question: WHO }));
    const started = await startInterview(deps, theirs.id);

    await expect(
      answerQuestion(deps, {
        id: mine.id,
        questionId: started.current?.id ?? 0,
        answer: { type: "text", value: "Me" },
      })
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("leaves the question open when the model fails, so the answer can be sent again", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn({ question: WHO }));
    const started = await startInterview(deps, project.id);
    interviewer.mockRejectedValueOnce(new InterviewUnavailableError("no answer"));
    const input = {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "text", value: "Me" },
    } as const;

    await expect(answerQuestion(deps, input)).rejects.toBeInstanceOf(InterviewUnavailableError);

    expect((await getInterview(db, project.id)).current).toMatchObject({ answer: null });
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });
    expect((await answerQuestion(deps, input)).questions).toHaveLength(1);
  });

  it("ignores changes the model makes to another project's plan", async () => {
    const mine = await newProject();
    const theirs = await newProject();
    const other = await addPlanItem(db, { id: theirs.id, section: "does", text: "Theirs" });
    const { deps } = scripted(
      turn({ update: [{ id: other.id, text: "Changed" }], remove: [other.id] })
    );

    await startInterview(deps, mine.id);

    expect((await getInterview(db, theirs.id)).items).toEqual([
      expect.objectContaining({ text: "Theirs" }),
    ]);
  });

  it("stops asking after the question limit", async () => {
    const project = await newProject();
    await db.insert(interviewQuestions).values(
      Array.from({ length: MAX_QUESTIONS - 1 }, (_, i) => ({
        projectId: project.id,
        text: `Question ${i + 1}`,
        kind: "text" as const,
        answer: { type: "text" as const, value: "yes" },
        answeredAt: new Date(),
      }))
    );
    const { deps, interviewer } = scripted(turn({ question: WHO }), turn({ question: WHEN }));
    const started = await startInterview(deps, project.id);

    const interview = await answerQuestion(deps, {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "text", value: "Me" },
    });

    expect(interview.questions).toHaveLength(MAX_QUESTIONS);
    expect(interview.current).toBeNull();
    expect(interview.finished).toBe(true);
    expect(interviewer).toHaveBeenCalledTimes(2);
  });

  it("throws the spec away when an answer changes the plan it was written from", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn({ question: WHO }), turn({ question: WHEN }));
    const started = await startInterview(deps, project.id);
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });

    await answerQuestion(deps, {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "text", value: "Me" },
    });
    expect(await findProject(db, project.id)).toMatchObject({ status: "spec_ready" });

    interviewer.mockResolvedValueOnce({
      turn: turn({ add: [{ section: "keeps", text: "A due date", phase: "day_one" }] }),
      usage: null,
    });
    const next = await getInterview(db, project.id);
    await answerQuestion(deps, {
      id: project.id,
      questionId: next.current?.id ?? 0,
      answer: { type: "yes_no", value: true },
    });

    expect(await findProject(db, project.id)).toMatchObject({ status: "draft", spec: null });
  });
});

describe("addNote", () => {
  // A started interview with one item in the plan and WHO waiting.
  const startedWith = async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(
      turn({
        add: [{ section: "does", text: "Create an invoice", phase: "day_one" }],
        question: WHO,
      })
    );
    const started = await startInterview(deps, project.id);
    return { project, deps, interviewer, started };
  };
  const questionRows = (projectId: number) =>
    db.select().from(interviewQuestions).where(eq(interviewQuestions.projectId, projectId));

  it("turns a note into the person's plan changes and keeps the waiting question", async () => {
    const { project, deps, interviewer, started } = await startedWith();
    const [create] = started.items;
    interviewer.mockResolvedValueOnce({
      turn: turn({
        add: [{ section: "rules", text: "Invoices go out in French", phase: "day_one" }],
        update: [{ id: create.id, text: "Create an invoice in French" }],
        covered: ["rules.money"],
      }),
      usage: null,
    });

    const interview = await addNote(deps, {
      id: project.id,
      text: "  Invoices must be in French ",
    });

    expect(interviewer).toHaveBeenLastCalledWith({
      project: expect.objectContaining({ id: project.id }),
      items: started.items,
      trail: [{ note: "Invoices must be in French" }],
      depth: "thorough",
      covered: [],
      waiting: expect.objectContaining(WHO),
    });
    expect(interview.current).toEqual(started.current);
    expect(interview.questions).toEqual([
      expect.objectContaining({
        note: true,
        answer: { type: "text", value: "Invoices must be in French" },
      }),
    ]);
    expect(interview.items.map((item) => [item.text, item.source])).toEqual([
      ["Create an invoice in French", "schmeide"],
      ["Invoices go out in French", "you"],
    ]);
    expect(interview.covered).toEqual(["rules.money"]);
    expect(interview.finished).toBe(false);
  });

  it("hands the note to the interviewer in order with the answers", async () => {
    const { project, deps, interviewer, started } = await startedWith();
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });
    await addNote(deps, { id: project.id, text: "Two staff share one login" });
    interviewer.mockResolvedValueOnce({ turn: turn({ question: WHEN }), usage: null });

    await answerQuestion(deps, {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "choices", values: ["Just me"] },
    });

    expect(interviewer.mock.lastCall?.[0].trail).toEqual([
      { note: "Two staff share one login" },
      { question: expect.objectContaining(WHO), answer: { type: "choices", values: ["Just me"] } },
    ]);
  });

  it("replaces the waiting question when the note settles it, without using up a question", async () => {
    const { project, deps, interviewer, started } = await startedWith();
    interviewer.mockResolvedValueOnce({ turn: turn({ question: WHEN }), usage: null });

    const interview = await addNote(deps, { id: project.id, text: "I send every invoice myself" });

    expect(interview.current).toMatchObject({ ...WHEN, answer: null });
    expect(interview.current?.id).not.toBe(started.current?.id);
    const rows = await questionRows(project.id);
    expect(rows.filter((row) => !row.note)).toHaveLength(1);
    expect(rows.filter((row) => row.note)).toHaveLength(1);
  });

  it("stores nothing when the model fails, so the same note can be sent again", async () => {
    const { project, deps, interviewer, started } = await startedWith();
    interviewer.mockRejectedValueOnce(new InterviewUnavailableError("no answer"));
    const input = { id: project.id, text: "Invoices must be in French" };

    await expect(addNote(deps, input)).rejects.toBeInstanceOf(InterviewUnavailableError);

    expect(await getInterview(db, project.id)).toEqual(started);
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });
    expect((await addNote(deps, input)).questions).toHaveLength(1);
  });

  it("keeps a note that changes nothing, and leaves a written spec alone", async () => {
    const { project, deps, interviewer, started } = await startedWith();
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });

    const interview = await addNote(deps, { id: project.id, text: "Nice weather today" });

    expect(interview.items).toEqual(started.items);
    expect(interview.current).toEqual(started.current);
    expect(interview.questions).toHaveLength(1);
    expect(await findProject(db, project.id)).toMatchObject({ status: "spec_ready" });
  });

  it("throws the spec away when the note changes the plan", async () => {
    const { project, deps, interviewer } = await startedWith();
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });
    interviewer.mockResolvedValueOnce({
      turn: turn({ add: [{ section: "who", text: "Two staff", phase: "day_one" }] }),
      usage: null,
    });

    await addNote(deps, { id: project.id, text: "Two staff use it too" });

    expect(await findProject(db, project.id)).toMatchObject({ status: "draft", spec: null });
  });

  it("still changes the plan once the questions are finished, and may ask a follow-up", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(turn());
    expect((await startInterview(deps, project.id)).finished).toBe(true);
    interviewer.mockResolvedValueOnce({
      turn: turn({ add: [{ section: "who", text: "Two staff", phase: "day_one" }] }),
      usage: null,
    });

    const quiet = await addNote(deps, { id: project.id, text: "Two staff use it too" });
    expect(quiet).toMatchObject({ finished: true, current: null });
    expect(quiet.items).toEqual([expect.objectContaining({ text: "Two staff", source: "you" })]);
    expect(interviewer.mock.lastCall?.[0].waiting).toBeNull();

    interviewer.mockResolvedValueOnce({ turn: turn({ question: WHO }), usage: null });
    const followUp = await addNote(deps, { id: project.id, text: "They share one login" });
    expect(followUp).toMatchObject({ finished: false, current: expect.objectContaining(WHO) });
  });

  it("does not count against the question limit, and asks no follow-up past it", async () => {
    const project = await newProject();
    await db.insert(interviewQuestions).values(
      Array.from({ length: QUESTION_LIMITS.quick - 1 }, (_, i) => ({
        projectId: project.id,
        text: `Question ${i + 1}`,
        kind: "text" as const,
        answer: { type: "text" as const, value: "yes" },
        answeredAt: new Date(),
      }))
    );
    const { deps, interviewer } = scripted(turn({ question: WHO }));
    const started = await startInterview(deps, project.id, "quick");
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });
    await addNote(deps, { id: project.id, text: "One more thing" });
    interviewer.mockResolvedValueOnce({ turn: turn({ question: WHEN }), usage: null });
    // Replacing the waiting question is not asking one more.
    const replaced = await addNote(deps, { id: project.id, text: "And another" });
    expect(replaced.current).toMatchObject(WHEN);
    interviewer.mockResolvedValueOnce({ turn: turn({ question: WHO }), usage: null });

    const last = await answerQuestion(deps, {
      id: project.id,
      questionId: replaced.current?.id ?? 0,
      answer: { type: "text", value: "Me" },
    });

    expect(started.current).not.toBeNull();
    expect(last).toMatchObject({ finished: true, current: null });
    interviewer.mockResolvedValueOnce({ turn: turn({ question: WHO }), usage: null });
    expect(await addNote(deps, { id: project.id, text: "Last thing" })).toMatchObject({
      finished: true,
      current: null,
    });
  });

  it("records what the model call cost against the project", async () => {
    const { project, deps, interviewer } = await startedWith();
    interviewer.mockResolvedValueOnce({
      turn: turn(),
      usage: {
        run: { projectId: project.id, buildId: null, runKind: "interview", durationMs: 4000 },
        models: [
          {
            projectId: project.id,
            buildId: null,
            runKind: "interview",
            model: "claude-note",
            inputTokens: 1,
            outputTokens: 2,
            cacheReadTokens: 3,
            cacheCreationTokens: 4,
            costUsd: 0.02,
          },
        ],
      },
    });

    await addNote(deps, { id: project.id, text: "Invoices must be in French" });

    expect(await db.select().from(usage).where(eq(usage.projectId, project.id))).toEqual([
      expect.objectContaining({ model: "claude-note", costUsd: 0.02 }),
    ]);
  });

  it("refuses once the project is being built, without asking the model", async () => {
    const { project, deps, interviewer } = await startedWith();
    await transition(db, project.id, ["draft"], { status: "building" });

    await expect(addNote(deps, { id: project.id, text: "Too late" })).rejects.toBeInstanceOf(
      ConflictError
    );
    await expect(addNote(deps, { id: 2_000_000_000, text: "Nobody" })).rejects.toBeInstanceOf(
      NotFoundError
    );
    expect(interviewer).toHaveBeenCalledTimes(1);
  });

  it("goes when the questions start over", async () => {
    const { project, deps, interviewer } = await startedWith();
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });
    await addNote(deps, { id: project.id, text: "Invoices must be in French" });
    interviewer.mockResolvedValueOnce({ turn: turn({ question: WHO }), usage: null });

    expect(
      (await restartInterview(deps, { id: project.id, need: "Book lessons" })).questions
    ).toEqual([]);
  });
});

describe("the checklist", () => {
  const answerWith = async (deps: ReturnType<typeof scripted>["deps"], projectId: number) => {
    const { current } = await getInterview(db, projectId);
    return answerQuestion(deps, {
      id: projectId,
      questionId: current?.id ?? 0,
      answer: { type: "text", value: "Yes" },
    });
  };

  it("makes a section ready only when every point it needs is settled, whatever else the model says", async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(
      turn({
        add: [
          { section: "business", text: "A plumber with two staff", phase: "day_one" },
          { section: "who", text: "The owner", phase: "day_one" },
        ],
        covered: ["business.offer", "business.flow", "people.roles"],
        question: WHO,
      }),
      turn({
        covered: ["business.volume", "business.pain", "business.aim", "not.a.point"],
        question: WHEN,
      })
    );

    const started = await startInterview(deps, project.id);
    expect(started.sections).toMatchObject({ business: "sketched", who: "sketched" });
    expect(started.stage).toBe("business");

    const interview = await answerWith(deps, project.id);

    expect(interview.sections).toMatchObject({ business: "ready", who: "sketched" });
    expect(interview.stage).toBe("jobs");
    expect(interview.covered).toEqual([
      "business.offer",
      "business.flow",
      "business.volume",
      "business.pain",
      "business.aim",
      "people.roles",
    ]);
    // Settled points are handed back, so the model asks about the next stage.
    expect(interviewer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        covered: ["business.offer", "business.flow", "people.roles"],
      })
    );
  });

  it("keeps a point settled when a later turn does not repeat it", async () => {
    const project = await newProject();
    const { deps } = scripted(
      turn({ covered: ["business.offer"], question: WHO }),
      turn({ question: WHEN })
    );
    await startInterview(deps, project.id);

    expect((await answerWith(deps, project.id)).covered).toEqual(["business.offer"]);
  });

  it("has no stage left once every point is settled", async () => {
    const project = await newProject();
    const { deps } = scripted(turn({ covered: CHECKLIST.map((point) => point.id) }));

    expect((await startInterview(deps, project.id)).stage).toBeNull();
  });

  it("stores the line that says why a question is asked", async () => {
    const project = await newProject();
    const { deps } = scripted(turn({ question: WHO }));

    expect((await startInterview(deps, project.id)).current?.why).toBe(
      "So the right people can send them."
    );
  });
});

describe("the depth", () => {
  const askedAlready = (projectId: number, n: number) =>
    db.insert(interviewQuestions).values(
      Array.from({ length: n }, (_, i) => ({
        projectId,
        text: `Question ${i + 1}`,
        kind: "text" as const,
        answer: { type: "text" as const, value: "yes" },
        answeredAt: new Date(),
      }))
    );

  it("is chosen when the questions start, and a quick sketch stops at its own limit", async () => {
    const project = await newProject();
    await askedAlready(project.id, QUESTION_LIMITS.quick - 1);
    const { deps, interviewer } = scripted(turn({ question: WHO }), turn({ question: WHEN }));

    const started = await startInterview(deps, project.id, "quick");
    expect(started).toMatchObject({ depth: "quick", limit: QUESTION_LIMITS.quick });
    expect(interviewer).toHaveBeenLastCalledWith(expect.objectContaining({ depth: "quick" }));
    const interview = await answerQuestion(deps, {
      id: project.id,
      questionId: started.current?.id ?? 0,
      answer: { type: "text", value: "Me" },
    });

    expect(interview.current).toBeNull();
    expect(interview.finished).toBe(true);
  });

  it("can be changed: going deeper after a quick sketch lets the questions carry on", async () => {
    const project = await newProject();
    await askedAlready(project.id, QUESTION_LIMITS.quick);
    const { deps } = scripted(turn({ question: WHO }), turn({ question: WHO }));
    await setInterviewDepth(db, { id: project.id, depth: "quick" });
    expect((await startInterview(deps, project.id)).finished).toBe(true);

    const deeper = await setInterviewDepth(db, { id: project.id, depth: "thorough" });

    expect(deeper).toMatchObject({ depth: "thorough", finished: false });
    expect((await startInterview(deps, project.id)).current).toMatchObject(WHO);
  });

  it("is kept when the questions start over", async () => {
    const project = await newProject();
    const { deps } = scripted(turn({ question: WHO }), turn({ question: WHEN }));
    await startInterview(deps, project.id, "quick");

    const interview = await restartInterview(deps, { id: project.id, need: "Book my lessons" });

    expect(interview.depth).toBe("quick");
  });
});

describe("editing the plan directly", () => {
  it("adds, changes, and removes an item as the person's own", async () => {
    const project = await newProject();
    const { deps } = scripted(
      turn({ add: [{ section: "does", text: "Create an invoice", phase: "day_one" }] })
    );
    const [suggested] = (await startInterview(deps, project.id)).items;

    const added = await addPlanItem(db, { id: project.id, section: "screens", text: "  Clients " });
    const changed = await updatePlanItem(db, {
      id: project.id,
      itemId: suggested.id,
      text: "Create an invoice with line items",
      phase: "later",
    });
    await removePlanItem(db, { id: project.id, itemId: added.id });

    expect(added).toMatchObject({ section: "screens", text: "Clients", source: "you" });
    expect(changed).toMatchObject({ source: "you", phase: "later" });
    expect((await getInterview(db, project.id)).items).toEqual([
      expect.objectContaining({ text: "Create an invoice with line items", phase: "later" }),
    ]);
  });

  it("throws the spec away, and refuses once the project is being built", async () => {
    const project = await newProject();
    const item = await addPlanItem(db, { id: project.id, section: "does", text: "One" });
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });

    await updatePlanItem(db, { id: project.id, itemId: item.id, text: "Two" });

    expect(await findProject(db, project.id)).toMatchObject({ status: "draft", spec: null });
    await transition(db, project.id, ["draft"], { status: "building" });
    await expect(
      addPlanItem(db, { id: project.id, section: "does", text: "Three" })
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(removePlanItem(db, { id: project.id, itemId: item.id })).rejects.toBeInstanceOf(
      ConflictError
    );
    expect((await getInterview(db, project.id)).items).toHaveLength(1);
  });

  it("answers not found for an item of another project", async () => {
    const mine = await newProject();
    const theirs = await newProject();
    const item = await addPlanItem(db, { id: theirs.id, section: "does", text: "Theirs" });

    await expect(
      updatePlanItem(db, { id: mine.id, itemId: item.id, text: "Mine now" })
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(removePlanItem(db, { id: mine.id, itemId: item.id })).rejects.toBeInstanceOf(
      NotFoundError
    );
  });

  it("incrementally updates only the affected spec section when a single plan item changes", async () => {
    const project = await newProject();
    const who = await addPlanItem(db, { id: project.id, section: "who", text: "The shop owner" });
    const does = await addPlanItem(db, {
      id: project.id,
      section: "does",
      text: "Track repairs",
    });
    const screen = await addPlanItem(db, {
      id: project.id,
      section: "screens",
      text: "Repairs board",
    });

    await transition(db, project.id, ["draft"], {
      status: "spec_ready",
      spec: "## Who uses it\n- The shop owner\n\n## What it does\n- Track repairs\n\n## Screens\n- Repairs board",
      specSections: {
        whoUsesIt: [{ text: "The shop owner", planItemId: who.id }],
        whatItDoes: [{ text: "Track repairs", planItemId: does.id }],
        screens: [{ text: "Repairs board", planItemId: screen.id }],
        whatItKeeps: [],
        later: [],
      },
    });

    await updatePlanItem(db, {
      id: project.id,
      itemId: does.id,
      text: "Track bike repairs and parts",
    });
    const afterUpdate = await findProject(db, project.id);
    expect(afterUpdate.status).toBe("spec_ready");
    expect(afterUpdate.specSections).toEqual({
      whoUsesIt: [{ text: "The shop owner", planItemId: who.id }],
      whatItDoes: [{ text: "Track bike repairs and parts", planItemId: does.id }],
      screens: [{ text: "Repairs board", planItemId: screen.id }],
      whatItKeeps: [],
      later: [],
    });
    expect(afterUpdate.spec).toContain("- Track bike repairs and parts");

    const addedLater = await addPlanItem(db, {
      id: project.id,
      section: "does",
      text: "Send SMS reminders",
      phase: "later",
    });
    const afterAdd = await findProject(db, project.id);
    expect(afterAdd.status).toBe("spec_ready");
    expect(afterAdd.specSections?.later).toEqual([
      { text: "Send SMS reminders", planItemId: addedLater.id },
    ]);
    expect(afterAdd.spec).not.toContain("Send SMS reminders");

    await removePlanItem(db, { id: project.id, itemId: screen.id });
    const afterRemove = await findProject(db, project.id);
    expect(afterRemove.status).toBe("spec_ready");
    expect(afterRemove.specSections?.screens).toEqual([]);
    expect(afterRemove.specSections?.whoUsesIt).toEqual([
      { text: "The shop owner", planItemId: who.id },
    ]);
  });
});

describe("planBrief", () => {
  it("lists day-one items by section and keeps later items apart", () => {
    const item = (
      section: "business" | "who" | "does" | "rules" | "keeps",
      text: string,
      phase = "day_one"
    ) => ({ section, text, phase }) as Parameters<typeof planBrief>[0][number];

    expect(
      planBrief([
        item("does", "Create an invoice"),
        item("who", "Only the owner"),
        item("does", "Send reminders", "later"),
        item("keeps", "Clients"),
        item("rules", "Invoice numbers never repeat"),
        item("business", "A plumber who bills by the job"),
      ])
    ).toBe(
      [
        "The business, and what the app is for:\n- A plumber who bills by the job",
        "Who uses it:\n- Only the owner",
        "What it does:\n- Create an invoice",
        "Rules: the cases a simple version would get wrong:\n- Invoice numbers never repeat",
        "What it keeps:\n- Clients",
        "Wanted later, not part of this version:\n- Send reminders",
      ].join("\n\n")
    );
  });
});

describe("a project with a plan", () => {
  it("can have its spec written without any typed requests", async () => {
    const project = await newProject();
    await addPlanItem(db, { id: project.id, section: "does", text: "Create an invoice" });
    const workflows = { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never };

    const generating = await generateSpec({ db, workflows, taskQueue: "test" }, project.id);

    expect(generating.status).toBe("spec_generating");
  });

  it("is deleted together with its plan and questions", async () => {
    const project = await newProject();
    const { deps } = scripted(
      turn({
        add: [{ section: "does", text: "Create an invoice", phase: "day_one" }],
        question: WHO,
      })
    );
    await startInterview(deps, project.id);

    await deleteProjectRows(db, project.id);

    expect(await db.select().from(planItems).where(eq(planItems.projectId, project.id))).toEqual(
      []
    );
    await expect(findProject(db, project.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("changing an earlier answer", () => {
  // Two answered questions and a third waiting, with plan items from each.
  const twoAnswersIn = async () => {
    const project = await newProject();
    const { deps, interviewer } = scripted(
      turn({
        add: [{ section: "does", text: "Create an invoice", phase: "day_one" }],
        question: WHO,
      }),
      turn({
        add: [{ section: "who", text: "Only the owner", phase: "day_one" }],
        covered: ["people.roles", "people.access"],
        question: WHEN,
      }),
      turn({
        add: [{ section: "keeps", text: "Invoice due date", phase: "day_one" }],
        covered: ["rules.money"],
        question: {
          text: "Do you take deposits?",
          why: "Deposits change how payments are tracked.",
          kind: "yes_no",
          choices: [],
        },
      })
    );
    const first = await startInterview(deps, project.id);
    const second = await answerQuestion(deps, {
      id: project.id,
      questionId: first.current?.id ?? 0,
      answer: { type: "choices", values: ["Just me"] },
    });
    const third = await answerQuestion(deps, {
      id: project.id,
      questionId: second.current?.id ?? 0,
      answer: { type: "yes_no", value: true },
    });
    return { project, deps, interviewer, interview: third };
  };

  it("previews plan changes without applying them, then applies in one transaction with uncovered points", async () => {
    const { project, deps, interviewer, interview } = await twoAnswersIn();
    const [q1, q2] = interview.questions;
    const ownerItem = interview.items.find((item) => item.text === "Only the owner");
    const dueItem = interview.items.find((item) => item.text === "Invoice due date");
    if (!ownerItem || !dueItem) throw new Error("expected plan items");

    interviewer.mockResolvedValueOnce({
      turn: turn({
        add: [{ section: "rules", text: "Staff have their own logins", phase: "day_one" }],
        update: [{ id: ownerItem.id, text: "The owner and staff" }],
        remove: [dueItem.id],
        covered: ["people.roles"],
        uncover: ["people.access"],
        question: null,
      }),
      usage: {
        run: { projectId: project.id, buildId: null, runKind: "interview", durationMs: 900 },
        models: [
          {
            projectId: project.id,
            buildId: null,
            runKind: "interview",
            model: "claude-reconcile",
            inputTokens: 5,
            outputTokens: 6,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            costUsd: 0.01,
          },
        ],
      },
    });

    const preview = await previewAnswerChange(deps, {
      id: project.id,
      questionId: q1.id,
      answer: { type: "choices", values: ["Me and my staff"] },
    });

    expect(preview.applied).toBe(false);
    if (preview.applied) throw new Error("expected preview");
    expect(preview.diff).toEqual({
      added: [{ section: "rules", text: "Staff have their own logins", phase: "day_one" }],
      reworded: [
        {
          id: ownerItem.id,
          section: "who",
          before: "Only the owner",
          after: "The owner and staff",
          source: "you",
        },
      ],
      removed: [{ id: dueItem.id, section: "keeps", text: "Invoice due date", source: "you" }],
    });
    expect(preview.uncovered).toEqual(["people.access"]);
    expect(preview.replacesWaiting).toBe(false);
    // Trail passed to model replaced q1 and kept q2 intact.
    expect(interviewer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        trail: [
          {
            question: expect.objectContaining({ id: q1.id }),
            answer: { type: "choices", values: ["Me and my staff"] },
          },
          {
            question: expect.objectContaining({ id: q2.id }),
            answer: { type: "yes_no", value: true },
          },
        ],
        waiting: expect.objectContaining({ text: "Do you take deposits?" }),
        reconcile: expect.objectContaining({ changedIndex: 1 }),
      })
    );
    // Nothing changed in DB until applied, and usage was recorded.
    expect(await getInterview(db, project.id)).toEqual(interview);
    expect(await db.select().from(usage).where(eq(usage.projectId, project.id))).toEqual([
      expect.objectContaining({ model: "claude-reconcile", costUsd: 0.01 }),
    ]);

    const applied = await applyAnswerChange(db, { id: project.id, changeId: preview.changeId });

    expect(applied.questions.map((q) => q.id)).toEqual([q1.id, q2.id]);
    expect(applied.questions[0].answer).toEqual({ type: "choices", values: ["Me and my staff"] });
    expect(applied.current?.id).toBe(interview.current?.id);
    expect(applied.covered).toEqual(["rules.money", "people.roles"]);
    expect(applied.sections.who).toBe("sketched");
    expect(applied.items.map((item) => [item.text, item.source])).toEqual([
      ["Create an invoice", "schmeide"],
      ["The owner and staff", "you"],
      ["Staff have their own logins", "you"],
    ]);
    // Applying the same changeId a second time is rejected.
    await expect(
      applyAnswerChange(db, { id: project.id, changeId: preview.changeId })
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("applies immediately without a preview step when nothing in the plan would change", async () => {
    const { project, deps, interviewer, interview } = await twoAnswersIn();
    const [q1] = interview.questions;
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Spec" });
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });

    const result = await previewAnswerChange(deps, {
      id: project.id,
      questionId: q1.id,
      answer: { type: "text", value: "Only myself" },
    });

    expect(result.applied).toBe(true);
    if (!result.applied) throw new Error("expected immediate apply");
    expect(result.unchanged).toBe(true);
    expect(result.interview.questions[0].answer).toEqual({ type: "text", value: "Only myself" });
    // Written spec stays intact when no plan items changed.
    expect(await findProject(db, project.id)).toMatchObject({ status: "spec_ready" });
  });

  it("updates item source when switching to and from You decide, and discards a written spec", async () => {
    const { project, deps, interviewer, interview } = await twoAnswersIn();
    const [q1] = interview.questions;
    const ownerItem = interview.items.find((item) => item.text === "Only the owner");
    if (!ownerItem) throw new Error("expected owner item");
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Spec" });

    interviewer.mockResolvedValueOnce({
      turn: turn({
        update: [{ id: ownerItem.id, text: "The owner (default)" }],
      }),
      usage: null,
    });
    const toSchmeide = await previewAnswerChange(deps, {
      id: project.id,
      questionId: q1.id,
      answer: { type: "you_decide" },
    });
    if (toSchmeide.applied) throw new Error("expected preview");
    const afterSchmeide = await applyAnswerChange(db, {
      id: project.id,
      changeId: toSchmeide.changeId,
    });
    expect(afterSchmeide.items.find((i) => i.id === ownerItem.id)?.source).toBe("schmeide");
    expect(await findProject(db, project.id)).toMatchObject({ status: "draft", spec: null });

    interviewer.mockResolvedValueOnce({
      turn: turn({
        update: [{ id: ownerItem.id, text: "Me and my staff" }],
      }),
      usage: null,
    });
    const toYou = await previewAnswerChange(deps, {
      id: project.id,
      questionId: q1.id,
      answer: { type: "choices", values: ["Me and my staff"] },
    });
    if (toYou.applied) throw new Error("expected preview");
    const afterYou = await applyAnswerChange(db, { id: project.id, changeId: toYou.changeId });
    expect(afterYou.items.find((i) => i.id === ownerItem.id)?.source).toBe("you");
  });

  it("rejects a stale preview with ConflictError when the plan changes before applying", async () => {
    const { project, deps, interviewer, interview } = await twoAnswersIn();
    const [q1] = interview.questions;
    interviewer.mockResolvedValueOnce({
      turn: turn({ add: [{ section: "who", text: "Staff", phase: "day_one" }] }),
      usage: null,
    });
    const preview = await previewAnswerChange(deps, {
      id: project.id,
      questionId: q1.id,
      answer: { type: "choices", values: ["Me and my staff"] },
    });
    if (preview.applied) throw new Error("expected preview");

    await addPlanItem(db, { id: project.id, section: "does", text: "Export CSV" });

    await expect(
      applyAnswerChange(db, { id: project.id, changeId: preview.changeId })
    ).rejects.toBeInstanceOf(ConflictError);
    // Original answer is still kept.
    expect((await getInterview(db, project.id)).questions[0].answer).toEqual({
      type: "choices",
      values: ["Just me"],
    });
  });

  it("refuses unanswered questions, notes, invalid answers, and projects already building", async () => {
    const { project, deps, interviewer, interview } = await twoAnswersIn();
    const [q1] = interview.questions;
    interviewer.mockResolvedValueOnce({ turn: turn(), usage: null });
    const withNote = await addNote(deps, { id: project.id, text: "A note" });
    const noteRow = withNote.questions.find((q) => q.note);
    if (!noteRow || !withNote.current) throw new Error("expected note and waiting question");

    await expect(
      previewAnswerChange(deps, {
        id: project.id,
        questionId: withNote.current.id,
        answer: { type: "yes_no", value: true },
      })
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      previewAnswerChange(deps, {
        id: project.id,
        questionId: noteRow.id,
        answer: { type: "text", value: "Edited note" },
      })
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      previewAnswerChange(deps, {
        id: project.id,
        questionId: q1.id,
        answer: { type: "choices", values: ["Not a real choice"] },
      })
    ).rejects.toBeInstanceOf(ConflictError);

    await transition(db, project.id, ["draft"], { status: "building" });
    await expect(
      previewAnswerChange(deps, {
        id: project.id,
        questionId: q1.id,
        answer: { type: "choices", values: ["Me and my staff"] },
      })
    ).rejects.toBeInstanceOf(ConflictError);
  });
});

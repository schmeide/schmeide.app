import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import type { Interview } from "../../trpc";
import { clearPendingInputs, setPendingInputs } from "../../utils/uploads";
import { ProjectPage } from "../ProjectPage";
import { ITEM_MAX } from "../ReadBack";
import {
  aHeadsUpItem,
  anInterview,
  anItem,
  aNote,
  ApiFailure,
  aProject,
  aProjectHeadsUps,
  aQuestion,
  projectServer,
  renderWithApi,
} from "./fakeApi";

const WHO = aQuestion();
const DUE = aQuestion({
  id: 12,
  text: "Do invoices have a due date?",
  kind: "yes_no",
  choices: [],
});
const answered = (answer: NonNullable<Interview["questions"][number]["answer"]>) =>
  aQuestion({ answer, answeredAt: new Date() });

// A project page whose interview the test advances by hand, one handler result per call.
const setup = (
  interview: Interview,
  handlers: Parameters<typeof renderWithApi>[1] = {},
  project = aProject()
) => {
  const state = { project, interview };
  const calls = renderWithApi(<ProjectPage id={7} />, { ...projectServer(state), ...handlers });
  return { state, calls };
};

const plan = (items: number) =>
  screen.getByRole("region", { name: copy.interview.planTitle(items) });

describe("InterviewStep", () => {
  it("sets the question one heading level under the step title, which is not numbered like a question", async () => {
    setup(anInterview({ current: WHO }));

    const title = await screen.findByRole("heading", {
      level: 2,
      name: copy.project.featuresTitle,
    });
    expect(title).toBeVisible();
    expect(title.textContent ?? "").not.toMatch(/^\d/);
    expect(screen.getByRole("heading", { level: 3, name: WHO.text })).toBeVisible();
    expect(screen.queryByRole("heading", { level: 2, name: WHO.text })).toBeNull();
    expect(screen.getByRole("group", { name: WHO.text })).toBeVisible();
  });

  it("shows what the app replaces only when something was named, with no progress beside it", async () => {
    const withReplaces = anInterview({
      current: aQuestion(),
      items: [anItem({ id: 30, section: "replaces", text: "A spreadsheet" })],
    });
    renderWithApi(
      <ProjectPage id={7} />,
      projectServer({ project: aProject(), interview: withReplaces })
    );

    const heading = await screen.findByRole("heading", { name: copy.interview.sections.replaces });
    expect(heading).toHaveTextContent(new RegExp(`^${copy.interview.sections.replaces}\\s*$`));
    expect(screen.getByText("A spreadsheet")).toBeVisible();
  });

  it("leaves “What it replaces” out of a plan that started from an idea", async () => {
    renderWithApi(
      <ProjectPage id={7} />,
      projectServer({ project: aProject(), interview: anInterview({ current: aQuestion() }) })
    );

    await screen.findByText(aQuestion().text);
    expect(screen.queryByRole("heading", { name: copy.interview.sections.replaces })).toBeNull();
  });

  it("offers the questions first, and asks one when started", async () => {
    const { calls } = setup(anInterview(), {
      "interview.start": () =>
        anInterview({
          current: WHO,
          items: [anItem({ source: "schmeide" })],
          sections: { ...anInterview().sections, does: "sketched" },
        }),
    });

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.start }));

    const question = await screen.findByRole("group", { name: WHO.text });
    expect(
      within(question)
        .getAllByRole("radio")
        .map((radio) => radio.parentElement)
    ).toEqual([
      expect.objectContaining({ textContent: "Just me" }),
      expect.objectContaining({ textContent: "Me and my staff" }),
      expect.objectContaining({ textContent: copy.interview.other }),
    ]);
    expect(calls).toContainEqual({ path: "interview.start", input: { id: 7, depth: "thorough" } });
    const item = within(plan(1)).getByText("Create an invoice").closest("li");
    expect(item).toHaveTextContent(copy.interview.tagSchmeide);
    expect(item).toHaveTextContent(copy.interview.tagNew);
    expect(plan(1)).toHaveTextContent(copy.interview.sectionStatus.sketched);
  });

  it("shows a spinner beside the status while the first question is prepared", async () => {
    setup(anInterview(), { "interview.start": () => new Promise(() => {}) });

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.start }));

    const status = await screen.findByText(copy.interview.starting);
    expect(status).toHaveAttribute("role", "status");
    expect(within(status).getByTestId("working")).toHaveAttribute("aria-hidden", "true");
  });

  it("says why each question is asked, beside it", async () => {
    setup(anInterview({ current: WHO }));

    expect(await screen.findByRole("group", { name: WHO.text })).toHaveAccessibleDescription(
      "So the right people can send them."
    );
  });

  it("recommends the thorough interview, and starts a quick sketch when that is chosen", async () => {
    const { calls } = setup(anInterview(), {
      "interview.start": () => anInterview({ current: WHO, depth: "quick", limit: 10 }),
    });

    const thorough = await screen.findByRole("radio", { name: copy.interview.depths.thorough });
    expect(thorough).toBeChecked();
    expect(thorough).toHaveAccessibleDescription(copy.interview.depthHints.thorough);
    await userEvent.click(screen.getByRole("radio", { name: copy.interview.depths.quick }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.start }));

    await screen.findByRole("group", { name: WHO.text });
    expect(calls).toContainEqual({ path: "interview.start", input: { id: 7, depth: "quick" } });
  });

  it("can change the depth while the questions go on", async () => {
    const { calls } = setup(anInterview({ current: WHO, stage: "rules" }), {
      "interview.setDepth": () => anInterview({ current: WHO, depth: "quick", limit: 10 }),
    });

    expect(await screen.findByText(copy.interview.stageNow("rules"))).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: copy.interview.switchDepth.quick }));

    expect(
      await screen.findByRole("button", { name: copy.interview.switchDepth.thorough })
    ).toBeVisible();
    expect(calls).toContainEqual({ path: "interview.setDepth", input: { id: 7, depth: "quick" } });
  });

  it("sends a chosen answer, marks what it added to the plan, and moves to the next question", async () => {
    const { calls } = setup(anInterview({ current: WHO, items: [anItem()] }), {
      "interview.answer": () =>
        anInterview({
          questions: [answered({ type: "choices", values: ["Just me"] })],
          current: DUE,
          items: [anItem(), anItem({ id: 22, section: "who", text: "Only the owner" })],
        }),
    });

    await userEvent.click(await screen.findByRole("radio", { name: "Just me" }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.continue }));

    const next = await screen.findByRole("group", { name: DUE.text });
    expect(calls).toContainEqual({
      path: "interview.answer",
      input: { id: 7, questionId: 11, answer: { type: "choices", values: ["Just me"] } },
    });
    expect(within(next).getByText(DUE.text)).toHaveFocus();
    expect(within(plan(2)).getByText("Only the owner").closest("li")).toHaveTextContent(
      copy.interview.tagNew
    );
    expect(within(plan(2)).getByText("Create an invoice").closest("li")).not.toHaveTextContent(
      copy.interview.tagNew
    );
    expect(screen.getByText(copy.interview.added(["Only the owner"]))).toHaveAttribute(
      "role",
      "status"
    );
    await userEvent.click(screen.getByText(copy.interview.answersTitle(1)));
    expect(screen.getByText("Just me")).toBeInTheDocument();
  });

  it.each([
    [
      "yes or no",
      DUE,
      async () => userEvent.click(screen.getByRole("radio", { name: "Yes" })),
      {
        type: "yes_no",
        value: true,
      },
    ],
    [
      "several choices",
      aQuestion({ kind: "pick_many", choices: ["Email", "Print", "Text message"] }),
      async () => {
        await userEvent.click(screen.getByRole("checkbox", { name: "Email" }));
        await userEvent.click(screen.getByRole("checkbox", { name: "Print" }));
      },
      { type: "choices", values: ["Email", "Print"] },
    ],
    [
      "the person's own words",
      WHO,
      async () => {
        await userEvent.click(screen.getByRole("radio", { name: copy.interview.other }));
        await userEvent.type(screen.getByLabelText(copy.interview.otherLabel), "My bookkeeper");
      },
      { type: "text", value: "My bookkeeper" },
    ],
    [
      "a written answer",
      aQuestion({ kind: "text", choices: [] }),
      async () => userEvent.type(screen.getByLabelText(copy.interview.answerLabel), "Plumbing"),
      { type: "text", value: "Plumbing" },
    ],
  ])("answers with %s", async (_, question, fill, answer) => {
    const { calls } = setup(anInterview({ current: question }), {
      "interview.answer": () => anInterview({ finished: true, questions: [question] }),
    });
    await screen.findByRole("group", { name: question.text });

    await fill();
    await userEvent.click(screen.getByRole("button", { name: copy.interview.continue }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "interview.answer",
        input: { id: 7, questionId: question.id, answer },
      })
    );
  });

  it("lets Schmeide decide", async () => {
    const { calls } = setup(anInterview({ current: WHO }), {
      "interview.answer": () => anInterview({ finished: true, questions: [WHO] }),
    });

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.youDecide }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "interview.answer",
        input: { id: 7, questionId: 11, answer: { type: "you_decide" } },
      })
    );
  });

  it("asks for an answer before continuing, beside the question", async () => {
    const { calls } = setup(anInterview({ current: WHO }));

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.continue }));

    expect(screen.getByRole("alert")).toHaveTextContent(copy.interview.needAnswer);
    expect(screen.getByRole("group", { name: WHO.text })).toHaveAccessibleDescription(
      `${WHO.why} ${copy.interview.needAnswer}`
    );
    expect(calls.map((call) => call.path)).not.toContain("interview.answer");
  });

  it("keeps the answer and says how to go on when the next question cannot be prepared", async () => {
    const { calls } = setup(anInterview({ current: WHO }), {
      "interview.answer": () => {
        throw new ApiFailure("SERVICE_UNAVAILABLE", "The model run failed");
      },
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Just me" }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.continue }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.interview.unavailable);
    expect(screen.getByRole("radio", { name: "Just me" })).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: copy.interview.continue }));
    await waitFor(() =>
      expect(calls.filter((call) => call.path === "interview.answer")).toHaveLength(2)
    );
  });

  it("writes the spec from the plan once the questions are done and the read-back is confirmed", async () => {
    const { state, calls } = setup(
      anInterview({
        finished: true,
        questions: [answered({ type: "you_decide" })],
        items: [anItem()],
      }),
      {
        "projects.generateSpec": () => {
          state.project = aProject({ status: "spec_generating" });
          return state.project;
        },
      }
    );
    expect(await screen.findByText(copy.interview.finished)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: copy.readBack.open }));
    await userEvent.click(await screen.findByRole("button", { name: copy.readBack.confirm }));

    expect(await screen.findByText(copy.project.specWriting)).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "projects.generateSpec", input: { id: 7 } });
  });

  it("does not write a spec from a plan that says nothing about what the app does", async () => {
    const { calls } = setup(
      anInterview({ current: WHO, items: [anItem({ section: "who", text: "Only the owner" })] })
    );

    await userEvent.click(await screen.findByRole("button", { name: copy.readBack.open }));

    expect(screen.getByRole("alert")).toHaveTextContent(copy.interview.needPlan);
    expect(calls.map((call) => call.path)).not.toContain("projects.generateSpec");
  });

  it("switches to typed requests and back", async () => {
    setup(anInterview());

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.writeMyself }));
    expect(screen.getByLabelText(copy.project.requestLabel(1))).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: copy.interview.useQuestions }));
    expect(screen.getByRole("button", { name: copy.interview.start })).toBeInTheDocument();
  });

  it("opens on the typed requests for a project that was described that way", async () => {
    setup(anInterview(), {}, aProject({ features: "Keep a list of clients" }));

    expect(await screen.findByLabelText(copy.project.requestLabel(1))).toHaveValue(
      "Keep a list of clients"
    );
    const title = screen.getByRole("heading", { level: 2, name: copy.project.featuresTitle });
    expect(title).toBeVisible();
    expect(title.textContent ?? "").not.toMatch(/^\d/);
  });

  // Setup shows one step at a time, so the build replaces the plan and its questions.
  it("starts the questions over from changed wording, after saying the answers and plan are cleared", async () => {
    const { calls } = setup(
      anInterview({
        questions: [answered({ type: "choices", values: ["Just me"] })],
        current: DUE,
        items: [anItem(), anItem({ id: 22, section: "who", text: "Only the owner" })],
      }),
      {
        "interview.restart": () => anInterview({ current: WHO }),
      },
      aProject({ need: "Send invoices" })
    );

    const change = await screen.findByRole("button", { name: copy.interview.changeNeed });
    expect(screen.getByText("Send invoices")).toBeInTheDocument();
    await userEvent.click(change);
    const field = screen.getByRole("textbox", { name: copy.interview.needLabel });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("Send invoices");
    expect(screen.getByText(copy.interview.restartWarning(1, 2))).toBeVisible();
    expect(calls.some((call) => call.path === "interview.restart")).toBe(false);

    await userEvent.clear(field);
    await userEvent.type(field, "Book my lessons");
    await userEvent.click(screen.getByRole("button", { name: copy.interview.restart }));

    expect(await screen.findByRole("heading", { name: WHO.text })).toHaveFocus();
    expect(calls).toContainEqual({
      path: "interview.restart",
      input: { id: 7, need: "Book my lessons" },
    });
    expect(screen.queryByRole("textbox", { name: copy.interview.needLabel })).toBeNull();
  });

  it("keeps the questions when changing the wording is canceled, and asks for words when it is empty", async () => {
    const { calls } = setup(anInterview({ current: WHO }), {}, aProject({ need: "Send invoices" }));

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.changeNeed }));
    await userEvent.clear(screen.getByRole("textbox", { name: copy.interview.needLabel }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.restart }));
    expect(screen.getByRole("alert")).toHaveTextContent(copy.interview.needEmpty);

    await userEvent.click(screen.getByRole("button", { name: copy.interview.keepQuestions }));
    expect(screen.getByRole("button", { name: copy.interview.changeNeed })).toHaveFocus();
    expect(screen.getByRole("group", { name: WHO.text })).toBeVisible();
    expect(calls.some((call) => call.path === "interview.restart")).toBe(false);
  });

  it("does not offer to start over once a spec is written", async () => {
    setup(
      anInterview({ questions: [answered({ type: "text", value: "Me" })], finished: true }),
      {},
      aProject({ status: "spec_ready", spec: "# Spec", need: "Send invoices" })
    );

    await screen.findByRole("heading", { name: copy.project.specTitle });
    expect(screen.queryByRole("button", { name: copy.interview.changeNeed })).toBeNull();
  });

  it("leaves the plan and its questions to the describe step once the app is being built", async () => {
    setup(
      anInterview({
        current: WHO,
        items: [anItem()],
        questions: [answered({ type: "you_decide" })],
      }),
      {},
      aProject({ status: "building" })
    );

    expect(await screen.findByRole("list", { name: copy.project.setup.label })).toBeInTheDocument();
    expect(screen.queryByText("Create an invoice")).toBeNull();
    expect(screen.queryByRole("group", { name: WHO.text })).toBeNull();
    expect(screen.queryByRole("button", { name: copy.project.writeSpec })).toBeNull();
  });
});

describe("editing the plan", () => {
  const INVOICE = anItem({ source: "schmeide" });
  const LOGINS = anItem({ id: 22, text: "Staff logins" });
  const button = (name: string) => screen.getByRole("button", { name });
  // Heard in the live region.
  const announced = (text: string) =>
    expect(screen.getAllByRole("status").map((region) => region.textContent)).toContain(text);

  it("keeps the item limit in step with the server's", () => {
    const schema = readFileSync(resolve(__dirname, "../../server/src/db/schema.ts"), "utf8");
    expect(schema).toContain(`export const ITEM_MAX = ${ITEM_MAX};`);
  });

  it("rewords an item in place: Enter saves, the item is the person's, and focus comes back to it", async () => {
    const { calls } = setup(anInterview({ current: WHO, items: [INVOICE] }), {
      "interview.updateItem": (input) => anItem({ text: String(input.text) }),
    });

    await userEvent.click(
      await screen.findByRole("button", { name: copy.interview.rewordName(INVOICE.text) })
    );
    const field = screen.getByRole("textbox", { name: copy.interview.rewordName(INVOICE.text) });
    expect(field).toHaveFocus();
    expect(field).toHaveValue(INVOICE.text);
    expect(field).toHaveAttribute("maxlength", String(ITEM_MAX));
    await userEvent.clear(field);
    await userEvent.type(field, "Send an invoice by email{Enter}");

    expect(
      await screen.findByRole("button", {
        name: copy.interview.rewordName("Send an invoice by email"),
      })
    ).toHaveFocus();
    expect(calls).toContainEqual({
      path: "interview.updateItem",
      input: { id: 7, itemId: 21, text: "Send an invoice by email" },
    });
    expect(
      within(plan(1)).getByText("Send an invoice by email").closest("li")
    ).not.toHaveTextContent(copy.interview.tagSchmeide);
    announced(copy.interview.reworded("Send an invoice by email"));
    expect(calls.map((call) => call.path)).not.toContain("interview.answer");
  });

  it("cancels a rewording with Escape and keeps the words when it cannot be saved", async () => {
    const { calls } = setup(anInterview({ current: WHO, items: [INVOICE] }), {
      "interview.updateItem": () => {
        throw new ApiFailure("INTERNAL_SERVER_ERROR", "Database is down");
      },
    });
    const reword = await screen.findByRole("button", {
      name: copy.interview.rewordName(INVOICE.text),
    });

    await userEvent.click(reword);
    await userEvent.keyboard("{Escape}");
    expect(
      screen.queryByRole("textbox", { name: copy.interview.rewordName(INVOICE.text) })
    ).toBeNull();
    expect(button(copy.interview.rewordName(INVOICE.text))).toHaveFocus();

    await userEvent.click(button(copy.interview.rewordName(INVOICE.text)));
    const field = screen.getByRole("textbox", { name: copy.interview.rewordName(INVOICE.text) });
    await userEvent.type(field, " today{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.errors.other);
    expect(field).toHaveValue(`${INVOICE.text} today`);
    expect(calls.filter((call) => call.path === "interview.updateItem")).toHaveLength(1);
  });

  it("removes an item at once, moves focus to the next one, and puts it back on Undo", async () => {
    const { calls } = setup(anInterview({ current: WHO, items: [INVOICE, LOGINS] }), {
      "interview.removeItem": () => INVOICE,
      "interview.addItem": (input) => anItem({ id: 40, text: String(input.text) }),
    });

    await userEvent.click(
      await screen.findByRole("button", { name: copy.interview.removeName(INVOICE.text) })
    );

    expect(
      await screen.findByRole("button", { name: copy.interview.rewordName(LOGINS.text) })
    ).toHaveFocus();
    expect(calls).toContainEqual({ path: "interview.removeItem", input: { id: 7, itemId: 21 } });
    expect(within(plan(1)).queryByText(INVOICE.text)).toBeNull();
    announced(copy.interview.removed(INVOICE.text));

    await userEvent.click(button(copy.interview.undoName(INVOICE.text)));

    expect(
      await screen.findByRole("button", { name: copy.interview.rewordName(INVOICE.text) })
    ).toHaveFocus();
    expect(calls).toContainEqual({
      path: "interview.addItem",
      input: { id: 7, section: "does", text: INVOICE.text, phase: "day_one" },
    });
    announced(copy.interview.putBack(INVOICE.text));
    expect(
      screen.queryByRole("button", { name: copy.interview.undoName(INVOICE.text) })
    ).toBeNull();
  });

  it("moves focus to the section's “Add something” when its last item is removed", async () => {
    setup(anInterview({ current: WHO, items: [INVOICE] }), {
      "interview.removeItem": () => INVOICE,
    });

    await userEvent.click(
      await screen.findByRole("button", { name: copy.interview.removeName(INVOICE.text) })
    );

    expect(
      await screen.findByRole("button", {
        name: copy.interview.addName(copy.interview.sections.does),
      })
    ).toHaveFocus();
    expect(within(plan(0)).getByText(copy.interview.removed(INVOICE.text))).toBeVisible();
  });

  it("stops offering Undo after a few seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setup(anInterview({ current: WHO, items: [INVOICE] }), {
        "interview.removeItem": () => INVOICE,
      });
      await userEvent.click(
        await screen.findByRole("button", { name: copy.interview.removeName(INVOICE.text) })
      );
      expect(
        await screen.findByRole("button", { name: copy.interview.undoName(INVOICE.text) })
      ).toBeVisible();

      act(() => vi.advanceTimersByTime(10_000));

      expect(
        screen.queryByRole("button", { name: copy.interview.undoName(INVOICE.text) })
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves an item to later and back to day one", async () => {
    const { calls } = setup(anInterview({ current: WHO, items: [LOGINS] }), {
      "interview.updateItem": (input) => ({ ...LOGINS, phase: input.phase }),
    });

    await userEvent.click(
      await screen.findByRole("button", { name: copy.interview.moveLaterName(LOGINS.text) })
    );
    const back = await screen.findByRole("button", {
      name: copy.interview.moveDayOneName(LOGINS.text),
    });
    expect(back.closest("li")).toHaveTextContent(copy.interview.tagLater);
    announced(copy.interview.movedLater(LOGINS.text));

    await userEvent.click(back);

    expect(
      await screen.findByRole("button", { name: copy.interview.moveLaterName(LOGINS.text) })
    ).toBeVisible();
    expect(calls.filter((call) => call.path === "interview.updateItem")).toEqual([
      { path: "interview.updateItem", input: { id: 7, itemId: 22, phase: "later" } },
      { path: "interview.updateItem", input: { id: 7, itemId: 22, phase: "day_one" } },
    ]);
  });

  it("adds the person's own item to an empty section", async () => {
    const { calls } = setup(anInterview({ current: WHO, items: [INVOICE] }), {
      "interview.addItem": (input) => anItem({ id: 41, section: "who", text: String(input.text) }),
    });
    const who = copy.interview.addName(copy.interview.sections.who);

    await userEvent.click(await screen.findByRole("button", { name: who }));
    await userEvent.type(screen.getByRole("textbox", { name: who }), "Only the owner{Enter}");

    const reword = await screen.findByRole("button", {
      name: copy.interview.rewordName("Only the owner"),
    });
    expect(reword).toHaveFocus();
    expect(calls).toContainEqual({
      path: "interview.addItem",
      input: { id: 7, section: "who", text: "Only the owner" },
    });
    expect(reword.closest("li")).not.toHaveTextContent(copy.interview.tagNew);
    announced(copy.interview.addedByYou("Only the owner"));
  });

  it("holds the plan still while a turn is in flight", async () => {
    setup(anInterview({ current: WHO, items: [INVOICE] }), {
      "interview.answer": () => new Promise(() => undefined),
    });

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.youDecide }));

    expect(button(copy.interview.rewordName(INVOICE.text))).toBeDisabled();
    expect(button(copy.interview.removeName(INVOICE.text))).toBeDisabled();
    expect(button(copy.interview.moveLaterName(INVOICE.text))).toBeDisabled();
    expect(button(copy.interview.addName(copy.interview.sections.who))).toBeDisabled();
  });

  it("can be edited on a reviewed project being changed, which sends it back to describing", async () => {
    const { state } = setup(
      anInterview({
        questions: [answered({ type: "you_decide" })],
        finished: true,
        items: [LOGINS],
      }),
      {
        "interview.removeItem": () => {
          state.project = aProject({ status: "draft" });
          return LOGINS;
        },
      },
      aProject({ status: "spec_ready", spec: "# Spec" })
    );
    expect(
      await screen.findByRole("heading", { name: copy.project.specTitle })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: copy.interview.removeName(LOGINS.text) })
    ).toBeNull();

    await userEvent.click(button(copy.project.changeFeatures));
    expect(screen.getByText(copy.interview.discardWarning)).toBeVisible();
    await userEvent.click(button(copy.interview.removeName(LOGINS.text)));

    await waitFor(() => expect(screen.queryByText(copy.interview.discardWarning)).toBeNull());
  });
});

describe("adding something else", () => {
  const FRENCH = anItem({ id: 22, section: "rules", text: "Invoices go out in French" });
  const NOTE = "Invoices must be in French";
  const box = () => screen.getByRole("textbox", { name: copy.interview.noteLabel });
  const findBox = () => screen.findByRole("textbox", { name: copy.interview.noteLabel });
  const send = () => screen.getByRole("button", { name: copy.interview.noteSend });
  const announced = (text: string) =>
    expect(screen.getAllByRole("status").map((region) => region.textContent)).toContain(text);
  const withNote = (overrides: Partial<Interview> = {}) =>
    anInterview({ current: WHO, items: [anItem()], questions: [aNote(30, NOTE)], ...overrides });

  it("sends a note without answering the question, clears the box, and announces what it added", async () => {
    const { calls } = setup(anInterview({ current: WHO, items: [anItem()] }), {
      "interview.addNote": () => withNote({ items: [anItem(), FRENCH] }),
    });

    await userEvent.type(await findBox(), NOTE);
    await userEvent.click(send());

    await waitFor(() => expect(box()).toHaveValue(""));
    expect(calls).toContainEqual({ path: "interview.addNote", input: { id: 7, text: NOTE } });
    expect(calls.map((call) => call.path)).not.toContain("interview.answer");
    expect(screen.getByRole("group", { name: WHO.text })).toBeVisible();
    announced(copy.interview.added([FRENCH.text]));
    expect(within(plan(2)).getByText(FRENCH.text).closest("li")).toHaveTextContent(
      copy.interview.tagNew
    );
    await userEvent.click(screen.getByText(copy.interview.answersTitle(1)));
    expect(screen.getByText(copy.interview.noteAdded)).toBeInTheDocument();
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it("announces a changed plan when the note added nothing new", async () => {
    setup(anInterview({ current: WHO, items: [anItem()] }), {
      "interview.addNote": () =>
        withNote({ items: [anItem({ text: "Create an invoice in French" })] }),
    });

    await userEvent.type(await findBox(), NOTE);
    await userEvent.click(send());

    await waitFor(() => expect(box()).toHaveValue(""));
    expect(screen.getAllByRole("status").map((region) => region.textContent)).toContain(
      copy.interview.noteChanged
    );
  });

  it("moves to the new question when the note settled the one waiting", async () => {
    setup(anInterview({ current: WHO, items: [anItem()] }), {
      "interview.addNote": () => withNote({ current: DUE }),
    });

    await userEvent.type(await findBox(), "I send every invoice myself");
    await userEvent.click(send());

    expect(await screen.findByRole("heading", { name: DUE.text })).toHaveFocus();
  });

  it("says nothing changed, keeps the note with the answers, and points at adding it by hand", async () => {
    setup(anInterview({ current: WHO, items: [anItem()] }), {
      "interview.addNote": () => withNote(),
    });

    await userEvent.type(await findBox(), NOTE);
    await userEvent.click(send());

    // Shown beside the box, and heard in the live region.
    expect(await screen.findAllByText(copy.interview.noteUnchanged)).toHaveLength(2);
    announced(copy.interview.noteUnchanged);
    expect(screen.getByRole("link", { name: copy.interview.noteToPlan })).toHaveAttribute(
      "href",
      "#plan"
    );
    expect(box()).toHaveValue("");
    expect(screen.getByText(copy.interview.answersTitle(1))).toBeInTheDocument();
  });

  it("says it is adding the note and holds the box and the question while it is sent", async () => {
    setup(anInterview({ current: WHO }), { "interview.addNote": () => new Promise(() => {}) });

    await userEvent.type(await findBox(), NOTE);
    await userEvent.click(send());

    const sending = await screen.findByRole("button", { name: copy.interview.noteSending });
    expect(sending).toHaveAttribute("aria-disabled", "true");
    expect(sending).toHaveFocus();
    expect(box()).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: copy.interview.continue })).toBeDisabled();
  });

  it("keeps the words and lets them send again when the note could not be added", async () => {
    const { calls } = setup(anInterview({ current: WHO }), {
      "interview.addNote": () => {
        throw new ApiFailure("SERVICE_UNAVAILABLE", "The model run failed");
      },
    });

    await userEvent.type(await findBox(), NOTE);
    await userEvent.click(send());

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.interview.noteFailed);
    expect(box()).toHaveValue(NOTE);
    await userEvent.click(send());
    await waitFor(() =>
      expect(calls.filter((call) => call.path === "interview.addNote")).toHaveLength(2)
    );
  });

  it("asks for words before sending an empty note, beside the box", async () => {
    const { calls } = setup(anInterview({ current: WHO }));

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.noteSend }));

    expect(screen.getByRole("alert")).toHaveTextContent(copy.interview.noteEmpty);
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(box()).toHaveFocus();
    expect(box()).toHaveAccessibleDescription(
      `${copy.interview.noteHint} ${copy.interview.noteEmpty}`
    );
    expect(calls.map((call) => call.path)).not.toContain("interview.addNote");
  });

  it("keeps unsent words when the page comes back, up to the length of an answer", async () => {
    setup(anInterview({ current: WHO }));
    await userEvent.type(await findBox(), NOTE);
    expect(box()).toHaveAttribute("maxlength", "2000");
    cleanup();

    setup(anInterview({ current: WHO }));

    expect(await findBox()).toHaveValue(NOTE);
  });

  it("opens from “Add something else” on a narrow screen", async () => {
    setup(anInterview({ current: WHO }));

    const open = await screen.findByRole("button", { name: copy.interview.noteOpen });
    expect(open).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(open);

    expect(open).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(open.getAttribute("aria-controls") ?? "")).toContainElement(
      box()
    );
  });

  it("is there while the next question is prepared, with sending held until it is", async () => {
    setup(anInterview({ current: WHO }), { "interview.answer": () => new Promise(() => {}) });

    await userEvent.click(await screen.findByRole("button", { name: copy.interview.youDecide }));

    expect(box()).toBeEnabled();
    expect(send()).toBeDisabled();
  });

  it.each([
    ["paused", anInterview({ questions: [answered({ type: "you_decide" })] })],
    ["finished", anInterview({ questions: [answered({ type: "you_decide" })], finished: true })],
  ])("is there when the questions are %s", async (_, interview) => {
    setup(interview);

    expect(await findBox()).toBeInTheDocument();
  });

  it("is there while a reviewed project is changed", async () => {
    setup(
      anInterview({ questions: [answered({ type: "you_decide" })], finished: true }),
      {},
      aProject({ status: "spec_ready", spec: "# Spec" })
    );
    await screen.findByRole("heading", { name: copy.project.specTitle });
    expect(screen.queryByRole("textbox", { name: copy.interview.noteLabel })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: copy.project.changeFeatures }));

    expect(box()).toBeInTheDocument();
  });

  it("is not there before the questions start", async () => {
    setup(anInterview());

    await screen.findByRole("button", { name: copy.interview.start });
    expect(screen.queryByRole("textbox", { name: copy.interview.noteLabel })).toBeNull();
  });

  it("is gone once the app is being built", async () => {
    setup(
      anInterview({ current: WHO, questions: [answered({ type: "you_decide" })] }),
      {},
      aProject({ status: "building" })
    );

    expect(await screen.findByRole("list", { name: copy.project.setup.label })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: copy.interview.noteLabel })).toBeNull();
  });
});

describe("changing an earlier answer", () => {
  const OWNER_ITEM = anItem({ id: 21, section: "who", text: "Only the owner" });
  const REMINDER_ITEM = anItem({ id: 22, section: "does", text: "Send automatic reminders" });
  const Q1 = answered({ type: "choices", values: ["Just me"] });
  const Q2 = aQuestion({
    id: 12,
    text: "Do invoices have a due date?",
    kind: "yes_no",
    choices: [],
    answer: { type: "you_decide" },
    answeredAt: new Date(),
  });
  const Q3 = aQuestion({
    id: 13,
    text: "Anything else about your clients?",
    kind: "text",
    choices: [],
    answer: { type: "text", value: "Most are repeat customers" },
    answeredAt: new Date(),
  });
  const WAITING = aQuestion({
    id: 14,
    text: "Do you take deposits?",
    kind: "yes_no",
    choices: [],
  });

  const announced = (text: string) =>
    expect(screen.getAllByRole("status").map((region) => region.textContent)).toContain(text);

  const openTrail = async (count: number) => {
    await userEvent.click(await screen.findByText(copy.interview.answersTitle(count)));
  };

  it("pre-fills choices, own words, or You decide when opening Change, moves focus to the form, and returns focus on cancel", async () => {
    const note = aNote(30, "Invoices in French");
    setup(
      anInterview({
        current: WAITING,
        questions: [Q1, Q2, Q3, note],
        items: [OWNER_ITEM],
      })
    );

    await openTrail(4);
    expect(screen.queryByRole("button", { name: copy.interview.changeAnswerName("") })).toBeNull();

    const changeQ1 = screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) });
    await userEvent.click(changeQ1);
    expect(screen.getByRole("heading", { name: Q1.text })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Just me" })).toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: copy.interview.keepOldAnswer }));
    expect(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    ).toHaveFocus();

    await userEvent.click(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q2.text) })
    );
    expect(screen.getByText(copy.interview.youDecideCurrent)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: copy.interview.keepOldAnswer }));

    await userEvent.click(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q3.text) })
    );
    expect(screen.getByRole("textbox", { name: copy.interview.answerLabel })).toHaveValue(
      "Most are repeat customers"
    );
  });

  it("previews added, reworded, and removed plan items by name, applies on confirmation, and announces changes", async () => {
    const updatedQ1 = aQuestion({
      ...Q1,
      answer: { type: "choices", values: ["Me and my staff"] },
    });
    const staffLogin = anItem({ id: 30, section: "rules", text: "Staff see only their own jobs" });
    const rewordedOwner = anItem({ id: 21, section: "who", text: "The owner and staff" });
    let resolvePreview: ((value: unknown) => void) | null = null;

    const { calls } = setup(
      anInterview({
        current: WAITING,
        questions: [Q1],
        items: [OWNER_ITEM, REMINDER_ITEM],
      }),
      {
        "interview.previewChange": () =>
          new Promise((resolve) => {
            resolvePreview = resolve;
          }),
        "interview.applyChange": () =>
          anInterview({
            current: WAITING,
            questions: [updatedQ1],
            items: [rewordedOwner, staffLogin],
          }),
      }
    );

    await openTrail(1);
    await userEvent.click(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    );
    await userEvent.click(screen.getByRole("radio", { name: "Me and my staff" }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.previewChange }));

    const workingStatus = await screen.findByText(copy.interview.workingOutChange);
    expect(within(workingStatus).getByTestId("working")).toHaveAttribute("aria-hidden", "true");
    expect(calls).toContainEqual({
      path: "interview.previewChange",
      input: {
        id: 7,
        questionId: Q1.id,
        answer: { type: "choices", values: ["Me and my staff"] },
      },
    });

    act(() => {
      resolvePreview?.({
        applied: false,
        unchanged: false,
        changeId: "change-1",
        questionId: Q1.id,
        answer: { type: "choices", values: ["Me and my staff"] },
        diff: {
          added: [{ section: "rules", text: staffLogin.text, phase: "day_one" }],
          reworded: [
            {
              id: OWNER_ITEM.id,
              section: "who",
              before: OWNER_ITEM.text,
              after: rewordedOwner.text,
              source: "you",
            },
          ],
          removed: [
            { id: REMINDER_ITEM.id, section: "does", text: REMINDER_ITEM.text, source: "you" },
          ],
        },
        uncovered: ["people.access"],
        replacesWaiting: false,
        asksFollowUp: false,
      });
    });

    const previewHeading = await screen.findByRole("heading", {
      name: copy.interview.previewTitle,
    });
    expect(previewHeading).toHaveFocus();
    const previewRegion = screen.getByRole("region", { name: copy.interview.previewTitle });
    expect(within(previewRegion).getByText(staffLogin.text)).toBeVisible();
    expect(
      within(previewRegion).getByText(
        copy.interview.previewRewordedItem(OWNER_ITEM.text, rewordedOwner.text)
      )
    ).toBeVisible();
    expect(within(previewRegion).getByText(REMINDER_ITEM.text)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: copy.interview.useNewAnswer }));

    expect(
      await screen.findByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    ).toHaveFocus();
    expect(calls).toContainEqual({
      path: "interview.applyChange",
      input: { id: 7, changeId: "change-1" },
    });
    expect(screen.getByText("Me and my staff")).toBeVisible();
    expect(within(plan(2)).getByText(staffLogin.text).closest("li")).toHaveTextContent(
      copy.interview.tagNew
    );
    announced(
      copy.interview.changeApplied({
        added: [staffLogin.text],
        reworded: [rewordedOwner.text],
        removed: [REMINDER_ITEM.text],
      })
    );
  });

  it("discards the preview on Keep my old answer without applying", async () => {
    const { calls } = setup(
      anInterview({ current: WAITING, questions: [Q1], items: [OWNER_ITEM] }),
      {
        "interview.previewChange": () => ({
          applied: false,
          unchanged: false,
          changeId: "change-2",
          questionId: Q1.id,
          answer: { type: "choices", values: ["Me and my staff"] },
          diff: {
            added: [{ section: "who", text: "Staff logins", phase: "day_one" }],
            reworded: [],
            removed: [],
          },
          uncovered: [],
          replacesWaiting: false,
          asksFollowUp: false,
        }),
      }
    );

    await openTrail(1);
    await userEvent.click(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    );
    await userEvent.click(screen.getByRole("radio", { name: "Me and my staff" }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.previewChange }));
    await screen.findByRole("heading", { name: copy.interview.previewTitle });

    await userEvent.click(screen.getByRole("button", { name: copy.interview.keepOldAnswer }));

    expect(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    ).toHaveFocus();
    expect(calls.map((call) => call.path)).not.toContain("interview.applyChange");
    expect(screen.getByText("Just me")).toBeVisible();
  });

  it("applies right away without a preview step when nothing in the plan would change", async () => {
    const updatedQ1 = aQuestion({ ...Q1, answer: { type: "text", value: "Only myself" } });
    const { calls } = setup(
      anInterview({ current: WAITING, questions: [Q1], items: [OWNER_ITEM] }),
      {
        "interview.previewChange": () => ({
          applied: true,
          unchanged: true,
          interview: anInterview({
            current: WAITING,
            questions: [updatedQ1],
            items: [OWNER_ITEM],
          }),
        }),
      }
    );

    await openTrail(1);
    await userEvent.click(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    );
    const editGroup = screen.getByRole("group", { name: Q1.text });
    await userEvent.click(within(editGroup).getByRole("radio", { name: copy.interview.other }));
    await userEvent.type(
      within(editGroup).getByLabelText(copy.interview.otherLabel),
      "Only myself"
    );
    await userEvent.click(screen.getByRole("button", { name: copy.interview.previewChange }));

    expect(
      await screen.findByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    ).toHaveFocus();
    expect(screen.queryByRole("heading", { name: copy.interview.previewTitle })).toBeNull();
    expect(calls.map((call) => call.path)).not.toContain("interview.applyChange");
    announced(copy.interview.changeUnchanged);
    expect(screen.getByText("Only myself")).toBeVisible();
  });

  it("asks for a fresh preview when applying a stale preview returns CONFLICT", async () => {
    let previewCount = 0;
    const { calls } = setup(
      anInterview({ current: WAITING, questions: [Q1], items: [OWNER_ITEM] }),
      {
        "interview.previewChange": () => {
          previewCount += 1;
          return {
            applied: false,
            unchanged: false,
            changeId: `change-${previewCount}`,
            questionId: Q1.id,
            answer: { type: "choices", values: ["Me and my staff"] },
            diff: {
              added: [{ section: "who", text: "Staff logins", phase: "day_one" }],
              reworded: [],
              removed: [],
            },
            uncovered: [],
            replacesWaiting: false,
            asksFollowUp: false,
          };
        },
        "interview.applyChange": (input) => {
          if (input.changeId === "change-1") {
            throw new ApiFailure("CONFLICT", "Preview went stale");
          }
          return anInterview({
            current: WAITING,
            questions: [
              aQuestion({ ...Q1, answer: { type: "choices", values: ["Me and my staff"] } }),
            ],
            items: [OWNER_ITEM, anItem({ id: 31, section: "who", text: "Staff logins" })],
          });
        },
      }
    );

    await openTrail(1);
    await userEvent.click(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    );
    await userEvent.click(screen.getByRole("radio", { name: "Me and my staff" }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.previewChange }));
    await screen.findByRole("heading", { name: copy.interview.previewTitle });

    await userEvent.click(screen.getByRole("button", { name: copy.interview.useNewAnswer }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.interview.previewStale);
    await userEvent.click(screen.getByRole("button", { name: copy.interview.refreshPreview }));
    await screen.findByRole("button", { name: copy.interview.useNewAnswer });
    await userEvent.click(screen.getByRole("button", { name: copy.interview.useNewAnswer }));

    expect(
      await screen.findByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    ).toHaveFocus();
    expect(calls.filter((call) => call.path === "interview.previewChange")).toHaveLength(2);
    expect(calls).toContainEqual({
      path: "interview.applyChange",
      input: { id: 7, changeId: "change-2" },
    });
  });

  it("keeps the old answer and lets them try again when preview fails, and supports You decide", async () => {
    const { calls } = setup(
      anInterview({ current: WAITING, questions: [Q1], items: [OWNER_ITEM] }),
      {
        "interview.previewChange": () => {
          throw new ApiFailure("SERVICE_UNAVAILABLE", "The model run failed");
        },
      }
    );

    await openTrail(1);
    await userEvent.click(
      screen.getByRole("button", { name: copy.interview.changeAnswerName(Q1.text) })
    );
    await userEvent.click(screen.getByRole("radio", { name: "Me and my staff" }));
    await userEvent.click(screen.getByRole("button", { name: copy.interview.previewChange }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.interview.changeFailed);
    expect(screen.getByRole("radio", { name: "Me and my staff" })).toBeChecked();

    const editForm = screen.getByRole("heading", { name: Q1.text }).closest("form");
    if (!editForm) throw new Error("expected edit form");
    await userEvent.click(within(editForm).getByRole("button", { name: copy.interview.youDecide }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "interview.previewChange",
        input: { id: 7, questionId: Q1.id, answer: { type: "you_decide" } },
      })
    );
  });

  it("reads pictures and websites asynchronously on any question without blocking answering, and adds ticked items to the plan", async () => {
    let releaseRead: (value: unknown) => void = () => {};
    let nextId = 90;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          file: {
            id: 401,
            projectId: 7,
            uploadedBy: "user-olive",
            owner: "mine",
            purpose: "reference",
            type: "png",
            size: 128,
            originalName: "receipt.png",
            displayName: "receipt.png",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const { calls } = setup(anInterview({ current: WHO }), {
      "files.read": () =>
        new Promise((resolve) => {
          releaseRead = resolve;
        }),
      "interview.addItem": (input) =>
        anItem({
          id: ++nextId,
          section: input.section as "does" | "keeps",
          text: String(input.text),
        }),
    });

    await screen.findByRole("group", { name: WHO.text });
    const file = new File([new Uint8Array(64)], "receipt.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(copy.attachments.chooseFiles), {
      target: { files: [file] },
    });
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.mine }));

    // Reading runs asynchronously while the question stays interactive!
    expect(await screen.findByText(copy.attachments.readingPicture)).toBeVisible();
    expect(screen.getByRole("radio", { name: "Just me" })).toBeEnabled();

    releaseRead({
      status: "read",
      fileId: 401,
      proposals: [
        { section: "keeps", text: "Receipt number" },
        { section: "does", text: "Print a receipt" },
      ],
      table: null,
    });

    const results = await screen.findByRole("region", { name: copy.attachments.results.title });
    await userEvent.click(
      within(results).getByRole("button", { name: copy.attachments.results.addToPlan })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "interview.addItem",
        input: { id: 7, section: "keeps", text: "Receipt number (from receipt.png)" },
      })
    );
    expect(calls).toContainEqual({
      path: "interview.addItem",
      input: { id: 7, section: "does", text: "Print a receipt (from receipt.png)" },
    });
    expect(within(plan(2)).getByText("Receipt number (from receipt.png)")).toBeVisible();
    vi.unstubAllGlobals();
  });

  it("automatically uploads and reads pictures and website queued from the Start page", async () => {
    const queuedFile = new File([new Uint8Array(64)], "sketch.png", { type: "image/png" });
    setPendingInputs(7, {
      files: [{ file: queuedFile, displayName: "sketch.png", owner: "mine" }],
      website: "https://mybakery.example",
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          file: {
            id: 402,
            projectId: 7,
            uploadedBy: "user-olive",
            owner: "mine",
            purpose: "reference",
            type: "png",
            size: 64,
            originalName: "sketch.png",
            displayName: "sketch.png",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const { calls } = setup(anInterview({ current: WHO }), {
      "files.read": () => ({
        status: "read",
        fileId: 402,
        proposals: [{ section: "screens", text: "Daily bake sheet" }],
        table: null,
      }),
      "website.read": () => ({
        status: "read",
        address: "https://mybakery.example",
        ownedBy: "domain",
        proposals: {
          whose: "mine",
          businessName: "My Bakery",
          logoUrl: null,
          colors: [],
          offers: [],
          features: [{ section: "does", text: "Take bread pre-orders" }],
        },
      }),
    });

    expect(await screen.findByRole("checkbox", { name: "Daily bake sheet" })).toBeChecked();
    expect(await screen.findByRole("checkbox", { name: "Business name: My Bakery" })).toBeChecked();
    expect(calls).toContainEqual({
      path: "website.read",
      input: { id: 7, address: "https://mybakery.example" },
    });
    clearPendingInputs(7);
    vi.unstubAllGlobals();
  });

  it("shows legal and compliance heads-ups inline beside the plan item that caused them (#50)", async () => {
    const emailItem = anItem({
      id: 41,
      section: "keeps",
      text: "Customer email addresses and phone numbers",
    });
    const invoiceItem = anItem({
      id: 42,
      section: "does",
      text: "Create an invoice",
    });
    const itemHeadsUp = aHeadsUpItem({
      ruleId: "note.personal_details_privacy",
      level: "note",
      message:
        "A privacy notice page is added to your app saying what it keeps and where information is stored.",
      planItemId: 41,
    });
    const projectHeadsUp = aHeadsUpItem({
      ruleId: "note.marketing_messages",
      level: "note",
      message: "An unsubscribe link is included so people can opt out.",
      planItemId: null,
    });

    renderWithApi(
      <ProjectPage id={7} />,
      projectServer({
        project: aProject(),
        interview: anInterview({ current: WHO, items: [emailItem, invoiceItem] }),
        headsUps: aProjectHeadsUps({ headsUps: [itemHeadsUp, projectHeadsUp] }),
      })
    );

    const planRegion = await screen.findByRole("region", { name: copy.interview.planTitle(2) });
    const emailRow = document.getElementById("plan-item-41");
    expect(emailRow).not.toBeNull();
    expect(await within(emailRow!).findByText(itemHeadsUp.message)).toBeVisible();
    expect(within(emailRow!).getByText(copy.project.headsUps.levels.note)).toBeVisible();

    const invoiceRow = document.getElementById("plan-item-42");
    expect(invoiceRow).not.toBeNull();
    expect(within(invoiceRow!).queryByText(itemHeadsUp.message)).toBeNull();

    expect(within(planRegion).getByText(projectHeadsUp.message)).toBeVisible();
    expect(within(planRegion).getByText(copy.project.headsUps.disclaimer)).toBeVisible();
  });
});

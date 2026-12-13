import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { copy } from "../../data/copy";
import type { ProjectQuestion } from "../../trpc";
import { helpPath } from "../../utils/routes";
import { AskPanel } from "../AskPanel";
import { ProjectPage } from "../ProjectPage";
import { ApiFailure, aBuild, aProject, projectServer, renderWithApi } from "./fakeApi";

const at = new Date("2026-12-13T10:00:00Z");

const aSavedQuestion = (overrides: Partial<ProjectQuestion> = {}): ProjectQuestion => ({
  id: 1,
  projectId: 7,
  question: "How do I add a new contact?",
  answer: "Open the Contact list and click Add contact.",
  couldAnswer: true,
  suggestedChange: null,
  createdAt: at,
  ...overrides,
});

describe("AskPanel", () => {
  it("shows spec-derived example questions when empty and fills the input when one is clicked", async () => {
    const project = aProject({ id: 7, name: "Contact book", status: "live", spec: "## Screens" });
    renderWithApi(<AskPanel project={project} onSuggestChange={vi.fn()} />, {
      "ask.list": () => ({
        questions: [],
        examples: ["How do I add a contact?", "How do I search contacts by name?"],
        dailyLimit: 50,
        usedToday: 0,
      }),
    });

    const example = await screen.findByRole("button", { name: "How do I add a contact?" });
    expect(screen.getByText(copy.project.ask.examplesTitle)).toBeInTheDocument();

    await userEvent.click(example);
    const input = screen.getByLabelText(copy.project.ask.label);
    expect(input).toHaveValue("How do I add a contact?");
    expect(input).toHaveFocus();
  });

  it("shows a thinking spinner while answering, then displays the newest answer first", async () => {
    const project = aProject({ id: 7, name: "Contact book", status: "live", spec: "## Screens" });
    const older = aSavedQuestion({
      id: 1,
      question: "How are contacts sorted?",
      answer: "Contacts are sorted alphabetically by name.",
    });
    const questions: ProjectQuestion[] = [older];
    let resolveAsk: ((value: ProjectQuestion) => void) | undefined;

    const calls = renderWithApi(<AskPanel project={project} onSuggestChange={vi.fn()} />, {
      "ask.list": () => ({
        questions: [...questions],
        examples: ["How do I add a contact?"],
        dailyLimit: 50,
        usedToday: questions.length,
      }),
      "ask.question": () =>
        new Promise<ProjectQuestion>((resolve) => {
          resolveAsk = resolve;
        }),
    });

    await screen.findByText(older.answer);
    // Uses a neutral button, never a second primary button on the designer view.
    const submit = screen.getByRole("button", { name: copy.project.ask.submit });
    expect(submit).not.toHaveAttribute("data-variant", "primary");

    await userEvent.type(
      screen.getByLabelText(copy.project.ask.label),
      "How do I delete a contact?"
    );
    await userEvent.click(submit);

    expect(await screen.findByTestId("working")).toBeInTheDocument();
    expect(screen.getByText(copy.project.ask.thinking)).toBeInTheDocument();

    const newer = aSavedQuestion({
      id: 2,
      question: "How do I delete a contact?",
      answer: "Open the contact and click Delete, then confirm.",
    });
    questions.unshift(newer);
    resolveAsk?.(newer);

    await screen.findByText(newer.answer);
    expect(screen.getByLabelText(copy.project.ask.label)).toHaveValue("");
    expect(calls.some((call) => call.path === "ask.question")).toBe(true);

    const list = screen.getByRole("list", { name: copy.project.ask.listLabel });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("How do I delete a contact?");
    expect(items[1]).toHaveTextContent("How are contacts sorted?");
  });

  it("offers 'Ask Schmeide’s team' with the question and answer attached when it could not answer", async () => {
    const project = aProject({ id: 7, name: "Invoices", status: "live", spec: "## Screens" });
    const unanswered = aSavedQuestion({
      id: 3,
      question: "Does it connect to my old accountant's software?",
      answer: "I cannot confirm how your old software exports records.",
      couldAnswer: false,
      suggestedChange: null,
    });

    renderWithApi(<AskPanel project={project} onSuggestChange={vi.fn()} />, {
      "ask.list": () => ({
        questions: [unanswered],
        examples: [],
        dailyLimit: 50,
        usedToday: 1,
      }),
    });

    expect(await screen.findByText(copy.project.ask.couldNotAnswer)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: copy.project.ask.askTeam });
    expect(link).toHaveAttribute(
      "href",
      helpPath({
        projectId: 7,
        subject: copy.project.ask.askTeamSubject("Invoices"),
        message: copy.project.ask.askTeamMessage(unanswered.question, unanswered.answer),
      })
    );
  });

  it("offers 'Request this as a change' and fills the change form on the designer", async () => {
    const project = aProject({
      id: 7,
      name: "Invoices",
      status: "live",
      spec: "## Screens\n- Invoice list",
      previewUrl: "http://localhost:8100",
      stagingUrl: "http://localhost:18100",
    });
    const passed = aBuild({ id: 1, kind: "initial", status: "passed", version: 1 });
    const withSuggestion = aSavedQuestion({
      id: 4,
      question: "Can it send automatic payment reminders?",
      answer: "Your app does not send automatic reminders yet.",
      couldAnswer: true,
      suggestedChange: "Send an email reminder when an invoice is 7 days overdue.",
    });

    renderWithApi(
      <ProjectPage id={7} view="changes" />,
      projectServer({
        project,
        latestBuild: passed,
        hasBeenLive: true,
        ask: {
          questions: [withSuggestion],
          examples: [],
          dailyLimit: 50,
          usedToday: 1,
        },
      })
    );

    const requestButton = await screen.findByRole("button", {
      name: copy.project.ask.requestChange,
    });
    await userEvent.click(requestButton);

    expect(screen.getByLabelText(copy.project.changeLabel)).toHaveValue(
      "Send an email reminder when an invoice is 7 days overdue."
    );
  });

  it("keeps the typed question in the box when asking fails so the owner can try again", async () => {
    const project = aProject({ id: 7, name: "Invoices", status: "live", spec: "## Screens" });
    renderWithApi(<AskPanel project={project} onSuggestChange={vi.fn()} />, {
      "ask.list": () => ({
        questions: [],
        examples: [],
        dailyLimit: 50,
        usedToday: 0,
      }),
      "ask.question": () => {
        throw new ApiFailure("SERVICE_UNAVAILABLE", "Assistant unavailable");
      },
    });

    const input = await screen.findByLabelText(copy.project.ask.label);
    await userEvent.type(input, "Where do unpaid invoices show?");
    await userEvent.click(screen.getByRole("button", { name: copy.project.ask.submit }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.project.ask.failed);
    expect(input).toHaveValue("Where do unpaid invoices show?");
  });

  it("shows a clear limit-reached message and link to support when the daily cap is hit", async () => {
    const project = aProject({ id: 7, name: "Invoices", status: "live", spec: "## Screens" });
    renderWithApi(<AskPanel project={project} onSuggestChange={vi.fn()} />, {
      "ask.list": () => ({
        questions: [aSavedQuestion()],
        examples: [],
        dailyLimit: 50,
        usedToday: 50,
      }),
    });

    expect(await screen.findByText(copy.project.ask.limitReached(50))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: copy.project.ask.submit })).toBeDisabled();
    expect(screen.getByRole("link", { name: copy.project.ask.askTeam })).toHaveAttribute(
      "href",
      helpPath({ projectId: 7, subject: copy.project.ask.askTeamSubject("Invoices") })
    );
  });

  it("does not mount AskPanel on the designer when the project has no spec", async () => {
    const project = aProject({
      id: 7,
      name: "Invoices",
      status: "live",
      spec: null,
      previewUrl: "http://localhost:8100",
    });
    const passed = aBuild({ id: 1, kind: "initial", status: "passed", version: 1 });

    renderWithApi(
      <ProjectPage id={7} view="changes" />,
      projectServer({ project, latestBuild: passed, hasBeenLive: true })
    );

    await screen.findByRole("heading", { name: copy.project.changeTitleForm });
    expect(screen.queryByRole("heading", { name: copy.project.ask.title })).toBeNull();
  });
});

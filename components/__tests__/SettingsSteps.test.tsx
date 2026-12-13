import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copy } from "../../data/copy";
import { BUSINESS_HEADER, chooseBusiness } from "../../utils/chosenBusiness";
import { pointForStyle } from "../../utils/designSpace";
import { AddressStep } from "../AddressStep";
import { CopiesStep } from "../CopiesStep";
import { ProjectPage } from "../ProjectPage";
import {
  aBuild,
  aMovingOverState,
  aProject,
  aProjectConfirmation,
  aProjectHeadsUps,
  projectServer,
  renderWithApi,
} from "./fakeApi";

const SPEC = "## Features\n- Keep a list of clients\n\n## Screens\n- Client list";
const LIVE_URL = "https://invoices.apps.schmeide.com";
const STAGING_URL = "https://staging-invoices.apps.schmeide.com";
const COMMIT = "a".repeat(40);
const LEDGER_POINT = pointForStyle("ledger")!;

const liveProject = aProject({
  id: 7,
  slug: "invoices",
  name: "Invoices",
  status: "live",
  spec: SPEC,
  previewUrl: LIVE_URL,
  stagingUrl: STAGING_URL,
  productionCommit: COMMIT,
  stagingCommit: COMMIT,
});

const passedBuild = aBuild({ status: "passed", finishedAt: new Date() });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  chooseBusiness(null);
});

describe("Settings view layout and ordering (#56)", () => {
  it("renders all settings sections in #56 order with Look enabled and zero primary buttons", async () => {
    renderWithApi(
      <ProjectPage id={7} view="settings" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        design: {
          enabled: true,
          current: {
            style: "ledger",
            point: LEDGER_POINT,
            name: "Ledger",
            summary: "Dense and orderly.",
            chosenBy: "lead",
            reason: "Orderly for daily invoices.",
          },
          styles: [],
        },
      })
    );

    await screen.findByRole("region", { name: copy.project.look.title });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      copy.project.name.title,
      copy.project.site.title,
      copy.project.look.title,
      copy.project.address.title,
      copy.project.access.title,
      copy.project.copies.title,
      copy.project.headsUps.confirmations.title,
      copy.project.offline.title,
      copy.project.deleteTitle,
    ]);
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("allows updating the app's look directly from Settings and confirms beside its button", async () => {
    const calls = renderWithApi(<ProjectPage id={7} view="settings" />, {
      ...projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        design: {
          enabled: true,
          current: {
            style: "ledger",
            point: LEDGER_POINT,
            name: "Ledger",
            summary: "Dense and orderly.",
            chosenBy: "lead",
            reason: "Orderly for daily invoices.",
          },
          styles: [],
        },
      }),
      "design.pick": () => null,
    });

    const lookSection = await screen.findByRole("region", { name: copy.project.look.title });
    await userEvent.click(
      within(lookSection).getByRole("button", { name: copy.project.styler.surprise })
    );
    const saveButton = within(lookSection).getByRole("button", {
      name: copy.project.styler.useLook,
    });
    await userEvent.click(saveButton);

    await waitFor(() =>
      expect(calls).toContainEqual(expect.objectContaining({ path: "design.pick" }))
    );
    expect(
      within(saveButton.parentElement!).getByText(copy.project.styler.savedLive)
    ).toBeVisible();
  });

  it("allows setting a main color from Settings right beside page title and icon", async () => {
    const calls = renderWithApi(
      <ProjectPage id={7} view="settings" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
      })
    );

    const siteSection = await screen.findByRole("region", { name: copy.project.site.title });
    const colorField = within(siteSection).getByLabelText(copy.project.site.colorLabel);
    await userEvent.type(colorField, "#2d6a4f");
    await userEvent.click(
      within(siteSection).getByRole("button", { name: copy.project.site.saveBrand })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setLook",
        input: { id: 7, brandColor: "#2d6a4f" },
      })
    );
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it.each(["live", "stopped", "failed"] as const)(
    "keeps Delete this app reachable in Settings when status is %s",
    async (status) => {
      renderWithApi(
        <ProjectPage id={7} view="settings" />,
        projectServer({
          project: aProject({ ...liveProject, status }),
          latestBuild: passedBuild,
          hasBeenLive: true,
        })
      );
      expect(await screen.findByRole("button", { name: copy.project.delete })).toBeVisible();
    }
  );
});

describe("AddressStep", () => {
  it("shows live and staging addresses with Open links, Copy buttons, live Copied status, and custom domain setup", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderWithApi(<AddressStep project={liveProject} />, {});

    const section = screen.getByRole("region", { name: copy.project.address.title });
    expect(within(section).getByText(LIVE_URL)).toBeVisible();
    expect(within(section).getByText(STAGING_URL)).toBeVisible();
    expect(await within(section).findByText(copy.project.address.customDomain.title)).toBeVisible();

    const liveGroup = within(section).getByRole("group", {
      name: copy.project.address.liveLabel,
    });
    const liveOpen = within(liveGroup).getByRole("link", {
      name: `${copy.project.address.open} ${copy.project.opensInNewTab}`,
    });
    expect(liveOpen).toHaveAttribute("href", LIVE_URL);
    expect(liveOpen).toHaveAttribute("target", "_blank");
    expect(liveOpen).toHaveAttribute("rel", "noreferrer");

    const copyLive = within(liveGroup).getByRole("button", { name: copy.project.address.copy });
    await userEvent.click(copyLive);
    expect(writeText).toHaveBeenCalledWith(LIVE_URL);
    expect(await within(liveGroup).findByRole("status")).toHaveTextContent(
      copy.project.address.copied
    );

    const stagingGroup = within(section).getByRole("group", {
      name: copy.project.address.stagingLabel,
    });
    const stagingOpen = within(stagingGroup).getByRole("link", {
      name: `${copy.project.address.open} ${copy.project.opensInNewTab}`,
    });
    expect(stagingOpen).toHaveAttribute("href", STAGING_URL);
    expect(stagingOpen).toHaveAttribute("target", "_blank");
    expect(stagingOpen).toHaveAttribute("rel", "noreferrer");

    const copyStaging = within(stagingGroup).getByRole("button", {
      name: copy.project.address.copy,
    });
    await userEvent.click(copyStaging);
    expect(writeText).toHaveBeenCalledWith(STAGING_URL);
    expect(await within(stagingGroup).findByRole("status")).toHaveTextContent(
      copy.project.address.copied
    );

    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("shows a fallback message if copying to clipboard fails", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderWithApi(<AddressStep project={{ ...liveProject, stagingUrl: null }} />, {});

    await userEvent.click(screen.getByRole("button", { name: copy.project.address.copy }));
    expect(await screen.findByRole("status")).toHaveTextContent(copy.project.address.copyFailed);
  });

  it("shows an offline note when the app is stopped with no live address", async () => {
    renderWithApi(
      <AddressStep
        project={aProject({
          ...liveProject,
          status: "stopped",
          previewUrl: null,
          stagingUrl: null,
        })}
      />,
      {}
    );

    expect(screen.getByText(copy.project.address.offline)).toBeVisible();
    expect(await screen.findByText(copy.project.address.customDomain.title)).toBeVisible();
    expect(screen.queryByRole("button", { name: copy.project.address.copy })).toBeNull();
  });

  it("shows a not-live-yet note when the app has no addresses yet", async () => {
    renderWithApi(
      <AddressStep
        project={aProject({
          ...liveProject,
          status: "building",
          previewUrl: null,
          stagingUrl: null,
        })}
      />,
      {}
    );

    expect(screen.getByText(copy.project.address.notLiveYet)).toBeVisible();
    expect(await screen.findByText(copy.project.address.customDomain.title)).toBeVisible();
  });
});

describe("CopiesStep", () => {
  it("downloads the code zip showing preparing then download ready beside its button", async () => {
    chooseBusiness(42);
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const createObjectURL = vi.fn(() => "blob:code-zip");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    renderWithApi(<CopiesStep project={liveProject} />, {});

    const section = screen.getByRole("region", { name: copy.project.copies.title });
    const infoLink = within(section).getByRole("link", {
      name: copy.project.copies.manageInformation,
    });
    expect(infoLink).toHaveAttribute("href", "/projects/7/information");

    const button = within(section).getByRole("button", { name: copy.project.copies.downloadCode });
    await userEvent.click(button);

    expect(button).toBeDisabled();
    expect(within(button.parentElement!).getByRole("status")).toHaveTextContent(
      copy.project.copies.preparing
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/7/code.zip", {
      credentials: "include",
      headers: { [BUSINESS_HEADER]: "42" },
    });

    resolveFetch(
      new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": 'attachment; filename="invoices-code.zip"',
        },
      })
    );

    await waitFor(() =>
      expect(within(button.parentElement!).getByRole("status")).toHaveTextContent(
        copy.project.copies.ready
      )
    );
    expect(button).toBeEnabled();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:code-zip");
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("downloads the information zip with preparing and ready states and zero primary buttons", async () => {
    chooseBusiness(42);
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const createObjectURL = vi.fn(() => "blob:data-zip");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    renderWithApi(<CopiesStep project={liveProject} />, {});

    const section = screen.getByRole("region", { name: copy.project.copies.title });
    const button = within(section).getByRole("button", {
      name: copy.project.copies.downloadInformation,
    });
    await userEvent.click(button);

    expect(button).toBeDisabled();
    expect(within(button.parentElement!).getByRole("status")).toHaveTextContent(
      copy.project.copies.preparing
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/7/data.zip", {
      credentials: "include",
      headers: { [BUSINESS_HEADER]: "42" },
    });

    resolveFetch(
      new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": 'attachment; filename="invoices-data.zip"',
        },
      })
    );

    await waitFor(() =>
      expect(within(button.parentElement!).getByRole("status")).toHaveTextContent(
        copy.project.copies.ready
      )
    );
    expect(button).toBeEnabled();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:data-zip");
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("shows the server error message when the code archive is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: "not_found", message: "This app has no built code to download yet." },
            }),
            { status: 404, headers: { "content-type": "application/json" } }
          )
      )
    );

    renderWithApi(<CopiesStep project={liveProject} />, {});

    const button = screen.getByRole("button", { name: copy.project.copies.downloadCode });
    await userEvent.click(button);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This app has no built code to download yet."
    );
    expect(button).toBeEnabled();
    expect(within(button.parentElement!).getByRole("status")).toHaveTextContent("");
  });

  it("shows a fallback error message when the download request throws", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network down")));

    renderWithApi(<CopiesStep project={liveProject} />, {});

    await userEvent.click(screen.getByRole("button", { name: copy.project.copies.downloadCode }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.project.copies.failed);
  });
});

describe("TemplateUpdateStep (#213)", () => {
  it("stays hidden in Settings and overview when the app is up to date", async () => {
    renderWithApi(
      <ProjectPage id={7} view="settings" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        templateUpdateAvailable: false,
      })
    );

    await screen.findByRole("region", { name: copy.project.name.title });
    expect(screen.queryByRole("button", { name: copy.project.templateUpdate.button })).toBeNull();
  });

  it("shows Update to the latest template when behind and queues the template update cleanly", async () => {
    const calls = renderWithApi(
      <ProjectPage id={7} view="settings" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        templateUpdateAvailable: true,
        latestTemplateSha: "b".repeat(40),
      })
    );

    const section = await screen.findByRole("region", {
      name: copy.project.templateUpdate.title,
    });
    const button = within(section).getByRole("button", {
      name: copy.project.templateUpdate.button,
    });
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);

    await userEvent.click(button);

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.updateTemplate",
        input: { id: 7 },
      })
    );
    expect(await within(section).findByText(copy.project.templateUpdate.started)).toBeVisible();
  });

  it("shows the template update action on the project overview page when behind", async () => {
    renderWithApi(
      <ProjectPage id={7} view="overview" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        templateUpdateAvailable: true,
        latestTemplateSha: "b".repeat(40),
      })
    );

    expect(
      await screen.findByRole("button", { name: copy.project.templateUpdate.button })
    ).toBeVisible();
  });
});

describe("MovingOverRestore in Settings (#73)", () => {
  it("shows a restore option in Settings only when the moving-over checklist is dismissed", async () => {
    const calls = renderWithApi(
      <ProjectPage id={7} view="settings" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        movingOver: aMovingOverState({ replaces: ["A spreadsheet"], dismissed: true }),
      })
    );

    const section = await screen.findByRole("region", {
      name: copy.project.movingOver.restoreTitle,
    });
    const restoreButton = within(section).getByRole("button", {
      name: copy.project.movingOver.restoreButton,
    });
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);

    await userEvent.click(restoreButton);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setMovingOverDismissed",
        input: { id: 7, dismissed: false },
      })
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: copy.project.movingOver.restoreTitle })
      ).toBeNull()
    );
  });
});

describe("ConfirmationsStep in Settings (#50)", () => {
  it("lists recorded check confirmations with wording, rule version, and date, with zero primary buttons", async () => {
    const confirmation = aProjectConfirmation({
      id: 11,
      ruleId: "check.own_site_or_system",
      ruleVersion: "2026-04-v1",
      wording: "This is mine, or I have the right to rebuild it.",
      confirmedAt: new Date("2026-11-16T10:00:00Z"),
    });
    renderWithApi(
      <ProjectPage id={7} view="settings" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        headsUps: aProjectHeadsUps({ confirmations: [confirmation] }),
      })
    );

    const section = await screen.findByRole("region", {
      name: copy.project.headsUps.confirmations.title,
    });
    expect(await within(section).findByText(confirmation.wording)).toBeVisible();
    expect(
      within(section).getByText(copy.project.headsUps.confirmations.confirmedOn("Nov 16, 2026"))
    ).toBeVisible();
    expect(
      within(section).getByText(copy.project.headsUps.confirmations.ruleVersion("2026-04-v1"))
    ).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("shows a quiet empty message when no confirmations are recorded", async () => {
    renderWithApi(
      <ProjectPage id={7} view="settings" />,
      projectServer({
        project: liveProject,
        latestBuild: passedBuild,
        hasBeenLive: true,
        headsUps: aProjectHeadsUps({ confirmations: [] }),
      })
    );

    const section = await screen.findByRole("region", {
      name: copy.project.headsUps.confirmations.title,
    });
    expect(
      await within(section).findByText(copy.project.headsUps.confirmations.empty)
    ).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });
});

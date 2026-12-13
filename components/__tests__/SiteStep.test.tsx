import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { SiteStep } from "../SiteStep";
import { aProject, aProjectLook, renderWithApi } from "./fakeApi";

const icon = () => screen.getByLabelText(copy.project.site.iconLabel);
const logo = () => screen.getByLabelText(copy.project.site.logoLabel);
const colorInput = () => screen.getByLabelText(copy.project.site.colorLabel);
const huge = new File([new Uint8Array(256 * 1024 + 1)], "huge.png", { type: "image/png" });
const small = new File([new Uint8Array([0x89, 0x50])], "icon.png", { type: "image/png" });
const hugeLogo = new File([new Uint8Array(512 * 1024 + 1)], "huge-logo.png", { type: "image/png" });
const smallLogo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "logo.png", {
  type: "image/png",
});

describe("SiteStep", () => {
  it("points at the icon field when the file is too big, and still lets the title be saved", async () => {
    const calls = renderWithApi(
      <SiteStep project={aProject({ status: "live", name: "Invoices" })} hasIcon={false} />,
      { "projects.setSite": () => aProject() }
    );

    expect(screen.getByRole("button", { name: copy.project.site.save })).toBeEnabled();
    await userEvent.upload(icon(), huge);

    expect(icon()).toBeInvalid();
    expect(icon()).toHaveAccessibleDescription(copy.project.site.iconTooBig);
    expect(icon()).toHaveFocus();
    const error = screen.getByText(copy.project.site.iconTooBig);
    const status = screen.getByText(copy.project.site.iconNone);
    expect(icon().compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(error.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: copy.project.site.save }));
    await waitFor(() =>
      expect(calls).toContainEqual({ path: "projects.setSite", input: { id: 7, title: "" } })
    );
  });

  it("drops the icon error once a small enough file is chosen", async () => {
    renderWithApi(<SiteStep project={aProject({ status: "live" })} hasIcon={false} />, {
      "projects.setSite": () => aProject(),
    });

    await userEvent.upload(icon(), huge);
    await userEvent.upload(icon(), small);

    expect(icon()).not.toBeInvalid();
    expect(screen.queryByText(copy.project.site.iconTooBig)).toBeNull();
  });

  it("disables Save while that request is in flight", async () => {
    let release: (value: unknown) => void = () => {};
    renderWithApi(<SiteStep project={aProject({ status: "live" })} hasIcon={false} />, {
      "projects.setSite": () =>
        new Promise((resolve) => {
          release = () => resolve(aProject());
        }),
    });

    await userEvent.click(screen.getByRole("button", { name: copy.project.site.save }));
    expect(await screen.findByRole("button", { name: copy.project.saving })).toBeDisabled();
    release(undefined);
  });

  it("saves and clears the project main color and logo", async () => {
    const calls = renderWithApi(
      <SiteStep project={aProject({ id: 7, status: "live" })} hasIcon={false} />,
      {
        "projects.look": () =>
          aProjectLook({
            brandColor: "#2d6a4f",
            hasLogo: true,
            logoMime: "image/png",
            logoDataUrl: "data:image/png;base64,iVBORw==",
          }),
        "projects.setLook": (input) =>
          aProjectLook({
            brandColor:
              input.brandColor === undefined ? "#2d6a4f" : (input.brandColor as string | null),
            hasLogo: input.logo !== null,
          }),
      }
    );

    expect(await screen.findByAltText(copy.project.site.logoPreviewAlt)).toBeVisible();
    expect(colorInput()).toHaveValue("#2d6a4f");

    await userEvent.clear(colorInput());
    await userEvent.type(colorInput(), "#c0392b");
    await userEvent.upload(logo(), smallLogo);
    await userEvent.click(screen.getByRole("button", { name: copy.project.site.saveBrand }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setLook",
        input: { id: 7, brandColor: "#c0392b", logo: expect.any(String) },
      })
    );

    await userEvent.click(screen.getByRole("button", { name: copy.project.site.removeLogo }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setLook",
        input: { id: 7, logo: null },
      })
    );

    await userEvent.click(screen.getByRole("button", { name: copy.project.site.clearColor }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setLook",
        input: { id: 7, brandColor: null },
      })
    );
  });

  it("rejects an oversized logo or invalid hex color before submitting", async () => {
    const calls = renderWithApi(
      <SiteStep project={aProject({ status: "live" })} hasIcon={false} />,
      {
        "projects.setLook": () => aProjectLook(),
      }
    );

    await userEvent.upload(logo(), hugeLogo);
    expect(logo()).toBeInvalid();
    expect(logo()).toHaveAccessibleDescription(copy.project.site.logoTooBig);
    expect(logo()).toHaveFocus();

    await userEvent.type(colorInput(), "not-a-hex");
    await userEvent.click(screen.getByRole("button", { name: copy.project.site.saveBrand }));
    expect(colorInput()).toBeInvalid();
    expect(colorInput()).toHaveAccessibleDescription(copy.project.site.colorInvalid);
    expect(calls.filter((call) => call.path === "projects.setLook")).toEqual([]);
  });
});

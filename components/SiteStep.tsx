import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useRefreshProjects, useTRPC, type Project } from "../trpc";
import { ErrorNote } from "./ErrorNote";

import siteStyles from "./SiteStep.module.css";
import styles from "./Step.module.css";

// Matches the server's limits (services/site.ts), which also checks each file's content.
const ICON_MAX_BYTES = 256 * 1024;
const LOGO_MAX_BYTES = 512 * 1024;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_PICKER_HEX = "#2d6a4f";

const toBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });

type Props = { readonly project: Project; readonly hasIcon: boolean };

// The page title, icon, main color, and logo of the built app. Saving a built app republishes it
// without the builder.
export function SiteStep({ project, hasIcon }: Props) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const [title, setTitle] = useState(project.pageTitle ?? project.name);
  const [icon, setIcon] = useState<File | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const [inputKey, setInputKey] = useState(0);

  const look = useQuery(trpc.projects.look.queryOptions({ id: project.id }));
  const serverColor = look.data?.brandColor ?? project.brandColors[0] ?? "";
  const [colorDraft, setColorDraft] = useState<string | null>(null);
  const [colorInvalid, setColorInvalid] = useState(false);
  const [logo, setLogo] = useState<File | null>(null);
  const [logoTooBig, setLogoTooBig] = useState(false);
  const [logoInputKey, setLogoInputKey] = useState(0);

  const colorValue = colorDraft ?? serverColor;
  const hasLogo = look.data?.hasLogo ?? false;
  const logoDataUrl = look.data?.logoDataUrl ?? null;

  const save = useMutation(
    trpc.projects.setSite.mutationOptions({
      onSuccess: () => {
        setIcon(null);
        setInputKey((key) => key + 1);
      },
      onSettled: () => refresh(),
    })
  );

  const saveLook = useMutation(
    trpc.projects.setLook.mutationOptions({
      onSuccess: () => {
        setColorDraft(null);
        setColorInvalid(false);
        setLogo(null);
        setLogoTooBig(false);
        setLogoInputKey((key) => key + 1);
      },
      onSettled: () => refresh(),
    })
  );

  // The project name is the default, so saving it stores none and later renames carry over.
  const storedTitle = title.trim() === project.name ? "" : title;
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = icon ? await toBase64(icon) : undefined;
    save.mutate({ id: project.id, title: storedTitle, icon: data });
  };
  const onRemoveIcon = () => save.mutate({ id: project.id, title: storedTitle, icon: null });

  const onSubmitBrand = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = colorValue.trim();
    if (trimmed !== "" && !HEX_COLOR.test(trimmed)) {
      setColorInvalid(true);
      return;
    }
    setColorInvalid(false);
    const nextColor = trimmed === "" ? (serverColor ? null : undefined) : trimmed.toLowerCase();
    const nextLogo = logo ? await toBase64(logo) : undefined;
    if (nextColor === undefined && nextLogo === undefined) return;
    saveLook.mutate({
      id: project.id,
      ...(nextColor !== undefined ? { brandColor: nextColor } : {}),
      ...(nextLogo !== undefined ? { logo: nextLogo } : {}),
    });
  };
  const onClearColor = () => saveLook.mutate({ id: project.id, brandColor: null });
  const onRemoveLogo = () => saveLook.mutate({ id: project.id, logo: null });

  return (
    <section aria-labelledby="site" className={styles.step}>
      <h2 id="site">{copy.project.site.title}</h2>
      <form onSubmit={(event) => void onSubmit(event)} className={styles.form}>
        <p className={styles.muted}>{copy.project.site.intro}</p>
        <label htmlFor="site-title">{copy.project.site.titleLabel}</label>
        <input
          id="site-title"
          type="text"
          maxLength={100}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <label htmlFor="site-icon">{copy.project.site.iconLabel}</label>
        <input
          key={inputKey}
          id="site-icon"
          type="file"
          accept=".png,.ico,image/png,image/x-icon,image/vnd.microsoft.icon"
          aria-invalid={tooBig || undefined}
          aria-describedby={tooBig ? "site-icon-error" : undefined}
          onChange={(event) => {
            const file = event.target.files?.[0] ?? null;
            const big = Boolean(file && file.size > ICON_MAX_BYTES);
            setTooBig(big);
            setIcon(big ? null : file);
            if (big) event.currentTarget.focus();
          }}
        />
        {tooBig && (
          <p id="site-icon-error" className={styles.fieldError}>
            {copy.project.site.iconTooBig}
          </p>
        )}
        <p className={styles.muted}>
          {hasIcon ? copy.project.site.iconSet : copy.project.site.iconNone}
        </p>
        <div className={styles.actions}>
          <button type="submit" disabled={save.isPending}>
            {save.isPending ? copy.project.saving : copy.project.site.save}
          </button>
          {hasIcon && (
            <button type="button" onClick={onRemoveIcon} disabled={save.isPending}>
              {copy.project.site.removeIcon}
            </button>
          )}
          {save.isSuccess && <span className={styles.muted}>{copy.project.site.saved}</span>}
        </div>
        <ErrorNote error={save.error} />
      </form>

      <hr className={siteStyles.divider} />

      <h3 id="site-brand" className={siteStyles.subheading}>
        {copy.project.site.brandTitle}
      </h3>
      <form onSubmit={(event) => void onSubmitBrand(event)} className={styles.form}>
        <p className={styles.muted}>{copy.project.site.brandIntro}</p>
        <label htmlFor="site-brand-color">{copy.project.site.colorLabel}</label>
        <div className={siteStyles.colorRow}>
          <input
            type="color"
            className={siteStyles.colorPicker}
            aria-label={copy.project.site.colorPickerLabel}
            value={HEX_COLOR.test(colorValue.trim()) ? colorValue.trim() : DEFAULT_PICKER_HEX}
            onChange={(event) => {
              setColorDraft(event.target.value);
              setColorInvalid(false);
            }}
          />
          <input
            id="site-brand-color"
            type="text"
            className={siteStyles.colorText}
            maxLength={7}
            placeholder={copy.project.site.colorPlaceholder}
            value={colorValue}
            aria-invalid={colorInvalid || undefined}
            aria-describedby={colorInvalid ? "site-brand-color-error" : undefined}
            onChange={(event) => {
              setColorDraft(event.target.value);
              if (colorInvalid) setColorInvalid(false);
            }}
          />
        </div>
        {colorInvalid && (
          <p id="site-brand-color-error" className={styles.fieldError}>
            {copy.project.site.colorInvalid}
          </p>
        )}

        <label htmlFor="site-logo">{copy.project.site.logoLabel}</label>
        <input
          key={logoInputKey}
          id="site-logo"
          type="file"
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          aria-invalid={logoTooBig || undefined}
          aria-describedby={logoTooBig ? "site-logo-error" : undefined}
          onChange={(event) => {
            const file = event.target.files?.[0] ?? null;
            const big = Boolean(file && file.size > LOGO_MAX_BYTES);
            setLogoTooBig(big);
            setLogo(big ? null : file);
            if (big) event.currentTarget.focus();
          }}
        />
        {logoTooBig && (
          <p id="site-logo-error" className={styles.fieldError}>
            {copy.project.site.logoTooBig}
          </p>
        )}
        {logoDataUrl && (
          <div className={siteStyles.logoPreview}>
            <img
              src={logoDataUrl}
              alt={copy.project.site.logoPreviewAlt}
              width={64}
              height={64}
              className={siteStyles.logoImage}
            />
          </div>
        )}
        <p className={styles.muted}>
          {hasLogo ? copy.project.site.logoSet : copy.project.site.logoNone}
        </p>
        <div className={styles.actions}>
          <button type="submit" disabled={saveLook.isPending}>
            {saveLook.isPending ? copy.project.saving : copy.project.site.saveBrand}
          </button>
          {hasLogo && (
            <button type="button" onClick={onRemoveLogo} disabled={saveLook.isPending}>
              {copy.project.site.removeLogo}
            </button>
          )}
          {serverColor && (
            <button type="button" onClick={onClearColor} disabled={saveLook.isPending}>
              {copy.project.site.clearColor}
            </button>
          )}
          {saveLook.isSuccess && (
            <span className={styles.muted}>{copy.project.site.brandSaved}</span>
          )}
        </div>
        <ErrorNote error={saveLook.error} />
      </form>
    </section>
  );
}

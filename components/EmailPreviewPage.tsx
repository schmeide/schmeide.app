import { useMemo, useState } from "react";

import { copy } from "../data/copy";
import {
  EMAIL_GROUPS,
  type EmailDelivery,
  type EmailGroupId,
  type EmailId,
} from "../data/emails.ts";
import { renderAllSampleEmails } from "../utils/emails.ts";
import { NotFoundPage } from "./NotFoundPage";

import styles from "./EmailPreviewPage.module.css";

type PreviewFormat = "html" | "plain";

type Props = {
  readonly dev?: boolean;
};

const deliveryLabel = (delivery: EmailDelivery): string =>
  delivery.kind === "always"
    ? copy.emailPreview.always[delivery.reason]
    : delivery.defaultEnabled
      ? copy.emailPreview.optionalOn
      : copy.emailPreview.optionalOff;

export function EmailPreviewPage({ dev = import.meta.env.DEV }: Props) {
  const previews = useMemo(() => renderAllSampleEmails(), []);
  const [selectedGroup, setSelectedGroup] = useState<EmailGroupId | "all">("all");
  const [defaultFormat, setDefaultFormat] = useState<PreviewFormat>("html");
  const [overrides, setOverrides] = useState<Readonly<Partial<Record<EmailId, PreviewFormat>>>>({});

  if (!dev) return <NotFoundPage />;

  const counts = new Map<EmailGroupId, number>();
  for (const preview of previews) {
    counts.set(preview.group, (counts.get(preview.group) ?? 0) + 1);
  }

  const visibleGroups =
    selectedGroup === "all"
      ? EMAIL_GROUPS
      : EMAIL_GROUPS.filter((group) => group.id === selectedGroup);

  const setAllFormats = (format: PreviewFormat) => {
    setDefaultFormat(format);
    setOverrides({});
  };

  const setOneFormat = (id: EmailId, format: PreviewFormat) => {
    setOverrides((current) => ({ ...current, [id]: format }));
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>{copy.routes.devEmails}</h1>
        <p className={styles.intro}>{copy.emailPreview.intro(previews.length)}</p>
      </header>

      <div className={styles.toolbar}>
        <div role="group" aria-label={copy.emailPreview.groupFilter} className={styles.buttonGroup}>
          <button
            type="button"
            className={styles.filterButton}
            aria-pressed={selectedGroup === "all"}
            data-variant={selectedGroup === "all" ? "primary" : undefined}
            onClick={() => setSelectedGroup("all")}
          >
            {copy.emailPreview.allGroups(previews.length)}
          </button>
          {EMAIL_GROUPS.map((group) => (
            <button
              key={group.id}
              type="button"
              className={styles.filterButton}
              aria-pressed={selectedGroup === group.id}
              data-variant={selectedGroup === group.id ? "primary" : undefined}
              onClick={() => setSelectedGroup(group.id)}
            >
              {copy.emailPreview.groupButton(group.label, counts.get(group.id) ?? 0)}
            </button>
          ))}
        </div>

        <div role="group" aria-label={copy.emailPreview.formatAll} className={styles.buttonGroup}>
          <button
            type="button"
            className={styles.formatButton}
            aria-pressed={defaultFormat === "html" && Object.keys(overrides).length === 0}
            data-variant={
              defaultFormat === "html" && Object.keys(overrides).length === 0
                ? "primary"
                : undefined
            }
            onClick={() => setAllFormats("html")}
          >
            {copy.emailPreview.formatHtml}
          </button>
          <button
            type="button"
            className={styles.formatButton}
            aria-pressed={defaultFormat === "plain" && Object.keys(overrides).length === 0}
            data-variant={
              defaultFormat === "plain" && Object.keys(overrides).length === 0
                ? "primary"
                : undefined
            }
            onClick={() => setAllFormats("plain")}
          >
            {copy.emailPreview.formatPlain}
          </button>
        </div>
      </div>

      {visibleGroups.map((group) => {
        const items = previews.filter((preview) => preview.group === group.id);
        return (
          <section
            key={group.id}
            aria-labelledby={`email-group-${group.id}`}
            className={styles.groupSection}
          >
            <h2 id={`email-group-${group.id}`} className={styles.groupTitle}>
              {group.label}
            </h2>
            <div className={styles.list}>
              {items.map((item) => {
                const format = overrides[item.id] ?? defaultFormat;
                const badgeTone =
                  item.delivery.kind === "always"
                    ? "always"
                    : item.delivery.defaultEnabled
                      ? "optionalOn"
                      : "optionalOff";

                return (
                  <article key={item.id} className={styles.card}>
                    <div className={styles.cardHeader}>
                      <div className={styles.cardHeading}>
                        <h3 className={styles.cardTitle}>{item.name}</h3>
                        <span className={styles.badge} data-tone={badgeTone}>
                          {deliveryLabel(item.delivery)}
                        </span>
                      </div>
                      <div
                        role="group"
                        aria-label={copy.emailPreview.formatOne(item.name)}
                        className={styles.cardToggle}
                      >
                        <button
                          type="button"
                          className={styles.toggleButton}
                          aria-pressed={format === "html"}
                          data-variant={format === "html" ? "primary" : undefined}
                          onClick={() => setOneFormat(item.id, "html")}
                        >
                          {copy.emailPreview.formatHtml}
                        </button>
                        <button
                          type="button"
                          className={styles.toggleButton}
                          aria-pressed={format === "plain"}
                          data-variant={format === "plain" ? "primary" : undefined}
                          onClick={() => setOneFormat(item.id, "plain")}
                        >
                          {copy.emailPreview.formatPlain}
                        </button>
                      </div>
                    </div>

                    <dl className={styles.meta}>
                      <div className={styles.metaRow}>
                        <dt>{copy.emailPreview.subjectLabel}</dt>
                        <dd>{item.rendered.subject}</dd>
                      </div>
                      <div className={styles.metaRow}>
                        <dt>{copy.emailPreview.actionLabel}</dt>
                        <dd className={styles.mono}>{item.rendered.actionUrl}</dd>
                      </div>
                    </dl>

                    {format === "html" ? (
                      <iframe
                        title={copy.emailPreview.frameTitle(item.name)}
                        srcDoc={item.rendered.html}
                        sandbox=""
                        className={styles.frame}
                      />
                    ) : (
                      <pre className={styles.plain}>{item.rendered.text}</pre>
                    )}

                    <details className={styles.samples}>
                      <summary>{copy.emailPreview.sampleValues}</summary>
                      <dl className={styles.sampleList}>
                        {Object.entries(item.sample).map(([key, value]) => (
                          <div key={key} className={styles.sampleRow}>
                            <dt className={styles.mono}>{key}</dt>
                            <dd className={styles.mono}>{String(value)}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// Pure email renderer shared by the dev preview page and the server (#88).
// Produces a subject, a plain-text body, and an inline-styled HTML document with no remote images,
// no tracking pixels, and exactly one action link.

import {
  emailChrome,
  emailTemplates,
  type EmailContent,
  type EmailDelivery,
  type EmailGroupId,
  type EmailId,
  type EmailParams,
} from "../data/emails.ts";

export type RenderedEmail = {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly actionUrl: string;
  readonly actionLabel: string;
};

export type SampleEmailPreview = {
  readonly id: EmailId;
  readonly group: EmailGroupId;
  readonly name: string;
  readonly delivery: EmailDelivery;
  readonly rendered: RenderedEmail;
  readonly sample: Readonly<Record<string, unknown>>;
};

export const emailIds: readonly EmailId[] = Object.keys(emailTemplates) as EmailId[];

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);

export const safeEmailUrl = (url: string): string => {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported email link protocol: ${parsed.protocol}`);
  }
  return url;
};

const footerFor = (delivery: EmailDelivery): string =>
  delivery.kind === "optional"
    ? emailChrome.optionalFooter
    : emailChrome.alwaysFooter[delivery.reason];

// Inline-safe palette matching assets/main.css. Email clients ignore CSS custom properties.
const EMAIL_STYLE = {
  bg: "#ffffff",
  fg: "#183d2e",
  muted: "#3d5a4c",
  surface: "#e7f0e9",
  border: "#d3e3d8",
  onAccent: "#ffffff",
  fontSans: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  fontSerif: "Georgia, 'Times New Roman', serif",
  fontMono: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
} as const;

export const renderEmailContent = (
  content: EmailContent,
  delivery: EmailDelivery
): RenderedEmail => {
  const actionUrl = safeEmailUrl(content.action.url);
  const actionLabel = content.action.label;
  const footer = footerFor(delivery);

  // Plain-text version.
  const textParts: string[] = [...content.body];
  if (content.highlight) {
    textParts.push(content.highlight);
  }
  if (content.details && content.details.length > 0) {
    textParts.push(content.details.map(({ label, value }) => `${label}: ${value}`).join("\n"));
  }
  textParts.push(`${actionLabel}: ${actionUrl}`);
  if (content.note) {
    textParts.push(content.note);
  }
  textParts.push(`--\n${emailChrome.brand}\n${footer}`);
  const text = textParts.join("\n\n");

  // Clean inline-styled HTML version: no remote images, no scripts, no tracking pixels, one link.
  const paragraphsHtml = content.body
    .map(
      (paragraph) =>
        `<p style="margin:0 0 16px 0;font-size:16px;line-height:1.6;color:${EMAIL_STYLE.fg};">${escapeHtml(paragraph)}</p>`
    )
    .join("");

  const highlightHtml = content.highlight
    ? `<div style="margin:20px 0;padding:16px 20px;background-color:${EMAIL_STYLE.surface};border-radius:12px;text-align:center;font-family:${EMAIL_STYLE.fontMono};font-size:28px;font-weight:700;letter-spacing:0.12em;color:${EMAIL_STYLE.fg};">${escapeHtml(content.highlight)}</div>`
    : "";

  const detailsHtml =
    content.details && content.details.length > 0
      ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:20px 0;background-color:${EMAIL_STYLE.surface};border-radius:12px;border-collapse:separate;">${content.details
          .map(
            ({ label, value }) =>
              `<tr><td style="padding:10px 16px;font-size:14px;font-weight:600;color:${EMAIL_STYLE.muted};vertical-align:top;width:36%;">${escapeHtml(label)}</td><td style="padding:10px 16px;font-size:14px;color:${EMAIL_STYLE.fg};vertical-align:top;word-break:break-word;">${escapeHtml(value)}</td></tr>`
          )
          .join("")}</table>`
      : "";

  const actionHtml = `<p style="margin:24px 0;"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:12px 22px;background-color:${EMAIL_STYLE.fg};color:${EMAIL_STYLE.onAccent};text-decoration:none;border-radius:12px;font-size:16px;font-weight:600;line-height:1.2;">${escapeHtml(actionLabel)}</a></p>`;

  const noteHtml = content.note
    ? `<p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:${EMAIL_STYLE.muted};">${escapeHtml(content.note)}</p>`
    : "";

  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(content.subject)}</title>`,
    "</head>",
    `<body style="margin:0;padding:24px 16px;background-color:${EMAIL_STYLE.bg};color:${EMAIL_STYLE.fg};font-family:${EMAIL_STYLE.fontSans};">`,
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:560px;margin:0 auto;border-collapse:collapse;">',
    `<tr><td style="padding:0 0 20px 0;border-bottom:1px solid ${EMAIL_STYLE.border};font-family:${EMAIL_STYLE.fontSerif};font-size:22px;font-weight:400;color:${EMAIL_STYLE.fg};">${escapeHtml(emailChrome.brand)}</td></tr>`,
    `<tr><td style="padding:24px 0 8px 0;">${paragraphsHtml}${highlightHtml}${detailsHtml}${actionHtml}${noteHtml}</td></tr>`,
    `<tr><td style="padding:16px 0 0 0;border-top:1px solid ${EMAIL_STYLE.border};font-size:13px;line-height:1.5;color:${EMAIL_STYLE.muted};">${escapeHtml(footer)}</td></tr>`,
    "</table>",
    "</body>",
    "</html>",
  ].join("");

  return {
    subject: content.subject,
    text,
    html,
    actionUrl,
    actionLabel,
  };
};

export const renderEmail = <K extends EmailId>(id: K, params: EmailParams<K>): RenderedEmail => {
  const template = emailTemplates[id];
  const content = (template.content as (input: EmailParams<K>) => EmailContent)(params);
  return renderEmailContent(content, template.delivery);
};

export const renderSampleEmail = <K extends EmailId>(id: K): RenderedEmail => {
  const template = emailTemplates[id];
  return renderEmail(id, template.sample);
};

export const renderAllSampleEmails = (): readonly SampleEmailPreview[] =>
  emailIds.map((id) => {
    const template = emailTemplates[id];
    return {
      id,
      group: template.group,
      name: template.name,
      delivery: template.delivery,
      rendered: renderSampleEmail(id),
      sample: template.sample,
    };
  });

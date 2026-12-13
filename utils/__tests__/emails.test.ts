import { EMAIL_GROUPS, emailTemplates, type EmailId } from "../../data/emails.ts";
import {
  emailIds,
  escapeHtml,
  renderAllSampleEmails,
  renderEmail,
  renderSampleEmail,
  safeEmailUrl,
} from "../emails.ts";

// Words that belong to the builder, never to customer-facing email copy.
const FORBIDDEN_JARGON =
  /\b(tokens?|repositor(y|ies)|repos?|deploys?|deployments?|deployed|containers?|staging|production)\b/i;

const parseLinks = (html: string): { readonly href: string; readonly text: string }[] => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("a")].map((anchor) => ({
    href: anchor.getAttribute("href") ?? "",
    text: anchor.textContent?.trim() ?? "",
  }));
};

describe("email templates", () => {
  it("covers all five groups in order with every expected email", () => {
    expect(EMAIL_GROUPS.map((group) => group.id)).toEqual([
      "getting_in",
      "building",
      "money",
      "domains",
      "account",
    ]);

    const byGroup = new Map<string, string[]>();
    for (const id of emailIds) {
      const group = emailTemplates[id].group;
      byGroup.set(group, [...(byGroup.get(group) ?? []), id]);
    }

    expect(byGroup.get("getting_in")).toEqual([
      "signInCode",
      "welcome",
      "businessInvitation",
      "appInvitation",
    ]);
    expect(byGroup.get("building")).toEqual([
      "appReady",
      "buildFailed",
      "changeFinished",
      "checkWaiting",
    ]);
    expect(byGroup.get("money")).toEqual([
      "receipt",
      "usage50",
      "usage80",
      "usage100",
      "paymentFailed",
      "appsGoingOffline",
      "informationToBeDeleted",
      "planCanceled",
    ]);
    expect(byGroup.get("domains")).toEqual([
      "domainManagerSteps",
      "domainConnected",
      "domainNeedsAttention",
      "domainConfirmOwnership",
      "domainRenewalComing",
    ]);
    expect(byGroup.get("account")).toEqual([
      "emailChanged",
      "termsUpdated",
      "accountDeleted",
      "securityIncident",
      "appTakenOffline",
      "appealOutcome",
      "businessRepeatWarning",
      "businessSuspendedForReports",
      "reportDecision",
      "businessClosing",
      "businessReopened",
      "businessClosed",
      "appInactiveWarning",
      "appOfflineForInactivity",
      "appDeletionWarning",
    ]);
  });

  it("marks changeFinished as optional and off by default, and billing/security emails as always sent", () => {
    expect(emailTemplates.changeFinished.delivery).toEqual({
      kind: "optional",
      defaultEnabled: false,
    });
    expect(emailTemplates.appReady.delivery).toEqual({
      kind: "optional",
      defaultEnabled: true,
    });
    expect(emailTemplates.signInCode.delivery.kind).toBe("always");
    expect(emailTemplates.receipt.delivery.kind).toBe("always");
    expect(emailTemplates.paymentFailed.delivery.kind).toBe("always");
    expect(emailTemplates.emailChanged.delivery.kind).toBe("always");
    expect(emailTemplates.accountDeleted.delivery.kind).toBe("always");
    expect(emailTemplates.termsUpdated.delivery.kind).toBe("always");
    expect(emailTemplates.securityIncident.delivery).toEqual({
      kind: "always",
      reason: "security",
    });
    expect(emailTemplates.appTakenOffline.delivery).toEqual({
      kind: "always",
      reason: "legal",
    });
    expect(emailTemplates.appealOutcome.delivery).toEqual({
      kind: "always",
      reason: "legal",
    });
    expect(emailTemplates.businessRepeatWarning.delivery).toEqual({
      kind: "always",
      reason: "legal",
    });
    expect(emailTemplates.businessSuspendedForReports.delivery).toEqual({
      kind: "always",
      reason: "legal",
    });
    expect(emailTemplates.reportDecision.delivery).toEqual({
      kind: "always",
      reason: "legal",
    });
    expect(emailTemplates.businessClosing.delivery).toEqual({
      kind: "always",
      reason: "security",
    });
    expect(emailTemplates.businessReopened.delivery).toEqual({
      kind: "always",
      reason: "security",
    });
    expect(emailTemplates.businessClosed.delivery).toEqual({
      kind: "always",
      reason: "security",
    });
    expect(emailTemplates.appInactiveWarning.delivery).toEqual({
      kind: "always",
      reason: "billing",
    });
    expect(emailTemplates.appOfflineForInactivity.delivery).toEqual({
      kind: "always",
      reason: "billing",
    });
    expect(emailTemplates.appDeletionWarning.delivery).toEqual({
      kind: "always",
      reason: "billing",
    });
  });

  it.each(emailIds)(
    "%s renders a subject, plain text, and clean HTML with one action link and no jargon",
    (id: EmailId) => {
      const rendered = renderSampleEmail(id);
      expect(rendered.subject.trim().length).toBeGreaterThan(0);
      expect(rendered.text.trim().length).toBeGreaterThan(0);
      expect(rendered.html.trim().length).toBeGreaterThan(0);

      // Plain text includes the single action link URL.
      expect(rendered.text).toContain(rendered.actionUrl);
      expect(rendered.text).toContain(rendered.actionLabel);

      // HTML has no images, no remote stylesheets/scripts, and no tracking pixels.
      expect(rendered.html).not.toMatch(/<img\b/i);
      expect(rendered.html).not.toMatch(/<script\b/i);
      expect(rendered.html).not.toMatch(/<link\b/i);
      expect(rendered.html).not.toMatch(/@import\b/i);

      // HTML contains exactly one link pointing to the expected URL.
      const links = parseLinks(rendered.html);
      expect(links).toHaveLength(1);
      expect(links[0]).toEqual({
        href: rendered.actionUrl,
        text: rendered.actionLabel,
      });

      // No builder jargon in customer-facing subject, text, or visible HTML text.
      const doc = new DOMParser().parseFromString(rendered.html, "text/html");
      const visibleHtml = doc.body.textContent ?? "";
      expect(rendered.subject).not.toMatch(FORBIDDEN_JARGON);
      expect(rendered.text).not.toMatch(FORBIDDEN_JARGON);
      expect(visibleHtml).not.toMatch(FORBIDDEN_JARGON);
    }
  );

  it("uses the app's exact vocabulary for key actions", () => {
    expect(renderSampleEmail("appReady").actionLabel).toBe("Open your app");
    expect(renderSampleEmail("domainConnected").actionLabel).toBe("Open your app");
    expect(renderSampleEmail("checkWaiting").subject).toContain("Check");
    expect(renderSampleEmail("planCanceled").subject.toLowerCase()).toContain("canceled");
  });

  it("renders all sample emails with metadata for the preview page", () => {
    const previews = renderAllSampleEmails();
    expect(previews).toHaveLength(emailIds.length);
    for (const preview of previews) {
      expect(preview.name.length).toBeGreaterThan(0);
      expect(preview.rendered.subject.length).toBeGreaterThan(0);
    }
  });
});

describe("HTML escaping and URL safety", () => {
  it("escapes special HTML characters", () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;"
    );
  });

  it("escapes interpolated values in rendered HTML without double-escaping plain text", () => {
    const rendered = renderEmail("appReady", {
      appName: `<Orders & "Quotes">`,
      businessName: `Ada's <b>Bakery</b>`,
      appUrl: "https://schmeide.app/projects/7?view=live&from=email",
    });

    expect(rendered.text).toContain(`<Orders & "Quotes">`);
    expect(rendered.text).toContain(`Ada's <b>Bakery</b>`);

    expect(rendered.html).not.toContain("<Orders");
    expect(rendered.html).not.toContain("<b>Bakery</b>");
    expect(rendered.html).toContain("&lt;Orders &amp; &quot;Quotes&quot;&gt;");
    expect(rendered.html).toContain("Ada&#39;s &lt;b&gt;Bakery&lt;/b&gt;");

    const links = parseLinks(rendered.html);
    expect(links).toHaveLength(1);
    expect(links[0].href).toBe("https://schmeide.app/projects/7?view=live&from=email");
  });

  it("accepts http and https URLs and rejects unsafe schemes", () => {
    expect(safeEmailUrl("https://schmeide.app/billing")).toBe("https://schmeide.app/billing");
    expect(safeEmailUrl("http://localhost:5173/sign-in")).toBe("http://localhost:5173/sign-in");
    expect(() => safeEmailUrl("javascript:alert(1)")).toThrow();
    expect(() => safeEmailUrl("data:text/html,hi")).toThrow();
    expect(() => safeEmailUrl("/relative/path")).toThrow();
  });
});

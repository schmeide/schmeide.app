# Security Incident Response Procedure

This document describes how Schmeide handles a security incident that touches hosted apps or customer
data, how affected apps are identified, how business owners are notified, and how records are kept.

## Deciding Whether an Event Is a Security Incident

Any Schmeide operator or engineer can raise a potential security issue (from monitoring, a dependency
advisory, a customer report, or a private GitHub security advisory).

The **incident lead** (the on-call platform administrator, or a company founder during prelaunch)
decides whether the event is a confirmed security incident. Treat an event as a security incident
whenever unauthorized access to customer data, app files, credentials, or app availability cannot be
ruled out—including a vulnerable dependency running in live apps, an access-control bug, or a
misconfigured deployment.

When in doubt, open an incident record early and begin scoping rather than waiting for full
certainty.

## Notification Timeline

Schmeide aims to notify affected business owners **within 48 hours of discovery**.

Many data-protection laws (such as GDPR) give business owners 72 hours to notify their own
supervisory authority once they become aware of a breach. Reaching owners within 48 hours leaves
them room to review the records their apps keep, seek advice, and notify their own customers or
regulators if required.

If the full root cause is still under investigation at 36 hours, send an initial notice with what is
known, what Schmeide has done to contain the problem, and when the next update will arrive.

## Identifying Affected Apps

Open `/admin/incidents` to scope the incident before writing or sending any notice.

Use the **Pick affected apps** filter to match apps by any combination of:

- **Package name and version**: matches against each app's live build (`production_commit`, or its
  latest passed build when no production commit is recorded) using the locked dependencies in
  `build_dependencies`. Apps running a different version or an unpromoted staging build are excluded.
- **Template version**: matches apps on a specific `schmeide/template` commit SHA.
- **Business IDs or app IDs**: matches specific businesses or apps directly.

Always run **Preview affected apps** first. Verify the matched app list, the businesses it touches,
and the snapshot of what each app keeps (from the app's spec and plan) before recording the incident.

## Drafting, Reviewing, and Sending Notices

1. **Draft in plain language.** The incident lead writes the incident record in `/admin/incidents`:
   what happened, when it started and was discovered, what kinds of information were involved, what
   Schmeide did to fix or contain it, and concrete steps owners may need to take (including deciding
   whether to inform their own customers). Avoid internal engineering terms such as containers,
   repositories, or deployment tokens.
2. **Second-pair review.** Before pressing **Notify affected owners**, a second Schmeide operator
   (or founder) checks the target list and wording against two rules:
   - The right businesses—and only those businesses—are matched.
   - The notice is accurate, calm, and actionable for a non-technical small-business owner.
3. **Send notifications.** Pressing **Notify affected owners** sends one mandatory security email to
   each owner of each affected business (ignoring optional email opt-outs) and displays a security
   notice banner on that business's dashboard.
   - Each email and dashboard banner lists **only that business's own affected apps** and what
     information those apps keep. No business ever sees another business's apps or incident counts.
   - Delivery is idempotent per incident, business, and owner, so retrying a partial send never
     duplicates an email already delivered.

## Investigation Log and Record Retention

- Incident records (`security_incidents`) and affected-app snapshots (`security_incident_targets`)
  are **append-only** and are never deleted—even if an affected app or business is later removed.
- Recording an incident (`incident.record`) and sending owner notices (`incident.notify`) are written
  to the immutable admin audit log (`admin_actions`), which is retained for 10 years alongside billing
  and compliance records.
- Supporting investigation artifacts (relevant logs, timelines, and advisory references) are kept
  outside the 90-day build-log rotation so post-incident reviews and legal inquiries have an intact
  trail.

## Post-Incident Review

Within five business days of resolving an incident, the incident lead writes a short post-incident
review covering:

- Timeline from start, to discovery, to containment, to owner notification (comparing actual elapsed
  time against the 48-hour target).
- Root cause and why existing checks did not catch it earlier.
- Follow-up engineering or process changes, each tracked as an issue with an owner.

## Pre-Launch Practice Run

Before opening Schmeide to paying customers (and at least once a year afterward), run a live tabletop
drill against a staging or test environment:

1. **Invent a realistic incident** (for example, a vulnerable version of a package shipped in two
   test apps belonging to two separate test businesses, while a third test business runs a clean
   version).
2. **Start a timer** at simulated discovery.
3. **Identify affected apps** in `/admin/incidents` using the package and version filter, and confirm
   the preview matches only the two affected test apps.
4. **Record and review** the incident draft with a second person.
5. **Notify the test accounts** and verify:
   - Each affected test owner receives one security email listing only their own app and its kept
     data.
   - The unaffected test business receives no email and sees no dashboard banner.
   - Each affected business's dashboard displays only its own app's notice.
   - Both `incident.record` and `incident.notify` appear in `/admin/audit`.
6. **Stop the timer** and record the total elapsed time and any friction points to fix before launch.

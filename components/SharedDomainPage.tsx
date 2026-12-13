import { useQuery } from "@tanstack/react-query";

import { copy } from "../data/copy";
import { useTRPC } from "../trpc";
import { classifyError } from "../utils/apiError";
import { formatDate } from "../utils/formatDate";
import { DnsRecordsTable } from "./DnsRecordsTable";
import { ErrorNote } from "./ErrorNote";

import styles from "./SharedDomainPage.module.css";

// Public unsigned DNS setup steps opened via /domain-setup/:token (#59).
// Shows ONLY the domain, provider instructions, and DNS records — never business or owner details.
export function SharedDomainPage({ token }: { readonly token: string }) {
  const trpc = useTRPC();
  const trimmed = token.trim();
  const query = useQuery({
    ...trpc.domains.sharedSteps.queryOptions({ token: trimmed }),
    enabled: trimmed !== "",
  });

  const sharedCopy = copy.sharedDomain;
  const domainCopy = copy.project.address.customDomain;

  const inactive =
    trimmed === "" || (query.error !== null && classifyError(query.error) === "notFound");

  if (inactive) {
    return (
      <div className={styles.page}>
        <h1>{sharedCopy.inactiveTitle}</h1>
        <p className={styles.muted}>{sharedCopy.inactiveBody}</p>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <h1>{sharedCopy.title}</h1>
      {query.isPending && <p className={styles.muted}>{copy.loading}</p>}
      <ErrorNote error={query.error} />

      {query.data && (
        <section className={styles.card} aria-label={query.data.domain}>
          <div className={styles.header}>
            <p className={styles.domain}>{query.data.domain}</p>
            <span className={styles.statusBadge} data-state={query.data.state}>
              {domainCopy.states[query.data.state]}
            </span>
          </div>

          {query.data.state === "connected" && (
            <div className={styles.infoBox}>
              <p className={styles.infoTitle}>{sharedCopy.connectedTitle(query.data.domain)}</p>
              <p className={styles.infoBody}>{sharedCopy.connectedBody}</p>
            </div>
          )}

          {query.data.state === "securing" && (
            <div className={styles.infoBox}>
              <p className={styles.infoTitle}>{sharedCopy.securingTitle(query.data.domain)}</p>
              <p className={styles.infoBody}>{sharedCopy.securingBody}</p>
            </div>
          )}

          {query.data.state === "waiting_records" && (
            <>
              <p className={styles.muted}>{sharedCopy.intro(query.data.domain)}</p>
              <DnsRecordsTable
                provider={query.data.provider}
                expectedRecords={query.data.expectedRecords}
                foundRecords={query.data.foundRecords}
                showComparison={false}
                headingTag="h2"
              />
              <p className={styles.muted}>{sharedCopy.waitingTiming}</p>
            </>
          )}

          {query.data.state === "records_wrong" && (
            <>
              <p role="alert" className={styles.warning}>
                {sharedCopy.wrongBody}
              </p>
              <DnsRecordsTable
                provider={query.data.provider}
                expectedRecords={query.data.expectedRecords}
                foundRecords={query.data.foundRecords}
                showComparison={true}
                headingTag="h2"
              />
            </>
          )}

          {query.data.state === "stopped_working" && (
            <>
              <p role="alert" className={styles.urgent}>
                {sharedCopy.stoppedBody}
              </p>
              <DnsRecordsTable
                provider={query.data.provider}
                expectedRecords={query.data.expectedRecords}
                foundRecords={query.data.foundRecords}
                showComparison={true}
                headingTag="h2"
              />
            </>
          )}

          {query.data.lastCheckedAt && (
            <p className={styles.muted}>
              {domainCopy.lastChecked(formatDate(query.data.lastCheckedAt))}
            </p>
          )}
          <p className={styles.muted}>{sharedCopy.privacyNote}</p>
        </section>
      )}
    </div>
  );
}

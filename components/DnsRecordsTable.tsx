import { useId, useState } from "react";

import { copy } from "../data/copy";
import type { DnsProvider, DnsRecordSpec, FoundDnsRecords } from "../trpc";

import styles from "./DnsRecordsTable.module.css";

type CopyState = "idle" | "copied" | "failed";
type MatchKind = "matches" | "missing" | "mismatch";
type HeadingTag = "h2" | "h3" | "h4";

type Props = {
  readonly provider: DnsProvider;
  readonly expectedRecords: readonly DnsRecordSpec[];
  readonly foundRecords?: FoundDnsRecords;
  readonly showComparison?: boolean;
  readonly showInstructions?: boolean;
  readonly headingTag?: HeadingTag;
};

const normalizeCname = (value: string): string => value.trim().toLowerCase().replace(/\.+$/, "");

const describeComparison = (
  record: DnsRecordSpec,
  found: FoundDnsRecords
): { readonly foundLines: readonly string[]; readonly match: MatchKind } => {
  const copyOf = copy.project.address.customDomain;

  if (record.type === "TXT") {
    const txtValues = found.txtValues.map((value) => value.trim()).filter(Boolean);
    if (txtValues.length === 0) {
      return { foundLines: [], match: "missing" };
    }
    const matches = txtValues.includes(record.value.trim());
    return { foundLines: txtValues, match: matches ? "matches" : "mismatch" };
  }

  const cnameValues = found.cnameValues.map((value) => value.trim()).filter(Boolean);
  const aValues = found.aValues.map((value) => value.trim()).filter(Boolean);
  const foundLines: string[] = [
    ...cnameValues,
    ...(aValues.length > 0 ? [copyOf.foundARecords(aValues.join(", "))] : []),
  ];

  if (foundLines.length === 0) {
    return { foundLines: [], match: "missing" };
  }

  const expectedNormalized = normalizeCname(record.value);
  const cnameMatches = cnameValues.some((value) => normalizeCname(value) === expectedNormalized);
  return { foundLines, match: cnameMatches ? "matches" : "mismatch" };
};

function CopyFieldButton({
  value,
  ariaLabel,
}: {
  readonly value: string;
  readonly ariaLabel: string;
}) {
  const [status, setStatus] = useState<CopyState>("idle");
  const copyOf = copy.project.address.customDomain;

  const onCopy = async () => {
    const ok = await Promise.resolve()
      .then(() => navigator.clipboard.writeText(value))
      .then(
        () => true,
        () => false
      );
    setStatus(ok ? "copied" : "failed");
  };

  return (
    <span className={styles.copyWrap}>
      <button
        type="button"
        className={styles.copyButton}
        aria-label={ariaLabel}
        onClick={() => void onCopy()}
      >
        {copyOf.copyField}
      </button>
      <span role="status" className={styles.copyStatus}>
        {status === "copied"
          ? copyOf.fieldCopied
          : status === "failed"
            ? copyOf.fieldCopyFailed
            : ""}
      </span>
    </span>
  );
}

// Reusable DNS provider steps, copyable TXT + CNAME records, and side-by-side Expected vs.
// What was found comparison shared by AddressStep and SharedDomainPage (#59).
export function DnsRecordsTable({
  provider,
  expectedRecords,
  foundRecords,
  showComparison = false,
  showInstructions = true,
  headingTag = "h4",
}: Props) {
  const comparisonId = useId();
  const copyOf = copy.project.address.customDomain;
  const providerInfo = copyOf.providers[provider];
  const Heading = headingTag;

  return (
    <div className={styles.root}>
      {showInstructions && (
        <div className={styles.block}>
          <Heading className={styles.heading}>{copyOf.providerHeading(providerInfo.name)}</Heading>
          <ol className={styles.steps}>
            {providerInfo.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className={styles.reassurance}>{copyOf.recordsEmailSafe}</p>
        </div>
      )}

      {showComparison && foundRecords && expectedRecords.length > 0 && (
        <div className={styles.block}>
          <Heading id={comparisonId} className={styles.heading}>
            {copyOf.comparisonHeading}
          </Heading>
          <div className={styles.tableWrap}>
            <table className={styles.table} aria-labelledby={comparisonId}>
              <thead>
                <tr>
                  <th scope="col">{copyOf.columns.record}</th>
                  <th scope="col">{copyOf.columns.expected}</th>
                  <th scope="col">{copyOf.columns.found}</th>
                </tr>
              </thead>
              <tbody>
                {expectedRecords.map((record) => {
                  const comparison = describeComparison(record, foundRecords);
                  return (
                    <tr key={`${record.type}-${record.host}`}>
                      <th scope="row">
                        <span className={styles.typeBadge}>{record.type}</span>
                        <span className={styles.tableMono}>{record.host}</span>
                      </th>
                      <td>
                        <span className={styles.tableMono}>{record.value}</span>
                      </td>
                      <td>
                        {comparison.foundLines.length > 0 ? (
                          <ul className={styles.foundList}>
                            {comparison.foundLines.map((line) => (
                              <li key={line}>
                                <span className={styles.tableMono}>{line}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <span>{copyOf.nothingFound}</span>
                        )}
                        <span className={styles.statusBadge} data-match={comparison.match}>
                          {copyOf.matchStatus[comparison.match]}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {expectedRecords.length > 0 && (
        <div className={styles.block}>
          <Heading className={styles.heading}>{copyOf.recordsHeading}</Heading>
          <ul className={styles.recordsList}>
            {expectedRecords.map((record) => (
              <li key={`${record.type}-${record.host}`} className={styles.recordCard}>
                <div className={styles.recordHeader}>
                  <span className={styles.typeBadge}>{record.type}</span>
                </div>
                <dl className={styles.fields}>
                  <div className={styles.fieldRow}>
                    <dt className={styles.fieldLabel}>{copyOf.columns.host}</dt>
                    <dd className={styles.fieldValueRow}>
                      <code className={styles.mono}>{record.host}</code>
                      <CopyFieldButton
                        value={record.host}
                        ariaLabel={copyOf.copyHostAria(record.type, record.host)}
                      />
                    </dd>
                  </div>
                  <div className={styles.fieldRow}>
                    <dt className={styles.fieldLabel}>{copyOf.columns.value}</dt>
                    <dd className={styles.fieldValueRow}>
                      <code className={styles.mono}>{record.value}</code>
                      <CopyFieldButton
                        value={record.value}
                        ariaLabel={copyOf.copyValueAria(record.type, record.value)}
                      />
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

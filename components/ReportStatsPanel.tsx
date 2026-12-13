import { useQuery } from "@tanstack/react-query";
import { useId } from "react";

import { copy } from "../data/copy";
import { useTRPC } from "../trpc";

import styles from "./ReportStatsPanel.module.css";

// Yearly transparency summary of reports received, upheld, and appealed (#278).
export function ReportStatsPanel() {
  const trpc = useTRPC();
  const headingId = useId();
  const query = useQuery(trpc.support.reportStats.queryOptions({}));

  if (!query.data) return null;

  const { year, received, upheld, appealed } = query.data;
  const rows = [
    [copy.report.received, received],
    [copy.report.upheld, upheld],
    [copy.report.appealed, appealed],
  ] as const;

  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <h2 id={headingId} className={styles.title}>
        {copy.report.statsTitle(year)}
      </h2>
      <p className={styles.intro}>{copy.report.statsIntro}</p>
      <dl className={styles.tiles}>
        {rows.map(([label, value]) => (
          <div key={label} className={styles.tile}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

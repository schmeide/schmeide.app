import { createElement } from "react";

import { copy } from "../data/copy";
import type { PlannedFeature, SpecLine, SpecSections } from "../trpc";
import { parseMarkdown, type Block } from "../utils/markdown";
import { CheckWords } from "./CheckWords";

import styles from "./Step.module.css";
import specStyles from "./Spec.module.css";

// Renders **bold** runs; everything else is plain text.
const inline = (text: string) =>
  text
    .split(/\*\*(.+?)\*\*/)
    .map((part, index) => (index % 2 ? <strong key={index}>{part}</strong> : part));

// Day-one sections in the order that matches the plan (#49, #51).
const DAY_ONE_SECTIONS = ["whatItDoes", "screens", "whatItKeeps", "whoUsesIt"] as const;

export const hasSpecSections = (sections: SpecSections | null | undefined): boolean =>
  Boolean(
    sections &&
    (DAY_ONE_SECTIONS.some((key) => sections[key].length > 0) || sections.later.length > 0)
  );

// The list under the "Features" / "What it does" heading, which the checks are written one entry per item for.
const FEATURES_HEADINGS = new Set(["features", "what it does"]);

const featuresList = (blocks: readonly Block[]): number =>
  blocks.findIndex((block, index) => {
    if (block.kind !== "list") return false;
    const heading = [...blocks.slice(0, index)]
      .reverse()
      .find((before) => before.kind === "heading")
      ?.text.trim()
      .toLowerCase();
    return heading !== undefined && FEATURES_HEADINGS.has(heading);
  });

// A feature's acceptance checks, folded away under "How we will know it works".
function HowWeWillKnow({ feature }: { readonly feature: PlannedFeature }) {
  return (
    <details className={specStyles.checks}>
      <summary>{copy.project.specChecks.title}</summary>
      <ol className={specStyles.checkList}>
        {feature.checks.map((check) => (
          <li key={check.id}>
            <CheckWords given={check.given} steps={check.steps} expect={check.expect} />
          </li>
        ))}
      </ol>
    </details>
  );
}

function UnmatchedChecks({ checks }: { readonly checks: readonly PlannedFeature[] }) {
  if (checks.length === 0) return null;
  return (
    <>
      <h3>{copy.project.specChecks.listTitle}</h3>
      <ul>
        {checks.map((feature) => (
          <li key={feature.number}>
            {feature.name}
            <HowWeWillKnow feature={feature} />
          </li>
        ))}
      </ul>
    </>
  );
}

type LineRowProps = {
  readonly line: SpecLine;
  readonly showVisibility?: boolean;
  readonly onFixItem?: (planItemId: number) => void;
  readonly fixDisabled?: boolean;
};

function SpecLineRow({ line, showVisibility = false, onFixItem, fixDisabled }: LineRowProps) {
  const planItemId = line.planItemId;
  const visibilityLabel =
    showVisibility && line.visibility !== undefined
      ? copy.project.specSections.visibility[line.visibility]
      : null;
  const content = (
    <span className={specStyles.lineText}>
      <span>{inline(line.text)}</span>
      {visibilityLabel && <span className={specStyles.visibility}>{visibilityLabel}</span>}
    </span>
  );
  if (!onFixItem || planItemId === null) return content;
  return (
    <div className={specStyles.row}>
      {content}
      <button
        type="button"
        className={specStyles.fix}
        aria-label={copy.project.specFixItemName(line.text)}
        disabled={fixDisabled}
        onClick={() => onFixItem(planItemId)}
      >
        {copy.project.specFixItem}
      </button>
    </div>
  );
}

type Props = {
  readonly source: string;
  // Structured sections returned by the server (#81); falls back to Markdown when absent.
  readonly sections?: SpecSections | null;
  // The acceptance checks of each feature (#357), shown under the feature they belong to. When
  // they cannot be matched to the spec's list of features, they follow the spec.
  readonly checks?: readonly PlannedFeature[];
  // Jumps back to a specific item in the plan to edit it without discarding the rest of the spec.
  readonly onFixItem?: (planItemId: number) => void;
  readonly fixDisabled?: boolean;
};

// A spec, rendered as structured sections matching the plan when available, or readably from markdown.
export function Spec({ source, sections, checks = [], onFixItem, fixDisabled = false }: Props) {
  if (sections && hasSpecSections(sections)) {
    const matched = checks.length > 0 && sections.whatItDoes.length === checks.length;
    return (
      <div className={specStyles.structured}>
        <div className={styles.spec}>
          {DAY_ONE_SECTIONS.map((key) => {
            const lines = sections[key];
            if (lines.length === 0) return null;
            const headingId = `spec-section-${key}`;
            return (
              <section key={key} aria-labelledby={headingId} className={specStyles.section}>
                <h3 id={headingId}>{copy.project.specSections[key]}</h3>
                <ul className={specStyles.list}>
                  {lines.map((line, itemIndex) => (
                    <li key={`${key}-${line.planItemId ?? itemIndex}-${itemIndex}`}>
                      <SpecLineRow
                        line={line}
                        showVisibility={key === "whatItKeeps"}
                        onFixItem={onFixItem}
                        fixDisabled={fixDisabled}
                      />
                      {matched && key === "whatItDoes" && (
                        <HowWeWillKnow feature={checks[itemIndex]} />
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {!matched && <UnmatchedChecks checks={checks} />}
        </div>
        {sections.later.length > 0 && (
          <section aria-labelledby="spec-later" className={specStyles.later}>
            <h3 id="spec-later">{copy.project.specSections.laterTitle}</h3>
            <p className={styles.muted}>{copy.project.specSections.laterIntro}</p>
            <ul className={specStyles.list}>
              {sections.later.map((line, itemIndex) => (
                <li key={`later-${line.planItemId ?? itemIndex}-${itemIndex}`}>
                  <SpecLineRow line={line} onFixItem={onFixItem} fixDisabled={fixDisabled} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }

  const blocks = parseMarkdown(source);
  const listIndex = featuresList(blocks);
  const list = blocks[listIndex];
  const matched = list?.kind === "list" && list.items.length === checks.length;
  return (
    <div className={styles.spec}>
      {blocks.map((block, index) => {
        if (block.kind === "heading") {
          return createElement(
            `h${Math.min(block.level + 1, 6)}`,
            { key: index },
            inline(block.text)
          );
        }
        if (block.kind === "list") {
          return (
            <ul key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  {inline(item)}
                  {matched && index === listIndex && <HowWeWillKnow feature={checks[itemIndex]} />}
                </li>
              ))}
            </ul>
          );
        }
        return <p key={index}>{inline(block.text)}</p>;
      })}
      {!matched && <UnmatchedChecks checks={checks} />}
    </div>
  );
}

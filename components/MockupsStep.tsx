import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, type MockupsState, type Project } from "../trpc";
import { withMockupCsp } from "../utils/mockupCsp";
import { ErrorNote } from "./ErrorNote";
import { Working } from "./Working";

import styles from "./MockupsStep.module.css";
import stepStyles from "./Step.module.css";

type Viewport = "phone" | "computer";

const CORRECTION_MAX = 500;

type Props = {
  readonly project: Project;
};

// Pre-build static screen mockups (#343): shown on SpecStep after LookStep while the design team
// is enabled. Optional — the owner can skip and build at any time.
export function MockupsStep({ project }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const headingId = useId();
  const correctionFieldId = useId();
  const correctionErrorId = useId();

  const design = useQuery(trpc.design.get.queryOptions({ id: project.id }));
  const enabled = Boolean(design.data?.enabled);

  const mockupsQuery = useQuery(trpc.mockups.get.queryOptions({ id: project.id }, { enabled }));

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>("phone");
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctionText, setCorrectionText] = useState("");
  const [correctionMissing, setCorrectionMissing] = useState(false);

  const storeMockups = (next: MockupsState) => {
    queryClient.setQueryData(trpc.mockups.get.queryKey({ id: project.id }), next);
  };

  const generate = useMutation(
    trpc.mockups.generate.mutationOptions({
      onSuccess: (next) => {
        storeMockups(next);
        setCorrectingId(null);
        setCorrectionText("");
        setCorrectionMissing(false);
        if (next.screens.length > 0) {
          setSelectedId(next.screens[0].id);
        }
      },
    })
  );

  const correct = useMutation(
    trpc.mockups.correct.mutationOptions({
      onSuccess: (next) => {
        storeMockups(next);
        setCorrectingId(null);
        setCorrectionText("");
        setCorrectionMissing(false);
      },
    })
  );

  const approve = useMutation(
    trpc.mockups.approve.mutationOptions({
      onSuccess: (next) => {
        storeMockups(next);
      },
    })
  );

  if (!enabled) return null;

  const data = mockupsQuery.data;
  const screens = data?.screens ?? [];
  const activeScreen = screens.find((screen) => screen.id === selectedId) ?? screens[0] ?? null;
  const hasReadyScreen = screens.some(
    (screen) => screen.status === "ready" && screen.html !== null
  );
  const isOutOfDate = Boolean(data?.outOfDate || data?.state === "out_of_date");
  const isApproved = data?.state === "approved" && !isOutOfDate;
  const busy = generate.isPending || correct.isPending || approve.isPending;
  const failure = generate.error ?? correct.error ?? approve.error;

  const handleSubmitCorrection = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeScreen || busy) return;
    const trimmed = correctionText.trim();
    if (!trimmed) {
      setCorrectionMissing(true);
      return;
    }
    setCorrectionMissing(false);
    correct.mutate({
      id: project.id,
      screenId: activeScreen.id,
      correction: trimmed,
    });
  };

  return (
    <section aria-labelledby={headingId} className={styles.card}>
      <div className={styles.header}>
        <h3 id={headingId}>{copy.project.mockups.title}</h3>
        {isApproved && (
          <span className={styles.approvedBadge}>{copy.project.mockups.approvedBadge}</span>
        )}
      </div>
      <p className={stepStyles.muted}>{copy.project.mockups.intro}</p>

      {generate.isPending && (
        <div role="status" className={styles.statusRow}>
          <Working>
            {screens.length > 0 ? copy.project.mockups.redrawingAll : copy.project.mockups.drawing}
          </Working>
        </div>
      )}

      {!generate.isPending && screens.length === 0 && (
        <>
          <div className={stepStyles.actions}>
            <button
              type="button"
              onClick={() => generate.mutate({ id: project.id })}
              disabled={busy}
            >
              {copy.project.mockups.previewButton}
            </button>
          </div>
          <p className={stepStyles.muted}>{copy.project.mockups.skipNote}</p>
        </>
      )}

      {isOutOfDate && !generate.isPending && (
        <div role="status" className={styles.notice}>
          <p>{copy.project.mockups.outOfDateNotice}</p>
          <div className={stepStyles.actions}>
            <button
              type="button"
              onClick={() => generate.mutate({ id: project.id })}
              disabled={busy}
            >
              {copy.project.mockups.redrawButton}
            </button>
          </div>
        </div>
      )}

      {screens.length > 0 && !generate.isPending && (
        <>
          <div
            role="group"
            aria-label={copy.project.mockups.screensLabel}
            className={styles.frameStrip}
          >
            {screens.map((screen) => {
              const selected = activeScreen?.id === screen.id;
              return (
                <button
                  key={screen.id}
                  type="button"
                  className={styles.frameTab}
                  aria-pressed={selected}
                  disabled={busy}
                  onClick={() => {
                    setSelectedId(screen.id);
                    if (correctingId && correctingId !== screen.id) {
                      setCorrectingId(null);
                      setCorrectionText("");
                      setCorrectionMissing(false);
                    }
                  }}
                >
                  <span className={styles.frameTabName}>{screen.name}</span>
                  {screen.status === "failed" && (
                    <span className={styles.frameTabMeta}>{screen.error}</span>
                  )}
                </button>
              );
            })}
          </div>

          {activeScreen && (
            <>
              <div className={styles.toolbar}>
                <div className={styles.sampleBar}>
                  <span className={styles.badge}>{copy.project.mockups.sampleBadge}</span>
                  <p className={styles.sampleNote}>{copy.project.mockups.sampleNote}</p>
                </div>
                <div
                  role="group"
                  aria-label={copy.project.mockups.viewportLabel}
                  className={styles.toggleGroup}
                >
                  <button
                    type="button"
                    className={styles.toggle}
                    aria-pressed={viewport === "phone"}
                    onClick={() => setViewport("phone")}
                  >
                    {copy.project.mockups.viewport.phone}
                  </button>
                  <button
                    type="button"
                    className={styles.toggle}
                    aria-pressed={viewport === "computer"}
                    onClick={() => setViewport("computer")}
                  >
                    {copy.project.mockups.viewport.computer}
                  </button>
                </div>
              </div>

              {correct.isPending && (
                <div role="status" className={styles.statusRow}>
                  <Working>{copy.project.mockups.redrawingScreen}</Working>
                </div>
              )}

              {activeScreen.status === "ready" && activeScreen.html !== null ? (
                <div className={styles.stage}>
                  <iframe
                    key={`${activeScreen.id}-${viewport}`}
                    sandbox=""
                    srcDoc={withMockupCsp(activeScreen.html)}
                    title={copy.project.mockups.frameTitle(activeScreen.name)}
                    className={viewport === "phone" ? styles.framePhone : styles.frameComputer}
                  />
                </div>
              ) : (
                <div role="status" className={styles.failedScreen}>
                  <p>{copy.project.mockups.screenFailed}</p>
                </div>
              )}

              {correctingId === activeScreen.id ? (
                <form
                  onSubmit={handleSubmitCorrection}
                  className={styles.correctionForm}
                  noValidate
                >
                  <label htmlFor={correctionFieldId}>
                    {copy.project.mockups.correctionLabel(activeScreen.name)}
                  </label>
                  <textarea
                    id={correctionFieldId}
                    rows={2}
                    maxLength={CORRECTION_MAX}
                    placeholder={copy.project.mockups.correctionPlaceholder}
                    value={correctionText}
                    readOnly={busy}
                    aria-invalid={correctionMissing}
                    aria-describedby={correctionMissing ? correctionErrorId : undefined}
                    onChange={(event) => {
                      setCorrectionText(event.target.value);
                      setCorrectionMissing(false);
                    }}
                  />
                  {correctionMissing && (
                    <p id={correctionErrorId} role="alert">
                      {copy.project.mockups.correctionRequired}
                    </p>
                  )}
                  <div className={stepStyles.actions}>
                    <button type="submit" disabled={busy}>
                      {copy.project.mockups.redrawScreen}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setCorrectingId(null);
                        setCorrectionText("");
                        setCorrectionMissing(false);
                      }}
                    >
                      {copy.project.mockups.cancelCorrection}
                    </button>
                  </div>
                </form>
              ) : (
                <div className={stepStyles.actions}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setCorrectingId(activeScreen.id);
                      setCorrectionText("");
                      setCorrectionMissing(false);
                    }}
                  >
                    {copy.project.mockups.notRight}
                  </button>
                  {!isApproved && (
                    <button
                      type="button"
                      disabled={busy || isOutOfDate || !hasReadyScreen}
                      onClick={() => approve.mutate({ id: project.id })}
                    >
                      {approve.isPending
                        ? copy.project.mockups.approving
                        : copy.project.mockups.looksRight}
                    </button>
                  )}
                  {!isOutOfDate && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => generate.mutate({ id: project.id })}
                    >
                      {copy.project.mockups.redrawButton}
                    </button>
                  )}
                </div>
              )}

              {isApproved && (
                <p role="status" className={styles.approvedNote}>
                  {copy.project.mockups.approvedNote}
                </p>
              )}
            </>
          )}
        </>
      )}

      <ErrorNote error={failure} />
    </section>
  );
}

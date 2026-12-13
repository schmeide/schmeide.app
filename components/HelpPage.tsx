import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC } from "../trpc";
import { appName } from "../utils/appName";
import { currentLocation, subscribe } from "../utils/navigation";
import { HELP_SUBJECT_MAX, helpPrefillFrom, pathTo } from "../utils/routes";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";
import { useSession } from "./SessionProvider";
import { Working } from "./Working";

import styles from "./HelpPage.module.css";

// Match HELP_MESSAGE_MAX and UNBUILDABLE_DESCRIPTION_MAX in server/src/db/schema.ts.
const HELP_MESSAGE_MAX = 5000;
const UNBUILDABLE_DESCRIPTION_MAX = 2000;

export function HelpPage() {
  const trpc = useTRPC();
  const { session, business } = useSession();
  const location = useSyncExternalStore(subscribe, currentLocation);
  const queryIndex = location.indexOf("?");
  const search = queryIndex >= 0 ? location.slice(queryIndex) : "";
  const prefill = helpPrefillFrom(search);

  const faqHeadingId = useId();
  const contactHeadingId = useId();
  const unbuildableHeadingId = useId();
  const appFieldId = useId();
  const subjectFieldId = useId();
  const subjectErrorId = useId();
  const messageFieldId = useId();
  const messageErrorId = useId();
  const unbuildableFieldId = useId();
  const unbuildableErrorId = useId();

  const subjectField = useRef<HTMLInputElement>(null);
  const messageField = useRef<HTMLTextAreaElement>(null);
  const unbuildableField = useRef<HTMLTextAreaElement>(null);

  const [lastSearch, setLastSearch] = useState(search);
  const [projectId, setProjectId] = useState(() =>
    prefill.projectId !== null ? String(prefill.projectId) : ""
  );
  const [subject, setSubject] = useState(() => prefill.subject);
  const [message, setMessage] = useState(() => prefill.message);
  const [missingContact, setMissingContact] = useState({ subject: false, message: false });
  const [contactSent, setContactSent] = useState(false);

  const [unbuildable, setUnbuildable] = useState("");
  const [missingUnbuildable, setMissingUnbuildable] = useState(false);
  const [unbuildableSent, setUnbuildableSent] = useState(false);

  if (search !== lastSearch) {
    setLastSearch(search);
    setProjectId(prefill.projectId !== null ? String(prefill.projectId) : "");
    setSubject(prefill.subject);
    setMessage(prefill.message);
    setMissingContact({ subject: false, message: false });
    setContactSent(false);
  }

  const notice = useQuery(trpc.support.notice.queryOptions());
  const signedIn = Boolean(session.person);
  const canListProjects = Boolean(signedIn && business && !business.suspended);
  const projectsQuery = useQuery({
    ...trpc.projects.list.queryOptions(),
    enabled: canListProjects,
  });
  const projects = projectsQuery.data ?? [];

  const selectedProjectValid =
    projectId === "" ||
    !projectsQuery.isSuccess ||
    projects.some((project) => String(project.id) === projectId);
  const effectiveProjectId = selectedProjectValid ? projectId : "";

  const sendHelp = useMutation({
    ...trpc.support.sendHelp.mutationOptions(),
    onSuccess: () => {
      setContactSent(true);
      setSubject("");
      setMessage("");
      setProjectId("");
      setMissingContact({ subject: false, message: false });
    },
  });

  const recordUnbuildable = useMutation({
    ...trpc.support.recordUnbuildable.mutationOptions(),
    onSuccess: () => {
      setUnbuildableSent(true);
      setUnbuildable("");
      setMissingUnbuildable(false);
    },
  });

  const activeNotice = notice.data?.message.trim() ? notice.data.message.trim() : null;
  const returnTo = location.startsWith(pathTo("help")) ? location : pathTo("help");
  const signInHref = `${pathTo("signIn")}?next=${encodeURIComponent(returnTo)}`;

  const onContactSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedSubject = subject.trim();
    const trimmedMessage = message.trim();
    const missing = { subject: trimmedSubject === "", message: trimmedMessage === "" };
    setMissingContact(missing);
    if (missing.subject) {
      subjectField.current?.focus();
      return;
    }
    if (missing.message) {
      messageField.current?.focus();
      return;
    }
    sendHelp.mutate({
      subject: trimmedSubject,
      message: trimmedMessage,
      ...(effectiveProjectId ? { projectId: Number(effectiveProjectId) } : {}),
    });
  };

  const onUnbuildableSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = unbuildable.trim();
    const missing = trimmed === "";
    setMissingUnbuildable(missing);
    if (missing) {
      unbuildableField.current?.focus();
      return;
    }
    recordUnbuildable.mutate({ description: trimmed, source: "other" });
  };

  const text = copy.help;

  return (
    <>
      <h1>{copy.routes.help}</h1>
      <p className={styles.intro}>{text.intro}</p>

      {activeNotice && (
        <section aria-label={text.noticeLabel} role="region" className={styles.notice}>
          <p className={styles.noticeTitle}>{text.noticeTitle}</p>
          <p role="status">{activeNotice}</p>
        </section>
      )}

      <section aria-labelledby={faqHeadingId} className={styles.card}>
        <h2 id={faqHeadingId}>{text.faqTitle}</h2>
        <ul className={styles.faqList}>
          {text.faqs.map((item) => (
            <li key={item.question} className={styles.faqItem}>
              <details className={styles.faq}>
                <summary>{item.question}</summary>
                <p>{item.answer}</p>
              </details>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby={contactHeadingId} className={styles.card}>
        <h2 id={contactHeadingId}>{text.contact.title}</h2>
        <p className={styles.lead}>{text.contact.intro}</p>
        {!signedIn ? (
          <>
            <p>{text.contact.signedOut}</p>
            <p>
              <Link to={signInHref} className={styles.signInLink}>
                {text.contact.signIn}
              </Link>
            </p>
          </>
        ) : contactSent ? (
          <div role="status" className={styles.sent}>
            <h3>{text.contact.sentTitle}</h3>
            <p>{text.contact.sentBody}</p>
            <button
              type="button"
              onClick={() => {
                setContactSent(false);
                sendHelp.reset();
              }}
            >
              {text.contact.sendAnother}
            </button>
          </div>
        ) : (
          <>
            <p className={styles.hint}>{text.contact.autoContext}</p>
            <form onSubmit={onContactSubmit} className={styles.form} noValidate>
              <label htmlFor={appFieldId}>{text.contact.appLabel}</label>
              <select
                id={appFieldId}
                className={styles.select}
                value={effectiveProjectId}
                disabled={sendHelp.isPending}
                onChange={(event) => setProjectId(event.target.value)}
              >
                <option value="">{text.contact.generalOption}</option>
                {projects.map((project) => (
                  <option key={project.id} value={String(project.id)}>
                    {appName(project)}
                  </option>
                ))}
              </select>

              <label htmlFor={subjectFieldId}>{text.contact.subjectLabel}</label>
              <input
                ref={subjectField}
                id={subjectFieldId}
                type="text"
                maxLength={HELP_SUBJECT_MAX}
                placeholder={text.contact.subjectPlaceholder}
                value={subject}
                disabled={sendHelp.isPending}
                aria-invalid={missingContact.subject || undefined}
                aria-describedby={missingContact.subject ? subjectErrorId : undefined}
                onChange={(event) => {
                  setSubject(event.target.value);
                  setMissingContact((prev) => ({ ...prev, subject: false }));
                }}
              />
              {missingContact.subject && (
                <p id={subjectErrorId} className={styles.fieldError}>
                  {text.contact.subjectMissing}
                </p>
              )}

              <label htmlFor={messageFieldId}>{text.contact.messageLabel}</label>
              <textarea
                ref={messageField}
                id={messageFieldId}
                rows={5}
                maxLength={HELP_MESSAGE_MAX}
                placeholder={text.contact.messagePlaceholder}
                value={message}
                disabled={sendHelp.isPending}
                aria-invalid={missingContact.message || undefined}
                aria-describedby={missingContact.message ? messageErrorId : undefined}
                onChange={(event) => {
                  setMessage(event.target.value);
                  setMissingContact((prev) => ({ ...prev, message: false }));
                }}
              />
              {missingContact.message && (
                <p id={messageErrorId} className={styles.fieldError}>
                  {text.contact.messageMissing}
                </p>
              )}

              <div className={styles.actions}>
                <button type="submit" data-variant="primary" disabled={sendHelp.isPending}>
                  {text.contact.send}
                </button>
                {sendHelp.isPending && (
                  <div role="status" className={styles.status}>
                    <Working>{text.contact.sending}</Working>
                  </div>
                )}
              </div>
              <ErrorNote error={sendHelp.error} />
              {sendHelp.isError && <p className={styles.hint}>{text.contact.keptOnError}</p>}
            </form>
          </>
        )}
      </section>

      <section aria-labelledby={unbuildableHeadingId} className={styles.card}>
        <h2 id={unbuildableHeadingId}>{text.unbuildable.title}</h2>
        <p className={styles.lead}>{text.unbuildable.intro}</p>
        {!signedIn ? (
          <p>
            {text.unbuildable.signedOut} <Link to={signInHref}>{text.contact.signIn}</Link>
          </p>
        ) : unbuildableSent ? (
          <div role="status" className={styles.sent}>
            <h3>{text.unbuildable.recordedTitle}</h3>
            <p>{text.unbuildable.recordedBody}</p>
            <button
              type="button"
              onClick={() => {
                setUnbuildableSent(false);
                recordUnbuildable.reset();
              }}
            >
              {text.unbuildable.sendAnother}
            </button>
          </div>
        ) : (
          <form onSubmit={onUnbuildableSubmit} className={styles.form} noValidate>
            <label htmlFor={unbuildableFieldId}>{text.unbuildable.label}</label>
            <textarea
              ref={unbuildableField}
              id={unbuildableFieldId}
              rows={4}
              maxLength={UNBUILDABLE_DESCRIPTION_MAX}
              placeholder={text.unbuildable.placeholder}
              value={unbuildable}
              disabled={recordUnbuildable.isPending}
              aria-invalid={missingUnbuildable || undefined}
              aria-describedby={missingUnbuildable ? unbuildableErrorId : undefined}
              onChange={(event) => {
                setUnbuildable(event.target.value);
                setMissingUnbuildable(false);
              }}
            />
            {missingUnbuildable && (
              <p id={unbuildableErrorId} className={styles.fieldError}>
                {text.unbuildable.missing}
              </p>
            )}
            <div className={styles.actions}>
              <button type="submit" disabled={recordUnbuildable.isPending}>
                {text.unbuildable.submit}
              </button>
              {recordUnbuildable.isPending && (
                <div role="status" className={styles.status}>
                  <Working>{text.unbuildable.sending}</Working>
                </div>
              )}
            </div>
            <ErrorNote error={recordUnbuildable.error} />
            {recordUnbuildable.isError && (
              <p className={styles.hint}>{text.unbuildable.keptOnError}</p>
            )}
          </form>
        )}
      </section>
    </>
  );
}

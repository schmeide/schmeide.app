import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { copy } from "../data/copy";
import type { EmailId, emailTemplates } from "../data/emails.ts";
import { useTRPC, type EmailPreference } from "../trpc";
import { ErrorNote } from "./ErrorNote";

import styles from "./Account.module.css";
import stepStyles from "./Step.module.css";

type OptionalEmailId = {
  [K in EmailId]: (typeof emailTemplates)[K]["delivery"] extends { readonly kind: "optional" }
    ? K
    : never;
}[EmailId];

const text = copy.accountPage.emails;
const labels: Readonly<Record<OptionalEmailId, string>> = text.labels;
const labelById = new Map<string, string>(Object.entries(labels));

const labelFor = (item: EmailPreference): string => labelById.get(item.id) ?? item.name;

// Which optional platform emails the signed-in person wants to receive.
// Billing and security emails are always sent and cannot be turned off.
export function EmailPreferences() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const queryOptions = trpc.account.getEmailPreferences.queryOptions();
  const preferences = useQuery(queryOptions);
  const [pending, setPending] = useState<{
    readonly id: EmailPreference["id"];
    readonly enabled: boolean;
  } | null>(null);

  const save = useMutation(
    trpc.account.setEmailPreferences.mutationOptions({
      onSuccess: (data) => {
        queryClient.setQueryData(queryOptions.queryKey, data);
      },
      onSettled: () => {
        setPending(null);
      },
    })
  );

  const onToggle = (id: EmailPreference["id"], enabled: boolean) => {
    setPending({ id, enabled });
    save.mutate({ preferences: { [id]: enabled } });
  };

  return (
    <section aria-labelledby="emails" className={stepStyles.step}>
      <h2 id="emails">{text.title}</h2>
      <ErrorNote error={preferences.error} />
      {preferences.isPending && <p>{text.loading}</p>}
      {preferences.data && (
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>{text.legend}</legend>
          <ul className={styles.rows}>
            {preferences.data.preferences.map((item) => {
              const checked = pending?.id === item.id ? pending.enabled : item.enabled;
              return (
                <li key={item.id} className={styles.row}>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={save.isPending}
                      onChange={(event) => onToggle(item.id, event.target.checked)}
                    />
                    <span className={styles.toggleLabel}>{labelFor(item)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      <p role="status" className={styles.status}>
        {save.isPending ? text.saving : save.isSuccess ? text.saved : ""}
      </p>
      <ErrorNote error={save.error} />
      <p className={stepStyles.muted}>{text.alwaysNote}</p>
    </section>
  );
}

"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BlockBuilder } from "@/components/block-builder";
import { FormMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import type { BlockDocument } from "@/modules/content-blocks/schema";
import type { ReminderDesignSlug } from "@/modules/club-reports/monthly-reminder-design-domain";
import styles from "./monthly-record-reminders.module.css";

const API = "/api/admin/club-reports/reminder-designs";

type Notice = { id: number; tone: "success" | "error"; text: string; version: string };

/**
 * A publish or go-back message goes away once the design is edited or saved. A success belongs to the version that was
 * sent; an error is always shown when it arrives, even if the person typed while waiting, and clears on the next change.
 */
function PublishNotice({ notice, version }: { notice: Notice; version: string }) {
  const [shownAt] = useState(version);
  const current = notice.tone === "error" ? shownAt : notice.version;
  return current === version ? <FormMessage message={notice.text} tone={notice.tone} /> : null;
}

/** The builder for one Monthly Record reminder (#2190), with publish and "use the built-in wording". Neither sends anything. */
export function MonthlyRecordReminderDesign({ slug, title, initial, stored, publishedLabel, canTestSend, ownAddress }: {
  slug: ReminderDesignSlug;
  title: string;
  initial: { subject: string; preheader: string; document: BlockDocument; updatedAt: string };
  /** False for a starting design nobody has saved or published. */
  stored: boolean;
  /** When the design in use was published, or null for the built-in wording. */
  publishedLabel: string | null;
  canTestSend: boolean;
  ownAddress: string;
}) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [working, setWorking] = useState<null | "POST" | "DELETE">(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeId = useRef(0);

  async function call(method: "POST" | "DELETE", version: string, body: unknown, done: string) {
    setWorking(method);
    setNotice(null);
    const id = (noticeId.current += 1);
    try {
      const response = await fetch(`${API}/${slug}/publish`, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const answer = (await response.json().catch(() => ({}))) as { message?: string };
      if (!response.ok) { setNotice({ id, tone: "error", text: answer.message ?? "That did not work. Try again.", version }); return; }
      setNotice({ id, tone: "success", text: done, version });
      router.refresh();
    } catch {
      setNotice({ id, tone: "error", text: "That did not work. Check your connection and try again.", version });
    } finally {
      setWorking(null);
    }
  }

  async function publish(updatedAt: string, version: string) {
    const ok = await confirm({
      title: "Publish this design",
      body: "The automatic reminder will use it the next time it goes out. Publishing sends nothing and does not turn reminders on or off.",
      confirmLabel: "Publish design",
    });
    if (ok) await call("POST", version, { baseUpdatedAt: updatedAt }, "Published. The reminder will use this design.");
  }

  async function builtIn(version: string) {
    const ok = await confirm({
      title: "Use the built-in wording",
      body: "The automatic reminder goes back to the built-in wording. Your saved design is kept.",
      confirmLabel: "Use built-in wording",
    });
    if (ok) await call("DELETE", version, null, "The reminder uses the built-in wording again.");
  }

  return (
    <>
      {confirmDialog}
      <BlockBuilder
        apiBase={API}
        automatic={{
          previewNote: "The names, month and link shown here are made up. The \u201cwhy you got this\u201d line and the help line are added automatically. A test email is sent to your own address only.",
          stored,
          actions: ({ dirty, busy, updatedAt, revision }) => {
            const version = `${revision}:${updatedAt}`;
            return (
            <div className={styles.switchBlock}>
              <p className={styles.note}>
                {publishedLabel
                  ? `The reminder uses the design published ${publishedLabel}. Changes you save are not used until you publish them.`
                  : "The reminder uses the built-in wording. Nothing here is used until you publish."}
              </p>
              <div className={styles.switchRow}>
                <button className="primary-button" disabled={dirty || busy || working !== null} onClick={() => void publish(updatedAt, version)} type="button">{working === "POST" ? "Publishing…" : "Publish design"}</button>
                {publishedLabel && <button className="secondary-button" disabled={busy || working !== null} onClick={() => void builtIn(version)} type="button">{working === "DELETE" ? "Changing…" : "Use built-in wording"}</button>}
              </div>
              {dirty && <p className={styles.note}>Save your changes before you publish.</p>}
              {notice && <PublishNotice key={notice.id} notice={notice} version={version} />}
            </div>
            );
          },
        }}
        canTestSend={canTestSend}
        draftId={slug}
        initial={{ title, ...initial }}
        key={slug}
        ownAddress={ownAddress}
      />
    </>
  );
}

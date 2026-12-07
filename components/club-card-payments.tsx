"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CreditCard, Unplug } from "lucide-react";
import { conferenceDateFormat } from "@/modules/calendar/conference-format";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { cardStateCopy, clubPaymentProviderLabels, type ClubPaymentProviderKey, clubPaymentStatusLabels, clubPaymentStatusTones, clubPaymentsEmptyStaffCopy, type ClubPaymentStaffAction, type ConnectResult, connectResultCopy } from "@/modules/club-payments/domain";
import type { ClubCardPaymentsPage } from "@/modules/club-payments/page-data";
import type { StaffConnectionRow } from "@/modules/club-payments/repository";
import styles from "./club-card-payments.module.css";

/**
 * The club's Card payments card (#2093) and the conference's connection list. Both are plain status and a few buttons; the
 * routes check the role and the feature again and record every change. Nothing is charged by anything here, and no token
 * ever reaches the browser.
 */

async function post(url: string, body?: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json().catch(() => ({})) as { message?: string; redirectUrl?: string };
  if (!response.ok) throw new Error(result.message ?? "That could not be done.");
  return result;
}

export function ClubCardPayments({ organizationId, page, result }: { organizationId: string; page: ClubCardPaymentsPage; result: ConnectResult | null }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/card-payments`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busyProvider, setBusyProvider] = useState<ClubPaymentProviderKey | null>(null);
  const copy = cardStateCopy[page.state];
  // The company the connection is with, for the words around Disconnect. Before one exists, a church chooses.
  const connectedLabel = page.provider ? clubPaymentProviderLabels[page.provider] : "payment account";
  const providers = [
    { key: "SQUARE" as const, configured: page.squareConfigured, testMode: page.testMode },
    { key: "STRIPE" as const, configured: page.stripeConfigured, testMode: page.stripeTestMode },
    { key: "PAYPAL" as const, configured: page.paypalConfigured, testMode: page.paypalTestMode },
  ];
  const anyConfigured = providers.some((provider) => provider.configured);
  const shown = error ? { tone: "error" as const, message: error } : result ? connectResultCopy[result] : null;

  async function connect(provider: ClubPaymentProviderKey) {
    setError("");
    setBusy(true);
    setBusyProvider(provider);
    try {
      const { redirectUrl } = await post(`${base}/connect`, { provider });
      if (!redirectUrl) throw new Error(`${clubPaymentProviderLabels[provider]} could not be started. Try again.`);
      window.location.assign(redirectUrl);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `${clubPaymentProviderLabels[provider]} could not be started. Try again.`);
      setBusy(false);
      setBusyProvider(null);
    }
  }

  async function disconnect() {
    setError("");
    setBusy(true);
    try {
      await post(`${base}/disconnect`);
      setConfirming(false);
      router.replace(`/account/clubs/${organizationId}/card-payments${page.provider === "PAYPAL" ? "?result=paypal-disconnected" : ""}`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.card}>
      {providers.filter((provider) => provider.configured && provider.testMode && (!page.provider || page.provider === provider.key)).map((provider) => (
        <p className="inline-notice" key={provider.key}>{`This site is connected to ${clubPaymentProviderLabels[provider.key]}'s test mode. No real money moves.`}</p>
      ))}
      <p className={styles.state}>{copy.heading}</p>
      <p className={styles.body}>{copy.body}</p>
      {page.businessName && <p className={styles.meta}>{`${connectedLabel} account: ${page.businessName}`}</p>}
      {page.connectedAt && <p className={styles.meta}>{`Connected ${conferenceDateFormat({ dateStyle: "long" }).format(new Date(page.connectedAt))}`}</p>}
      {!page.featureOn && <p className="inline-notice error">Card payments is switched off for your club, so no card payments can be taken. You can still disconnect {connectedLabel} here.</p>}
      {page.state === "NOT_CONNECTED" && page.featureOn && !anyConfigured && (
        <p className="inline-notice error">{connectResultCopy["not-configured"].message}</p>
      )}
      <div className={styles.actions}>
        {page.state === "NOT_CONNECTED" ? (
          !page.featureOn ? null : providers.filter((provider) => provider.configured).map((provider) => (
            <SubmitButton
              icon={<CreditCard aria-hidden="true" size={16} />}
              key={provider.key}
              label={`Connect ${clubPaymentProviderLabels[provider.key]}`}
              onClick={() => void connect(provider.key)}
              submitting={busy && busyProvider === provider.key}
              submittingLabel={`Opening ${clubPaymentProviderLabels[provider.key]}…`}
            />
          ))
        ) : (
          <button className="secondary-button" disabled={busy} onClick={() => setConfirming(true)} type="button">
            <Unplug aria-hidden="true" size={16} /> {`Disconnect ${connectedLabel}`}
          </button>
        )}
      </div>
      {shown && <FormMessage message={shown.message} tone={shown.tone} />}
      {page.featureOn && page.state !== "NOT_CONNECTED" && (
        <p className={styles.meta}><a href={`/account/clubs/${organizationId}/card-payments/charges`}>Open charges</a></p>
      )}
      <ConfirmDialog
        busy={busy}
        busyLabel="Disconnecting…"
        confirmLabel={`Disconnect ${connectedLabel}`}
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void disconnect()}
        open={confirming}
        title={`Disconnect ${connectedLabel}?`}
      >
        {page.provider === "PAYPAL" ? (
          <>
            <p>Your club will stop being able to take card payments right away. This site cannot end the permission it was given in PayPal. The change is recorded here. You can connect again later, and the conference will need to approve it again.</p>
            <p>Next step: have the church sign in to its PayPal account and remove the app under Account settings, Data sharing.</p>
          </>
        ) : (
          <p>{`Your club will stop being able to take card payments right away, and ${connectedLabel} will be asked to end the connection. The change is recorded. You can connect again later, and the conference will need to approve it again.`}</p>
        )}
      </ConfirmDialog>
    </div>
  );
}

const staffActionLabels: Record<ClubPaymentStaffAction, string> = { approve: "Approve", pause: "Pause", resume: "Resume", disconnect: "Disconnect" };
const staffBusyLabels: Record<ClubPaymentStaffAction, string> = { approve: "Approving…", pause: "Pausing…", resume: "Resuming…", disconnect: "Disconnecting…" };
const staffDoneWords: Record<ClubPaymentStaffAction, string> = { approve: "Approved", pause: "Paused", resume: "Resumed", disconnect: "Disconnected" };
const actionsFor: Record<StaffConnectionRow["status"], readonly ClubPaymentStaffAction[]> = {
  PENDING_APPROVAL: ["approve", "disconnect"],
  APPROVED: ["pause", "disconnect"],
  PAUSED: ["resume", "disconnect"],
  DISCONNECTED: [],
};

function date(value: Date | string | null) {
  return value ? conferenceDateFormat({ dateStyle: "medium" }).format(new Date(value)) : null;
}

export function StaffClubCardPayments({ active, disconnected }: { active: StaffConnectionRow[]; disconnected: StaffConnectionRow[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<ClubPaymentStaffAction | null>(null);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<StaffConnectionRow | null>(null);

  async function run(row: StaffConnectionRow, action: ClubPaymentStaffAction) {
    setError("");
    setDone("");
    setBusyId(row.id);
    setBusyAction(action);
    try {
      await post(`/api/admin/club-payment-connections/${encodeURIComponent(row.id)}`, { action });
      setConfirm(null);
      setDone(`${staffDoneWords[action]} ${row.clubName}.${action === "disconnect" && row.provider === "PAYPAL" ? " PayPal still shows the permission until the church removes the app in its PayPal account (Account settings, Data sharing)." : ""}`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  const card = (row: StaffConnectionRow) => (
    <li className={styles.row} key={row.id}>
      <h3 className={styles.rowTitle}>{row.clubName}</h3>
      <span className={`status-chip ${clubPaymentStatusTones[row.status]}`}>{clubPaymentStatusLabels[row.status]}</span>
      <p className={styles.meta}>{`${clubPaymentProviderLabels[row.provider]}: ${row.businessName ?? "Business name not available"}`}</p>
      {row.sponsoringChurch && <p className={styles.meta}>{`Church: ${row.sponsoringChurch}`}</p>}
      <p className={styles.meta}>{[`Connected ${date(row.connectedAt)}`, row.approvedAt ? `approved ${date(row.approvedAt)}` : null, row.pausedAt && row.status === "PAUSED" ? `paused ${date(row.pausedAt)}` : null, row.disconnectedAt ? `disconnected ${date(row.disconnectedAt)}` : null].filter(Boolean).join(", ")}</p>
      {actionsFor[row.status].length > 0 && (
        <div className={styles.actions}>
          {actionsFor[row.status].map((action) => (
            <button
              aria-label={`${staffActionLabels[action]} ${row.clubName}`}
              className={action === "approve" ? "primary-button" : "secondary-button"}
              disabled={busyId === row.id}
              key={action}
              onClick={() => (action === "disconnect" ? setConfirm(row) : void run(row, action))}
              type="button"
            >
              {busyId === row.id && busyAction === action ? staffBusyLabels[action] : staffActionLabels[action]}
            </button>
          ))}
        </div>
      )}
    </li>
  );

  return (
    <>
      <FormMessage alwaysMounted message={error || done} tone={error ? "error" : "success"} />
      {active.length === 0 ? <p className={`inline-notice ${styles.empty}`}>{clubPaymentsEmptyStaffCopy}</p> : <ul className={styles.list}>{active.map(card)}</ul>}
      {disconnected.length > 0 && (
        <details>
          <summary className={styles.summary}>{`Disconnected (${disconnected.length})`}</summary>
          <ul className={styles.list}>{disconnected.map(card)}</ul>
        </details>
      )}
      <ConfirmDialog
        busy={busyId !== null}
        busyLabel="Disconnecting…"
        confirmLabel="Disconnect"
        destructive
        error={error}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { if (confirm) void run(confirm, "disconnect"); }}
        open={confirm !== null}
        title={confirm ? `Disconnect ${confirm.clubName}?` : "Disconnect?"}
      >
        {confirm?.provider === "PAYPAL" ? (
          <>
            <p>The club stops being able to take card payments right away and its stored connection marker is deleted. This site cannot end the permission it was given in PayPal. The club would have to connect again and be approved again. The change is recorded.</p>
            <p>Next step: ask the church to sign in to its PayPal account and remove the app under Account settings, Data sharing.</p>
          </>
        ) : (
          <p>The club stops being able to take card payments right away, its stored access is deleted, and the payment company is asked to revoke it. The club would have to connect again and be approved again. The change is recorded.</p>
        )}
      </ConfirmDialog>
    </>
  );
}

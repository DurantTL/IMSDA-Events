"use client";

import { useEffect, useState } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { submitJson } from "@/lib/submit-json";
import { chatNotifyLabels, chatNotifyLevels, type ChatNotifyLevel } from "@/modules/club-chat/domain";
import styles from "./club-chat.module.css";

const WORKER = "/club-push-worker.js";
// Only the club group pages: the worker needs no other.
const SCOPE = "/account/groups";
const API = "/api/attendee/club-chat/push";

type DeviceState = "checking" | "off" | "on" | "blocked" | "unsupported" | "needs-home-screen";

function supported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** iPhone and iPad offer notifications only to a site added to the Home Screen. */
function needsHomeScreen() {
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = (navigator as { standalone?: boolean }).standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true;
  return apple && !installed;
}

async function currentSubscription() {
  const registration = await navigator.serviceWorker.getRegistration(SCOPE);
  return await registration?.pushManager.getSubscription() ?? null;
}

/**
 * Waits for this registration's worker. `serviceWorker.ready` is not used: it follows the address the document loaded
 * at, which may be outside the scope after moving here within the site.
 */
async function activated(registration: ServiceWorkerRegistration) {
  const worker = registration.installing ?? registration.waiting;
  if (registration.active || !worker) return;
  await new Promise<void>((resolve) => {
    worker.addEventListener("statechange", () => { if (worker.state === "activated" || worker.state === "redundant") resolve(); });
  });
}

/** Asks the server whether this browser is still set up for this sign-in. Never asks for permission. */
async function checkDevice(): Promise<DeviceState> {
  if (needsHomeScreen()) return "needs-home-screen";
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission !== "granted") return "off";
  try {
    const subscription = await currentSubscription();
    if (!subscription) return "off";
    const response = await submitJson(API, { action: "CHECK", endpoint: subscription.endpoint });
    return response.ok && response.body.on === true ? "on" : "off";
  } catch {
    return "off";
  }
}

/** On a conversation page: keeps a device already set up working after a new sign-in. Shows nothing. */
export function ClubChatAlertsKeepAlive() {
  useEffect(() => { void checkDevice(); }, []);
  return null;
}

export type ClubChatAlertGroup = { id: string; name: string; notify: ChatNotifyLevel; muted: boolean };

/** Notifications for this device, and what each group sends. */
export function ClubChatAlerts({ publicKey, groups }: { publicKey: string; groups: ClubChatAlertGroup[] }) {
  const [device, setDevice] = useState<DeviceState>("checking");
  const [busy, setBusy] = useState("");
  const [levels, setLevels] = useState(() => new Map(groups.map((group) => [group.id, group.notify])));
  // `at` is the control used, so the answer shows beside it.
  const [result, setResult] = useState<{ at: string; tone: "success" | "error"; message: string }>({ at: "device", tone: "success", message: "" });

  useEffect(() => {
    let live = true;
    void checkDevice().then((state) => { if (live) setDevice(state); });
    return () => { live = false; };
  }, []);

  const failed = (at: string, reason: string) => setResult({ at, tone: "error", message: notSavedMessage(reason) });
  const saved = (at: string, extra?: string) => setResult({ at, tone: "success", message: savedMessage(extra) });
  const clear = (at: string) => setResult({ at, tone: "success", message: "" });
  const slot = (at: string) => <FormMessage alwaysMounted message={result.at === at ? result.message : ""} tone={result.tone} />;

  async function turnOn() {
    if (busy) return;
    setBusy("device");
    clear("device");
    try {
      // Asked first, straight from the press: some browsers ignore a later request.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setDevice(permission === "denied" ? "blocked" : "off");
        failed("device", "notifications were not allowed in this browser.");
        return;
      }
      const registration = await navigator.serviceWorker.register(WORKER, { scope: SCOPE });
      await activated(registration);
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      const keys = subscription.toJSON().keys ?? {};
      const response = await submitJson(API, { action: "SUBSCRIBE", endpoint: subscription.endpoint, p256dh: keys.p256dh, auth: keys.auth });
      if (!response.ok) {
        await subscription.unsubscribe();
        failed("device", typeof response.body.message === "string" ? response.body.message : "try again.");
        return;
      }
      setDevice("on");
      saved("device", "Notifications are on for this device.");
    } catch {
      failed("device", "this browser could not turn notifications on.");
    } finally {
      setBusy("");
    }
  }

  async function turnOff() {
    if (busy) return;
    setBusy("device");
    clear("device");
    try {
      const subscription = await currentSubscription();
      if (subscription) {
        const response = await submitJson(API, { action: "UNSUBSCRIBE", endpoint: subscription.endpoint });
        if (!response.ok) {
          failed("device", typeof response.body.message === "string" ? response.body.message : "try again.");
          return;
        }
        await subscription.unsubscribe();
      }
      setDevice("off");
      saved("device", "Notifications are off for this device.");
    } catch {
      failed("device", "try again.");
    } finally {
      setBusy("");
    }
  }

  async function choose(groupId: string, level: ChatNotifyLevel) {
    if (busy) return;
    setBusy(groupId);
    clear(groupId);
    const response = await submitJson(`/api/attendee/club-chat/${encodeURIComponent(groupId)}`, { action: "NOTIFY", level });
    setBusy("");
    if (!response.ok) {
      failed(groupId, typeof response.body.message === "string" ? response.body.message : "try again.");
      return;
    }
    setLevels((current) => new Map(current).set(groupId, level));
    saved(groupId);
  }

  return (
    <section className={`${styles.card} ${styles.chat}`} aria-labelledby="club-chat-alerts-heading">
      <h2 id="club-chat-alerts-heading">Notifications</h2>
      <p className={styles.fine}>A notification says only that there is something new in a club group. At most one every few minutes for each group.</p>
      {device === "needs-home-screen" && (
        <p className={styles.fine}>On an iPhone or iPad, first add this site to your Home Screen: tap Share, then Add to Home Screen. Open it from there, sign in, and come back to this page.</p>
      )}
      {device === "unsupported" && <p className={styles.fine}>This browser cannot show notifications. Try a current version of Chrome, Edge, Firefox or Safari.</p>}
      {device === "blocked" && <p className={styles.fine}>Notifications are blocked for this site. Allow them in your browser or phone settings, then reload this page.</p>}
      {(device === "off" || device === "on") && (
        <div className={styles.tools}>
          <button aria-busy={busy === "device" || undefined} aria-disabled={Boolean(busy) || undefined} className={device === "on" ? styles.pill : styles.primary} onClick={() => void (device === "on" ? turnOff() : turnOn())} type="button">
            {busy === "device" ? "Saving…" : device === "on" ? "Turn off notifications on this device" : "Turn on notifications on this device"}
          </button>
        </div>
      )}
      {slot("device")}
      {groups.map((group) => (
        <div className={styles.compose} key={group.id}>
          <label className={styles.field}>
            <span>{group.name}{group.muted ? " (muted, so no notifications)" : ""}</span>
            <select aria-busy={busy === group.id || undefined} aria-disabled={Boolean(busy) || undefined} onChange={(event) => void choose(group.id, event.target.value as ChatNotifyLevel)} value={levels.get(group.id) ?? group.notify}>
              {chatNotifyLevels.map((level) => <option key={level} value={level}>{chatNotifyLabels[level]}</option>)}
            </select>
          </label>
          {slot(group.id)}
        </div>
      ))}
    </section>
  );
}

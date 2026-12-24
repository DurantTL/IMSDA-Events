"use client";

import { useEffect, useState } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { submitJson } from "@/lib/submit-json";
import { chatNotifyLabels, chatNotifyLevels, type ChatNotifyLevel } from "@/modules/club-chat/domain";
import styles from "./club-chat.module.css";

const WORKER = "/club-push-worker.js";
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
  const registration = await navigator.serviceWorker.getRegistration(WORKER);
  return await registration?.pushManager.getSubscription() ?? null;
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
  const [result, setResult] = useState<{ tone: "success" | "error"; message: string }>({ tone: "success", message: "" });

  useEffect(() => {
    let live = true;
    void checkDevice().then((state) => { if (live) setDevice(state); });
    return () => { live = false; };
  }, []);

  const failed = (reason: string) => setResult({ tone: "error", message: notSavedMessage(reason) });

  async function turnOn() {
    setBusy("device");
    setResult({ tone: "success", message: "" });
    try {
      // Asked first, straight from the press: some browsers ignore a later request.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setDevice(permission === "denied" ? "blocked" : "off");
        failed("notifications were not allowed in this browser.");
        return;
      }
      await navigator.serviceWorker.register(WORKER);
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      const keys = subscription.toJSON().keys ?? {};
      const response = await submitJson(API, { action: "SUBSCRIBE", endpoint: subscription.endpoint, p256dh: keys.p256dh, auth: keys.auth });
      if (!response.ok) {
        await subscription.unsubscribe();
        failed(typeof response.body.message === "string" ? response.body.message : "try again.");
        return;
      }
      setDevice("on");
      setResult({ tone: "success", message: savedMessage("Notifications are on for this device.") });
    } catch {
      failed("this browser could not turn notifications on.");
    } finally {
      setBusy("");
    }
  }

  async function turnOff() {
    setBusy("device");
    setResult({ tone: "success", message: "" });
    try {
      const subscription = await currentSubscription();
      if (subscription) {
        const response = await submitJson(API, { action: "UNSUBSCRIBE", endpoint: subscription.endpoint });
        if (!response.ok) {
          failed(typeof response.body.message === "string" ? response.body.message : "try again.");
          return;
        }
        await subscription.unsubscribe();
      }
      setDevice("off");
      setResult({ tone: "success", message: savedMessage("Notifications are off for this device.") });
    } catch {
      failed("try again.");
    } finally {
      setBusy("");
    }
  }

  async function choose(groupId: string, level: ChatNotifyLevel) {
    setBusy(groupId);
    setResult({ tone: "success", message: "" });
    const response = await submitJson(`/api/attendee/club-chat/${encodeURIComponent(groupId)}`, { action: "NOTIFY", level });
    setBusy("");
    if (!response.ok) {
      failed(typeof response.body.message === "string" ? response.body.message : "try again.");
      return;
    }
    setLevels((current) => new Map(current).set(groupId, level));
    setResult({ tone: "success", message: savedMessage() });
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
          <button aria-busy={busy === "device" || undefined} className={device === "on" ? styles.pill : styles.primary} disabled={Boolean(busy)} onClick={() => void (device === "on" ? turnOff() : turnOn())} type="button">
            {busy === "device" ? "Saving…" : device === "on" ? "Turn off notifications on this device" : "Turn on notifications on this device"}
          </button>
        </div>
      )}
      {groups.map((group) => (
        <label className={styles.field} key={group.id}>
          <span>{group.name}{group.muted ? " (muted, so no notifications)" : ""}</span>
          <select aria-busy={busy === group.id || undefined} disabled={Boolean(busy)} onChange={(event) => void choose(group.id, event.target.value as ChatNotifyLevel)} value={levels.get(group.id) ?? group.notify}>
            {chatNotifyLevels.map((level) => <option key={level} value={level}>{chatNotifyLabels[level]}</option>)}
          </select>
        </label>
      ))}
      <FormMessage alwaysMounted message={result.message} tone={result.tone} />
    </section>
  );
}

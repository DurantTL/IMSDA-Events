"use client";

import { Camera, CameraOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  chooseQrDecoder,
  classifyCameraError,
  createScanLoop,
  decodeQrFromPixels,
  downscaledSize,
  type BarcodeDetectorConstructorLike,
  type JsQrFunction,
  type ScanLoop,
} from "@/components/check-in-qr-decoding";
import styles from "@/components/constituency-session.module.css";
import { submitJson } from "@/lib/submit-json";
import { extractDelegateBadgeToken } from "@/modules/constituency-session/shared";

const NOT_A_BADGE_HINT_MS = 4000;

type CameraState = "idle" | "starting" | "active" | "unsupported" | "denied" | "no-camera" | "decoder-failed" | "error";

const cameraMessages: Partial<Record<CameraState, string>> = {
  unsupported: "This browser cannot scan QR codes here. Search for the delegate by name instead.",
  denied: "Camera access was denied. Allow it in browser settings, or search for the delegate by name instead.",
  "no-camera": "No camera was found on this device. Use a handheld scanner, or search for the delegate by name instead.",
  "decoder-failed": "The QR scanning component could not load. Check the connection and try again, or search by name.",
  error: "The camera could not start. Close other camera apps, or search for the delegate by name instead.",
};

/**
 * Opens a delegate from their badge (#2047, slice 3). The camera reads the badge's QR code, and a handheld scanner that types
 * the code and presses Enter works in the box below it. Either way the code goes to the server, which checks it and answers
 * with the delegate; the page then opens that delegate's check-in form. Nothing is checked in until staff confirm there.
 */
export function ConstituencyBadgeScanner({ eventId, checkInHref }: { eventId: string; checkInHref: string }) {
  const router = useRouter();
  const [state, setState] = useState<CameraState>("idle");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const loopRef = useRef<ScanLoop | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Bumped by every stop so a start still waiting on the camera or the decoder knows it was cancelled.
  const startIdRef = useRef(0);
  const lastHintRef = useRef(0);

  function stop(updateState = true) {
    startIdRef.current += 1;
    loopRef.current?.stop();
    loopRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (updateState) setState("idle");
  }

  useEffect(() => () => {
    startIdRef.current += 1;
    loopRef.current?.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  // Phones keep the camera lit in the background; let it go when the page is hidden.
  useEffect(() => {
    function onVisibility() {
      if (document.visibilityState === "hidden" && streamRef.current) stop();
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  async function open(code: string): Promise<boolean> {
    setBusy(true);
    setProblem("");
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/check-in/scan`, { code }, { fallbackMessage: "The badge could not be read." });
    setBusy(false);
    if (!result.ok || typeof result.body.delegateId !== "string") {
      setProblem(String(result.body.message ?? "The badge could not be read. Try again, or search for the delegate by name."));
      return false;
    }
    router.push(`${checkInHref}${checkInHref.includes("?") ? "&" : "?"}checkin=${encodeURIComponent(result.body.delegateId)}`);
    return true;
  }

  async function start() {
    stop(false);
    setProblem("");
    setState("starting");
    const startId = startIdRef.current;
    if (!navigator.mediaDevices?.getUserMedia) { setState("unsupported"); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (startId !== startIdRef.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) { stop(false); setState("error"); return; }
      video.muted = true;
      video.setAttribute("playsinline", "");
      video.srcObject = stream;
      try { await video.play(); } catch { if (startId === startIdRef.current) { stop(false); setState("error"); } return; }
      if (startId !== startIdRef.current) return;
      const Detector = (window as typeof window & { BarcodeDetector?: BarcodeDetectorConstructorLike }).BarcodeDetector;
      const choice = await chooseQrDecoder(Detector);
      if (startId !== startIdRef.current) return;
      let decodeFrame: () => Promise<string | null>;
      if (choice === "native" && Detector) {
        const detector = new Detector({ formats: ["qr_code"] });
        decodeFrame = async () => {
          if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
          const codes = await detector.detect(video);
          const values = codes.map((code) => code.rawValue ?? "").filter((value) => value !== "");
          return values.find((value) => extractDelegateBadgeToken(value)) ?? values[0] ?? null;
        };
      } else {
        let jsQR: JsQrFunction;
        try {
          jsQR = (await import("jsqr")).default as JsQrFunction;
        } catch {
          if (startId === startIdRef.current) { stop(false); setState("decoder-failed"); }
          return;
        }
        if (startId !== startIdRef.current) return;
        decodeFrame = async () => {
          if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
          const size = downscaledSize(video.videoWidth, video.videoHeight);
          if (size.width === 0) return null;
          const canvas = canvasRef.current ?? document.createElement("canvas");
          canvasRef.current = canvas;
          if (canvas.width !== size.width) canvas.width = size.width;
          if (canvas.height !== size.height) canvas.height = size.height;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (!context) throw new Error("Canvas is unavailable.");
          context.drawImage(video, 0, 0, size.width, size.height);
          const image = context.getImageData(0, 0, size.width, size.height);
          return decodeQrFromPixels(jsQR, image.data, size.width, size.height);
        };
      }
      setState("active");
      loopRef.current = createScanLoop({
        tick: async () => {
          const raw = await decodeFrame();
          if (!raw || startId !== startIdRef.current) return false;
          const token = extractDelegateBadgeToken(raw);
          if (!token) {
            // A QR code that is not a delegate badge: say so, but at most every few seconds while it stays in view.
            const at = Date.now();
            if (at - lastHintRef.current >= NOT_A_BADGE_HINT_MS) { lastHintRef.current = at; setProblem("That is not a delegate badge. Scan the QR code on a delegate's badge."); }
            return false;
          }
          setProblem("");
          // One badge at a time: the camera closes and the delegate opens for check-in.
          stop();
          await open(token);
          return true;
        },
        onError: () => { if (startId === startIdRef.current) { stop(false); setState("error"); } },
      });
    } catch (caught) {
      if (startId !== startIdRef.current) return;
      stop(false);
      const failure = classifyCameraError(caught);
      setState(failure === "no-camera" ? "no-camera" : failure === "denied" ? "denied" : "error");
    }
  }

  async function submitTyped(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = typed.trim();
    if (!code || busy) return;
    if (await open(code)) setTyped("");
  }

  const cameraOpen = state === "starting" || state === "active";
  return (
    <section aria-label="Scan a delegate badge" className={`panel ${styles.scanner}`}>
      {cameraOpen ? (
        <button className="secondary-button" onClick={() => stop()} type="button"><CameraOff aria-hidden="true" size={18} /> Stop camera</button>
      ) : (
        <button className="secondary-button" disabled={busy} onClick={() => void start()} type="button"><Camera aria-hidden="true" size={18} /> Scan a badge</button>
      )}
      <video aria-hidden={cameraOpen ? undefined : true} aria-label="Camera view for scanning a badge" className={cameraOpen ? styles.video : "sr-only"} ref={videoRef} tabIndex={-1} />
      <p aria-live="polite" className={styles.help} role="status">
        {state === "starting" ? "Starting the camera…" : state === "active" ? "Hold the camera over the QR code on the delegate's badge." : cameraMessages[state] ?? ""}
      </p>
      <form className={styles.row} onSubmit={(event) => void submitTyped(event)}>
        <label className={styles.field}>Code from a handheld scanner
          <input autoComplete="off" name="code" onChange={(event) => setTyped(event.target.value)} value={typed} />
        </label>
        <button className="secondary-button" disabled={busy || typed.trim() === ""} type="submit">Open delegate</button>
      </form>
      {problem && <p className="inline-notice error" role="alert">{problem}</p>}
    </section>
  );
}

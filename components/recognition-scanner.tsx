"use client";

import { Camera, CameraOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  chooseQrDecoder,
  classifyCameraError,
  createScanLoop,
  decodeQrFromPixels,
  downscaledSize,
  extractPersonPassToken,
  type BarcodeDetectorConstructorLike,
  type JsQrFunction,
  type ScanLoop,
} from "@/components/check-in-qr-decoding";
import styles from "@/components/recognitions-workspace.module.css";

type CameraState = "idle" | "starting" | "active" | "unsupported" | "denied" | "no-camera" | "decoder-failed" | "error";

const cameraMessages: Partial<Record<CameraState, string>> = {
  unsupported: "This browser cannot scan QR codes here. Find the person by name instead.",
  denied: "Camera access was denied. Allow it in browser settings, or find the person by name instead.",
  "no-camera": "No camera was found on this device. Find the person by name instead.",
  "decoder-failed": "The QR scanning component could not load. Check the connection and try again, or find the person by name.",
  error: "The camera could not start. Close other camera apps, or find the person by name instead.",
};

/**
 * Scan a person's attendee pass to open them for marking (#1683). It reads the same QR the check-in desk reads, with the same decoder
 * helpers, and only hands the pass text to `onPass`: the server checks it, and nothing is marked until the person taps a recognition.
 */
export function RecognitionScanner({ onPass, disabled }: { onPass: (pass: string) => Promise<void>; disabled: boolean }) {
  const [state, setState] = useState<CameraState>("idle");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const loopRef = useRef<ScanLoop | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Bumped by every stop so a start still waiting on the camera or the decoder knows it was cancelled.
  const startIdRef = useRef(0);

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

  async function start() {
    stop(false);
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
          return codes.map((code) => code.rawValue ?? "").find((value) => extractPersonPassToken(value)) ?? null;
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
          const token = raw ? extractPersonPassToken(raw) : null;
          if (!token || startId !== startIdRef.current) return false;
          // One pass at a time: the camera closes and the person opens for marking.
          stop();
          await onPass(token);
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

  const open = state === "starting" || state === "active";
  return (
    <div className={styles.scanner}>
      {open ? (
        <button className="secondary-button" onClick={() => stop()} type="button"><CameraOff aria-hidden="true" size={18} /> Stop camera</button>
      ) : (
        <button className="secondary-button" disabled={disabled} onClick={() => void start()} type="button"><Camera aria-hidden="true" size={18} /> Scan a pass</button>
      )}
      <video aria-label="Camera view for scanning a pass" className={open ? styles.video : "sr-only"} ref={videoRef} />
      <p aria-live="polite" className={styles.help} role="status">
        {state === "starting" ? "Starting the camera…" : state === "active" ? "Hold the camera over the person's QR pass." : cameraMessages[state] ?? ""}
      </p>
    </div>
  );
}

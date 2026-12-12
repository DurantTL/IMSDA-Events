import sharp from "sharp";

/**
 * The boundary to the outside image service (#1913 part 2), like the email and payment adapters. Nothing outside this
 * folder knows which provider is behind it. The adapter is given the key for one call and never keeps, logs or returns it.
 */

export type ImageGenerationFailure = "refused" | "key-rejected" | "busy" | "unavailable" | "timeout" | "bad-response";

/** Messages are plain words for staff. They never carry the provider's own text, the prompt or the key. */
const FAILURE_MESSAGES: Record<ImageGenerationFailure, string> = {
  refused: "The image service would not make a picture from that description. Try different words, and keep it to a simple scene.",
  "key-rejected": "The image service did not accept the saved key. Ask a system administrator to check it in Platform settings.",
  busy: "The image service is busy or out of credit right now. Try again in a few minutes.",
  unavailable: "The image service did not answer properly. Try again in a few minutes.",
  timeout: "The image service took too long. Try again, or ask for fewer options.",
  "bad-response": "The image service sent back something that was not a picture. Try again.",
};

export class ImageGenerationError extends Error {
  constructor(public readonly kind: ImageGenerationFailure) {
    super(FAILURE_MESSAGES[kind]);
    this.name = "ImageGenerationError";
  }
}

export type ImageGenerationRequest = {
  apiKey: string;
  /** The full prompt, already inside the house style. */
  prompt: string;
  /** How many pictures to make. */
  count: number;
  signal?: AbortSignal;
};

export type ImageGenerationAdapter = {
  /** Plain picture bytes (PNG, JPEG or WebP), one per option. May return fewer than asked, never more. */
  generate(request: ImageGenerationRequest): Promise<Uint8Array[]>;
};

/**
 * The OpenAI image model. Kept in one place because OpenAI retires and adds image models: check the Images API
 * reference (https://developers.openai.com/api/reference/resources/images/methods/generate/) before changing it.
 * As of December 2026 `gpt-image-2` is current (gpt-image-1 shuts down October 23, 2026; dall-e-3 is retired).
 */
export const OPENAI_IMAGE_MODEL = "gpt-image-2";
/**
 * A size every OpenAI GPT image model accepts. The banner is 1920 x 800, which these models cannot all draw directly,
 * so a 3:2 picture is made and `finishHeaderImage` crops and resizes it.
 */
export const OPENAI_IMAGE_SIZE = "1536x1024";
const OPENAI_IMAGES_URL = "https://api.openai.com/v1/images/generations";
/** Several pictures in one request can take a while; the page says so. */
export const OPENAI_TIMEOUT_MS = 120_000;

type OpenAiBody = { data?: Array<{ b64_json?: unknown }>; error?: { code?: unknown } };

export function createOpenAiImageAdapter(fetchImpl: typeof fetch = fetch): ImageGenerationAdapter {
  return {
    async generate({ apiKey, prompt, count, signal }) {
      const timeout = AbortSignal.timeout(OPENAI_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchImpl(OPENAI_IMAGES_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model: OPENAI_IMAGE_MODEL, prompt, n: count, size: OPENAI_IMAGE_SIZE, quality: "medium" }),
          // A redirect is never followed: the key goes only to the address above.
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        throw new ImageGenerationError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "unavailable");
      }
      let body: OpenAiBody | null = null;
      try {
        body = (await response.json()) as OpenAiBody;
      } catch {
        body = null;
      }
      if (!response.ok) {
        const code = typeof body?.error?.code === "string" ? body.error.code : "";
        if (response.status === 401 || response.status === 403) throw new ImageGenerationError("key-rejected");
        if (response.status === 429 || code === "billing_hard_limit_reached" || code === "insufficient_quota") throw new ImageGenerationError("busy");
        if (response.status === 400 && (code === "content_policy_violation" || code === "moderation_blocked" || code === "safety_violation")) {
          throw new ImageGenerationError("refused");
        }
        if (response.status === 400) throw new ImageGenerationError("refused");
        throw new ImageGenerationError("unavailable");
      }
      const images: Uint8Array[] = [];
      for (const item of body?.data ?? []) {
        if (typeof item.b64_json !== "string") continue;
        const bytes = new Uint8Array(Buffer.from(item.b64_json, "base64"));
        if (bytes.length > 0 && images.length < count) images.push(bytes);
      }
      if (images.length === 0) throw new ImageGenerationError("bad-response");
      return images;
    },
  };
}

const FAKE_COLORS = ["#3b6b4a", "#6b4a3b", "#3b4a6b", "#6b6b3b"] as const;

/** For tests and local work: draws plain colored pictures and calls nothing outside. */
export function createFakeImageAdapter(behavior: { fail?: ImageGenerationFailure; returnCount?: number } = {}): ImageGenerationAdapter & { calls: ImageGenerationRequest[] } {
  const calls: ImageGenerationRequest[] = [];
  return {
    calls,
    async generate(request) {
      calls.push(request);
      if (behavior.fail) throw new ImageGenerationError(behavior.fail);
      const total = Math.min(request.count, behavior.returnCount ?? request.count);
      return Promise.all(
        Array.from({ length: total }, (_, index) =>
          sharp({ create: { width: 768, height: 512, channels: 3, background: FAKE_COLORS[index % FAKE_COLORS.length] } }).png().toBuffer(),
        ),
      );
    },
  };
}

let override: ImageGenerationAdapter | null = null;

/** Tests set the adapter here. */
export function setImageGenerationAdapterForTests(adapter: ImageGenerationAdapter | null) {
  override = adapter;
}

/** The adapter the app uses: a test's, the fake when asked for outside production, otherwise OpenAI. */
export function getImageGenerationAdapter(): ImageGenerationAdapter {
  if (override) return override;
  if (process.env.NODE_ENV !== "production" && process.env.IMAGE_GENERATION_ADAPTER === "fake") return createFakeImageAdapter();
  return createOpenAiImageAdapter();
}

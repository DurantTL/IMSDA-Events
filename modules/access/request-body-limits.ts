/**
 * Reads a request body in chunks and counts the bytes as they arrive. A declared `content-length` above the cap, or a
 * body that grows past it while streaming, stops the read (the stream is cancelled) and returns `null`; nothing larger
 * than `maxBytes` is ever held in memory. Callers answer `null` with a 413 before they parse or verify anything.
 * A stream that breaks mid-read throws, like `request.text()` does.
 */
export async function readBodyBytesWithLimit(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) return null;
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The body as UTF-8 text under the same byte cap; `null` when it is over the cap. */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  const bytes = await readBodyBytesWithLimit(request, maxBytes);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

/**
 * Reads a form post (urlencoded or multipart) under a byte cap: the body is counted as it streams and `null` comes back
 * when it is over the cap, so `formData()` never sees more than `maxBytes`. A body that is not a readable form throws,
 * like `request.formData()`. Call it after the permission check.
 */
export async function readFormDataWithLimit(request: Request, maxBytes: number): Promise<FormData | null> {
  const bytes = await readBodyBytesWithLimit(request, maxBytes);
  if (bytes === null) return null;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  const limited = new Request(request.url, { method: "POST", headers, body: bytes as BodyInit });
  return limited.formData();
}

/**
 * As `readFormDataWithLimit`, for large multipart posts: the parser reads the counted stream directly, so the body is not
 * gathered into a second copy first.
 */
export async function readFormDataStreamingWithLimit(request: Request, maxBytes: number): Promise<FormData | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number.isFinite(Number(declared)) && Number(declared) > maxBytes) return null;
  if (!request.body) throw new TypeError("The request has no body.");
  let received = 0;
  let tooLarge = false;
  const counted = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        tooLarge = true;
        controller.error(new Error("The request body is too large."));
        return;
      }
      controller.enqueue(chunk);
    },
  }));
  try {
    return await new Response(counted, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
  } catch (error) {
    if (tooLarge) return null;
    throw error;
  }
}

/** Default cap for a small JSON form body. */
export const DEFAULT_JSON_BODY_MAX_BYTES = 64 * 1024;

/**
 * Parses a JSON request body read under a byte cap. A body over the cap is cancelled while streaming and comes back as
 * `undefined`, so the route's own schema check rejects it as invalid input without buffering the rest. A body that is
 * not JSON throws a `SyntaxError`, as `request.json()` does.
 */
export async function readJsonWithLimit(
  request: Request,
  maxBytes: number = DEFAULT_JSON_BODY_MAX_BYTES,
): Promise<unknown> {
  const text = await readBodyWithLimit(request, maxBytes);
  if (text === null) return undefined;
  return JSON.parse(text);
}

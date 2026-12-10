import { readBoundedBody, sniffImageMime } from "../../commerce/try-on-image.ts";
import type { TryOnFailureReason, TryOnImageMimeType } from "../../commerce/try-on-policy.ts";
import type { FlowTryOnRuntimeConfig } from "../../commerce/try-on-provider.ts";
import type { TryOnFlowInvalidField, TryOnSignalInput } from "../../operations/try-on-observability.ts";

type Image = Readonly<{ bytes: Uint8Array; mimeType: TryOnImageMimeType }>;
type FlowFailureReason = Extract<
  TryOnFailureReason,
  "SAFETY_BLOCKED" | "AUTH_FAILED" | "BUSY" | "TIMEOUT" | "GENERATION_FAILED"
>;

type GenerateResult =
  | Readonly<{ ok: true; image: Image }>
  | Readonly<{ ok: false; reason: FlowFailureReason; quotaExhausted?: boolean }>;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The worker's per-request generation budget is 120 s (FLOW_COMMAND_TIMEOUT_SECONDS), shared by
 * the Pro attempt and any Nano 2 fallback. Keep the caller slightly above it so the worker reports
 * a typed timeout and releases its Chrome/profile lock before the HTTP caller gives up.
 */
const DEFAULT_TIMEOUT_MS = 130_000;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const ALLOWED_MODELS = new Set(["nano-banana-3", "nano-banana-pro", "nano-banana-2.1", "nano-banana-2"]);
const ALLOWED_FAILURES = new Set([
  "SAFETY_BLOCKED",
  "AUTH_FAILED",
  "BUSY",
  "TIMEOUT",
  "GENERATION_FAILED",
]);

function failed(reason: FlowFailureReason): GenerateResult {
  return { ok: false, reason };
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

/**
 * The worker answers BUSY with two statuses (`flow_worker/server.py` `_failure_reason` and its
 * request handler): 429 when its final model was refused for quota or rate limit, 409 when it is only
 * held for a moment (its generation lock, a held Chrome profile, an operator's `/v1/cool` pause).
 * Only the first says Flow cannot serve for a while, which the Vertex overflow acts on.
 */
function parseFailure(status: number, body: unknown): GenerateResult {
  const result = parseFailureReason(status, body);
  return !result.ok && result.reason === "BUSY" && status === 429 ? { ...result, quotaExhausted: true } : result;
}

function parseFailureReason(status: number, body: unknown): GenerateResult {
  if (
    typeof body === "object" &&
    body !== null &&
    "reason" in body &&
    typeof body.reason === "string" &&
    ALLOWED_FAILURES.has(body.reason)
  ) {
    return failed(body.reason as FlowFailureReason);
  }

  if (status === 401 || status === 403) return failed("AUTH_FAILED");
  if (status === 409 || status === 429) return failed("BUSY");
  if (status === 422) return failed("SAFETY_BLOCKED");
  if (status === 504) return failed("TIMEOUT");
  return failed("GENERATION_FAILED");
}

function parseDeclaredLength(response: Response): number | undefined {
  const raw = response.headers.get("content-length");
  if (raw === null) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function readErrorMeta(error: unknown): Readonly<{ errorName?: string; errorCode?: string }> {
  if (!(error instanceof Error)) return {};
  const record = error as Error & { code?: unknown; cause?: unknown };
  const cause = typeof record.cause === "object" && record.cause !== null ? (record.cause as { name?: unknown; code?: unknown }) : undefined;
  const errorName =
    typeof cause?.name === "string" ? cause.name : typeof record.name === "string" ? record.name : undefined;
  const errorCode =
    typeof cause?.code === "string" ? cause.code : typeof record.code === "string" ? record.code : undefined;
  return {
    ...(errorName === undefined ? {} : { errorName }),
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

function parseSuccess(
  body: unknown,
  onInvalidField?: (field: TryOnFlowInvalidField) => void,
): GenerateResult {
  if (typeof body !== "object" || body === null) {
    onInvalidField?.("not_object");
    return failed("GENERATION_FAILED");
  }
  const value = body as Record<string, unknown>;
  if (value.ok !== true) {
    onInvalidField?.("not_ok");
    return failed("GENERATION_FAILED");
  }
  if (typeof value.model !== "string" || !ALLOWED_MODELS.has(value.model)) {
    onInvalidField?.("model");
    return failed("GENERATION_FAILED");
  }
  if (value.mimeType !== "image/jpeg" && value.mimeType !== "image/png" && value.mimeType !== "image/webp") {
    onInvalidField?.("mime_type");
    return failed("GENERATION_FAILED");
  }
  if (
    typeof value.imageBase64 !== "string" ||
    value.imageBase64.length === 0 ||
    value.imageBase64.length % 4 !== 0 ||
    !BASE64_PATTERN.test(value.imageBase64)
  ) {
    onInvalidField?.("image_base64");
    return failed("GENERATION_FAILED");
  }

  const bytes = new Uint8Array(Buffer.from(value.imageBase64, "base64"));
  if (bytes.byteLength === 0 || sniffImageMime(bytes) !== value.mimeType) {
    onInvalidField?.("mime_mismatch");
    return failed("GENERATION_FAILED");
  }
  return { ok: true, image: { bytes, mimeType: value.mimeType } };
}

export function createGoogleFlowTryOnClient({
  config,
  fetch: injectedFetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onDiagnostic,
}: Readonly<{
  config: FlowTryOnRuntimeConfig;
  fetch?: FetchLike;
  timeoutMs?: number;
  onDiagnostic?: (signal: TryOnSignalInput) => void;
}>) {
  const doFetch: FetchLike = injectedFetch ?? ((input, init) => fetch(input, init));

  function reportFailure(fields: Omit<TryOnSignalInput, "name" | "provider">): void {
    try {
      onDiagnostic?.({ name: "try_on.flow_client_failed", provider: "flow", ...fields });
    } catch {
      // Telemetry must never fail a shopper's request.
    }
  }

  async function generate({ person, product }: Readonly<{ person: Image; product: Image }>): Promise<GenerateResult> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new DOMException("Flow worker deadline exceeded", "TimeoutError")),
      timeoutMs,
    );

    try {
      const response = await doFetch(`${config.workerUrl}/v1/try-on`, {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${config.workerToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          person: {
            mimeType: person.mimeType,
            imageBase64: Buffer.from(person.bytes).toString("base64"),
          },
          product: {
            mimeType: product.mimeType,
            imageBase64: Buffer.from(product.bytes).toString("base64"),
          },
        }),
      });

      const contentLength = parseDeclaredLength(response);
      let bytes: Uint8Array | null;
      try {
        bytes = await readBoundedBody(response.body, MAX_RESPONSE_BYTES, { signal: controller.signal });
      } catch (error) {
        if (isTimeout(error) || controller.signal.aborted) return failed("TIMEOUT");
        reportFailure({
          stage: "body_read_error",
          httpStatus: response.status,
          contentLength,
          ...readErrorMeta(error),
        });
        return failed("GENERATION_FAILED");
      }
      if (bytes === null) {
        reportFailure({ stage: "body_overflow", httpStatus: response.status, contentLength });
        return failed("GENERATION_FAILED");
      }

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch (error) {
        reportFailure({
          stage: "json_parse",
          httpStatus: response.status,
          contentLength,
          bytesLength: bytes.byteLength,
          ...readErrorMeta(error),
        });
        return failed("GENERATION_FAILED");
      }

      if (!response.ok) {
        const result = parseFailure(response.status, body);
        if (!result.ok && result.reason === "GENERATION_FAILED") {
          reportFailure({
            stage: "http_error",
            httpStatus: response.status,
            contentLength,
            bytesLength: bytes.byteLength,
          });
        }
        return result;
      }

      return parseSuccess(body, (invalidField) => {
        reportFailure({
          stage: "invalid_payload",
          httpStatus: response.status,
          contentLength,
          bytesLength: bytes.byteLength,
          invalidField,
        });
      });
    } catch (error) {
      if (isTimeout(error) || controller.signal.aborted) return failed("TIMEOUT");
      reportFailure({ stage: "fetch_error", ...readErrorMeta(error) });
      return failed("GENERATION_FAILED");
    } finally {
      clearTimeout(timeout);
    }
  }

  return { generate };
}

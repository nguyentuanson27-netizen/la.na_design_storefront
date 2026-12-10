import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTryOnSignal,
  emitTryOnSignal,
} from "../../src/operations/try-on-observability.ts";

test("signals carry only the allowlisted operational fields", () => {
  const signal = buildTryOnSignal({
    name: "try_on.generation_failed",
    reason: "SAFETY_BLOCKED",
    latencyMs: 1234.7,
    upstreamLatencyMs: 1000,
    productSlug: "vay-hoa-xanh",
    // Hostile extras a future caller might pass by mistake must not survive.
    ...({
      imageBase64: "AAAA",
      authorization: "Bearer secret",
      ip: "203.0.113.9",
      rawUpstreamBody: "{...}",
    } as object),
  });
  assert.deepEqual(signal, {
    name: "try_on.generation_failed",
    reason: "SAFETY_BLOCKED",
    latencyMs: 1235,
    upstreamLatencyMs: 1000,
    productSlug: "vay-hoa-xanh",
  });
});

test("an unknown reason, a malformed slug or a non-finite latency is dropped, not emitted", () => {
  const signal = buildTryOnSignal({
    name: "try_on.generation_failed",
    reason: "project lana-design-prod exploded" as never,
    latencyMs: Number.NaN,
    productSlug: "https://evil.example/?q=1",
  });
  assert.deepEqual(signal, { name: "try_on.generation_failed" });
});

test("emission is one JSON object per line on the injected writer", () => {
  const lines: string[] = [];
  emitTryOnSignal({ name: "try_on.rate_limited", reason: "RATE_LIMITED" }, (line) => lines.push(line));
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.endsWith("\n"), true);
  assert.deepEqual(JSON.parse(lines[0]!), { name: "try_on.rate_limited", reason: "RATE_LIMITED" });
});

test("a failing writer never throws into the request", () => {
  assert.doesNotThrow(() =>
    emitTryOnSignal({ name: "try_on.generation_started" }, () => {
      throw new Error("stdout closed");
    }),
  );
});

test("routing signals carry only a known provider and cause", () => {
  assert.deepEqual(
    buildTryOnSignal({ name: "try_on.overflow_routed", provider: "vertex", cause: "primary_busy", productSlug: "vay-hoa" }),
    { name: "try_on.overflow_routed", provider: "vertex", cause: "primary_busy", productSlug: "vay-hoa" },
  );
  assert.deepEqual(
    buildTryOnSignal({
      name: "try_on.primary_marked_down",
      provider: "openai" as never,
      cause: "worker said: token abc123 expired" as never,
    }),
    { name: "try_on.primary_marked_down" },
  );
});

test("flow_client_failed diagnostics allow only bounded non-sensitive metadata", () => {
  assert.deepEqual(
    buildTryOnSignal({
      name: "try_on.flow_client_failed",
      provider: "flow",
      stage: "fetch_error",
      httpStatus: 502,
      contentLength: 7405987,
      bytesLength: 1024,
      errorName: "SocketError",
      errorCode: "UND_ERR_SOCKET",
      invalidField: "mime_mismatch",
    }),
    {
      name: "try_on.flow_client_failed",
      provider: "flow",
      stage: "fetch_error",
      httpStatus: 502,
      contentLength: 7405987,
      bytesLength: 1024,
      errorName: "SocketError",
      errorCode: "UND_ERR_SOCKET",
      invalidField: "mime_mismatch",
    },
  );
  assert.deepEqual(
    buildTryOnSignal({
      name: "try_on.flow_client_failed",
      provider: "flow",
      stage: "body_read_error",
      httpStatus: 200,
      contentLength: 12345,
      errorName: "SocketError",
      errorCode: "UND_ERR_SOCKET",
    }),
    {
      name: "try_on.flow_client_failed",
      provider: "flow",
      stage: "body_read_error",
      httpStatus: 200,
      contentLength: 12345,
      errorName: "SocketError",
      errorCode: "UND_ERR_SOCKET",
    },
  );
  assert.deepEqual(
    buildTryOnSignal({
      name: "try_on.flow_client_failed",
      stage: "bad_stage" as never,
      httpStatus: 999,
      contentLength: -1,
      errorName: "connect ECONNREFUSED token=secret",
      errorCode: "ERR with spaces",
      invalidField: "secretField" as never,
    }),
    { name: "try_on.flow_client_failed" },
  );
});

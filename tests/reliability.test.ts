import assert from "node:assert/strict";
import { test } from "node:test";
import { CognisecApiError, CognisecClient, CognisecResponseError } from "../src/index.ts";

const apiKey = `cogni_${"a".repeat(43)}`;

test("rate-limit errors preserve nested messages, body and Retry-After seconds", async () => {
  const body = { error: { message: "Please wait.", code: "rate_limited" } };
  const client = new CognisecClient({
    apiKey,
    fetch: async () => new Response(JSON.stringify(body), {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "12" },
    }),
  });
  await assert.rejects(client.listModels(), (error: unknown) => {
    assert.ok(error instanceof CognisecApiError);
    assert.equal(error.message, "Please wait.");
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterMs, 12_000);
    assert.deepEqual(error.responseBody, body);
    return true;
  });
});

test("Retry-After accepts dates, clamps past dates, and rejects invalid delays", () => {
  const now = Date.now();
  const future = new Date(now + 60_000).toUTCString();
  const delay = new CognisecApiError("Wait", 503, null, new Headers({ "Retry-After": future })).retryAfterMs;
  assert.ok(delay !== null && delay > 50_000 && delay <= 60_000);
  assert.equal(new CognisecApiError("Wait", 503, null, new Headers({
    "Retry-After": "Wed, 01 Jan 2020 00:00:00 GMT",
  })).retryAfterMs, 0);
  for (const value of ["", "-1", "1.5", "tomorrow", "99999999999999999999999"]) {
    assert.equal(new CognisecApiError("Wait", 429, null, new Headers({ "Retry-After": value })).retryAfterMs, null);
  }
  assert.equal(new CognisecApiError("Wait", 429, null).retryAfterMs, null);
});

test("problem JSON and malformed error bodies preserve HTTP failures", async () => {
  for (const entry of [
    { text: '{"message":"Scope required."}', type: "application/problem+json", message: "Scope required." },
    { text: "not json", type: "application/json", message: "Cognisec API request failed with HTTP 403." },
    { text: "<html>Denied</html>", type: "text/html", message: "Cognisec API request failed with HTTP 403." },
  ]) {
    const client = new CognisecClient({
      apiKey,
      fetch: async () => new Response(entry.text, { status: 403, headers: { "Content-Type": entry.type } }),
    });
    await assert.rejects(client.listModels(), (error: unknown) => {
      assert.ok(error instanceof CognisecApiError);
      assert.equal(error.status, 403);
      assert.equal(error.message, entry.message);
      return true;
    });
  }
});

test("malformed successful JSON fails explicitly, while no-content responses succeed", async () => {
  const malformed = new CognisecClient({
    apiKey,
    fetch: async () => new Response("{", { headers: { "Content-Type": "application/json" } }),
  });
  await assert.rejects(malformed.listModels(), (error: unknown) => {
    assert.ok(error instanceof CognisecResponseError);
    assert.equal(error.status, 200);
    return true;
  });
  const empty = new CognisecClient({ apiKey, fetch: async () => new Response(null, { status: 204 }) });
  assert.equal(await empty.listModels(), undefined);
});

test("transaction writes are never automatically replayed on rate limits, server or network failures", async () => {
  for (const failure of [429, 503, "network"] as const) {
    let calls = 0;
    const networkError = new TypeError("Connection closed");
    const client = new CognisecClient({
      apiKey,
      fetch: async () => {
        calls++;
        if (failure === "network") throw networkError;
        return new Response('{"error":"Try later"}', {
          status: failure, headers: { "Content-Type": "application/json", "Retry-After": "0" },
        });
      },
    });
    await assert.rejects(client.requestTransaction({
      kind: "swap", requestId: "fixed-intent-id", assetIn: "ETH", assetOut: "PONS", amountIn: "0.001",
    }), (error: unknown) => failure === "network" ? error === networkError : error instanceof CognisecApiError);
    assert.equal(calls, 1);
  }
});

test("an explicit chat retry preserves its request ID and exact body", async () => {
  const bodies: string[] = [];
  const client = new CognisecClient({
    apiKey,
    fetch: async (_url, init) => {
      bodies.push(String(init?.body));
      return new Response(bodies.length === 1 ? '{"error":"Wait"}' : '{"id":"reply"}', {
        status: bodies.length === 1 ? 429 : 200,
        headers: { "Content-Type": "application/json", "Retry-After": "0" },
      });
    },
  });
  const input = { requestId: "stable-chat-id", modelId: "test-model", content: "Hello" };
  await assert.rejects(client.sendChatMessage("conversation", input), CognisecApiError);
  assert.equal(bodies.length, 1);
  await client.sendChatMessage("conversation", input);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  assert.equal(JSON.parse(bodies[1]!).requestId, input.requestId);
});

test("media reads expose rate-limit headers without repeating requests", async () => {
  let calls = 0;
  const client = new CognisecClient({
    apiKey,
    fetch: async () => {
      calls++;
      return new Response("Rate limited", { status: 429, headers: { "Retry-After": "8" } });
    },
  });
  await assert.rejects(client.getMediaAsset("asset"), (error: unknown) => {
    assert.ok(error instanceof CognisecApiError);
    assert.equal(error.retryAfterMs, 8000);
    return true;
  });
  assert.equal(calls, 1);
});

test("an upload failure exposes Retry-After and does not complete or replay the upload", async () => {
  const calls: string[] = [];
  const client = new CognisecClient({
    apiKey,
    fetch: async (url) => {
      calls.push(String(url));
      if (calls.length === 1) return new Response(JSON.stringify({
        assetId: "asset", uploadUrl: "https://storage.example/upload", headers: {},
      }), { headers: { "Content-Type": "application/json" } });
      return new Response("Wait", { status: 429, headers: { "Retry-After": "4" } });
    },
  });
  await assert.rejects(client.uploadMedia(new Blob(["data"]), "text/plain"), (error: unknown) => {
    assert.ok(error instanceof CognisecApiError);
    assert.equal(error.retryAfterMs, 4000);
    return true;
  });
  assert.equal(calls.length, 2);
});

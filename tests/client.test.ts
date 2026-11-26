import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CognisecApiError,
  CognisecClient,
} from "../src/index.ts";

const testApiKey = `cogni_${"a".repeat(43)}`;

test("SDK sends scoped bearer credentials and preserves an explicit request ID", async () => {
  const key = testApiKey;
  const calls: Array<{ url: string; authorization: string | null; body: string | null }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      authorization: headers.get("authorization"),
      body: typeof init?.body === "string" ? init.body : null,
    });
    return new Response(JSON.stringify({ id: "intent-1", status: "pending_review" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };
  const client = new CognisecClient({ apiKey: key, baseUrl: "https://api.example/api/v1", fetch: fetcher });
  const requestId = "0f91dd62-0f42-4e04-b2ec-6aacadbdb0f1";
  const intent = await client.requestTransaction({
    kind: "withdrawal",
    requestId,
    asset: "ETH",
    amount: "0,001",
    recipient: "0x1234567890123456789012345678901234567890",
  });

  assert.equal(calls[0]?.url, "https://api.example/api/v1/transactions/intents");
  assert.equal(calls[0]?.authorization, `Bearer ${key}`);
  assert.equal(JSON.parse(calls[0]?.body ?? "{}").requestId, requestId);
  assert.equal((intent as { status: string }).status, "pending_review");
});

test("media bytes go directly to the temporary upload URL without the API key", async () => {
  const key = testApiKey;
  const calls: Array<{ url: string; method: string; authorization: string | null; body: string | null }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    calls.push({
      url,
      method,
      authorization: headers.get("authorization"),
      body: typeof init?.body === "string" ? init.body : null,
    });
    if (url.endsWith("/ai/media/uploads")) {
      return new Response(JSON.stringify({
        assetId: "8fd8396d-81b4-44f1-85ef-eaab23a8cb66",
        uploadUrl: "https://storage.example/signed",
        headers: { "x-upload-content-type": "image/png" },
      }), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (url === "https://storage.example/signed") return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ id: "8fd8396d-81b4-44f1-85ef-eaab23a8cb66", kind: "image" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = new CognisecClient({ apiKey: key, baseUrl: "https://api.example/api/v1", fetch: fetcher });
  const asset = await client.uploadMedia(new Blob(["sample"], { type: "image/png" }), "image/png", "sample.png");

  assert.equal(calls.length, 3);
  assert.equal(calls[0]?.authorization, `Bearer ${key}`);
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
    sizeBytes: 6,
    contentType: "image/png",
    fileName: "sample.png",
  });
  assert.equal(calls[1]?.method, "PUT");
  assert.equal(calls[1]?.authorization, null);
  assert.equal(calls[2]?.authorization, `Bearer ${key}`);
  assert.equal((asset as { kind: string }).kind, "image");
});

test("SDK rejects non-Cognisec credentials and preserves API error status", async () => {
  assert.throws(() => new CognisecClient({ apiKey: "login-token" }), /developer API key/i);
  const client = new CognisecClient({
    apiKey: testApiKey,
    fetch: async () => new Response(JSON.stringify({ error: "Scope missing." }), {
      status: 403,
      headers: { "content-type": "application/json" },
    }),
  });
  await assert.rejects(client.listModels(), (error: unknown) => {
    assert.ok(error instanceof CognisecApiError);
    assert.equal(error.status, 403);
    return true;
  });
});

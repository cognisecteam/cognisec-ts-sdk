# Cognisec SDK

TypeScript and JavaScript client for the Cognisec API. Requires Node.js 18 or newer.

## Install

```sh
npm install @cognisec/sdk
```

## Create a client

Create a scoped developer API key in Cognisec Settings → Developer API. Keep it on a trusted server; do not put it in browser code, a mobile bundle, or a public repository.

```js
import { CognisecClient } from "@cognisec/sdk";

const cognisec = new CognisecClient({
  apiKey: process.env.COGNISEC_API_KEY,
});

const models = await cognisec.listModels();
console.log(models);
```

The default API base URL is `https://app.cognisec.org/api/v1`. Override `baseUrl` only for another Cognisec-controlled environment.

## Chat

```js
const conversation = await cognisec.createConversation("My integration");
const reply = await cognisec.sendChatMessage(conversation.id, {
  requestId: crypto.randomUUID(),
  modelId: "model-id-from-the-live-catalog",
  content: "Summarize the latest report.",
});
```

Use a stable `requestId` only when retrying the exact same request. Model IDs and media capabilities should come from the current Cognisec catalog.

## Media

```js
import { readFile } from "node:fs/promises";

const file = await readFile("./reference.png");
const uploadedAsset = await cognisec.uploadMedia(
  file,
  "image/png",
  "reference.png",
);
```

The SDK sends file bytes to the temporary upload URL returned by Cognisec; it does not attach the developer API key to that storage request. Generation methods include `generateImage`, `generateVideo`, and `generateSpeech`.

## Bunkers and transactions

Use `getBunkerSetup()`, `getDeFiBunker()`, and related read methods to access the account's Bunker information and balances. Deposits remain user-signed transfers to the matching Bunker address.

`requestTransaction()` creates a swap or withdrawal request. The account owner must review the latest details and approve the operation in Cognisec. The SDK does not provide a direct swap or withdrawal execution method, and an API key cannot authorize asset movement.

## Errors and retry safety

The SDK makes one attempt per call. It does not automatically retry on rate limits,
server errors, or network failures, including transaction and paid AI requests.

`CognisecApiError` exposes the HTTP `status`, `responseBody`, and `retryAfterMs`.
The delay is parsed from either seconds or an HTTP date in the server's
`Retry-After` header. It is `null` when the header is absent or invalid.
It does not mean an operation is safe to retry.

```js
import { CognisecApiError } from "@cognisec/sdk";

try {
  await cognisec.listModels();
} catch (error) {
  if (error instanceof CognisecApiError && error.status === 429) {
    // Schedule a later read if appropriate; no automatic retry occurs here.
    console.error("Rate limited. Suggested delay (ms):", error.retryAfterMs);
  } else {
    throw error;
  }
}
```

A malformed successful JSON response throws `CognisecResponseError`.
Network failures propagate from the configured fetch implementation.
Neither failure proves that a write was rejected: check the operation's status
before submitting it again. If you explicitly retry an idempotent chat or
transaction request, reuse its original `requestId` and unchanged payload.
Never generate a new ID merely because the response was lost.

## API reference

See the [Cognisec API Reference](https://docs.cognisec.org/developer/api-reference) for scopes, endpoints, request limits, and the media upload flow.

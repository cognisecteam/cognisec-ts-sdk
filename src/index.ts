export type CognisecClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
};

export type DeveloperScope =
  | "ai:catalog:read"
  | "chat:read"
  | "chat:write"
  | "media:read"
  | "media:write"
  | "bunker:read"
  | "swap:quote"
  | "swap:request"
  | "withdraw:request"
  | "transactions:read"
  | "social:read"
  | "social:write";

export type SwapIntentInput = {
  kind: "swap";
  requestId: string;
  assetIn: string;
  assetOut: string;
  amountIn: string;
};

export type WithdrawalIntentInput = {
  kind: "withdrawal";
  requestId: string;
  asset: string;
  amount: string;
  recipient: string;
};

export type TransactionIntentInput = SwapIntentInput | WithdrawalIntentInput;

export class CognisecApiError extends Error {
  readonly status: number;
  readonly responseBody: unknown;
  /** Server-supplied wait in milliseconds; null when absent or invalid. */
  readonly retryAfterMs: number | null;

  constructor(message: string, status: number, responseBody: unknown, headers?: Headers) {
    super(message);
    this.name = "CognisecApiError";
    this.status = status;
    this.responseBody = responseBody;
    const retryAfter = headers?.get("Retry-After")?.trim();
    if (retryAfter && /^\d+$/.test(retryAfter)) {
      const milliseconds = Number(retryAfter) * 1000;
      this.retryAfterMs = Number.isSafeInteger(milliseconds) ? milliseconds : null;
    } else if (retryAfter && /^[A-Za-z]{3}, /.test(retryAfter)) {
      const timestamp = Date.parse(retryAfter);
      this.retryAfterMs = Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : null;
    } else {
      this.retryAfterMs = null;
    }
  }
}

export class CognisecResponseError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Cognisec API returned invalid JSON with HTTP ${status}.`);
    this.name = "CognisecResponseError";
    this.status = status;
  }
}

function apiErrorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const value = body as Record<string, unknown>;
    if (typeof value.error === "string" && value.error.trim()) return value.error;
    if (value.error && typeof value.error === "object" && "message" in value.error) {
      const message = value.error.message;
      if (typeof message === "string" && message.trim()) return message;
    }
    if (typeof value.message === "string" && value.message.trim()) return value.message;
  }
  return `Cognisec API request failed with HTTP ${status}.`;
}

const DEFAULT_BASE_URL = "https://app.cognisec.org/api/v1";

export class CognisecClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;

  constructor(options: CognisecClientOptions) {
    if (!options.apiKey.startsWith("cogni_")) {
      throw new Error("Pass a Cognisec developer API key. Never pass a login or mobile token.");
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetcher = options.fetch ?? fetch;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    headers.set("Authorization", `Bearer ${this.apiKey}`);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
    if (response.status === 204) return undefined as T;

    const contentType = response.headers.get("content-type") ?? "";
    const isJson = /^(application\/json|[^;\s]+\/[^;\s]+\+json)(?:\s*;|$)/i.test(contentType);
    let body: unknown;
    if (isJson) {
      try {
        body = await response.json();
      } catch {
        if (response.ok) throw new CognisecResponseError(response.status);
        body = null;
      }
    } else {
      body = await response.text().catch(() => "");
    }
    if (!response.ok) {
      throw new CognisecApiError(apiErrorMessage(body, response.status), response.status, body, response.headers);
    }
    return body as T;
  }

  listModels<T = unknown>(): Promise<T> {
    return this.request("/ai/models");
  }

  listMediaModels<T = unknown>(): Promise<T> {
    return this.request("/ai/media/catalog");
  }

  listConversations<T = unknown>(search?: string): Promise<T> {
    const query = search ? `?search=${encodeURIComponent(search)}` : "";
    return this.request(`/conversations${query}`);
  }

  createConversation<T = unknown>(title: string): Promise<T> {
    return this.request("/conversations", {
      method: "POST",
      body: JSON.stringify({ title }),
    });
  }

  getConversation<T = unknown>(conversationId: string): Promise<T> {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}`);
  }

  listMessages<T = unknown>(conversationId: string): Promise<T> {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/messages`);
  }

  sendChatMessage<T = unknown>(
    conversationId: string,
    input: {
      requestId: string;
      content?: string;
      modelId: string;
      mediaAssetIds?: string[];
      [key: string]: unknown;
    },
  ): Promise<T> {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  createMediaUpload<T = unknown>(input: { sizeBytes: number; contentType: string; fileName: string }): Promise<T> {
    return this.request("/ai/media/uploads", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async uploadMedia<T = unknown>(
    file: Blob | Uint8Array,
    contentType: string,
    fileName?: string,
  ): Promise<T> {
    const size = file instanceof Blob ? file.size : file.byteLength;
    const upload = await this.createMediaUpload<{
      assetId: string;
      uploadUrl: string;
      headers: Record<string, string>;
    }>({ sizeBytes: size, contentType, fileName: fileName ?? "upload" });
    const body: BodyInit = file instanceof Blob ? file : new Blob([file as BlobPart], { type: contentType });
    const uploadResponse = await this.fetcher(upload.uploadUrl, {
      method: "PUT",
      headers: { ...upload.headers, "Content-Type": contentType },
      body,
    });
    if (!uploadResponse.ok) {
      throw new CognisecApiError("The private media upload did not complete.", uploadResponse.status, null, uploadResponse.headers);
    }
    return this.request<T>(`/ai/media/uploads/${encodeURIComponent(upload.assetId)}/complete`, {
      method: "POST",
    });
  }

  generateImage<T = unknown>(input: Record<string, unknown>): Promise<T> {
    return this.request("/ai/media/images", { method: "POST", body: JSON.stringify(input) });
  }

  generateVideo<T = unknown>(input: Record<string, unknown>): Promise<T> {
    return this.request("/ai/media/videos", { method: "POST", body: JSON.stringify(input) });
  }

  generateSpeech<T = unknown>(input: Record<string, unknown>): Promise<T> {
    return this.request("/ai/media/speech", { method: "POST", body: JSON.stringify(input) });
  }

  getMediaJob<T = unknown>(jobId: string): Promise<T> {
    return this.request(`/ai/media/jobs/${encodeURIComponent(jobId)}`);
  }

  async getMediaAsset(assetId: string): Promise<Blob> {
    const response = await this.fetcher(
      `${this.baseUrl}/ai/media/assets/${encodeURIComponent(assetId)}`,
      { headers: { Authorization: `Bearer ${this.apiKey}` } },
    );
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new CognisecApiError(body || "The media asset could not be read.", response.status, body, response.headers);
    }
    return response.blob();
  }

  getBunkerSetup<T = unknown>(): Promise<T> {
    return this.request("/bunker/setup");
  }

  getDeFiBunker<T = unknown>(): Promise<T> {
    return this.request("/bunker/defi");
  }

  getAiBillingStatus<T = unknown>(): Promise<T> {
    return this.request("/bunker/ai-billing");
  }

  getAiBunkerAssets<T = unknown>(): Promise<T> {
    return this.request("/bunker/ai-assets");
  }

  getSwapQuote<T = unknown>(input: {
    assetIn: string;
    assetOut: string;
    amountIn: string;
  }): Promise<T> {
    return this.request("/bunker/defi/swap/quote", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  requestTransaction<T = unknown>(input: TransactionIntentInput): Promise<T> {
    return this.request("/transactions/intents", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  getTransaction<T = unknown>(intentId: string): Promise<T> {
    return this.request(`/transactions/intents/${encodeURIComponent(intentId)}`);
  }

  getPublicFeed<T = unknown>(query?: { cursor?: string; limit?: number }): Promise<T> {
    const params = new URLSearchParams();
    if (query?.cursor) params.set("cursor", query.cursor);
    if (query?.limit) params.set("limit", String(query.limit));
    const suffix = params.size ? `?${params.toString()}` : "";
    return this.request(`/social/feed${suffix}`);
  }

  createPost<T = unknown>(input: Record<string, unknown>): Promise<T> {
    return this.request("/social/posts", { method: "POST", body: JSON.stringify(input) });
  }

  addComment<T = unknown>(postId: string, content: string): Promise<T> {
    return this.request(`/social/posts/${encodeURIComponent(postId)}/comments`, {
      method: "POST",
      body: JSON.stringify({ content }),
    });
  }
}

export function createCognisecClient(options: CognisecClientOptions): CognisecClient {
  return new CognisecClient(options);
}

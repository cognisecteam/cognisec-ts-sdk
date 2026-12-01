# Changelog

## 0.1.1

- Expose server-provided `Retry-After` delays as `CognisecApiError.retryAfterMs` for API errors, media reads, and uploads.
- Preserve messages from nested API errors and JSON problem responses.
- Report malformed successful JSON responses as `CognisecResponseError` instead of returning `null`.
- Make TypeScript configuration self-contained so a standalone checkout can typecheck and build.
- Add regression coverage for rate limits, malformed responses, and explicit request-ID reuse without automatic request replay.

The SDK does not automatically retry requests. A retry delay is information, not authorization to repeat a request or move assets.

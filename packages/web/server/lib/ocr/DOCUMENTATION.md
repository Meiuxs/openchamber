# OCR Module Documentation

## Purpose

`packages/web/server/lib/ocr/` extracts text from images so a text-only model can read a screenshot even though the model cannot receive image parts. Images reach the server only after the UI converts an unsupported attachment to a path note; the extracted text comes back as an `image-ocr` context part.

## Entrypoints and structure

- `routes.ts`: registers `POST /api/openchamber/ocr`. The route parses its own JSON (20 MB) because `/api/openchamber/*` is outside the global body parser. It accepts `{ mimeType, data, languages? }`, where `data` is base64. A non-image MIME, invalid base64, or an image over `ocrMaxImageBytes` answers 400; OCR off answers 503 `ocr_disabled`; no engine or endpoint answers 503 `ocr_unavailable`; an engine timeout answers 504. A successful answer is `{ text, engine, truncated, characters }`, where `characters` is the length before truncation, so the UI can name the amount cut. The route caches by image bytes, MIME and language, then truncates to `ocrMaxTextChars`.
- `config.ts`: `readOcrConfig(settings)` turns the flat registry keys into `OcrConfig`, with schema parsing and defaults. v1 always uses the `http` engine; `builtin` and `auto` are later phases.
- `engine.ts`: `createHttpOcrEngine({ endpoint, apiKey })` POSTs the image bytes with the image's own `Content-Type`, `Accept: text/plain, application/json`, `X-OCR-Languages`, and an optional `Authorization: Bearer` key. Only `http:` and `https:` endpoints are accepted, and every redirect is refused. A non-2xx answer, an unreadable body, or an abort maps to `OcrEngineError` with `upstream`, `invalid_response`, or `timeout`.
- `cache.ts`: in-memory LRU keyed by `sha256(bytes) + mimeType + languages`, 100 entries and one hour by default.
- `index.ts`: re-exports the config, engine and cache surface.
- `settings-ocr.ts` (in `../settings/`): sanitizes the OCR and capability keys, bounds the endpoint, key, integer ranges, and language list. `ocrApiKey` is secret and never appears in a settings response; the response carries only `hasOcrApiKey`.

## Enterprise boundary

OCR is egress of conversation content to a second service. In enterprise mode the policy's `ocrEndpoint` is the only address that may receive an image; when it is absent or not `http(s)`, the route answers 403 with `code: 'enterprise_mode'` and no image leaves the process. The client treats `ocr_disabled` and `enterprise_mode` as "not attempted" rather than per-image failures, so an administrator who has not enabled the service does not produce a warning toast for every image.

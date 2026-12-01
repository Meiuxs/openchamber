export { createOcrCache, ocrCacheKey, type OcrCache, type OcrCacheEntry } from './cache.js';
export { OCR_DEFAULTS, readOcrConfig, type OcrConfig } from './config.js';
export {
  createHttpOcrEngine,
  isHttpOcrEndpointAllowed,
  OcrEngineError,
  type OcrEngine,
  type OcrEngineInput,
  type OcrEngineResult,
} from './engine.js';

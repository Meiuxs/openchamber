import { CorpctlError } from './errors.mjs';

const INTERNAL_ERROR_MESSAGE = 'Internal error';

function normalizeMeta(meta) {
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
}

/**
 * Build the success envelope written to stdout.
 */
export function okEnvelope(data, meta) {
  return {
    ok: true,
    data: data ?? null,
    meta: normalizeMeta(meta),
    error: null,
  };
}

/**
 * Build the failure envelope written to stdout.
 *
 * Only the public fields (`code`, `message`, `retryable`) are exposed. Any
 * non-CorpctlError value, including its stack and details, is replaced by a
 * fixed internal error so implementation details never reach the caller.
 */
export function errorEnvelope(error, meta) {
  const publicError =
    error instanceof CorpctlError
      ? {
          code: error.code,
          message: error.message,
          retryable: error.retryable === true,
        }
      : {
          code: 'INTERNAL',
          message: INTERNAL_ERROR_MESSAGE,
          retryable: false,
        };

  return {
    ok: false,
    data: null,
    meta: normalizeMeta(meta),
    error: publicError,
  };
}

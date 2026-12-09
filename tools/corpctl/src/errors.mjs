/**
 * Exit codes and the error type shared by every corpctl module.
 *
 * Exit codes are part of the public CLI contract and must stay stable.
 */
export const EXIT_CODES = Object.freeze({
  OK: 0,
  INTERNAL: 1,
  USAGE: 2,
  AUTH: 3,
  NOT_FOUND: 4,
  UPSTREAM: 5,
  CONFIRMATION: 6,
});

/**
 * Error carrying a machine-readable code and the process exit code the CLI
 * should use when the error reaches the top level.
 */
export class CorpctlError extends Error {
  constructor(code, message, { retryable = false, exitCode = EXIT_CODES.INTERNAL, details = null } = {}) {
    super(message);
    this.name = 'CorpctlError';
    this.code = code;
    this.retryable = retryable;
    this.exitCode = exitCode;
    this.details = details;
  }
}

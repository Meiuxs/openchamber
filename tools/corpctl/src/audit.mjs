/**
 * Append-only audit log (JSONL) with field-level redaction.
 *
 * Every event is normalized to the fixed public schema, passed through the
 * shared `redact` helper, and appended as one JSON line. Write failures never
 * block read commands; write commands call `ensureWritable()` first.
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CorpctlError, EXIT_CODES } from './errors.mjs';
import { redact } from './redact.mjs';

export { redact };

/** Fixed audit event schema, emitted in this order. Unknown fields follow. */
export const AUDIT_EVENT_FIELDS = Object.freeze([
  'ts',
  'actor',
  'principal',
  'authMode',
  'session',
  'system',
  'resource',
  'action',
  'verb',
  'mode',
  'risk',
  'result',
  'summary',
  'durationMs',
  'dryRun',
  'idempotencyKey',
  'traceId',
  'redacted',
  'endpoint',
  'appVersion',
]);

const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const FIXED_FIELDS = new Set(AUDIT_EVENT_FIELDS);

function pathOps(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

/**
 * User-level audit path. Never requires administrator rights.
 *
 * win32:  %LOCALAPPDATA%\CorpCtl\audit.jsonl
 * darwin: ~/Library/Application Support/CorpCtl/audit.jsonl
 * linux:  ~/.local/share/corpctl/audit.jsonl
 */
export function defaultAuditPath({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  const p = pathOps(platform);

  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || env.APPDATA || p.join(home, 'AppData', 'Local');
    return p.join(base, 'CorpCtl', 'audit.jsonl');
  }
  if (platform === 'darwin') {
    return p.join(home, 'Library', 'Application Support', 'CorpCtl', 'audit.jsonl');
  }
  return p.join(home, '.local', 'share', 'corpctl', 'audit.jsonl');
}

function currentDefaults({ env, appVersion, endpoint, now }) {
  return {
    ts: new Date(now()).toISOString(),
    actor: env.CORPCTL_ACTOR ?? env.USERNAME ?? env.USER ?? null,
    principal: null,
    authMode: null,
    session: env.CORPCTL_SESSION ?? null,
    system: null,
    resource: null,
    action: null,
    verb: null,
    mode: null,
    risk: null,
    result: null,
    summary: null,
    durationMs: null,
    dryRun: false,
    idempotencyKey: null,
    traceId: null,
    redacted: false,
    endpoint: endpoint ?? null,
    appVersion: appVersion ?? null,
  };
}

/** Normalize an event to the schema, filling missing fields with null/false. */
function buildEvent(event, defaults) {
  const source = event && typeof event === 'object' ? event : {};
  const draft = {};

  for (const field of AUDIT_EVENT_FIELDS) {
    const value = source[field];
    draft[field] = value === undefined ? defaults[field] : value;
  }
  draft.dryRun = Boolean(draft.dryRun);
  // Recomputed after redaction; caller input must not spoof it.
  draft.redacted = false;

  for (const [key, value] of Object.entries(source)) {
    if (!FIXED_FIELDS.has(key)) draft[key] = value;
  }

  return draft;
}

/**
 * Redact a normalized event while preserving the schema shape.
 *
 * `session` is a correlation id, not a credential, but it also matches the
 * generic sensitive-key pattern. Keep the field so records stay correlatable;
 * its value still gets string-level redaction in case it embeds a token.
 */
function sanitizeEvent(draft) {
  const { session, ...rest } = draft;
  const sanitized = redact(rest);
  sanitized.session = session === null || session === undefined ? null : redact(session);

  const ordered = {};
  for (const field of AUDIT_EVENT_FIELDS) {
    ordered[field] = sanitized[field] === undefined ? null : sanitized[field];
  }
  for (const [key, value] of Object.entries(sanitized)) {
    if (!(key in ordered)) ordered[key] = value;
  }
  return ordered;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Create an audit logger bound to one file.
 *
 * `appendFile`/`mkdir`/`now` are injectable for tests. `log` never throws; a
 * failed append returns `{ ok: false, error }`. `ensureWritable` is the hard
 * gate write commands call before contacting upstream.
 */
export function createAuditLogger({
  file,
  env = process.env,
  appVersion = null,
  endpoint = null,
  appendFile = appendFileSync,
  mkdir = mkdirSync,
  now = Date.now,
} = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  const target = file ?? defaultAuditPath({ env, home });
  const directory = path.dirname(target);

  function writeLine(data) {
    mkdir(directory, { recursive: true, mode: DIRECTORY_MODE });
    appendFile(target, data, { encoding: 'utf8', mode: FILE_MODE });
  }

  function log(event) {
    try {
      const draft = buildEvent(event, currentDefaults({ env, appVersion, endpoint, now }));
      const sanitized = sanitizeEvent(draft);
      sanitized.redacted = JSON.stringify(sanitized) !== JSON.stringify(draft);
      writeLine(`${JSON.stringify(sanitized)}\n`);
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  function ensureWritable() {
    try {
      writeLine('');
    } catch {
      throw new CorpctlError('AUDIT_UNAVAILABLE', 'Audit log is not writable', {
        exitCode: EXIT_CODES.INTERNAL,
      });
    }
  }

  return { log, ensureWritable };
}

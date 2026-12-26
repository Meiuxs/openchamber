import { executeDbTool } from './executor.js';
import { assessDbhubVersion, dbhubPackageSpecOf, normalizeDbhubVersion } from './runtime.js';
import { diagnosticTail, scrubSecrets } from './scrub.js';
import {
  DB_ENGINES,
  PROBE_TIMEOUT_MS,
  PROBE_TIMEOUT_SSH_MS,
  type DbProbeResult,
  type DbToolExecutionInput,
  type ResolvedDbBinding,
} from './types.js';

export type DbProbeFailureKind = NonNullable<DbProbeResult['kind']>;

export interface ProbeBindingInput {
  binding: ResolvedDbBinding;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const PROBE_SQL = 'SELECT 1';
const PROBE_TIMEOUT_MESSAGE = 'SQL execution timed out';
const PROBE_ABORT_MESSAGE = 'The database request was cancelled';
const MAX_PROBE_ERROR_CHARS = 600;

const CONFIG_PATTERN = /invalid dbhub|unsupported database|unknown engine|invalid configuration|failed to load config|missing a stored secret|ssh key path is missing|invalid (?:toml|config)|database binding is missing/i;
const STARTUP_PATTERN = /could not (?:start|locate) npx|could not prepare the dbhub configuration|\bnpm\s+(?:error|ERR!)\b|\bnpx\b.*(?:ENOENT|EACCES|not found)|\bENOENT\b|\bEACCES\b|dbhub exited before answering/i;
const TIMEOUT_PATTERN = /timed out|did not answer in time|\baborted\b|\bcancelled\b/i;
const SSH_PATTERN = /ssh_|private key|all configured authentication methods failed|proxyjump|proxy jump|host key|handshake failed|ssh\b.*(?:handshake|authentication|auth|passphrase|connect)/i;
const CONNECTION_PATTERN = /ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|getaddrinfo|Failed to connect|Access denied|authentication|Unknown database|does not exist|FATAL|SSL|certificate|password authentication failed|login failed|connection refused|too many connections/i;

export const classifyProbeFailure = (
  error: string,
  timeoutMessage: string = PROBE_TIMEOUT_MESSAGE,
): DbProbeFailureKind => {
  const text = error.trim();
  if (text === '') return 'startup';
  if (text === timeoutMessage.trim() || text === PROBE_ABORT_MESSAGE) return 'timeout';
  if (CONFIG_PATTERN.test(text)) return 'config';
  if (STARTUP_PATTERN.test(text)) return 'startup';
  if (SSH_PATTERN.test(text)) return 'connection';
  if (CONNECTION_PATTERN.test(text)) return 'connection';
  if (TIMEOUT_PATTERN.test(text)) return 'timeout';
  return 'startup';
};

const probeErrorText = (error: string, secrets: readonly string[]): string => {
  const scrubbed = scrubSecrets(error, secrets);
  const tail = diagnosticTail(scrubbed, MAX_PROBE_ERROR_CHARS);
  return tail.length > 0 ? tail : 'Connection test failed';
};

export const probeBinding = async (input: ProbeBindingInput): Promise<DbProbeResult> => {
  const { binding } = input;
  if (!DB_ENGINES.includes(binding.engine)) {
    return { ok: false, kind: 'config', error: 'Unsupported database engine' };
  }
  const version = normalizeDbhubVersion(binding.dbhubVersion);
  const spec = dbhubPackageSpecOf(version);
  if (!spec.ok) return { ok: false, kind: 'config', error: spec.error };
  const assessment = assessDbhubVersion(version, { readonly: true, ssh: Boolean(binding.ssh) });
  if (!assessment.ok) {
    return { ok: false, kind: 'config', error: assessment.error ?? 'Unsupported dbhub version' };
  }
  if (binding.engine === 'sqlite' && (binding.username !== '' || binding.password !== '')) {
    return { ok: false, kind: 'config', error: 'SQLite does not use a username or password' };
  }

  const secrets = [binding.username, binding.password, binding.ssh?.password, binding.ssh?.passphrase]
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const timeoutMs = input.timeoutMs ?? (binding.ssh ? PROBE_TIMEOUT_SSH_MS : PROBE_TIMEOUT_MS);
  const startedAt = Date.now();

  const executionInput: DbToolExecutionInput = {
    binding,
    readonlyOverride: true,
    tool: 'execute_sql',
    arguments: { sql: PROBE_SQL },
    maxRows: null,
    timeoutMs,
  };
  if (input.signal) executionInput.signal = input.signal;
  const result = await executeDbTool(executionInput);
  const elapsedMs = Math.max(0, Date.now() - startedAt);

  if (result.ok) {
    return { ok: true, detail: `dbhub ${result.dbhubVersion ?? version} (${elapsedMs} ms)` };
  }
  if (result.kind === 'request') {
    const tail = probeErrorText(result.error, secrets);
    return { ok: false, kind: 'config', error: tail };
  }
  const tail = probeErrorText(result.error, secrets);
  const kind = classifyProbeFailure(tail, PROBE_TIMEOUT_MESSAGE);
  const error = binding.ssh && SSH_PATTERN.test(tail) ? `SSH tunnel failed: ${tail}` : tail;
  return { ok: false, kind, error };
};

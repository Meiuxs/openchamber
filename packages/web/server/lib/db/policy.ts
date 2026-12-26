export const DBHUB_POLICY_ENTRY_KEY = 'openchamber-dbhub-policy';
export const DBHUB_POLICY_MAX_CHARS = 2000;

export interface DbhubPolicySource {
  alias: string;
  engine: string;
  endpoint: string;
  readonly: boolean;
  active?: boolean;
}

const POLICY_HEADER = 'Configured databases are reached through the dbhub_* tools only: dbhub_list_sources, dbhub_execute_sql, dbhub_search_objects, dbhub_configure.';
const POLICY_COMMANDS = 'Do not use command-line clients (psql, mysql, sqlite3, sqlcmd, pg_dump), temporary scripts, other MCP servers or direct drivers to reach these configured databases, and do not look for such clients on the host.';
const POLICY_READONLY = 'A read-only refusal (READONLY_VIOLATION) is final: do not retry the write through any other route, including another database plugin. Tell the user why it was refused.';
const POLICY_EXIT = 'Databases not configured here, or operations these tools do not support, may use another tool the user installed; explain the limit before asking for a decision.';
const POLICY_CONFLICT = 'When the same database is configured both here and in another tool, prefer the dbhub source unless the user explicitly asks otherwise; ask when unsure.';
const POLICY_SOURCE = 'Pass the source handle or alias (for example the handle shown below) as the source argument; omit it only for the current session binding. Do not combine multiple databases into one query.';

const render = (sources: readonly DbhubPolicySource[]): string => {
  const lines: string[] = [POLICY_HEADER, POLICY_COMMANDS, POLICY_READONLY, POLICY_EXIT, POLICY_CONFLICT, POLICY_SOURCE];
  if (sources.length > 0) {
    lines.push('Sources:');
    for (const source of sources) {
      const mode = source.readonly ? 'read-only' : 'read/write';
      const active = source.active ? ', current' : '';
      lines.push(`- ${source.alias} (${source.engine}, ${source.endpoint}, ${mode}${active})`);
    }
  }
  const full = lines.join('\n');
  if (full.length <= DBHUB_POLICY_MAX_CHARS) return full;
  const kept: string[] = [];
  for (const line of lines) {
    const next = [...kept, line, '…'].join('\n');
    if (next.length > DBHUB_POLICY_MAX_CHARS) break;
    kept.push(line);
  }
  const bounded = [...kept, '…'].join('\n');
  return bounded.length <= DBHUB_POLICY_MAX_CHARS ? bounded : `${bounded.slice(0, DBHUB_POLICY_MAX_CHARS - 1)}…`;
};

export const buildDbhubPolicyText = (input: {
  sources: readonly DbhubPolicySource[];
  announce?: boolean;
}): string => {
  if (input.announce === false || input.sources.length === 0) return '';
  return render(input.sources);
};

export const readDbhubPolicyText = async (directory: string | null, sessionId?: string | null, env: NodeJS.ProcessEnv = process.env): Promise<string> => {
  if (!directory) return '';
  try {
    const { dbGatewayAvailabilityFor } = await import('./gateway-availability.js');
    if (!dbGatewayAvailabilityFor(directory).available) return '';
    const { readDbhubOptions } = await import('./options.js');
    const options = await readDbhubOptions(env);
    if (!options.announceAccessPolicy) return '';
    const { effectiveBindingIdOf } = await import('./binding-selection.js');
    const { listProjectState } = await import('./service.js');
    const { dbhubDataDirOf, readSessionSelection } = await import('./session-selection.js');
    const state = await listProjectState(directory, env);
    const selected = sessionId ? await readSessionSelection(dbhubDataDirOf(env), sessionId) : null;
    const activeId = effectiveBindingIdOf(state.bindings, state.primaryId, selected);
    const usable = state.bindings.filter((binding) => !binding.disabled && binding.status === 'ready');
    if (usable.length === 0) return '';
    const sources = usable.map((binding) => {
      const source: DbhubPolicySource = {
        alias: binding.alias,
        engine: binding.engine,
        endpoint: binding.engine === 'sqlite' ? 'sqlite file' : `${binding.host}:${binding.port}/${binding.database}`,
        readonly: binding.readonly,
      };
      if (binding.id === activeId) source.active = true;
      return source;
    });
    return buildDbhubPolicyText({ sources });
  } catch {
    return '';
  }
};

export const dbhubPolicySourcesOf = (bindings: readonly {
  alias: string;
  engine: string;
  host: string;
  port: string;
  database: string;
  readonly: boolean;
  disabled?: boolean;
  status?: string;
}[]): DbhubPolicySource[] => bindings
  .filter((binding) => binding.disabled !== true && binding.status === 'ready')
  .map((binding) => ({
    alias: binding.alias,
    engine: binding.engine,
    endpoint: binding.engine === 'sqlite' ? 'sqlite file' : `${binding.host}:${binding.port}/${binding.database}`,
    readonly: binding.readonly,
  }));

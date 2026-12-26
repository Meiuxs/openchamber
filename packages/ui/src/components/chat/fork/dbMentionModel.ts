import {
  isUsableDbBinding,
  listDbBindings,
  type DbBindingView,
  type DbEngine,
} from '@/lib/db-bindings/dsn';

export const DB_MENTION_PREFIX = 'db:';
export const DB_MENTION_TOKEN_PREFIX = '@db:';

const DB_MENTION_NAME = /^db:/i;
const DB_MENTION_SCAN = /@(db:[^\s]+)/gi;
const MENTION_BOUNDARY_BEFORE = /[\s()[\]{}<>"'`,.;:]/;
const LEADING_NOISE = /^[`"'<([{]+/;
const TRAILING_NOISE = /[)\]},.;:!?`"'>]+$/;

export interface DbMentionOption {
  id: string;
  handle: string;
  alias: string;
  engine: DbEngine;
  endpoint: string;
  readonly: boolean;
  shared: boolean;
  ssh: boolean;
}

export interface DbMentionToken {
  start: number;
  end: number;
  raw: string;
  name: string;
  handle: string;
}

export interface DatabaseMentionChip {
  label: string;
  title: string;
  readonly: boolean;
  modeLabel: string;
  unavailable?: boolean;
}

export interface DbMentionContextEntry {
  handle: string;
  binding: DbBindingView | null;
}

export interface DatabaseMentionModeLabels {
  readonly: string;
  readwrite: string;
}

export const isDbMentionName = (name: string): boolean => DB_MENTION_NAME.test(name.trim());

export const dbHandleFromMentionName = (name: string): string | null => {
  const trimmed = name.trim();
  if (!DB_MENTION_NAME.test(trimmed)) return null;
  const handle = trimmed.slice(DB_MENTION_PREFIX.length).trim();
  return handle.length > 0 ? handle : null;
};

export const dbMentionTokenFor = (handle: string): string => `${DB_MENTION_TOKEN_PREFIX}${handle.trim()}`;

export const dbMentionAliasOf = (binding: Pick<DbBindingView, 'alias' | 'id'>): string =>
  binding.alias.trim() || binding.id;

const LOOKS_LIKE_PATH = /^(?:\/|[A-Za-z]:[\\/]|~[\\/]|\\\\|file:)/;

const sqliteShortLabel = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed || !LOOKS_LIKE_PATH.test(trimmed)) return trimmed;
  const normalized = trimmed.replace(/\\/g, '/').split(/[?#]/)[0] ?? trimmed;
  return normalized.split('/').filter(Boolean).pop() ?? '';
};

/** Display alias safe for every engine: sqlite labels never carry an absolute path. */
export const dbMentionDisplayAlias = (
  binding: Pick<DbBindingView, 'alias' | 'id' | 'engine' | 'database' | 'host' | 'port'>,
): string => {
  const alias = dbMentionAliasOf(binding);
  if (binding.engine !== 'sqlite') return alias;
  const short = sqliteShortLabel(alias);
  return short || dbMentionEndpoint(binding);
};

/** A display endpoint that never exposes a local absolute path or connection credentials. */
export const dbMentionEndpoint = (
  binding: Pick<DbBindingView, 'engine' | 'host' | 'port' | 'database' | 'alias' | 'id'>,
): string => {
  if (binding.engine === 'sqlite') {
    const normalized = binding.database.trim().replace(/\\/g, '/');
    const withoutQuery = normalized.split(/[?#]/)[0] ?? normalized;
    const basename = withoutQuery.split('/').filter(Boolean).pop() ?? '';
    return basename.replace(/^file:/i, '') || dbMentionAliasOf(binding);
  }
  const host = binding.host.trim();
  const port = binding.port.trim();
  const database = binding.database.trim();
  const address = `${host}${port ? `:${port}` : ''}`;
  return database ? `${address}/${database}` : address;
};

export const dbMentionOptionOf = (binding: DbBindingView): DbMentionOption => ({
  id: binding.id,
  handle: binding.id,
  alias: dbMentionDisplayAlias(binding),
  engine: binding.engine,
  endpoint: dbMentionEndpoint(binding),
  readonly: binding.readonly,
  shared: Boolean(binding.sharedSlug && binding.sharedSlug.trim()),
  ssh: binding.ssh !== null,
});

export const listDbMentionOptions = (
  bindings: readonly DbBindingView[],
  query: string,
): DbMentionOption[] => {
  const needle = query.trim().toLowerCase();
  return listDbBindings(bindings).flatMap((binding) => {
    if (needle) {
      const displayedDatabase = binding.engine === 'sqlite' ? dbMentionEndpoint(binding) : binding.database;
      const fields = [binding.alias, binding.host, displayedDatabase, binding.engine];
      if (!fields.some((field) => (field ?? '').toLowerCase().includes(needle))) return [];
    }
    return [dbMentionOptionOf(binding)];
  });
};

export const scanDbMentions = (text: string): DbMentionToken[] => {
  if (!text || !/@db:/i.test(text)) return [];
  const tokens: DbMentionToken[] = [];
  DB_MENTION_SCAN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DB_MENTION_SCAN.exec(text)) !== null) {
    const at = match.index;
    if (at > 0 && !MENTION_BOUNDARY_BEFORE.test(text[at - 1] ?? '')) continue;
    const rawName = match[1] ?? '';
    const name = rawName.trim().replace(LEADING_NOISE, '').replace(TRAILING_NOISE, '');
    if (!name) continue;
    const start = at;
    const end = at + 1 + rawName.indexOf(name) + name.length;
    const handle = name.slice(DB_MENTION_PREFIX.length).trim();
    if (!handle) continue;
    tokens.push({
      start,
      end,
      raw: text.slice(start, end),
      name: `${DB_MENTION_PREFIX}${handle}`,
      handle,
    });
  }
  return tokens;
};

export const uniqueDbMentionHandles = (text: string): string[] => {
  const seen = new Set<string>();
  const handles: string[] = [];
  for (const token of scanDbMentions(text)) {
    if (seen.has(token.handle)) continue;
    seen.add(token.handle);
    handles.push(token.handle);
  }
  return handles;
};

export const databaseMentionChipForBinding = (
  binding: DbBindingView,
  modeLabels?: DatabaseMentionModeLabels,
): DatabaseMentionChip => {
  const option = dbMentionOptionOf(binding);
  const modeLabel = option.readonly
    ? (modeLabels?.readonly ?? 'Read-only')
    : (modeLabels?.readwrite ?? 'Read/write');
  return {
    label: option.alias,
    title: `${dbMentionTokenFor(option.handle)} · ${option.alias} · ${option.endpoint} · ${modeLabel}`,
    readonly: option.readonly,
    modeLabel,
    unavailable: !isUsableDbBinding(binding),
  };
};

export const buildDatabaseMentionChipMap = (
  bindings: readonly DbBindingView[],
  modeLabels?: DatabaseMentionModeLabels,
): Map<string, DatabaseMentionChip> => new Map(
  (Array.isArray(bindings) ? bindings : []).map((binding) => [
    binding.id,
    databaseMentionChipForBinding(binding, modeLabels),
  ]),
);

export const resolveDbMentionBindings = (
  handles: readonly string[],
  bindings: readonly DbBindingView[],
): DbMentionContextEntry[] => {
  const usable = listDbBindings(bindings);
  return handles.map((handle) => ({
    handle,
    binding: usable.find((binding) => binding.id === handle) ?? null,
  }));
};

export const dbMentionContextSignature = (entries: readonly DbMentionContextEntry[]): string =>
  entries.map(({ handle, binding }) => (binding
    ? [
        handle,
        binding.id,
        dbMentionDisplayAlias(binding),
        binding.readonly ? 'ro' : 'rw',
        binding.engine,
        dbMentionEndpoint(binding),
      ].join('|')
    : `${handle}|unavailable`)).join(';');

export const buildDbMentionContextText = (entries: readonly DbMentionContextEntry[]): string => {
  if (entries.length === 0) return '';
  const lines = entries.map(({ handle, binding }) => {
    const token = dbMentionTokenFor(handle);
    if (!binding) return `- ${token}: unavailable in this project`;
    const mode = binding.readonly ? 'Read-only' : 'Read/write';
    return `- ${token}: alias ${dbMentionDisplayAlias(binding)}, endpoint ${dbMentionEndpoint(binding)}, mode ${mode}`;
  });
  return [
    'Referenced database sources in this message:',
    ...lines,
    'When calling dbhub_execute_sql or dbhub_search_objects for a referenced database, pass the matching source argument: use the handle shown after @db: as the source value for that database. Query each referenced source separately; do not merge databases into one query.',
  ].join('\n');
};

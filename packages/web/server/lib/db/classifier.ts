import { isString } from '../shared/guards.js';

export type SqlKind = 'read' | 'write';

const READ_KEYWORDS = new Set([
  'SELECT',
  'SHOW',
  'DESCRIBE',
  'DESC',
  'EXPLAIN',
  'VALUES',
  'TABLE',
  'PRAGMA',
]);

const WORD = /^[A-Z_][A-Z0-9_]*$/;
const DOLLAR_QUOTE_TAG = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

const isWordToken = (token: string | undefined): token is string =>
  token !== undefined && WORD.test(token);

const isIdentifierToken = (token: string | undefined): boolean =>
  isWordToken(token) || token === '<id>' || token === '<lit>';

const skipQuoted = (sql: string, start: number, quote: string): number => {
  let index = start + 1;
  while (index < sql.length) {
    const char = sql[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === quote) {
      if (sql[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return sql.length;
};

interface StatementBuilder {
  statements: string[][];
  tokens: string[];
  push(): void;
}

const scanSegment = (sql: string, builder: StatementBuilder): void => {
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];

    if (char === undefined) break;

    if (char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f' || char === '\v') {
      index += 1;
      continue;
    }

    if (char === '-' && sql[index + 1] === '-') {
      const newline = sql.indexOf('\n', index + 2);
      index = newline === -1 ? sql.length : newline + 1;
      continue;
    }

    if (char === '#') {
      const newline = sql.indexOf('\n', index + 1);
      index = newline === -1 ? sql.length : newline + 1;
      continue;
    }

    if (char === '/' && sql[index + 1] === '*') {
      if (sql[index + 2] === '!') {
        const close = sql.indexOf('*/', index + 3);
        const rawBody = close === -1 ? sql.slice(index + 3) : sql.slice(index + 3, close);
        const body = rawBody.replace(/^\d+/, '');
        scanSegment(body, builder);
        index = close === -1 ? sql.length : close + 2;
        continue;
      }
      const close = sql.indexOf('*/', index + 2);
      index = close === -1 ? sql.length : close + 2;
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      index = skipQuoted(sql, index, char);
      builder.tokens.push(char === '`' ? '<id>' : '<lit>');
      continue;
    }

    if (char === '$') {
      const delimiterMatch = DOLLAR_QUOTE_TAG.exec(sql.slice(index));
      if (delimiterMatch) {
        const delimiter = delimiterMatch[0];
        const contentStart = index + delimiter.length;
        const close = sql.indexOf(delimiter, contentStart);
        index = close === -1 ? sql.length : close + delimiter.length;
        builder.tokens.push('<lit>');
        continue;
      }
    }

    if ((char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z') || char === '_') {
      let end = index + 1;
      while (end < sql.length) {
        const next = sql[end];
        if (
          next !== undefined
          && ((next >= 'A' && next <= 'Z')
            || (next >= 'a' && next <= 'z')
            || (next >= '0' && next <= '9')
            || next === '_')
        ) {
          end += 1;
          continue;
        }
        break;
      }
      builder.tokens.push(sql.slice(index, end).toUpperCase());
      index = end;
      continue;
    }

    if (char === '(' || char === ')' || char === ',') {
      builder.tokens.push(char);
      index += 1;
      continue;
    }

    if (char === ';') {
      builder.push();
      index += 1;
      continue;
    }

    if (char >= '0' && char <= '9') {
      let end = index + 1;
      while (end < sql.length) {
        const next = sql[end];
        if (next !== undefined && ((next >= '0' && next <= '9') || next === '.')) {
          end += 1;
          continue;
        }
        break;
      }
      builder.tokens.push('<num>');
      index = end;
      continue;
    }

    builder.tokens.push('<sym>');
    index += 1;
  }
};

const scanSql = (sql: string): string[][] => {
  const builder: StatementBuilder = {
    statements: [],
    tokens: [],
    push() {
      if (this.tokens.length > 0) {
        this.statements.push(this.tokens);
        this.tokens = [];
      }
    },
  };
  scanSegment(sql, builder);
  builder.push();
  return builder.statements;
};

const skipBalanced = (tokens: readonly string[], openIndex: number): number => {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '(') {
      depth += 1;
      continue;
    }
    if (token === ')') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
};

const classifyWith = (tokens: readonly string[]): SqlKind => {
  let index = 1;
  if (tokens[index] === 'RECURSIVE') index += 1;

  let cteCount = 0;
  while (index < tokens.length) {
    if (!isIdentifierToken(tokens[index])) return 'write';
    index += 1;

    if (tokens[index] === '(') {
      const next = skipBalanced(tokens, index);
      if (next === -1) return 'write';
      index = next;
    }

    if (tokens[index] !== 'AS') return 'write';
    index += 1;

    while (tokens[index] === 'MATERIALIZED' || tokens[index] === 'NOT') {
      index += 1;
    }

    if (tokens[index] !== '(') return 'write';
    const next = skipBalanced(tokens, index);
    if (next === -1) return 'write';
    index = next;
    cteCount += 1;

    if (tokens[index] === ',') {
      index += 1;
      continue;
    }
    break;
  }

  if (cteCount === 0) return 'write';
  const mainToken = tokens[index];
  return mainToken === 'SELECT' ? 'read' : 'write';
};

const classifyStatement = (tokens: readonly string[]): SqlKind => {
  const first = tokens[0];
  if (!isWordToken(first)) return 'write';
  if (READ_KEYWORDS.has(first)) return 'read';
  if (first === 'WITH') return classifyWith(tokens);
  return 'write';
};

export const classifySql = (sql: string): SqlKind => {
  let input: string;
  try {
    input = isString(sql) ? sql : String(sql ?? '');
  } catch {
    return 'write';
  }

  try {
    const statements = scanSql(input);
    for (const tokens of statements) {
      if (classifyStatement(tokens) === 'write') return 'write';
    }
    return 'read';
  } catch {
    return 'write';
  }
};

export const statementKeywords = (sql: string): string[] => {
  try {
    const statements = scanSql(isString(sql) ? sql : '');
    const keywords: string[] = [];
    for (const tokens of statements) {
      const first = tokens.find(isWordToken);
      if (first !== undefined) keywords.push(first);
    }
    return keywords;
  } catch {
    return [];
  }
};

export const sqlSummary = (sql: string, max = 80): string => {
  const limit = Number.isFinite(max) ? Math.floor(max) : 80;
  if (limit <= 0) return '';
  if (!isString(sql) || sql.length === 0) return '';
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) return '';
  if (normalized.length <= limit) return normalized;
  if (limit === 1) return '…';
  let head = normalized.slice(0, limit - 1).trimEnd();
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, Math.max(0, head.length - 1));
  return `${head}…`;
};

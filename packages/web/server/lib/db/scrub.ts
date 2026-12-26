import { asNonEmptyString, isRecord, isString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';

const URL_USERINFO = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/?#]+@/g;

const BOUNDARY_CHARS = '\\w@:/.-';

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim();

export const collapseUrlUserinfo = (text: string): string => {
  if (!isString(text) || text.length === 0) return '';
  return text.replace(URL_USERINFO, '$1****:****@');
};

export const scrubSecrets = (text: string, secrets: readonly string[]): string => {
  let result = collapseUrlUserinfo(text);
  if (!Array.isArray(secrets) || secrets.length === 0) return result;

  const needles = new Set<string>();
  for (const secret of secrets) {
    if (!isString(secret) || secret.length === 0) continue;
    needles.add(secret);
    const encoded = encodeURIComponent(secret);
    if (encoded.length > 0) needles.add(encoded);
  }

  const ordered = Array.from(needles).sort((a, b) => b.length - a.length);
  for (const needle of ordered) {
    const pattern = new RegExp(
      `(?<![${BOUNDARY_CHARS}])${escapeRegExp(needle)}(?![${BOUNDARY_CHARS}])`,
      'g',
    );
    result = result.replace(pattern, '****');
  }
  return result;
};

export const scrubText = (text: string, secrets: readonly string[] = []): string =>
  scrubSecrets(collapseUrlUserinfo(text), secrets);

const MAX_DIAGNOSTIC_TAIL = 600;
const STACK_FRAME_LINE = /^\s*at\s/;
const WRAPPED_FRAME_LEFTOVER = /\.(?:js|mjs|cjs):\d+:\d+\)?\s*$/;

export const diagnosticTail = (text: string, max = MAX_DIAGNOSTIC_TAIL): string => {
  const limit = Number.isFinite(max) ? Math.floor(max) : MAX_DIAGNOSTIC_TAIL;
  if (limit <= 0) return '';
  if (!isString(text) || text.length === 0) return '';

  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .filter((line) => !STACK_FRAME_LINE.test(line) && !WRAPPED_FRAME_LEFTOVER.test(line));

  const kept: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (kept.length === 0 || kept[kept.length - 1] === '') continue;
      kept.push('');
      continue;
    }
    kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();

  const processed = kept.join('\n');
  if (processed.trim() === '') return '';
  if (processed.length <= limit) return processed;

  const budget = limit - 1;
  if (budget <= 0) return '…';

  let start = processed.length - budget;
  if (start > 0 && processed[start - 1] !== '\n') {
    const newline = processed.indexOf('\n', start);
    if (newline !== -1) start = newline + 1;
  }

  let tail = processed.slice(start).replace(/^\n+/, '');
  if (tail.length === 0) tail = processed.slice(processed.length - budget);
  const result = `…${tail}`;
  return result.length <= limit ? result : result.slice(result.length - limit);
};

const MAX_ERROR_SUMMARY = 300;

const trimSummary = (value: string): string => {
  const collapsed = collapse(value);
  if (collapsed.length <= MAX_ERROR_SUMMARY) return collapsed;
  return `…${collapsed.slice(collapsed.length - (MAX_ERROR_SUMMARY - 1))}`;
};

const parseJsonValue = (raw: string): JsonValue | null => {
  try {
    const parsed: JsonValue = JSON.parse(raw);
    return parsed;
  } catch {
    return null;
  }
};

const jsonCauseOf = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  const parsed = parseJsonValue(trimmed);
  if (!isRecord(parsed)) return null;
  for (const key of ['sqlMessage', 'error']) {
    const value = parsed[key];
    if (isString(value) && value.trim().length > 0) return value;
  }
  return null;
};

export const summarizeDbhubError = (raw: string): string => {
  if (!isString(raw) || raw.trim() === '') return '';
  const normalized = raw.replace(/\r\n?/g, '\n').trim();

  const jsonCause = jsonCauseOf(normalized);
  if (jsonCause !== null && jsonCause.trim() !== normalized) {
    const summarized = summarizeDbhubError(jsonCause);
    if (summarized.length > 0) return summarized;
  }

  const jsonSqlMessage = /"sqlMessage"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(normalized);
  if (jsonSqlMessage?.[1]) {
    const parsed = parseJsonValue(jsonSqlMessage[1]);
    const message = asNonEmptyString(parsed);
    if (message !== null) return trimSummary(message);
  }

  const plainSqlMessage = /^[ \t]*sqlMessage\s*[:=]\s*(.+)$/im.exec(normalized);
  if (plainSqlMessage?.[1]) {
    const value = plainSqlMessage[1].trim().replace(/^["']/, '').replace(/["'],?$/, '');
    if (value.length > 0) return trimSummary(value);
  }

  const failedIndex = normalized.search(/Failed to connect/i);
  if (failedIndex !== -1) {
    const rest = normalized.slice(failedIndex);
    const lineEnd = rest.indexOf('\n');
    return trimSummary(lineEnd === -1 ? rest : rest.slice(0, lineEnd));
  }

  for (const line of normalized.split('\n')) {
    const errorPrefix = /\bError:\s*(.+)$/.exec(line.trim());
    if (errorPrefix?.[1] && errorPrefix[1].trim().length > 0) {
      return trimSummary(errorPrefix[1]);
    }
  }

  return trimSummary(normalized);
};

export const scrubDbhubOutput = (text: string, secrets: readonly string[]): string =>
  diagnosticTail(scrubText(text, secrets));

import { isString } from '../shared/guards.js';

export const normalizeNewlines = (value: string): string => value.replace(/\r\n?/g, '\n');

export const isFilled = (value: string | null | undefined): value is string => isString(value) && value.trim().length > 0;

const escapeInline = (line: string): string => line
  .replace(/\\/g, '\\\\')
  .replace(/`/g, '\\`')
  .replace(/\*/g, '\\*')
  .replace(/_/g, '\\_')
  .replace(/\[/g, '\\[')
  .replace(/\]/g, '\\]')
  .replace(/\(/g, '\\(')
  .replace(/\)/g, '\\)')
  .replace(/!/g, '\\!')
  .replace(/</g, '\\<')
  .replace(/>/g, '\\>')
  .replace(/\|/g, '\\|')
  .replace(/&/g, '\\&');

const escapeLeadingMarker = (line: string): string => {
  const heading = line.replace(/^(\s*)(#{1,6})(?=\s|$)/, (_, prefix: string, hashes: string) => (
    `${prefix}${hashes.split('').map(() => '\\#').join('')}`
  ));
  const bullet = heading.replace(/^(\s*)-(?=\s|$)/, '$1\\-');
  return bullet.replace(/^(\s*)(\d+)([.)])(?=\s|$)/, (_, prefix: string, digits: string, marker: string) => (
    `${prefix}${digits}\\${marker}`
  ));
};

export function escapeMarkdownCell(text: string | null | undefined): string {
  return normalizeNewlines(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
}

export function escapeMarkdownText(text: string | null | undefined): string {
  return normalizeNewlines(text ?? '')
    .split('\n')
    .map((line) => escapeLeadingMarker(escapeInline(line)))
    .join('  \n');
}

export function fencedText(text: string | null | undefined): string {
  const value = normalizeNewlines(text ?? '');
  const runs = value.match(/`+/g) ?? [];
  const longest = runs.reduce((length, run) => Math.max(length, run.length), 0);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${value}\n${fence}`;
}

export const tableCell = (value: string | number | null | undefined): string => escapeMarkdownCell(value === null || value === undefined ? '' : String(value));

export const pushLabeled = (lines: string[], label: string, value: string | null | undefined): void => {
  if (!isFilled(value)) return;
  lines.push(`- ${label}：${escapeMarkdownText(value)}`);
};

export const multilineList = (lines: string[], prefix: string, value: string | null | undefined): void => {
  const raw = normalizeNewlines(value ?? '');
  if (!raw.includes('\n')) {
    lines.push(`${prefix} ${escapeMarkdownText(raw)}`);
    return;
  }
  lines.push(prefix);
  for (const line of fencedText(raw).split('\n')) lines.push(`  ${line}`);
};

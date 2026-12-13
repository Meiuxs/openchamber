import type { ProjectFileSearchHit } from '@/lib/opencode/client';

export type MentionFileHit = ProjectFileSearchHit & { kind: 'file' | 'directory' };

type MentionFileRowInput = ProjectFileSearchHit & { kind?: 'file' | 'directory' };

const MENTION_ROOT_ROW_LIMIT = 20;

const EXCLUDED_DIRECTORY_NAMES = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.turbo', '.cache', 'coverage', 'tmp', 'logs',
]);

type DirectoryEntry = { name: string; path: string; isDirectory: boolean };

const normalizeSlashes = (value: string): string => value.replace(/\\/g, '/');

const relativePathOf = (entry: DirectoryEntry, normalizedRoot: string): string => {
  const normalizedPath = normalizeSlashes(entry.path);
  return normalizedPath.startsWith(`${normalizedRoot}/`)
    ? normalizedPath.slice(normalizedRoot.length + 1)
    : entry.name;
};

export function mentionRootRows(
  entries: readonly DirectoryEntry[],
  options: { projectRoot: string; showHidden: boolean; limit?: number },
): MentionFileHit[] {
  const normalizedRoot = normalizeSlashes(options.projectRoot).replace(/\/+$/, '');
  const limit = options.limit ?? MENTION_ROOT_ROW_LIMIT;
  const rows = entries.flatMap<MentionFileHit>((entry) => {
    if (!entry.name || (!options.showHidden && entry.name.startsWith('.'))) return [];
    if (entry.isDirectory && EXCLUDED_DIRECTORY_NAMES.has(entry.name.toLowerCase())) return [];
    const relativePath = relativePathOf(entry, normalizedRoot);
    const name = relativePath.split('/').filter(Boolean).pop() ?? entry.name;
    return [{
      name,
      path: `${normalizedRoot}/${relativePath}`,
      relativePath,
      extension: name.includes('.') ? name.split('.').pop()?.toLowerCase() : undefined,
      kind: entry.isDirectory ? 'directory' : 'file',
    }];
  });

  rows.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return rows.slice(0, limit);
}

export function mergeMentionFileRows({
  recentFiles,
  results,
  rootRows,
}: {
  recentFiles: readonly MentionFileRowInput[];
  results: readonly MentionFileRowInput[];
  rootRows: readonly MentionFileRowInput[];
}): MentionFileHit[] {
  const seen = new Set<string>();
  const merged: MentionFileHit[] = [];
  const push = (rows: readonly MentionFileRowInput[]) => {
    for (const row of rows) {
      if (seen.has(row.path)) continue;
      seen.add(row.path);
      merged.push({ ...row, kind: row.kind ?? 'file' });
    }
  };

  push(rootRows.filter((row) => row.kind === 'directory'));
  push(recentFiles);
  push(rootRows.filter((row) => row.kind === 'file'));
  push(results);
  return merged;
}

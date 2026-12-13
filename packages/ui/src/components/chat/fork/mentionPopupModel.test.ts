import { describe, expect, test } from 'bun:test';

import { mentionRootRows, mergeMentionFileRows, type MentionFileHit } from './mentionPopupModel';

const directory = '/repo';

const entry = (name: string, isDirectory = false) => ({
  name,
  path: `${directory}/${name}`,
  isDirectory,
});

const rootRow = (name: string, kind: 'file' | 'directory'): MentionFileHit => ({
  name,
  path: `${directory}/${name}`,
  relativePath: name,
  extension: name.includes('.') ? name.split('.').pop() : undefined,
  kind,
});

describe('mentionRootRows', () => {
  test('lists directories before files, each group by name', () => {
    const rows = mentionRootRows(
      [entry('zeta.md'), entry('packages', true), entry('alpha.ts'), entry('docs', true)],
      { projectRoot: directory, showHidden: false },
    );
    expect(rows.map((row) => row.kind)).toEqual(['directory', 'directory', 'file', 'file']);
    expect(rows.map((row) => row.name)).toEqual(['docs', 'packages', 'alpha.ts', 'zeta.md']);
  });

  test('drops hidden entries unless they are shown', () => {
    const entries = [entry('.env'), entry('src', true)];
    expect(mentionRootRows(entries, { projectRoot: directory, showHidden: false }).map((row) => row.name)).toEqual(['src']);
    expect(mentionRootRows(entries, { projectRoot: directory, showHidden: true }).map((row) => row.name)).toEqual(['src', '.env']);
  });

  test('drops the directories file search excludes', () => {
    const rows = mentionRootRows(
      [entry('node_modules', true), entry('dist', true), entry('src', true), entry('dist.md')],
      { projectRoot: directory, showHidden: false },
    );
    expect(rows.map((row) => row.name)).toEqual(['src', 'dist.md']);
  });

  test('keeps a relative path and a normalized absolute path for a Windows root', () => {
    const rows = mentionRootRows(
      [{ name: 'docs', path: 'C:\\repo\\docs', isDirectory: true }],
      { projectRoot: 'C:\\repo', showHidden: false },
    );
    expect(rows[0]?.path).toBe('C:/repo/docs');
    expect(rows[0]?.relativePath).toBe('docs');
  });

  test('stops at the row limit after ordering', () => {
    const entries = Array.from({ length: 30 }, (_, index) => entry(`file-${String(index).padStart(2, '0')}.md`));
    const rows = mentionRootRows(entries, { projectRoot: directory, showHidden: false, limit: 20 });
    expect(rows).toHaveLength(20);
    expect(rows[0]?.name).toBe('file-00.md');
  });
});

describe('mergeMentionFileRows', () => {
  const recent = rootRow('recent.md', 'file');
  const result = rootRow('found.md', 'file');

  test('without root rows keeps the recent files before the search results', () => {
    expect(mergeMentionFileRows({ recentFiles: [recent], results: [result], rootRows: [] })).toEqual([recent, result]);
  });

  test('with root rows puts directories first, then recent files, then root files, then results', () => {
    const folder = rootRow('docs', 'directory');
    const rootFile = rootRow('README.md', 'file');
    const merged = mergeMentionFileRows({
      recentFiles: [recent],
      results: [result],
      rootRows: [folder, rootFile],
    });
    expect(merged.map((row) => row.path)).toEqual([folder.path, recent.path, rootFile.path, result.path]);
  });

  test('a path shown once wins for the group it appears in first', () => {
    const merged = mergeMentionFileRows({
      recentFiles: [recent],
      results: [recent, result],
      rootRows: [rootRow('recent.md', 'file')],
    });
    expect(merged.map((row) => row.path)).toEqual([recent.path, result.path]);
  });
});

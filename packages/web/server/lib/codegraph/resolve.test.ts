import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveCodeGraphProject } from './resolve.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

type Tree = { [name: string]: 'dir' | 'file' | Tree };

const materialize = async (root: string, tree: Tree) => {
  for (const [name, value] of Object.entries(tree)) {
    const target = path.join(root, name);
    if (value === 'dir') {
      await fs.mkdir(target, { recursive: true });
      if (name === '.codegraph') await fs.writeFile(path.join(target, 'codegraph.db'), '');
    } else if (value === 'file') {
      await fs.writeFile(target, '');
    } else {
      await fs.mkdir(target, { recursive: true });
      await materialize(target, value);
    }
  }
};

const createFixture = async (tree: Tree) => {
  const created = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-resolve-'));
  temporaryDirectories.push(created);
  await materialize(created, tree);
  return await fs.realpath(created);
};

describe('resolveCodeGraphProject', () => {
  it('uses the nearest index above the directory', async () => {
    const root = await createFixture({ repo: { '.codegraph': 'dir', 'a': { 'b': 'dir' } } });
    expect(await resolveCodeGraphProject(path.join(root, 'repo', 'a', 'b'), { stopAt: root })).toEqual({
      kind: 'indexed',
      root: path.join(root, 'repo'),
      viaSubScan: false,
      source: 'ancestor',
    });
  });

  it('reports a direct index when the opened directory itself is indexed', async () => {
    const root = await createFixture({ repo: { '.codegraph': 'dir' } });
    expect(await resolveCodeGraphProject(path.join(root, 'repo'), { stopAt: root })).toEqual({
      kind: 'indexed',
      root: path.join(root, 'repo'),
      viaSubScan: false,
      source: 'direct',
    });
  });

  it('adopts a single indexed subproject in a git workspace', async () => {
    const root = await createFixture({ ws: { '.git': 'dir', api: { '.codegraph': 'dir' } } });
    expect(await resolveCodeGraphProject(path.join(root, 'ws'), { stopAt: root })).toEqual({
      kind: 'indexed',
      root: path.join(root, 'ws', 'api'),
      viaSubScan: true,
      source: 'subproject',
    });
  });

  it('returns candidates when several subprojects are indexed', async () => {
    const root = await createFixture({
      ws: { '.git': 'dir', api: { '.codegraph': 'dir' }, web: { '.codegraph': 'dir' } },
    });
    const result = await resolveCodeGraphProject(path.join(root, 'ws'), { stopAt: root });
    expect(result.kind).toBe('candidates');
    if (result.kind !== 'candidates') throw new Error('expected candidates');
    expect(result.candidates.map((candidate) => candidate.relativePath).sort()).toEqual(['api', 'web']);
    expect(result.candidates.every((candidate) => candidate.reason === 'indexed')).toBe(true);
  });

  it('marks indexed subdirectories in a non-git folder alongside manifest candidates', async () => {
    const root = await createFixture({
      plain: {
        api: { 'package.json': 'file' },
        web: { 'go.mod': 'file' },
        nested: { deeper: { 'package.json': 'file' } },
        already: { '.codegraph': 'dir' },
      },
    });
    const result = await resolveCodeGraphProject(path.join(root, 'plain'), { stopAt: root });
    expect(result.kind).toBe('candidates');
    if (result.kind !== 'candidates') throw new Error('expected candidates');
    expect(result.candidates.map((candidate) => `${candidate.relativePath}:${candidate.reason}`).sort())
      .toEqual(['already:indexed', 'api:manifest', 'web:manifest']);
  });

  it('ignores a database marked as an incomplete build', async () => {
    const root = await createFixture({ repo: { '.codegraph': 'dir' } });
    await fs.writeFile(path.join(root, 'repo', '.codegraph', '.openchamber-incomplete'), 'started');
    expect(await resolveCodeGraphProject(path.join(root, 'repo'), { stopAt: root })).toEqual({
      kind: 'empty',
      base: path.join(root, 'repo'),
      eligible: false,
    });
  });

  it('does not use an index above the enclosing git repository', async () => {
    const root = await createFixture({ outer: { '.codegraph': 'dir', inner: { '.git': 'dir', src: 'dir' } } });
    expect(await resolveCodeGraphProject(path.join(root, 'outer', 'inner', 'src'))).toEqual({
      kind: 'empty',
      base: path.join(root, 'outer', 'inner', 'src'),
      eligible: false,
    });
  });

  it('honors a valid CODEGRAPH_DIR override and ignores invalid ones', async () => {
    const root = await createFixture({ repo: { '.codegraph-custom': { 'codegraph.db': 'file' } } });
    const previous = process.env.CODEGRAPH_DIR;
    try {
      process.env.CODEGRAPH_DIR = '.codegraph-custom';
      expect(await resolveCodeGraphProject(path.join(root, 'repo'), { stopAt: root })).toMatchObject({
        kind: 'indexed',
        root: path.join(root, 'repo'),
      });
      process.env.CODEGRAPH_DIR = '../escape';
      expect(await resolveCodeGraphProject(path.join(root, 'repo'), { stopAt: root })).toMatchObject({
        kind: 'empty',
        eligible: false,
      });
    } finally {
      if (previous === undefined) delete process.env.CODEGRAPH_DIR;
      else process.env.CODEGRAPH_DIR = previous;
    }
  });

  it('returns empty for a plain folder with no candidates', async () => {
    const root = await createFixture({ plain: { 'dir': 'dir' } });
    expect(await resolveCodeGraphProject(path.join(root, 'plain'), { stopAt: root })).toEqual({
      kind: 'empty',
      base: path.join(root, 'plain'),
      eligible: false,
    });
  });

  it('returns empty for a git workspace with no indexed subprojects', async () => {
    const root = await createFixture({ ws: { '.git': 'dir', api: { 'package.json': 'file' } } });
    expect(await resolveCodeGraphProject(path.join(root, 'ws'), { stopAt: root })).toEqual({
      kind: 'empty',
      base: path.join(root, 'ws'),
      eligible: true,
    });
  });

  it('does not descend into skipped directories or past depth 4', async () => {
    const root = await createFixture({
      ws: {
        '.git': 'dir',
        node_modules: { pkg: { '.codegraph': 'dir' } },
        a: { b: { c: { d: { e: { '.codegraph': 'dir' } } } } },
      },
    });
    expect(await resolveCodeGraphProject(path.join(root, 'ws'), { stopAt: root })).toEqual({
      kind: 'empty',
      base: path.join(root, 'ws'),
      eligible: true,
    });
  });

  it('refuses a filesystem root and the home directory', async () => {
    const root = await createFixture({});
    expect(await resolveCodeGraphProject(path.parse(root).root)).toEqual({
      kind: 'refused',
      base: path.parse(root).root,
      reason: 'filesystem-root',
    });
    expect(await resolveCodeGraphProject(os.homedir())).toEqual({
      kind: 'refused',
      base: await fs.realpath(os.homedir()),
      reason: 'home',
    });
  });

  it('does not treat the CodeGraph data directory as a project index', async () => {
    const root = await createFixture({ home: { '.codegraph': 'dir', work: { '.git': 'dir', api: { 'package.json': 'file' } } } });
    await fs.rm(path.join(root, 'home', '.codegraph', 'codegraph.db'));
    const result = await resolveCodeGraphProject(path.join(root, 'home', 'work'), { stopAt: root });
    expect(result).toEqual({ kind: 'empty', base: await fs.realpath(path.join(root, 'home', 'work')), eligible: true });
  });

  it('does not let a machine-wide index leak in past the search boundary', async () => {
    const root = await createFixture({ '.codegraph': 'dir', project: { 'package.json': 'file' } });
    expect(await resolveCodeGraphProject(path.join(root, 'project'), { stopAt: path.join(root, 'project') })).toEqual({
      kind: 'empty',
      base: path.join(root, 'project'),
      eligible: true,
    });
  });
});

import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { codegraphInstructionText, createCodeGraphInstructions, INSTRUCTIONS_MAX, withCodeGraphInstruction } from './instructions.js';
import type { CodeGraphResolution } from './contracts.js';

const DIRECTORY = path.resolve('/repo');

const resolveTo = (resolution: CodeGraphResolution) => async () => resolution;

describe('codegraphInstructionText', () => {
  it('lists the candidate absolute paths and the projectPath hint', async () => {
    const api = path.join(DIRECTORY, 'api');
    const web = path.join(DIRECTORY, 'web');
    const text = await codegraphInstructionText(DIRECTORY, resolveTo({
      kind: 'candidates',
      base: DIRECTORY,
      candidates: [
        { path: api, relativePath: 'api', reason: 'indexed' },
        { path: web, relativePath: 'web', reason: 'indexed' },
      ],
    }));

    expect(text).toContain(`- ${api}`);
    expect(text).toContain(`- ${web}`);
    expect(text).toContain('projectPath');
  });

  it('names the real index root adopted from a subproject scan', async () => {
    const root = path.join(DIRECTORY, 'api');
    const text = await codegraphInstructionText(DIRECTORY, resolveTo({ kind: 'indexed', root, viaSubScan: true, source: 'subproject' }));

    expect(text).toContain(root);
    expect(text).toContain('projectPath');
  });

  it('stays silent when the directory itself is indexed', async () => {
    expect(await codegraphInstructionText(DIRECTORY, resolveTo({
      kind: 'indexed',
      root: DIRECTORY,
      viaSubScan: false,
      source: 'direct',
    }))).toBe('');
  });

  it('stays silent when the project is refused or empty', async () => {
    expect(await codegraphInstructionText(DIRECTORY, resolveTo({ kind: 'refused', base: DIRECTORY, reason: 'home' }))).toBe('');
    expect(await codegraphInstructionText(DIRECTORY, resolveTo({ kind: 'empty', base: DIRECTORY, eligible: true }))).toBe('');
  });

  it('stays silent when the resolver throws', async () => {
    const failing = async (): Promise<CodeGraphResolution> => {
      throw new Error('scan failed');
    };
    expect(await codegraphInstructionText(DIRECTORY, failing)).toBe('');
  });

  it('bounds the text to the instruction limit', async () => {
    const candidates = Array.from({ length: 400 }, (_, index) => ({
      path: path.join(DIRECTORY, `package-${index}`),
      relativePath: `packages/a-rather-long-package-name-${index}`,
      reason: 'indexed' as const,
    }));
    const text = await codegraphInstructionText(DIRECTORY, resolveTo({ kind: 'candidates', base: DIRECTORY, candidates }));

    expect(text.length).toBeLessThanOrEqual(INSTRUCTIONS_MAX);
    expect(text.length).toBeGreaterThan(1000);
    expect(text).toContain('projectPath');
    expect(text).toContain('…');
  });
});

describe('createCodeGraphInstructions', () => {
  it('scans once for repeated calls inside the cache window', async () => {
    let scans = 0;
    const instructions = createCodeGraphInstructions({
      resolve: async () => {
        scans += 1;
        return { kind: 'indexed', root: DIRECTORY, viaSubScan: false, source: 'direct' };
      },
    });

    await instructions.text(DIRECTORY);
    await instructions.text(DIRECTORY);
    await instructions.text(DIRECTORY);

    expect(scans).toBe(1);
  });

  it('scans again once the cache window has passed', async () => {
    let scans = 0;
    const instructions = createCodeGraphInstructions({
      ttlMs: 0,
      resolve: async () => {
        scans += 1;
        return { kind: 'indexed', root: DIRECTORY, viaSubScan: false, source: 'direct' };
      },
    });

    await instructions.text(DIRECTORY);
    await instructions.text(DIRECTORY);

    expect(scans).toBe(2);
  });

  it('keeps a separate entry per directory', async () => {
    let scans = 0;
    const instructions = createCodeGraphInstructions({
      resolve: async () => {
        scans += 1;
        return { kind: 'indexed', root: DIRECTORY, viaSubScan: false, source: 'direct' };
      },
    });

    await instructions.text(DIRECTORY);
    await instructions.text(path.join(DIRECTORY, 'other'));

    expect(scans).toBe(2);
  });
});

describe('withCodeGraphInstruction', () => {
  it('appends one entry when the extension has no instruction yet', () => {
    const base = [{ guestId: 'other-extension', text: 'Existing text' }];
    expect(withCodeGraphInstruction(base, 'openchamber-builtin-codegraph', 'CodeGraph text')).toEqual([
      { guestId: 'other-extension', text: 'Existing text' },
      { guestId: 'openchamber-builtin-codegraph', text: 'CodeGraph text' },
    ]);
  });

  it('merges into the existing entry instead of adding a duplicate', () => {
    const base = [{ guestId: 'openchamber-builtin-codegraph', text: 'User text' }];
    expect(withCodeGraphInstruction(base, 'openchamber-builtin-codegraph', 'CodeGraph text')).toEqual([
      { guestId: 'openchamber-builtin-codegraph', text: 'User text\n\nCodeGraph text' },
    ]);
  });
});

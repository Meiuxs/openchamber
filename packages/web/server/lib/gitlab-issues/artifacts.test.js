import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveArtifactsRoot } from './artifacts.js';

describe('resolveArtifactsRoot', () => {
  it('defaults to the artifacts directory under the data directory', () => {
    expect(resolveArtifactsRoot({ dataDirectory: '/data/openchamber' }))
      .toBe(path.join('/data/openchamber', 'artifacts'));
  });

  it('uses an absolute configured directory and ignores the data directory', () => {
    expect(resolveArtifactsRoot({ configured: '  D:/artifacts  ', dataDirectory: 'D:/data' }))
      .toBe(path.resolve('D:/artifacts'));
  });

  it('resolves a relative configured directory against the data directory, not the process cwd', () => {
    expect(resolveArtifactsRoot({ configured: 'shared/artifacts', dataDirectory: 'D:/data' }))
      .toBe(path.resolve('D:/data', 'shared/artifacts'));
  });

  it('expands a home-relative configured directory', () => {
    expect(resolveArtifactsRoot({ configured: '~/artifacts' })).toBe(path.join(os.homedir(), 'artifacts'));
    expect(resolveArtifactsRoot({ configured: '~' })).toBe(os.homedir());
  });

  it('returns null without a configured root or data directory', () => {
    expect(resolveArtifactsRoot({})).toBeNull();
    expect(resolveArtifactsRoot({ configured: '   ', dataDirectory: null })).toBeNull();
  });
});

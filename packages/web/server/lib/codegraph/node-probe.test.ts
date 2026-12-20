import { describe, expect, it, vi } from 'vitest';

import { createNodeVersionProbe } from './node-probe.js';

describe('createNodeVersionProbe', () => {
  it('answers for the host binary without spawning a process', () => {
    const run = vi.fn();
    const probe = createNodeVersionProbe({ execPath: '/usr/bin/node', hostVersion: '24.19.0', run });

    expect(probe('/usr/bin/node', {})).toBe('24.19.0');
    expect(run).not.toHaveBeenCalled();
  });

  it('asks another binary for its version', () => {
    const run = vi.fn(() => ' 22.11.0\n');
    const probe = createNodeVersionProbe({ execPath: '/usr/bin/node', hostVersion: '24.19.0', run });

    expect(probe('/opt/node22/bin/node', { PATH: '/opt/node22/bin' })).toBe('22.11.0');
    expect(run).toHaveBeenCalledWith('/opt/node22/bin/node', ['-p', 'process.versions.node'], expect.objectContaining({ timeout: 5_000, windowsHide: true }));
  });

  it('reports no version when the binary cannot be probed', () => {
    const probe = createNodeVersionProbe({
      execPath: '/usr/bin/node',
      hostVersion: '24.19.0',
      run: () => { throw new Error('missing'); },
    });

    expect(probe('/missing/node', {})).toBeNull();
  });
});

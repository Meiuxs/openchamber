import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  configureWorktreeLocationSettings,
  resolveOpenChamberWorktreeRoot,
  resolveWorktreeLocationRoot,
} from './worktree-location.js';

afterEach(() => {
  configureWorktreeLocationSettings({ readSettings: () => ({}) });
});

describe('OpenChamber worktree location', () => {
  it('leaves the default untouched when no folder is configured', () => {
    expect(resolveWorktreeLocationRoot({
      primaryWorktree: '/repos/project',
      worktreeDirectory: '   ',
      homeDirectory: '/home/user',
    })).toBeNull();
  });

  it('resolves a relative folder inside the repository without a repository subfolder', () => {
    expect(resolveWorktreeLocationRoot({
      primaryWorktree: '/repos/project',
      worktreeDirectory: '.worktrees',
      worktreePerProjectFolder: false,
      homeDirectory: '/home/user',
    })).toBe(path.resolve('/repos/project', '.worktrees'));
  });

  it('adds a repository subfolder under an absolute shared folder by default', () => {
    expect(resolveWorktreeLocationRoot({
      primaryWorktree: '/repos/project',
      worktreeDirectory: '/shared/worktrees',
      homeDirectory: '/home/user',
    })).toBe(path.resolve('/shared/worktrees/project'));
  });

  it('keeps an absolute shared folder directly when the subfolder option is off', () => {
    expect(resolveWorktreeLocationRoot({
      primaryWorktree: '/repos/project',
      worktreeDirectory: '/shared/worktrees',
      worktreePerProjectFolder: false,
      homeDirectory: '/home/user',
    })).toBe(path.resolve('/shared/worktrees'));
  });

  it('expands a home-relative folder and treats it as a shared folder', () => {
    expect(resolveWorktreeLocationRoot({
      primaryWorktree: '/repos/project',
      worktreeDirectory: '~/trees',
      worktreePerProjectFolder: false,
      homeDirectory: '/home/user',
    })).toBe(path.resolve('/home/user/trees'));
    expect(resolveWorktreeLocationRoot({
      primaryWorktree: '/repos/project',
      worktreeDirectory: '~',
      homeDirectory: '/home/user',
    })).toBe(path.resolve('/home/user/project'));
  });

  it('reads the configured settings reader', async () => {
    configureWorktreeLocationSettings({
      readSettings: () => ({ worktreeDirectory: '/shared/worktrees', worktreePerProjectFolder: false }),
    });
    await expect(resolveOpenChamberWorktreeRoot({ primaryWorktree: '/repos/project' }))
      .resolves.toBe(path.resolve('/shared/worktrees'));
  });

  it('propagates settings read failures instead of falling back silently', async () => {
    configureWorktreeLocationSettings({
      readSettings: () => { throw new Error('settings unreadable'); },
    });
    await expect(resolveOpenChamberWorktreeRoot({ primaryWorktree: '/repos/project' }))
      .rejects.toThrow('settings unreadable');
  });
});

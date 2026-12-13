import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DIFF_REPORT_NAME, MAX_DIFF_REPORT_BYTES, clearDiffReport, collectDiffReport } from './report.js';

const dirs = [];

const tempDir = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitlab-report-'));
  dirs.push(dir);
  return dir;
};

const writeReport = async (worktree, body) => {
  await fs.mkdir(path.join(worktree, '.oil-diff'), { recursive: true });
  await fs.writeFile(path.join(worktree, '.oil-diff', 'index.html'), body);
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('diff report collection', () => {
  it('copies a generated report into the attachments directory', async () => {
    const worktree = await tempDir();
    const attachments = path.join(worktree, 'issue-17.attachments');
    await writeReport(worktree, '<!doctype html><title>report</title>');

    const report = await collectDiffReport({ worktreePath: worktree, attachmentsDirectory: attachments });

    expect(report).not.toBeNull();
    expect(report.name).toBe(DIFF_REPORT_NAME);
    expect(report.content.toString()).toContain('<title>report</title>');
    expect(await fs.readFile(path.join(attachments, DIFF_REPORT_NAME), 'utf8')).toBe(report.content.toString());
    // The atomic write leaves no temporary file behind.
    const leftovers = (await fs.readdir(attachments)).filter((name) => name.includes('.tmp-'));
    expect(leftovers).toEqual([]);
  });

  it('returns null when the worktree or the attachments directory is unknown', async () => {
    const worktree = await tempDir();
    await writeReport(worktree, '<html></html>');
    expect(await collectDiffReport({ worktreePath: null, attachmentsDirectory: worktree })).toBeNull();
    expect(await collectDiffReport({ worktreePath: worktree, attachmentsDirectory: '' })).toBeNull();
  });

  it('returns null when the skill wrote no report', async () => {
    const worktree = await tempDir();
    const report = await collectDiffReport({
      worktreePath: worktree, attachmentsDirectory: path.join(worktree, 'issue-17.attachments'),
    });
    expect(report).toBeNull();
  });

  it('refuses an entry that is not a regular file', async () => {
    const worktree = await tempDir();
    // A directory where the file should be must not be copied through.
    await fs.mkdir(path.join(worktree, '.oil-diff', 'index.html'), { recursive: true });
    const report = await collectDiffReport({
      worktreePath: worktree, attachmentsDirectory: path.join(worktree, 'issue-17.attachments'),
    });
    expect(report).toBeNull();
  });

  it('refuses a report above the size cap', async () => {
    const worktree = await tempDir();
    await writeReport(worktree, Buffer.alloc(MAX_DIFF_REPORT_BYTES + 1, 0x20));
    const attachments = path.join(worktree, 'issue-17.attachments');

    const report = await collectDiffReport({ worktreePath: worktree, attachmentsDirectory: attachments });

    expect(report).toBeNull();
    await expect(fs.access(path.join(attachments, DIFF_REPORT_NAME))).rejects.toThrow();
  });

  it('clears a page left by an earlier round before the next report session', async () => {
    const worktree = await tempDir();
    await writeReport(worktree, '<html>old round</html>');

    await clearDiffReport(worktree);
    await expect(fs.access(path.join(worktree, '.oil-diff', 'index.html'))).rejects.toThrow();
    // Clearing an absent page is not an error.
    await expect(clearDiffReport(worktree)).resolves.toBeUndefined();
  });
});

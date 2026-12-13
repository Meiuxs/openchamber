import fs from 'node:fs/promises';
import path from 'node:path';

export const DIFF_REPORT_NAME = 'diff-report.html';
export const MAX_DIFF_REPORT_BYTES = 8 * 1024 * 1024;

export interface CollectedDiffReport {
  name: string;
  size: number;
  content: Buffer;
}

export interface CollectDiffReportInput {
  worktreePath: string | null | undefined;
  attachmentsDirectory: string | null | undefined;
}

const sourcePathOf = (worktreePath: string) => path.join(worktreePath, '.oil-diff', 'index.html');

export async function clearDiffReport(worktreePath: string | null | undefined): Promise<void> {
  if (!worktreePath) return;
  await fs.rm(sourcePathOf(worktreePath), { force: true });
}

export async function collectDiffReport(input: CollectDiffReportInput): Promise<CollectedDiffReport | null> {
  if (!input.worktreePath || !input.attachmentsDirectory) return null;
  const source = sourcePathOf(input.worktreePath);
  let stat;
  try {
    stat = await fs.lstat(source);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_DIFF_REPORT_BYTES) return null;
  let content: Buffer;
  try {
    content = await fs.readFile(source);
  } catch {
    return null;
  }
  if (content.length === 0 || content.length > MAX_DIFF_REPORT_BYTES) return null;
  await fs.mkdir(input.attachmentsDirectory, { recursive: true });
  const target = path.join(input.attachmentsDirectory, DIFF_REPORT_NAME);
  const temporary = `${target}.tmp-${process.pid}`;
  await fs.writeFile(temporary, content);
  await fs.rename(temporary, target);
  return { name: DIFF_REPORT_NAME, size: content.length, content };
}

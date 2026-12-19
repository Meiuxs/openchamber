import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export async function resolveActiveRebaseHead<Git>(
  repoRoot: string,
  git: Git,
  resolveInternalPath: (repoRoot: string, git: Git, gitPath: string) => Promise<string>,
): Promise<string | null> {
  const [rebaseMergeDir, rebaseApplyDir] = await Promise.all([
    resolveInternalPath(repoRoot, git, 'rebase-merge').catch(() => ''),
    resolveInternalPath(repoRoot, git, 'rebase-apply').catch(() => ''),
  ]);
  const activeRebaseDir = [rebaseMergeDir, rebaseApplyDir].find((dir) => dir && fs.existsSync(dir));
  if (!activeRebaseDir) return null;
  const stoppedSha = await fsp.readFile(path.join(activeRebaseDir, 'stopped-sha'), 'utf8')
    .catch(() => fsp.readFile(path.join(activeRebaseDir, 'original-commit'), 'utf8'))
    .catch(() => '');
  return stoppedSha.trim();
}

export type StashFileRead = (args: string[]) => Promise<string | null>;

const readNames = async (read: StashFileRead, args: string[]): Promise<string[]> => {
  try {
    const output = await read(args);
    return String(output ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
};

const stashFileCount = async (read: StashFileRead, ref: string): Promise<number> => {
  const tracked = await readNames(read, ['stash', 'show', '--name-only', ref]);
  const untracked = await readNames(read, ['ls-tree', '-r', '--name-only', `${ref}^3`]);
  return new Set([...tracked, ...untracked]).size;
};

export const stashFileCounts = async (read: StashFileRead, refs: readonly unknown[]): Promise<Record<string, number>> => {
  const uniqueRefs = Array.from(new Set(refs.map((ref) => String(ref || '').trim()).filter(Boolean)));
  const counts: Record<string, number> = {};
  const concurrency = 4;
  let cursor = 0;

  const worker = async () => {
    while (cursor < uniqueRefs.length) {
      const ref = uniqueRefs[cursor++];
      if (!ref) continue;
      counts[ref] = await stashFileCount(read, ref);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueRefs.length) }, () => worker()));
  return counts;
};

import { readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const FILE_NAME = 'dbhub-session-selections.json';

const selectionFileSchema = z.object({
  version: z.literal(1),
  selections: z.record(z.string(), z.string()),
});

export const dbhubDataDirOf = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'openchamber');
};

const selectionsPathOf = (dataDir: string): string => path.join(dataDir, FILE_NAME);

const emptyFile = (): z.infer<typeof selectionFileSchema> => ({ version: 1, selections: {} });

const readFileSafe = async (dataDir: string): Promise<z.infer<typeof selectionFileSchema>> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(selectionsPathOf(dataDir), 'utf8'));
    const result = selectionFileSchema.safeParse(parsed);
    if (!result.success) return emptyFile();
    const selections: Record<string, string> = {};
    for (const [key, value] of Object.entries(result.data.selections)) {
      if (key.trim() && value.trim()) selections[key] = value;
    }
    return { version: 1, selections };
  } catch {
    return emptyFile();
  }
};

export const readSessionSelection = async (dataDir: string, sessionId: string): Promise<string | null> => {
  if (!sessionId) return null;
  const file = await readFileSafe(dataDir);
  return file.selections[sessionId] ?? null;
};

export const writeSessionSelection = async (dataDir: string, sessionId: string, bindingId: string | null): Promise<void> => {
  if (!sessionId) return;
  const file = await readFileSafe(dataDir);
  if (bindingId) file.selections[sessionId] = bindingId;
  else delete file.selections[sessionId];
  const target = selectionsPathOf(dataDir);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(temp, target);
};

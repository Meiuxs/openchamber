import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import type { CodeGraphDecision } from './contracts.js';

export type CodeGraphDecisionStore = {
  read(directory: string): CodeGraphDecision | null;
  write(directory: string, decision: CodeGraphDecision): void;
  clear(directory: string): void;
};

const decisionSchema = z.enum(['indexed', 'skipped', 'dismissed']);

const storeDocumentSchema = z.object({
  version: z.literal(1),
  projects: z.record(z.string(), z.object({ decision: decisionSchema, updatedAt: z.string() })),
});

type StoreDocument = z.infer<typeof storeDocumentSchema>;

const EMPTY_DOCUMENT = (): StoreDocument => ({ version: 1, projects: {} });

export const createCodeGraphDecisionStore = (storePath: string): CodeGraphDecisionStore => {
  const readDocument = (): StoreDocument => {
    try {
      const parsed = storeDocumentSchema.safeParse(JSON.parse(fs.readFileSync(storePath, 'utf8')));
      return parsed.success ? parsed.data : EMPTY_DOCUMENT();
    } catch {
      return EMPTY_DOCUMENT();
    }
  };

  const save = (document: StoreDocument) => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const temporary = `${storePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, storePath);
  };

  return {
    read: (directory) => readDocument().projects[directory]?.decision ?? null,
    write: (directory, decision) => {
      const document = readDocument();
      document.projects[directory] = { decision, updatedAt: new Date().toISOString() };
      save(document);
    },
    clear: (directory) => {
      const document = readDocument();
      if (!Object.hasOwn(document.projects, directory)) return;
      delete document.projects[directory];
      save(document);
    },
  };
};

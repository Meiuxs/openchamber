/**
 * The files a run changed, read from its sessions' message history.
 *
 * The ledger records which sessions a run opened but not what they edited, so
 * the diff comes from the file-change tool calls in each session. Automation
 * sessions are hidden from the normal session list but message.list still
 * answers by ID, with the run's worktree as the directory.
 */
import * as React from 'react';

import { opencodeClient } from '@/lib/opencode/client';
import { getPrimaryToolPath } from '@/components/chat/message/parts/toolDiffUtils';
import {
  isFileChangeTool,
  isWriteTool,
  toolFileDiffs,
  type ToolFileDiff,
} from '@/lib/opencode/tools';
import type { Metadata, Part } from '@/lib/opencode/model';

import { sessionTrailOf, type Run } from './runModel';

export type ChangedFile = {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  added: number | null;
  removed: number | null;
  /** The last session whose tool call touched this path, when the ledger has no summary. */
  sessionId: string | null;
};

const readStats = (input: Record<string, unknown> | undefined, metadata: Metadata | undefined, isWrite: boolean): { added: number | null; removed: number | null } => {
  const files: ToolFileDiff[] = toolFileDiffs(metadata);
  if (files.length > 0) {
    const withCounts = files.filter((file) => file.additions !== undefined && file.deletions !== undefined);
    if (withCounts.length === files.length) {
      return {
        added: withCounts.reduce((sum, file) => sum + (file.additions ?? 0), 0),
        removed: withCounts.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
      };
    }
  }
  const patch = metadata?.patch ?? metadata?.diff;
  if (typeof patch !== 'string') {
    if (isWrite && typeof input?.content === 'string') {
      const lines = input.content.split('\n').length;
      return { added: lines, removed: 0 };
    }
    return { added: null, removed: null };
  }
  let added = 0;
  let removed = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
    if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
  }
  return { added, removed };
};

const collectFiles = (parts: readonly Part[], sessionId: string, into: Map<string, ChangedFile>): void => {
  for (const part of parts) {
    if (part.type !== 'tool' || !isFileChangeTool(part.tool)) continue;
    const state = part.state;
    if (state.status !== 'completed') continue;
    const input = state.input as Record<string, unknown> | undefined;
    const metadata = state.metadata;
    const files = toolFileDiffs(metadata);
    const paths = files.length > 0
      ? files.map((file) => file.file)
      : [getPrimaryToolPath(part.tool, input, metadata)];
    for (const path of paths) {
      if (!path) continue;
      const isWrite = isWriteTool(part.tool);
      const status: ChangedFile['status'] = isWrite && !into.has(path) ? 'added' : 'modified';
      const stats = readStats(input, metadata, isWrite);
      const previous = into.get(path);
      into.set(path, {
        path,
        status: previous?.status ?? status,
        added: (previous?.added ?? 0) + (stats.added ?? 0),
        removed: (previous?.removed ?? 0) + (stats.removed ?? 0),
        sessionId,
      });
    }
  }
};

export const useRunFiles = (run: Run | null): { files: ChangedFile[]; loading: boolean } => {
  const [files, setFiles] = React.useState<ChangedFile[]>([]);
  const [loading, setLoading] = React.useState(false);
  const key = run?.key ?? null;
  const directory = run?.worktreePath ?? run?.projectDirectory ?? null;
  const summary = run?.changeSummary ?? null;
  const summarySignature = summary
    ? `${summary.capturedAt}\u0000${summary.files.map((file) => `${file.path}:${file.status}:${file.added}:${file.removed}`).join('|')}`
    : '';
  const summaryCache = React.useRef<{ signature: string; files: ChangedFile[] }>({ signature: '', files: [] });
  if (summaryCache.current.signature !== summarySignature) {
    summaryCache.current = {
      signature: summarySignature,
      files: summary ? summary.files.map((file) => ({
        path: file.path,
        status: file.status,
        added: file.added,
        removed: file.removed,
        sessionId: null,
      })).sort((a, b) => a.path.localeCompare(b.path)) : [],
    };
  }
  const summaryFiles = summaryCache.current.files;
  const sessions = run && !summary ? sessionTrailOf(run).map((session) => session.sessionId) : [];
  const sessionsKey = sessions.join('\u0000');
  const filesRunKey = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (key === null) {
      setFiles([]);
      setLoading(false);
      filesRunKey.current = null;
      return;
    }
    if (summarySignature) {
      setFiles(summaryFiles);
      setLoading(false);
      filesRunKey.current = key;
      return;
    }
    const sameRun = filesRunKey.current === key;
    let active = true;
    if (!sameRun) {
      setFiles([]);
      filesRunKey.current = key;
    }
    setLoading(true);
    const collected = new Map<string, ChangedFile>();
    const runDirectory = directory;
    void (async () => {
      for (const sessionId of sessionsKey.split('\u0000').filter(Boolean)) {
        try {
          const page = await opencodeClient.getSessionMessages(sessionId, { limit: 100 }, runDirectory ?? undefined);
          if (!active) return;
          for (const item of page.items) collectFiles(item.parts, sessionId, collected);
        } catch {
          // One unreadable session must not erase the files the others found.
        }
      }
      if (active) {
        setFiles([...collected.values()].sort((a, b) => a.path.localeCompare(b.path)));
        setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [key, directory, summarySignature, summaryFiles, sessionsKey]);

  return { files, loading };
};

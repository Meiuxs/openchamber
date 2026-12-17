import * as React from 'react';

import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useUIStore } from '@/stores/useUIStore';
import { useCodeGraphProject } from '@/hooks/useCodeGraphProject';
import type { CodeGraphDecision, CodeGraphStatus } from '@/lib/codegraph/types';

import { CodeGraphIndexDialog } from './CodeGraphIndexDialog';

const needsDecision = (status: CodeGraphStatus | undefined): boolean => {
  if (!status || status.decision !== null) return false;
  if (status.resolution.kind === 'candidates') return true;
  return status.resolution.kind === 'empty' && !status.resolution.eligible;
};

export const CodeGraphIndexDialogHost = () => {
  const directory = useDirectoryStore((state) => state.currentDirectory);
  const enabled = useUIStore((state) => state.codegraphEnabled);
  const { status, index, decide } = useCodeGraphProject(directory, enabled);

  const [dismissedFor, setDismissedFor] = React.useState<Record<string, boolean>>({});
  const [selectedByDirectory, setSelectedByDirectory] = React.useState<Record<string, string[]>>({});

  const directoryKey = directory ?? '';
  const candidates = status?.resolution.kind === 'candidates' ? status.resolution.candidates : [];
  const selected = (selectedByDirectory[directoryKey] ?? []).filter((path) => candidates.some((candidate) => candidate.path === path));
  const open = Boolean(enabled && directory && !dismissedFor[directory] && needsDecision(status));

  const clearSelection = React.useCallback(() => {
    setSelectedByDirectory((current) => {
      if (!(directoryKey in current)) return current;
      const next = { ...current };
      delete next[directoryKey];
      return next;
    });
  }, [directoryKey]);

  const toggle = React.useCallback((target: string) => {
    setSelectedByDirectory((current) => {
      const existing = current[directoryKey] ?? [];
      const updated = existing.includes(target) ? existing.filter((entry) => entry !== target) : [...existing, target];
      return { ...current, [directoryKey]: updated };
    });
  }, [directoryKey]);

  const startIndex = React.useCallback((targets: string[]) => {
    if (!directory) return;
    void index(directory, targets);
  }, [directory, index]);

  const saveDecision = React.useCallback((decision: CodeGraphDecision) => {
    if (!directory) return;
    void decide(directory, decision);
    setDismissedFor((current) => ({ ...current, [directory]: true }));
    clearSelection();
  }, [clearSelection, decide, directory]);

  const close = React.useCallback(() => {
    if (!directory) return;
    setDismissedFor((current) => ({ ...current, [directory]: true }));
    clearSelection();
  }, [clearSelection, directory]);

  return (
    <CodeGraphIndexDialog
      open={open}
      status={status ?? null}
      selected={selected}
      onToggle={toggle}
      onIndex={startIndex}
      onDecision={saveDecision}
      onClose={close}
    />
  );
};

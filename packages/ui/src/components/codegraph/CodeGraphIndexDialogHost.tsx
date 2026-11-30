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
  const [selected, setSelected] = React.useState<string[]>([]);

  const open = Boolean(enabled && directory && !dismissedFor[directory] && needsDecision(status));

  const toggle = React.useCallback((target: string) => {
    setSelected((current) => (current.includes(target) ? current.filter((entry) => entry !== target) : [...current, target]));
  }, []);

  const startIndex = React.useCallback((targets: string[]) => {
    if (!directory) return;
    void index(directory, targets);
  }, [directory, index]);

  const saveDecision = React.useCallback((decision: CodeGraphDecision) => {
    if (!directory) return;
    void decide(directory, decision);
    setDismissedFor((current) => ({ ...current, [directory]: true }));
    setSelected([]);
  }, [decide, directory]);

  const close = React.useCallback(() => {
    if (!directory) return;
    setDismissedFor((current) => ({ ...current, [directory]: true }));
  }, [directory]);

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

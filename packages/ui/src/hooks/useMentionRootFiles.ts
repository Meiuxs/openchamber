import React from 'react';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { mentionRootRows, type MentionFileHit } from '@/components/chat/fork/mentionPopupModel';
import { opencodeClient } from '@/lib/opencode/client';

const NO_ROWS: MentionFileHit[] = [];

export function useMentionRootFiles({
  projectRoot,
  query,
  showHidden,
  showGitignored,
}: {
  projectRoot: string | null;
  query: string;
  showHidden: boolean;
  showGitignored: boolean;
}) {
  const { files } = useRuntimeAPIs();
  const [state, setState] = React.useState<{ key: string; rows: MentionFileHit[] } | null>(null);
  const key = query.length === 0 && projectRoot
    ? [projectRoot, showHidden ? '1' : '0', showGitignored ? '1' : '0'].join('\u0000')
    : null;

  React.useEffect(() => {
    if (!key || !projectRoot) {
      setState(null);
      return;
    }

    let cancelled = false;
    const respectGitignore = !showGitignored;
    const load = files?.listDirectory
      ? files.listDirectory(projectRoot, { respectGitignore })
      : opencodeClient.listLocalDirectory(projectRoot, { respectGitignore }).then((entries) => ({ entries }));

    void load.then((result) => {
      if (cancelled) return;
      setState({ key, rows: mentionRootRows(result.entries, { projectRoot, showHidden }) });
    }).catch(() => {
      if (!cancelled) setState({ key, rows: [] });
    });

    return () => {
      cancelled = true;
    };
  }, [files, key, projectRoot, showGitignored, showHidden]);

  const rows = key !== null && state?.key === key ? state.rows : NO_ROWS;
  return { rows, pending: key !== null && state?.key !== key };
}

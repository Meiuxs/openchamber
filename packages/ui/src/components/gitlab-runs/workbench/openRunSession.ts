/**
 * Reading a run's session without losing the run.
 *
 * Opening a session used to replace the page, so a person who read one and came
 * back had to find the run again. On a desktop the session opens read-only in
 * the side panel, beside the page that opened it; a phone and VS Code have no
 * side panel, so there the session still takes the main view.
 */
import { openSessionInSidePanel } from '@/components/session/sessionSidePanel';
import { toast } from '@/components/ui';
import { isVSCodeRuntime } from '@/lib/desktop';
import { admitSession } from '@/sync/session-admission';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useUIStore } from '@/stores/useUIStore';

import type { Run } from '../runModel';

export const openRunSession = (
  run: Run,
  sessionId: string,
  title: string | null,
  options: { isMobile: boolean; panelUnavailableMessage?: string },
): void => {
  const directory = run.worktreePath ?? run.projectDirectory ?? null;
  // The fallback is the navigation this page used to do: it is also the only
  // path on a surface without a side panel.
  const openInMain = (fallbackFromPanel = false) => {
    if (fallbackFromPanel && options.panelUnavailableMessage) {
      toast.info(options.panelUnavailableMessage);
    }
    useUIStore.getState().closeAutomationWorkbench({ clearMemory: false });
    void useSessionUIStore.getState().setCurrentSession(sessionId, run.worktreePath ?? undefined);
  };

  if (options.isMobile || isVSCodeRuntime() || !directory) {
    openInMain();
    return;
  }

  // The panel can read only a session whose directory the client has admitted,
  // and an automation session's worktree is not part of the workspace by
  // default. Admission comes first; when it does not settle, the run page is
  // still the safer surface to leave.
  void admitSession(sessionId, directory, true).then((admitted) => {
    if (!admitted) {
      openInMain(true);
      return;
    }
    openSessionInSidePanel(sessionId, admitted, title ?? run.title ?? `#${run.iid}`, { readOnly: true });
  }, () => openInMain(true));
};

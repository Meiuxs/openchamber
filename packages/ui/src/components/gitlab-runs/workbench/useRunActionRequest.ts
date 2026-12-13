/**
 * The request behind an action: pick an account, confirm, ask the server, and
 * say what happened in the operator's words.
 *
 * The account chosen for one run is remembered per GitLab instance, because an
 * operator on duty usually acts as the same person across the runs of one
 * project. A run whose project cannot be found is not submitted at all — a
 * request with no directory would fail on the server and say nothing useful.
 */
import * as React from 'react';

import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import type { ProjectEntry } from '@/lib/api/types';

import { requestRunAction } from '../runAction';
import { projectLabelOf, runActionKind, type Run, type RunAction } from '../runModel';
import { ActionDialog, type PendingRunAction } from './ActionDialog';
import type { AccountOption } from './AccountChoice';
import { actionErrorKeyOf } from './runCopy';

/** The part of a bound account the workbench needs; no identity types leak in. */
export type RunAccount = { reference: { accountId: string }; username: string };

/** Which account was last used against one instance, by host. */
const accountByHost = new Map<string, string>();

const hostOf = (origin: string): string => {
  try {
    return new URL(origin.includes('://') ? origin : `https://${origin}`).host.toLowerCase();
  } catch {
    return origin.toLowerCase();
  }
};

export const useRunActionRequest = (options: {
  projects: readonly ProjectEntry[];
  fallbackProject: ProjectEntry | null;
  accountsFor: (origin: string) => readonly RunAccount[];
  onRefresh: () => void;
}): {
  request: (run: Run, action: RunAction) => void;
  dialog: React.ReactNode;
} => {
  const { t } = useI18n();
  const [pending, setPending] = React.useState<PendingRunAction | null>(null);
  const [accountId, setAccountId] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const accounts: AccountOption[] = pending
    ? options.accountsFor(pending.run.origin).map((account) => ({
      accountId: account.reference.accountId,
      username: account.username,
    }))
    : [];

  const request = React.useCallback((run: Run, action: RunAction) => {
    const available = options.accountsFor(run.origin);
    if (available.length === 0) return;
    const project = options.projects.find((entry) => entry.id === run.projectEntryId)
      ?? options.fallbackProject;
    const remembered = accountByHost.get(hostOf(run.origin));
    const chosen = available.find((account) => account.reference.accountId === remembered) ?? available[0];
    setPending({
      run,
      action,
      kind: runActionKind(action),
      projectLabel: projectLabelOf(project),
    });
    setAccountId(chosen.reference.accountId);
  }, [options]);

  const submit = React.useCallback(async () => {
    if (!pending || !accountId) return;
    const project = options.projects.find((entry) => entry.id === pending.run.projectEntryId)
      ?? options.fallbackProject;
    if (!project) {
      // Nothing was sent, so nothing on GitLab changed; refresh because the
      // list is evidently out of date about which project this run belongs to.
      toast.error(t('gitlabRuns.page.error.detail'));
      setPending(null);
      options.onRefresh();
      return;
    }
    setSubmitting(true);
    try {
      await requestRunAction({
        directory: project.path,
        key: pending.run.key,
        action: pending.action,
        accountId,
      });
      accountByHost.set(hostOf(pending.run.origin), accountId);
      setPending(null);
      options.onRefresh();
    } catch (failure) {
      const mapped = actionErrorKeyOf(failure);
      toast.error(t(mapped ?? 'gitlabRuns.page.error.detail'), {
        description: mapped ? undefined : (failure instanceof Error ? failure.message : undefined),
      });
      const keepOpen = mapped === 'gitlabRuns.workbench.error.insufficientAccess'
        || mapped === 'gitlabRuns.workbench.error.accountUnbound';
      if (!keepOpen) {
        setPending(null);
        options.onRefresh();
      }
    } finally {
      setSubmitting(false);
    }
  }, [accountId, options, pending, t]);

  const dialog = React.createElement(ActionDialog, {
    pending,
    accounts,
    accountId,
    submitting,
    onAccountChange: setAccountId,
    onCancel: () => { if (!submitting) setPending(null); },
    onConfirm: () => { void submit(); },
  });

  return { request, dialog };
};

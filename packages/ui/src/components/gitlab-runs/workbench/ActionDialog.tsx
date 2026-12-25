/**
 * The last step before an action writes to GitLab: say who acts, what will be
 * posted, and what it changes.
 *
 * The reveal is not decoration. A comment or a label move is public and cannot
 * be taken back by this app, so the exact command or label delta is one click
 * away rather than hidden behind a generic "are you sure".
 */
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/disclosure-summary';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n, type I18nKey } from '@/lib/i18n';

import { runActionCommand, type Run, type RunAction } from '../runModel';
import { AccountChoice, type AccountOption } from './AccountChoice';
import { actionConsequenceKey, labelChangeOf } from './runCopy';

export type PendingRunAction = { run: Run; action: RunAction; kind: 'comment' | 'labels'; projectLabel: string };

const actionLabelKey = (action: RunAction): I18nKey => ({
  cancel: 'gitlabRuns.action.cancelRun',
  reset: 'gitlabRuns.action.reset',
  approve: 'gitlabRuns.action.approve',
  reject: 'gitlabRuns.action.reject',
  take: 'gitlabRuns.action.takeOver',
} satisfies Record<RunAction, I18nKey>)[action];

export const ActionDialog: React.FC<{
  pending: PendingRunAction | null;
  accounts: readonly AccountOption[];
  accountId: string | null;
  submitting: boolean;
  onAccountChange: (accountId: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ pending, accounts, accountId, submitting, onAccountChange, onCancel, onConfirm }) => {
  const { t } = useI18n();
  const account = accounts.find((option) => option.accountId === accountId) ?? accounts[0] ?? null;
  const change = pending ? labelChangeOf(pending.action) : null;

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => { if (!open && !submitting) onCancel(); }}>
      <DialogContent className="max-w-md">
        {pending ? (
          <>
            <DialogHeader>
              <DialogTitle>{t(actionLabelKey(pending.action))}</DialogTitle>
              <DialogDescription>
                {t(actionConsequenceKey(pending.action), {
                  iid: pending.run.iid,
                  account: account ? `@${account.username}` : '',
                  project: pending.projectLabel || t('gitlabRuns.workbench.projectUnknown'),
                })}
              </DialogDescription>
            </DialogHeader>

            <p className="typography-meta text-muted-foreground">
              {t(
                pending.kind === 'comment' ? 'gitlabRuns.confirm.comment' : 'gitlabRuns.confirm.labels',
                { iid: pending.run.iid, account: account ? `@${account.username}` : '' },
              )}
            </p>

            {accounts.length > 1 ? (
              <AccountChoice
                options={accounts}
                value={accountId ?? ''}
                onChange={onAccountChange}
                label={t('gitlabRuns.workbench.confirm.account')}
              />
            ) : null}

            <details className="mt-2">
              <DisclosureSummary className="typography-meta text-muted-foreground">
                {t('gitlabRuns.workbench.confirm.reveal')}
              </DisclosureSummary>
              {pending.kind === 'comment' ? (
                <code className="mt-1 block rounded bg-[var(--surface-subtle)] px-2 py-1 font-mono text-xs">
                  {runActionCommand(pending.action)}
                </code>
              ) : change ? (
                <span className="mt-1 block tabular-nums typography-meta">
                  {[
                    ...change.add.map((label) => t('gitlabRuns.confirm.add', { labels: label })),
                    ...change.remove.map((label) => t('gitlabRuns.confirm.remove', { labels: label })),
                  ].join(' · ')}
                </span>
              ) : null}
            </details>

            <DialogFooter>
              <Button variant="outline" className="h-9" onClick={onCancel} disabled={submitting}>
                {t('gitlabRuns.confirm.cancel')}
              </Button>
              <Button className="h-9" onClick={onConfirm} disabled={submitting}>
                {t(actionLabelKey(pending.action))}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

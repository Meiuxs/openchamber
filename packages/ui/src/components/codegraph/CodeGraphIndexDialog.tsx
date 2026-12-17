import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';
import type { CodeGraphDecision, CodeGraphStatus } from '@/lib/codegraph/types';

type CodeGraphIndexDialogProps = {
  open: boolean;
  status: CodeGraphStatus | null;
  selected: readonly string[];
  onToggle: (target: string) => void;
  onIndex: (targets: string[]) => void;
  onDecision: (decision: CodeGraphDecision) => void;
  onClose: () => void;
};

type CodeGraphIndexDialogBodyProps = Omit<CodeGraphIndexDialogProps, 'open' | 'onClose'>;

const candidatesOf = (status: CodeGraphStatus | null) => (
  status && status.resolution.kind === 'candidates' ? status.resolution.candidates : []
);

const baseOf = (status: CodeGraphStatus | null) => (
  status && (status.resolution.kind === 'candidates' || status.resolution.kind === 'empty')
    ? status.resolution.base
    : null
);

export const CodeGraphIndexDialogBody = ({
  status,
  selected,
  onToggle,
  onIndex,
  onDecision,
}: CodeGraphIndexDialogBodyProps) => {
  const { t } = useI18n();
  const candidates = candidatesOf(status);
  const base = baseOf(status);
  const indexing = status?.phase === 'indexing';
  const allCandidatesIndexed = candidates.length > 0 && candidates.every((candidate) => candidate.reason === 'indexed');
  const showIndexAll = base !== null && !allCandidatesIndexed;

  return (
    <div className="flex flex-col gap-3">
      <h2 className="typography-ui-label text-foreground">{t('codegraph.title')}</h2>
      <p className="text-[0.8125rem] text-muted-foreground">
        {candidates.length > 0
          ? t('codegraph.found', { count: String(candidates.length) })
          : t('codegraph.none')}
      </p>

      {candidates.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {candidates.map((candidate) => (
            <li key={candidate.path}>
              <label className="flex items-center gap-2 text-[0.8125rem] text-[var(--surface-foreground)]">
                <input
                  type="checkbox"
                  aria-label={candidate.relativePath}
                  checked={selected.includes(candidate.path)}
                  onChange={() => onToggle(candidate.path)}
                />
                <span className="break-all">{candidate.relativePath}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : null}

      {status?.error ? (
        <p className="text-[0.8125rem] text-[var(--status-error)]">{t('codegraph.failed', { message: status.error })}</p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" disabled={indexing} onClick={() => onDecision('skipped')}>
          {t('codegraph.skip')}
        </Button>
        {showIndexAll && base ? (
          <Button variant="outline" disabled={indexing} onClick={() => onIndex([base])}>
            {t('codegraph.indexAll')}
          </Button>
        ) : null}
        <Button variant="default" disabled={indexing || selected.length === 0} onClick={() => onIndex([...selected])}>
          {indexing ? t('codegraph.indexing') : t('codegraph.indexSelected')}
        </Button>
      </div>
    </div>
  );
};

export const CodeGraphIndexDialog = ({ open, onClose, ...body }: CodeGraphIndexDialogProps) => (
  <Dialog open={open} onOpenChange={(next: boolean) => { if (!next) onClose(); }}>
    <DialogContent>
      <CodeGraphIndexDialogBody {...body} />
    </DialogContent>
  </Dialog>
);

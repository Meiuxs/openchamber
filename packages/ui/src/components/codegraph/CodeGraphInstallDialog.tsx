import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';
import { useCodeGraphStore } from '@/stores/useCodeGraphStore';
import type {
  CodeGraphInstallInfo,
  CodeGraphNpmInfo,
  CodeGraphPolicyInfo,
  CodeGraphRuntimeInfo,
} from '@/lib/codegraph/types';

type CodeGraphInstallDialogBodyProps = {
  runtime: CodeGraphRuntimeInfo | null;
  install: CodeGraphInstallInfo | null;
  npm: CodeGraphNpmInfo | null;
  policy: CodeGraphPolicyInfo | null;
  now?: number;
  onStart?: () => void;
  onCancel?: () => void;
};

const LOG_TAIL = 20;

const formatElapsed = (elapsedMs: number): string => {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

export const CodeGraphInstallDialogBody = ({
  runtime,
  install,
  npm,
  policy,
  now = Date.now(),
  onStart,
  onCancel,
}: CodeGraphInstallDialogBodyProps) => {
  const { t } = useI18n();
  const state = install?.state ?? 'idle';

  if (policy?.reason === 'npm-missing' || (npm !== null && !npm.found)) {
    return (
      <p className="text-[0.8125rem] text-muted-foreground">{t('codegraph.install.npmMissing')}</p>
    );
  }

  if (policy?.reason === 'registry-required') {
    return (
      <p className="text-[0.8125rem] text-muted-foreground">{t('codegraph.install.registryRequired')}</p>
    );
  }

  if (state === 'installing') {
    const startedAt = install?.startedAt ?? now;
    const logTail = (install?.lines ?? []).slice(-LOG_TAIL);
    return (
      <div className="flex flex-col gap-3">
        <h2 className="typography-ui-label text-foreground">{t('codegraph.install.running')}</h2>
        <p className="text-[0.8125rem] text-muted-foreground">
          {t('codegraph.install.elapsed', { elapsed: formatElapsed(now - startedAt) })}
        </p>
        {logTail.length > 0 ? (
          <pre className="max-h-48 overflow-auto rounded-md bg-[var(--surface-secondary)] p-2 font-mono text-[0.6875rem] leading-relaxed text-muted-foreground">
            {logTail.join('\n')}
          </pre>
        ) : null}
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onCancel}>{t('codegraph.install.cancel')}</Button>
        </div>
      </div>
    );
  }

  if (state === 'failed') {
    return (
      <div className="flex flex-col gap-3">
        <h2 className="typography-ui-label text-foreground">{t('codegraph.install.confirmTitle')}</h2>
        <p className="text-[0.8125rem] text-[var(--status-error)]">
          {t('codegraph.install.failed', { message: install?.error?.message ?? '' })}
        </p>
        {install?.error?.code ? (
          <p className="typography-meta text-muted-foreground">{install.error.code}</p>
        ) : null}
        <div className="flex justify-end">
          <Button variant="default" onClick={onStart}>{t('codegraph.install.confirm')}</Button>
        </div>
      </div>
    );
  }

  const version = install?.version ?? runtime?.recommendedVersion ?? '';
  const registry = runtime?.registry.url ?? t('codegraph.install.registryDefault');

  return (
    <div className="flex flex-col gap-3">
      <h2 className="typography-ui-label text-foreground">{t('codegraph.install.confirmTitle')}</h2>
      <p className="text-[0.8125rem] text-muted-foreground">{t('codegraph.install.confirmBody', { version })}</p>
      <p className="text-[0.8125rem] text-muted-foreground">{t('codegraph.install.registry', { registry })}</p>
      <p className="text-[0.8125rem] text-muted-foreground">{t('codegraph.install.target')}</p>
      <p className="typography-meta text-muted-foreground">{t('codegraph.install.diskHint')}</p>
      <div className="flex justify-end">
        <Button variant="default" onClick={onStart}>{t('codegraph.install.button')}</Button>
      </div>
    </div>
  );
};

export const CodeGraphInstallDialog = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const runtime = useCodeGraphStore((state) => state.runtime);
  const install = useCodeGraphStore((state) => state.install);
  const npm = useCodeGraphStore((state) => state.npm);
  const policy = useCodeGraphStore((state) => state.policy);
  const startInstall = useCodeGraphStore((state) => state.startInstall);
  const cancelInstall = useCodeGraphStore((state) => state.cancelInstall);

  return (
    <Dialog open={open} onOpenChange={(next: boolean) => { if (!next) onClose(); }}>
      <DialogContent>
        <CodeGraphInstallDialogBody
          runtime={runtime}
          install={install}
          npm={npm}
          policy={policy}
          onStart={() => { void startInstall(); }}
          onCancel={() => { void cancelInstall(); }}
        />
      </DialogContent>
    </Dialog>
  );
};

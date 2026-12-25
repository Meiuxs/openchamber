import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { DisclosureSummary } from '@/components/ui/disclosure-summary';
import { useCodeGraphInstallDialog } from '@/hooks/useCodeGraphInstallDialog';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { useCodeGraphStore } from '@/stores/useCodeGraphStore';
import type {
  CodeGraphInstallFailureReason,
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
  actionError?: string | null;
  onStart?: () => void;
  onCancel?: () => void;
};

const LOG_TAIL = 20;

const formatElapsed = (elapsedMs: number): string => {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const errorCodeKey = (code: string): I18nKey | null => {
  switch (code) {
    case 'npm-missing': return 'codegraph.install.npmMissing';
    case 'registry-required': return 'codegraph.install.registryRequired';
    case 'invalid-version': return 'codegraph.install.reason.invalidVersion';
    case 'install-in-progress': return 'codegraph.install.reason.inProgress';
    case 'install-timeout': return 'codegraph.install.reason.timeout';
    case 'registry-host-mismatch': return 'codegraph.install.reason.registryMismatch';
    case 'verify-failed': return 'codegraph.install.reason.verify';
    case 'cancelled': return 'codegraph.install.reason.cancelled';
    default: return null;
  }
};

const reasonKey = (reason: CodeGraphInstallFailureReason | null | undefined): I18nKey | null => {
  switch (reason) {
    case 'version-not-found': return 'codegraph.install.reason.versionNotFound';
    case 'platform-package-missing': return 'codegraph.install.reason.platformPackageMissing';
    case 'registry-unreachable': return 'codegraph.install.reason.registryUnreachable';
    case 'certificate': return 'codegraph.install.reason.certificate';
    case 'auth': return 'codegraph.install.reason.auth';
    case 'disk-full': return 'codegraph.install.reason.diskFull';
    case 'permission': return 'codegraph.install.reason.permission';
    case 'integrity': return 'codegraph.install.reason.integrity';
    default: return null;
  }
};

type InstallFailureText = {
  key: I18nKey | null;
  params: { version: string; registry: string };
  message: string;
};

const describeInstallError = (
  error: CodeGraphInstallInfo['error'],
  context: { version: string; registry: string },
): InstallFailureText => {
  if (!error) return { key: null, params: { version: context.version, registry: context.registry }, message: '' };
  const params = { version: context.version, registry: context.registry };
  const key = reasonKey(error.reason) ?? errorCodeKey(error.code);
  return { key, params, message: error.message };
};

export const CodeGraphInstallDialogBody = ({
  runtime,
  install,
  npm,
  policy,
  now = Date.now(),
  actionError,
  onStart,
  onCancel,
}: CodeGraphInstallDialogBodyProps) => {
  const { t } = useI18n();
  const state = install?.state ?? 'idle';
  const actionErrorLine = actionError ? (
    <p className="text-[0.8125rem] text-[var(--status-error)]">
      {t('codegraph.actionFailed', { message: actionError })}
    </p>
  ) : null;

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
        {actionErrorLine}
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

  if (state === 'failed' || state === 'cancelled') {
    const version = install?.version ?? runtime?.recommendedVersion ?? '';
    const registry = runtime?.registry.url ?? t('codegraph.install.registryDefault');
    const described = describeInstallError(install?.error ?? null, { version, registry });
    const message = described.key ? t(described.key, described.params) : described.message;
    const logTail = (install?.lines ?? []).slice(-LOG_TAIL);
    return (
      <div className="flex flex-col gap-3">
        <h2 className="typography-ui-label text-foreground">{t('codegraph.install.confirmTitle')}</h2>
        {actionErrorLine}
        <p className="text-[0.8125rem] text-[var(--status-error)]">
          {t('codegraph.install.failed', { message })}
        </p>
        {logTail.length > 0 ? (
          <details className="rounded-md bg-[var(--surface-secondary)] p-2">
            <DisclosureSummary className="typography-meta text-muted-foreground">
              {t('codegraph.install.showLog')}
            </DisclosureSummary>
            <pre className="mt-2 max-h-48 overflow-auto font-mono text-[0.6875rem] leading-relaxed text-muted-foreground">
              {logTail.join('\n')}
            </pre>
          </details>
        ) : null}
        <div className="flex justify-end">
          <Button variant="default" onClick={onStart}>{t('codegraph.install.confirm')}</Button>
        </div>
      </div>
    );
  }

  const version = install?.version ?? runtime?.recommendedVersion ?? '';
  const registry = runtime?.registry.url ?? t('codegraph.install.registryDefault');
  const replacesExisting = runtime?.found && runtime.source !== 'managed' && runtime.version;

  return (
    <div className="flex flex-col gap-3">
      <h2 className="typography-ui-label text-foreground">{t('codegraph.install.confirmTitle')}</h2>
      {actionErrorLine}
      <p className="text-[0.8125rem] text-muted-foreground">{t('codegraph.install.confirmBody', { version })}</p>
      {replacesExisting ? (
        <p className="text-[0.8125rem] text-muted-foreground">
          {t('codegraph.install.replaces', { version: runtime.version ?? '' })}
        </p>
      ) : null}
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
  const actionError = useCodeGraphStore((state) => state.actionError);
  const startInstall = useCodeGraphStore((state) => state.startInstall);
  const cancelInstall = useCodeGraphStore((state) => state.cancelInstall);
  const now = useCodeGraphInstallDialog({ open, state: install?.state, onClose });

  return (
    <Dialog open={open} onOpenChange={(next: boolean) => { if (!next) onClose(); }}>
      <DialogContent>
        <CodeGraphInstallDialogBody
          runtime={runtime}
          install={install}
          npm={npm}
          policy={policy}
          now={now}
          actionError={actionError}
          onStart={() => { void startInstall(); }}
          onCancel={() => { void cancelInstall(); }}
        />
      </DialogContent>
    </Dialog>
  );
};

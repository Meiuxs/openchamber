import React from 'react';

import { Button } from '@/components/ui/button';
import { CodeGraphInstallDialog } from '@/components/codegraph/CodeGraphInstallDialog';
import { useCodeGraphRuntimeRefresh } from '@/hooks/useCodeGraphRuntime';
import { useI18n } from '@/lib/i18n';
import { useCodeGraphStore } from '@/stores/useCodeGraphStore';
import type { CodeGraphNpmInfo, CodeGraphPolicyInfo, CodeGraphStatus } from '@/lib/codegraph/types';

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

const CODEGRAPH_SIZE_WARN_BYTES = 2 * 1024 ** 3;

const isVersionOlder = (version: string, target: string): boolean => {
  const parts = version.split('.').map((part) => Number.parseInt(part, 10));
  const floor = target.split('.').map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < 3; index += 1) {
    const left = parts[index] ?? 0;
    const right = floor[index] ?? 0;
    if (!Number.isInteger(left) || !Number.isInteger(right)) return false;
    if (left !== right) return left < right;
  }
  return false;
};

const installMessageKey = (
  reason: string | null | undefined,
  npmFound: boolean | null,
): 'codegraph.install.npmMissing' | 'codegraph.install.registryRequired' | null => {
  if (reason === 'npm-missing' || (npmFound !== null && !npmFound)) return 'codegraph.install.npmMissing';
  if (reason === 'registry-required') return 'codegraph.install.registryRequired';
  return null;
};

export const CodeGraphInstallControlBody = ({
  npm,
  policy,
  label,
  onOpen,
}: {
  npm: CodeGraphNpmInfo | null;
  policy: CodeGraphPolicyInfo | null;
  label?: string;
  onOpen: () => void;
}) => {
  const { t } = useI18n();
  const blocked = installMessageKey(policy?.reason, npm === null ? null : npm.found);
  if (blocked) {
    return <p className="mt-1 typography-meta text-muted-foreground">{t(blocked)}</p>;
  }

  return (
    <Button variant="outline" size="sm" className="mt-1" onClick={onOpen}>
      {label ?? t('codegraph.install.button')}
    </Button>
  );
};

const CodeGraphInstallControl = ({ label }: { label?: string }) => {
  const npm = useCodeGraphStore((state) => state.npm);
  const policy = useCodeGraphStore((state) => state.policy);
  const [open, setOpen] = React.useState(false);
  useCodeGraphRuntimeRefresh();

  return (
    <>
      <CodeGraphInstallControlBody npm={npm} policy={policy} label={label} onOpen={() => setOpen(true)} />
      <CodeGraphInstallDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
};

export const CodeGraphManagedControlBody = ({
  upgradeAvailable,
  confirming,
  onUpgrade,
  onRequestUninstall,
  onConfirmUninstall,
}: {
  upgradeAvailable: boolean;
  confirming: boolean;
  onUpgrade: () => void;
  onRequestUninstall: () => void;
  onConfirmUninstall: () => void;
}) => {
  const { t } = useI18n();
  if (confirming) {
    return (
      <div className="space-y-1">
        <p>{t('codegraph.runtime.uninstallConfirm')}</p>
        <button
          type="button"
          className="typography-meta underline underline-offset-2"
          onClick={onConfirmUninstall}
        >
          {t('codegraph.runtime.uninstall')}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {upgradeAvailable ? (
        <button
          type="button"
          className="typography-meta underline underline-offset-2"
          onClick={onUpgrade}
        >
          {t('codegraph.runtime.upgrade')}
        </button>
      ) : null}
      <button
        type="button"
        className="typography-meta underline underline-offset-2"
        onClick={onRequestUninstall}
      >
        {t('codegraph.runtime.uninstall')}
      </button>
    </div>
  );
};

const CodeGraphManagedControl = ({ upgradeAvailable }: { upgradeAvailable: boolean }) => {
  const uninstall = useCodeGraphStore((state) => state.uninstall);
  const [confirming, setConfirming] = React.useState(false);
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <CodeGraphManagedControlBody
        upgradeAvailable={upgradeAvailable}
        confirming={confirming}
        onUpgrade={() => setOpen(true)}
        onRequestUninstall={() => setConfirming(true)}
        onConfirmUninstall={() => {
          setConfirming(false);
          void uninstall();
        }}
      />
      <CodeGraphInstallDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
};

export const CodeGraphCleanupControlBody = ({
  confirming,
  onRequest,
  onConfirm,
}: {
  confirming: boolean;
  onRequest: () => void;
  onConfirm: () => void;
}) => {
  const { t } = useI18n();
  if (!confirming) {
    return (
      <button
        type="button"
        className="typography-meta underline underline-offset-2"
        onClick={onRequest}
      >
        {t('codegraph.index.cleanup')}
      </button>
    );
  }

  return (
    <div className="space-y-1">
      <p>{t('codegraph.index.cleanupConfirm')}</p>
      <button
        type="button"
        className="typography-meta underline underline-offset-2"
        onClick={onConfirm}
      >
        {t('codegraph.index.cleanup')}
      </button>
    </div>
  );
};

const CodeGraphCleanupControl = ({ directory, root }: { directory: string; root: string }) => {
  const cleanup = useCodeGraphStore((state) => state.cleanup);
  const [confirming, setConfirming] = React.useState(false);

  return (
    <CodeGraphCleanupControlBody
      confirming={confirming}
      onRequest={() => setConfirming(true)}
      onConfirm={() => {
        setConfirming(false);
        void cleanup(directory, root);
      }}
    />
  );
};

export const CodeGraphSettingsRowBody = ({
  status,
  onReindex,
  cleanupScope,
  actionError,
}: {
  status?: CodeGraphStatus;
  onReindex?: () => void;
  cleanupScope?: { directory: string; root: string };
  actionError?: string | null;
}) => {
  const { t } = useI18n();
  const buildIndex = useCodeGraphStore((state) => state.index);
  if (!status) return null;

  const runtime = status.runtime;
  if (!runtime || !runtime.found) {
    return (
      <div data-settings-item="sessions.codegraph-status" className="mt-2 min-w-0 space-y-1 ps-7 typography-meta text-muted-foreground">
        <p>{t('codegraph.settings.notAvailable')}</p>
        <CodeGraphInstallControl />
      </div>
    );
  }

  const buildRoot = status.resolution.kind === 'empty' && status.resolution.eligible ? status.resolution.base : null;
  const canBuild = Boolean(buildRoot) && runtime.node.supported;

  const health = status.health;
  const oversizedSize = health?.sizeBytes != null && health.sizeBytes >= CODEGRAPH_SIZE_WARN_BYTES
    ? formatBytes(health.sizeBytes)
    : null;
  const managedInstallRecommended = runtime.source !== 'managed'
    && (runtime.outdated || !runtime.node.supported || runtime.version === null);
  return (
    <div data-settings-item="sessions.codegraph-status" className="mt-2 min-w-0 space-y-1 ps-7 typography-meta text-muted-foreground">
      {actionError ? <p className="text-destructive">{t('codegraph.actionFailed', { message: actionError })}</p> : null}
      <p>
        {t('codegraph.runtime.version', {
          version: runtime.version ?? '—',
          source: t(`codegraph.runtime.source.${runtime.source ?? 'global'}`),
        })}
      </p>
      {runtime.source === 'managed' ? (
        <CodeGraphManagedControl
          upgradeAvailable={runtime.version !== null && isVersionOlder(runtime.version, runtime.recommendedVersion)}
        />
      ) : null}
      {runtime.userMcpConflict ? <p>{t('codegraph.runtime.userMcpConflict')}</p> : null}
      {status.resolution.kind === 'indexed' ? (
        <p>
          {t('codegraph.index.root', {
            root: status.resolution.root,
            source: t(`codegraph.index.source.${status.resolution.source ?? (status.resolution.viaSubScan ? 'subproject' : 'direct')}`),
          })}
        </p>
      ) : null}
      {runtime.node.supported ? null : (
        <p className="text-destructive">{t('codegraph.runtime.nodeUnsupported', { version: runtime.node.version ?? '—' })}</p>
      )}
      {runtime.outdated ? (
        <p className="text-destructive">{t('codegraph.runtime.outdated', { version: runtime.version ?? '—', minimum: runtime.minVersion })}</p>
      ) : null}
      {managedInstallRecommended ? (
        <div className="space-y-1">
          <p>{t('codegraph.runtime.installManagedHint')}</p>
          <CodeGraphInstallControl
            label={t('codegraph.runtime.installManaged', { version: runtime.recommendedVersion })}
          />
        </div>
      ) : null}
      {status.healthProbing ? <p>{t('codegraph.health.probing')}</p> : null}
      {health?.stale ? <p>{t('codegraph.index.stale')}</p> : null}
      {health?.sizeBytes != null ? <p>{t('codegraph.index.size', { size: formatBytes(health.sizeBytes) })}</p> : null}
      {oversizedSize ? <p className="text-destructive">{t('codegraph.index.sizeWarn', { size: oversizedSize })}</p> : null}
      {oversizedSize && cleanupScope ? <CodeGraphCleanupControl directory={cleanupScope.directory} root={cleanupScope.root} /> : null}
      {health?.skippedFiles.length ? <p>{t('codegraph.index.skipped', { count: health.skippedFiles.length })}</p> : null}
      {health?.skippedFiles.length ? <p>{t('codegraph.index.skippedFiles', { files: health.skippedFiles.join(', ') })}</p> : null}
      {status.phase === 'indexing' ? <p>{t('codegraph.index.reindexing')}</p> : null}
      {canBuild && buildRoot && status.phase !== 'indexing' ? (
        <button
          type="button"
          className="typography-meta underline underline-offset-2"
          onClick={() => { void buildIndex(status.directory, [buildRoot]); }}
        >
          {t('codegraph.index.build')}
        </button>
      ) : null}
      {onReindex && status.resolution.kind === 'indexed' && status.phase !== 'indexing' ? (
        <button
          type="button"
          className="typography-meta underline underline-offset-2"
          onClick={onReindex}
        >
          {t('codegraph.index.reindex')}
        </button>
      ) : null}
      {status.phase === 'failed' ? <p className="text-destructive">{t('codegraph.failed', { message: status.error ?? '' })}</p> : null}
    </div>
  );
};

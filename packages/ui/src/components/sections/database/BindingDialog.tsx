import React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbHealthStore } from '@/stores/useDbHealthStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import {
  DB_ENGINE_PORTS,
  bindingInputOf,
  dbSslModesForEngine,
  isValidBindingAlias,
  parseDbConnectionUrl,
  suggestBindingAlias,
  type DbBindingSpec,
} from '@/lib/db-bindings/dsn';
import { saveBindingRequest } from '@/lib/db-bindings/api';
import { probeBindingSsh, probeSharedSsh, type SshProbeLayer, type SshProbeResult } from '@/lib/db-bindings/ssh';

import { DbConnectionFields } from './DbConnectionFields';
import { SharedScopeField, type SharedScopeMode } from './SharedScopeField';
import { initialSharedScope, isLocalSharedProject, sharedScopePayload } from './databaseSharedLogic';
import { ENGINE_LABELS } from './bindingSpec';
import { runBindingTest, runSharedTest, type TestState } from './bindingFiles';

interface BindingDialogProps {
  open: boolean;
  spec: DbBindingSpec;
  /** Local mode: existing binding id. Shared mode: existing shared slug. */
  existingId: string | null;
  existingAliases: readonly string[];
  directory: string | null;
  npmRegistry: string;
  isPrimary: boolean;
  showPrimarySwitch: boolean;
  onClose: () => void;
  /** `shared` hides the read-only and version controls; both live elsewhere. */
  mode?: 'local' | 'shared';
  /** Replaces the built-in local save when present (shared page). */
  onSave?: (
    spec: DbBindingSpec,
    projectIds?: string[],
    options?: { distribute: boolean },
  ) => Promise<{ ok: true; notice?: string } | { ok: false; error: string }>;
  /** Visibility of the edited shared definition; `null` or empty means every project. */
  sharedProjectIds?: string[] | null;
  /** Pre-checked for a new shared definition so it starts in the current project. */
  defaultProjectId?: string | null;
  aliasLocked?: boolean;
  /** Lets the page drop a cached health result after the binding changes. */
  onSaved?: (saved: { id: string | null; alias: string; spec: DbBindingSpec }) => void;
}

export const BindingDialog: React.FC<BindingDialogProps> = ({
  open,
  spec,
  existingId,
  existingAliases,
  directory,
  npmRegistry,
  isPrimary,
  showPrimarySwitch,
  onClose,
  mode = 'local',
  onSave,
  sharedProjectIds = null,
  defaultProjectId = null,
  aliasLocked = false,
  onSaved,
}) => {
  const { t } = useI18n();
  const [draft, setDraft] = React.useState<DbBindingSpec>(spec);
  const [test, setTest] = React.useState<TestState>({ kind: 'idle' });
  const [sshTest, setSshTest] = React.useState<{ kind: 'idle' } | { kind: 'running' } | { kind: 'result'; result: SshProbeResult }>({ kind: 'idle' });
  const [parseNote, setParseNote] = React.useState<string | null>(null);
  const [dsnInvalid, setDsnInvalid] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [dsnText, setDsnText] = React.useState('');
  const [revealPassword, setRevealPassword] = React.useState(false);
  const [makePrimary, setMakePrimary] = React.useState(isPrimary);
  const [scopeMode, setScopeMode] = React.useState<SharedScopeMode>('all');
  const [scopeProjects, setScopeProjects] = React.useState<string[]>([]);
  const [distribute, setDistribute] = React.useState(false);
  const aliasTouched = React.useRef(false);
  const testRunRef = React.useRef(0);

  React.useEffect(() => {
    if (open) {
      setDraft(spec);
      setTest({ kind: 'idle' });
      setSshTest({ kind: 'idle' });
      setDsnText('');
      setParseNote(null);
      setDsnInvalid(false);
      setRevealPassword(false);
      setMakePrimary(isPrimary);
      const scope = initialSharedScope({
        existingProjectIds: sharedProjectIds,
        isNewDefinition: existingId === null,
        defaultProjectId,
        hasProjects: useProjectsStore.getState().projects.some(isLocalSharedProject),
      });
      setScopeMode(scope.mode);
      setScopeProjects(scope.selected);
      // A new definition is meant to be used, so offer to enable it now; an
      // edit stays quiet unless the user asks for the same.
      setDistribute(existingId === null);
      aliasTouched.current = existingId !== null || aliasLocked;
      testRunRef.current += 1;
    }
  }, [open, spec, isPrimary, sharedProjectIds, defaultProjectId, existingId, aliasLocked]);

  // Any edit invalidates a secret test result — showing "connected" for a
  // host the user just changed is worse than showing nothing.
  const patch = (changes: Partial<DbBindingSpec>) => {
    if ('alias' in changes) aliasTouched.current = true;
    testRunRef.current += 1;
    setDraft((prev) => ({ ...prev, ...changes }));
    setTest({ kind: 'idle' });
    setSshTest({ kind: 'idle' });
    // A successful paste note describes fields the user may have just changed.
    if (Object.keys(changes).some((key) => key !== 'alias')) setParseNote(null);
  };

  const applyDsn = (raw: string) => {
    // Keep what was pasted: clearing the box made a successful parse look like
    // nothing happened, and it hides the string the fields were derived from.
    setDsnText(raw);
    testRunRef.current += 1;
    setTest({ kind: 'idle' });
    setSshTest({ kind: 'idle' });
    const parsed = parseDbConnectionUrl(raw);
    if (!parsed) {
      setParseNote(null);
      setDsnInvalid(raw.trim() !== '');
      return;
    }
    setDsnInvalid(false);
    const parsedSslMode = dbSslModesForEngine(parsed.engine).includes(parsed.sslMode) ? parsed.sslMode : '';
    setDraft((prev) => ({
      ...prev,
      ...parsed,
      sslMode: parsedSslMode,
      sslRootCert: parsed.sslRootCert ?? '',
      sslCert: parsed.sslCert ?? '',
      sslKey: parsed.sslKey ?? '',
      alias: !aliasTouched.current
        ? suggestBindingAlias(parsed.database || parsed.host, existingAliases)
        : prev.alias,
    }));
    setParseNote(
      t('settings.db.dialog.dsnParsed', {
        engine: ENGINE_LABELS[parsed.engine],
        host: parsed.host,
        port: parsed.port || DB_ENGINE_PORTS[parsed.engine],
        database: parsed.database,
      }),
    );
    setTest({ kind: 'idle' });
  };

  const missingFields = (): string[] => {
    const missing: string[] = [];
    if (!isValidBindingAlias(draft.alias)) missing.push(t('settings.db.dialog.aliasLabel'));
    if (draft.engine === 'sqlite') {
      if (draft.database.trim() === '') missing.push(t('settings.db.dialog.sqlitePathLabel'));
      return missing;
    }
    if (draft.host.trim() === '') missing.push(t('settings.db.dialog.hostLabel'));
    if (draft.database.trim() === '') missing.push(t('settings.db.dialog.databaseLabel'));
    return missing;
  };

  const portInvalid = (() => {
    if (draft.engine === 'sqlite') return false;
    const port = draft.port.trim();
    if (port === '') return false;
    if (!/^\d{1,5}$/.test(port)) return true;
    const value = Number(port);
    return value < 1 || value > 65535;
  })();

  // Keep the buttons live and say what is missing, instead of greying them out
  // with no explanation.
  const ensureComplete = (): boolean => {
    if (portInvalid) {
      toast.error(t('settings.db.dialog.portInvalid'));
      return false;
    }
    if (draft.engine !== 'sqlite' && draft.username.trim() === '' && draft.password !== '') {
      toast.error(t('settings.db.dialog.passwordNeedsUser'));
      return false;
    }
    if (draft.engine !== 'sqlite' && draft.ssh) {
      if (draft.ssh.host.trim() === '' || draft.ssh.user.trim() === '') {
        toast.error(t('settings.db.dialog.sshMissing'));
        return false;
      }
      if (!Number.isInteger(draft.ssh.port) || draft.ssh.port < 1 || draft.ssh.port > 65535) {
        toast.error(t('settings.db.dialog.sshPortInvalid'));
        return false;
      }
    }
    const missing = missingFields();
    if (missing.length === 0) return true;
    toast.error(t('settings.db.dialog.missingFields', { fields: missing.join(' / ') }));
    return false;
  };

  const draftDirty = React.useMemo(() => {
    const snapshot = (value: DbBindingSpec): string => JSON.stringify([
      value.alias,
      value.engine,
      value.host,
      value.port,
      value.database,
      value.username,
      value.password,
      value.sslMode,
      value.sslRootCert ?? '',
      value.sslCert ?? '',
      value.sslKey ?? '',
      value.readonly,
      value.dbhubVersion,
      value.maxRows,
      value.queryTimeout,
      value.ssh,
      value.tools?.explainSql === true,
      value.tools?.healthCheck === true,
    ]);
    return snapshot(draft) !== snapshot(spec);
  }, [draft, spec]);

  const handleTest = async () => {
    if (!existingId || draftDirty) return;
    if (!ensureComplete()) return;
    const run = ++testRunRef.current;
    setTest({ kind: 'running' });
    // A new binding cannot be probed before it exists; an existing one is
    // probed through its v2 route by id (or a shared definition by slug).
    const result = mode === 'shared'
      ? await runSharedTest(existingId)
      : await runBindingTest({ directory, bindingId: existingId });
    if (run !== testRunRef.current) return;
    setTest(result);
  };

  const handleSshTest = async () => {
    if (!existingId || draftDirty || !draft.ssh) return;
    const run = ++testRunRef.current;
    setSshTest({ kind: 'running' });
    const result = mode === 'shared'
      ? await probeSharedSsh(runtimeFetch, existingId)
      : (!directory
        ? { ok: false, error: 'A project directory is required' }
        : await probeBindingSsh(runtimeFetch, { directory, bindingId: existingId }));
    if (run !== testRunRef.current) return;
    setSshTest({ kind: 'result', result });
  };

  const sshLayerText = (layer: SshProbeLayer): string => {
    switch (layer) {
      case 'ssh': return t('settings.db.dialog.sshLayer.ssh');
      case 'db': return t('settings.db.dialog.sshLayer.db');
      default: return t('settings.db.dialog.sshLayer.unknown');
    }
  };

  const forgetHealthFor = (input: { bindingId: string | null; alias: string }): void => {
    const health = useDbHealthStore.getState();
    if (mode === 'shared') {
      if (input.bindingId) health.forgetShared(input.bindingId);
      health.forgetShared(input.alias);
      return;
    }
    if (input.bindingId) health.forget(directory, input.bindingId);
  };

  const handleSave = async () => {
    if (saving) return;
    if (!ensureComplete()) return;
    if (mode === 'shared' && scopeMode === 'projects' && scopeProjects.length === 0) {
      toast.error(t('settings.sharedDb.scope.empty'));
      return;
    }
    const targetAlias = draft.alias.trim().toLowerCase();
    const originalAlias = spec.alias.trim().toLowerCase();
    const taken = existingAliases.some((alias) => alias.trim().toLowerCase() === targetAlias);
    if (taken && targetAlias !== originalAlias) {
      toast.error(t('settings.db.dialog.nameTaken'));
      return;
    }
    setSaving(true);
    try {
      if (onSave) {
        const wantsDistribution = scopeMode === 'projects' && distribute;
        const result = await onSave(
          draft,
          sharedScopePayload(scopeMode === 'all', scopeProjects),
          { distribute: wantsDistribution },
        );
        if (!result.ok) throw new Error(result.error);
        forgetHealthFor({ bindingId: existingId, alias: targetAlias });
        toast.success(
          t(mode === 'shared' ? 'settings.sharedDb.toast.saved' : 'settings.db.toast.saved', { name: targetAlias }),
          result.notice ? { description: result.notice } : undefined,
        );
        onSaved?.({ id: existingId, alias: targetAlias, spec: draft });
        onClose();
        return;
      }
      if (!directory) throw new Error('A project directory is required');
      const payload = bindingInputOf(draft);
      const saved = await saveBindingRequest(runtimeFetch, directory, {
        id: draft.id,
        payload,
      });
      if (!saved.ok) throw new Error(saved.error);
      await useDbBindingStore.getState().loadState(directory);
      const state = useDbBindingStore.getState().stateByDirectory[directory];
      const savedId = saved.binding?.id
        ?? draft.id
        ?? state?.bindings.find((binding) => binding.alias === payload.alias)?.id
        ?? null;
      forgetHealthFor({ bindingId: spec.id, alias: originalAlias || payload.alias });
      forgetHealthFor({ bindingId: savedId, alias: payload.alias });
      // A rename would otherwise leave the primary pointing at a gone binding,
      // and the primary choice made in this dialog is what new sessions start from.
      if (showPrimarySwitch && (makePrimary || isPrimary)) {
        const primaryResult = await useDbBindingStore.getState().setPrimary(
          directory,
          makePrimary ? savedId : null,
        );
        if (!primaryResult.ok) {
          toast.error(t('settings.db.grid.primaryFailed'), { description: primaryResult.error });
        }
      }
      toast.success(t('settings.db.toast.saved', { name: payload.alias }));
      onSaved?.({ id: savedId, alias: payload.alias, spec: draft });
      onClose();
    } catch (error) {
      toast.error(t(mode === 'shared' ? 'settings.sharedDb.toast.saveFailed' : 'settings.db.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const displayName = spec.alias.trim().toLowerCase() || existingId || '';
  const title = mode === 'shared'
    ? (existingId === null
      ? t('settings.sharedDb.dialog.addTitle')
      : t('settings.sharedDb.dialog.editTitle', { name: displayName }))
    : (existingId === null
      ? t('settings.db.dialog.addTitle')
      : t('settings.db.dialog.editTitle', { name: displayName }));
  const description = mode === 'shared'
    ? t('settings.sharedDb.dialog.description')
    : t('settings.db.dialog.description');

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) { testRunRef.current += 1; onClose(); } }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <DbConnectionFields
          draft={draft}
          patch={patch}
          dsnText={dsnText}
          onDsnChange={applyDsn}
          parseNote={parseNote}
          dsnInvalid={dsnInvalid}
          revealPassword={revealPassword}
          onToggleReveal={() => setRevealPassword((value) => !value)}
          showReadonly={mode !== 'shared'}
          showVersion={mode !== 'shared'}
          aliasLocked={aliasLocked}
          showPrimary={showPrimarySwitch}
          makePrimary={makePrimary}
          onMakePrimaryChange={setMakePrimary}
          npmRegistry={npmRegistry}
        />

        {mode === 'shared' ? (
          <SharedScopeField
            mode={scopeMode}
            onModeChange={setScopeMode}
            selected={scopeProjects}
            onSelectedChange={setScopeProjects}
            defaultProjectId={defaultProjectId}
          />
        ) : null}

        {mode === 'shared' && scopeMode === 'projects' ? (
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--interactive-border)] p-2">
            <Checkbox
              checked={distribute}
              onChange={setDistribute}
              ariaLabel={t('settings.sharedDb.distribute.label')}
            />
            <span className="min-w-0">
              <span className="block typography-meta">{t('settings.sharedDb.distribute.label')}</span>
              <span className="block typography-micro text-muted-foreground">{t('settings.sharedDb.distribute.hint')}</span>
            </span>
          </label>
        ) : null}

        {test.kind === 'ok' ? (
          <div className="rounded-lg bg-green-500/10 px-3 py-2 text-sm text-green-600 dark:text-green-400">
            {t('settings.db.dialog.testOk', { detail: test.detail })}
          </div>
        ) : test.kind === 'error' ? (
          <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {t('settings.db.dialog.testFailed', { detail: test.detail })}
          </div>
        ) : null}

        {sshTest.kind === 'result' ? (
          sshTest.result.ok ? (
            <div className="rounded-lg bg-green-500/10 px-3 py-2 text-sm text-green-600 dark:text-green-400">
              <div>{t('settings.db.dialog.sshTestOk', { detail: sshTest.result.detail ?? '' })}</div>
              {sshTest.result.layer ? <div className="typography-micro">{sshLayerText(sshTest.result.layer)}</div> : null}
              <div className="typography-micro">{t('settings.db.dialog.sshTestBoundary')}</div>
            </div>
          ) : (
            <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <div>{t('settings.db.dialog.sshTestFailed', { detail: sshTest.result.error ?? '' })}</div>
              {sshTest.result.layer ? <div className="typography-micro">{sshLayerText(sshTest.result.layer)}</div> : null}
              <div className="typography-micro">{t('settings.db.dialog.sshTestBoundary')}</div>
            </div>
          )
        ) : null}

        {existingId === null || draftDirty ? (
          <p className="typography-micro text-muted-foreground">{t('settings.db.dialog.testAfterSave')}</p>
        ) : null}
        {(existingId === null || draftDirty) && draft.ssh ? (
          <p className="typography-micro text-muted-foreground">{t('settings.db.dialog.sshTestAfterSave')}</p>
        ) : null}

        <DialogFooter>
          {draft.ssh ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleSshTest()}
              disabled={sshTest.kind === 'running' || existingId === null || draftDirty}
            >
              {sshTest.kind === 'running' ? t('settings.db.dialog.testing') : t('settings.db.dialog.sshTest')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleTest()}
            disabled={test.kind === 'running' || existingId === null || draftDirty}
          >
            {test.kind === 'running' ? t('settings.db.dialog.testing') : t('settings.db.dialog.test')}
          </Button>
          <Button type="button" size="sm" onClick={() => void handleSave()} disabled={saving}>
            {saving
              ? t('settings.db.dialog.saving')
              : t(mode === 'shared' ? 'settings.sharedDb.dialog.save' : 'settings.db.dialog.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

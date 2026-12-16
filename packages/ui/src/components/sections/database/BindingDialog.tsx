import React from 'react';
import { useShallow } from 'zustand/react/shallow';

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
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbHealthStore } from '@/stores/useDbHealthStore';
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import {
  bindingNameOf,
  bindingSlugOf,
  buildDbhubMcpDraft,
  DB_ENGINE_PORTS,
  isValidBindingAlias,
  parseDbConnectionUrl,
  suggestBindingAlias,
  type DbBindingSpec,
  type DbhubMcpDraftOptions,
} from '@/lib/db-bindings/dsn';

import { DbConnectionFields } from './DbConnectionFields';
import { SharedScopeField, type SharedScopeMode } from './SharedScopeField';
import { initialSharedScope, isLocalSharedProject, sharedScopePayload } from './databaseSharedLogic';
import { ENGINE_LABELS } from './bindingSpec';
import { removeBindingToml, runTestConnection, writeBindingToml, type TestState } from './bindingFiles';

interface BindingDialogProps {
  open: boolean;
  spec: DbBindingSpec;
  existingName: string | null;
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
  /** Lets the page drop a cached health result after the entry changes. */
  onSaved?: (name: string, spec: DbBindingSpec) => void;
}

export const BindingDialog: React.FC<BindingDialogProps> = ({
  open,
  spec,
  existingName,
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
  const { createMcp, updateMcp, deleteMcp, loadMcpConfigs } = useMcpConfigStore(useShallow((s) => ({
    createMcp: s.createMcp,
    updateMcp: s.updateMcp,
    deleteMcp: s.deleteMcp,
    loadMcpConfigs: s.loadMcpConfigs,
  })));

  React.useEffect(() => {
    if (open) {
      setDraft(spec);
      setTest({ kind: 'idle' });
      setDsnText('');
      setParseNote(null);
      setDsnInvalid(false);
      setRevealPassword(false);
      setMakePrimary(isPrimary);
      const scope = initialSharedScope({
        existingProjectIds: sharedProjectIds,
        isNewDefinition: existingName === null,
        defaultProjectId,
        hasProjects: useProjectsStore.getState().projects.some(isLocalSharedProject),
      });
      setScopeMode(scope.mode);
      setScopeProjects(scope.selected);
      // A new definition is meant to be used, so offer to enable it now; an
      // edit stays quiet unless the user asks for the same.
      setDistribute(existingName === null);
      aliasTouched.current = existingName !== null || aliasLocked;
      testRunRef.current += 1;
    }
  }, [open, spec, isPrimary, sharedProjectIds, defaultProjectId, existingName]);

  // Any edit invalidates a previous test result — showing "connected" for a
  // host the user just changed is worse than showing nothing.
  const patch = (changes: Partial<DbBindingSpec>) => {
    if ('alias' in changes) aliasTouched.current = true;
    testRunRef.current += 1;
    setDraft((prev) => ({ ...prev, ...changes }));
    setTest({ kind: 'idle' });
  };

  const applyDsn = (raw: string) => {
    // Keep what was pasted: clearing the box made a successful parse look like
    // nothing happened, and it hides the string the fields were derived from.
    setDsnText(raw);
    testRunRef.current += 1;
    setTest({ kind: 'idle' });
    const parsed = parseDbConnectionUrl(raw);
    if (!parsed) {
      setParseNote(null);
      setDsnInvalid(raw.trim() !== '');
      return;
    }
    setDsnInvalid(false);
    setDraft((prev) => ({
      ...prev,
      ...parsed,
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
    if (draft.host.trim() === '') missing.push(t('settings.db.dialog.hostLabel'));
    if (draft.port.trim() === '') missing.push(t('settings.db.dialog.portLabel'));
    if (draft.database.trim() === '') missing.push(t('settings.db.dialog.databaseLabel'));
    return missing;
  };

  const portInvalid = (() => {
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
    if (draft.username.trim() === '' && draft.password !== '') {
      toast.error(t('settings.db.dialog.passwordNeedsUser'));
      return false;
    }
    const missing = missingFields();
    if (missing.length === 0) return true;
    toast.error(t('settings.db.dialog.missingFields', { fields: missing.join(' / ') }));
    return false;
  };

  const handleTest = async () => {
    if (!ensureComplete()) return;
    const run = ++testRunRef.current;
    setTest({ kind: 'running' });
    // Shared definitions always ship a read-only TOML; testing it is enough to
    // prove the connection before anything is saved.
    const result = await runTestConnection(mode === 'shared' ? { ...draft, readonly: true } : draft, directory);
    if (run !== testRunRef.current) return;
    setTest(result);
  };

  const forgetHealthFor = (names: ReadonlyArray<string | null>): void => {
    const health = useDbHealthStore.getState();
    for (const name of names) {
      if (!name) continue;
      if (mode === 'shared') health.forgetShared(bindingSlugOf(name));
      else health.forget(directory, name);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    if (!ensureComplete()) return;
    if (mode === 'shared' && scopeMode === 'projects' && scopeProjects.length === 0) {
      toast.error(t('settings.sharedDb.scope.empty'));
      return;
    }
    const targetName = bindingNameOf(draft.alias);
    const taken = existingAliases.some((alias) => bindingNameOf(alias) === targetName);
    if (taken && existingName !== targetName) {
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
        forgetHealthFor([existingName, targetName]);
        toast.success(
          t(mode === 'shared' ? 'settings.sharedDb.toast.saved' : 'settings.db.toast.saved', { name: targetName }),
          result.notice ? { description: result.notice } : undefined,
        );
        onSaved?.(targetName, draft);
        onClose();
        return;
      }
      const written = await writeBindingToml(draft, directory);
      if (!written.ok) throw new Error(written.error);
      const existingServer = existingName
        ? useMcpConfigStore.getState().getMcpByName(existingName, directory)
        : undefined;
      const draftOptions: DbhubMcpDraftOptions = { disabled: existingServer?.disabled === true };
      if (existingServer?.scope === 'user') draftOptions.scope = 'user';
      const nextDraft = buildDbhubMcpDraft(draft, npmRegistry || null, written.path, draftOptions);
      if (existingName !== null && existingName === nextDraft.name) {
        const updated = await updateMcp(existingName, nextDraft, directory);
        if (!updated.ok) {
          await writeBindingToml(spec, directory).catch(() => null);
          throw new Error(updated.message || 'update failed');
        }
      } else {
        // Create before deleting: the old order could lose the binding entirely
        // when the new entry was rejected.
        const created = await createMcp(nextDraft, directory);
        if (!created.ok) {
          await removeBindingToml(draft.alias, directory);
          throw new Error(created.message || 'create failed');
        }
        if (existingName !== null) {
          const removed = await deleteMcp(existingName, directory);
          if (!removed.ok) {
            await deleteMcp(nextDraft.name, directory);
            await removeBindingToml(draft.alias, directory);
            throw new Error(removed.message || 'remove old failed');
          }
          const oldToml = await removeBindingToml(existingName, directory);
          if (!oldToml.ok) {
            toast.error(t('settings.db.toast.oldTomlCleanupFailed'), { description: oldToml.error });
          }
        }
        if (created.requiresManualRestart) {
          toast.warning(created.message ?? t('settings.db.toast.savedManualRestart'));
        }
      }
      await loadMcpConfigs({ force: true, directory });
      forgetHealthFor([existingName, nextDraft.name]);
      // A rename would otherwise leave primary.json pointing at a gone alias,
      // and the primary choice made in this dialog is what new sessions start from.
      if (showPrimarySwitch && (makePrimary || isPrimary)) {
        const primaryResult = await useDbBindingStore.getState().setPrimary(
          directory,
          makePrimary ? nextDraft.name : null,
        );
        if (!primaryResult.ok) {
          toast.error(t('settings.db.grid.primaryFailed'), { description: primaryResult.error });
        }
      }
      toast.success(t('settings.db.toast.saved', { name: nextDraft.name }));
      onSaved?.(nextDraft.name, draft);
      onClose();
    } catch (error) {
      toast.error(t(mode === 'shared' ? 'settings.sharedDb.toast.saveFailed' : 'settings.db.toast.saveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const title = mode === 'shared'
    ? (existingName === null
      ? t('settings.sharedDb.dialog.addTitle')
      : t('settings.sharedDb.dialog.editTitle', { name: existingName }))
    : (existingName === null
      ? t('settings.db.dialog.addTitle')
      : t('settings.db.dialog.editTitle', { name: existingName }));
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

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => void handleTest()} disabled={test.kind === 'running'}>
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

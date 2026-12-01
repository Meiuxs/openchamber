import React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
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
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import {
  DBHUB_NAME_PREFIX,
  DB_ENGINE_PORTS,
  bindingNameOf,
  bindingSlugOf,
  buildDbhubMcpDraft,
  buildDbhubToml,
  isValidBindingAlias,
  parseDbConnectionUrl,
  suggestBindingAlias,
  summarizeDbhubError,
  type DbBindingSpec,
} from '@/lib/db-bindings/dsn';

import { DbConnectionFields } from './DbConnectionFields';
import { ENGINE_LABELS } from './bindingSpec';

type TestState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'ok'; detail: string }
  | { kind: 'error'; detail: string };

const runTestConnection = async (
  spec: DbBindingSpec,
  directory: string | null,
): Promise<Extract<TestState, { kind: 'ok' | 'error' }>> => {
  try {
    // Send the same TOML the binding will run with: a config dbhub no longer
    // accepts then fails here instead of only after the binding is saved.
    const response = await runtimeFetch('/api/db/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(directory ? { 'x-opencode-directory': directory } : {}),
      },
      body: JSON.stringify({ toml: buildDbhubToml(spec), dbhubVersion: spec.dbhubVersion }),
    });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; detail?: string; error?: string }
      | null;
    if (response.ok && payload?.ok) {
      return { kind: 'ok', detail: payload.detail ?? '' };
    }
    return { kind: 'error', detail: summarizeDbhubError(payload?.error ?? `HTTP ${response.status}`) };
  } catch (error) {
    return { kind: 'error', detail: summarizeDbhubError(error instanceof Error ? error.message : String(error)) };
  }
};

/** Persist the binding's dbhub.toml and return its absolute path. */
const writeBindingToml = async (
  spec: DbBindingSpec,
  directory: string | null,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
  const alias = bindingNameOf(spec.alias).slice(DBHUB_NAME_PREFIX.length);
  const response = await runtimeFetch('/api/db/binding', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(directory ? { 'x-opencode-directory': directory } : {}),
    },
    body: JSON.stringify({ alias, toml: buildDbhubToml(spec) }),
  });
  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; path?: string; error?: string }
    | null;
  if (response.ok && payload?.ok && payload.path) return { ok: true, path: payload.path };
  return { ok: false, error: payload?.error ?? `HTTP ${response.status}` };
};

/**
 * Accepts either the alias or the full entry name: the rename path passes the
 * entry name, and re-prefixing it silently removed nothing.
 */
export const removeBindingToml = async (aliasOrName: string, directory: string | null): Promise<void> => {
  const slug = bindingSlugOf(aliasOrName);
  await runtimeFetch(`/api/db/binding?alias=${encodeURIComponent(slug)}`, {
    method: 'DELETE',
    headers: directory ? { 'x-opencode-directory': directory } : {},
  }).catch(() => undefined);
};

export interface BindingDialogProps {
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
  onSave?: (spec: DbBindingSpec) => Promise<{ ok: true } | { ok: false; error: string }>;
  aliasLocked?: boolean;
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
  aliasLocked = false,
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
  const aliasTouched = React.useRef(false);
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
      aliasTouched.current = false;
    }
  }, [open, spec, isPrimary]);

  // Any edit invalidates a previous test result — showing "connected" for a
  // host the user just changed is worse than showing nothing.
  const patch = (changes: Partial<DbBindingSpec>) => {
    setDraft((prev) => ({ ...prev, ...changes }));
    setTest({ kind: 'idle' });
  };

  const applyDsn = (raw: string) => {
    // Keep what was pasted: clearing the box made a successful parse look like
    // nothing happened, and it hides the string the fields were derived from.
    setDsnText(raw);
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
      alias:
        prev.alias.trim() === '' && !aliasTouched.current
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
    const missing = missingFields();
    if (missing.length === 0) return true;
    toast.error(t('settings.db.dialog.missingFields', { fields: missing.join(' / ') }));
    return false;
  };

  const handleTest = async () => {
    if (!ensureComplete()) return;
    setTest({ kind: 'running' });
    // Shared definitions always ship a read-only TOML; testing it is enough to
    // prove the connection before anything is saved.
    setTest(await runTestConnection(mode === 'shared' ? { ...draft, readonly: true } : draft, directory));
  };

  const handleSave = async () => {
    if (saving) return;
    if (!ensureComplete()) return;
    const targetName = bindingNameOf(draft.alias);
    const taken = existingAliases.some((alias) => bindingNameOf(alias) === targetName);
    if (taken && existingName !== targetName) {
      toast.error(t('settings.db.dialog.nameTaken'));
      return;
    }
    setSaving(true);
    try {
      if (onSave) {
        const result = await onSave(draft);
        if (!result.ok) throw new Error(result.error);
        toast.success(t(mode === 'shared' ? 'settings.sharedDb.toast.saved' : 'settings.db.toast.saved', { name: targetName }));
        onClose();
        return;
      }
      const written = await writeBindingToml(draft, directory);
      if (!written.ok) throw new Error(written.error);
      const nextDraft = buildDbhubMcpDraft(draft, npmRegistry || null, written.path);
      if (existingName !== null && existingName === nextDraft.name) {
        const updated = await updateMcp(existingName, nextDraft, directory);
        if (!updated.ok) throw new Error(updated.message || 'update failed');
      } else {
        // Create before deleting: the old order could lose the binding entirely
        // when the new entry was rejected.
        const created = await createMcp(nextDraft, directory);
        if (!created.ok) throw new Error(created.message || 'create failed');
        if (existingName !== null) {
          const removed = await deleteMcp(existingName, directory);
          if (removed.ok) await removeBindingToml(existingName, directory);
        }
        if (created.requiresManualRestart) {
          toast.warning(created.message ?? t('settings.db.toast.savedManualRestart'));
        }
      }
      await loadMcpConfigs({ force: true, directory });
      // A rename would otherwise leave primary.json pointing at a gone alias,
      // and the primary choice made in this dialog is what new sessions start from.
      const desiredPrimary = showPrimarySwitch ? makePrimary : isPrimary;
      if (desiredPrimary) {
        await useDbBindingStore.getState().setPrimary(directory, nextDraft.name);
      } else if (isPrimary) {
        await useDbBindingStore.getState().setPrimary(directory, null);
      }
      toast.success(t('settings.db.toast.saved', { name: nextDraft.name }));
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
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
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

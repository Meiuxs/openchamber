import React from 'react';

import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import {
  requestDbRuntime,
  requestDbRuntimeInstall,
  type DbRuntimeState,
} from '@/lib/db-bindings/api';

const POLL_INTERVAL_MS = 2000;
const MAX_POLLS = 150;

/**
 * Compact dbhub runtime status strip. Fetches once on mount, optionally polls
 * with a bounded timeout only while an install is running, and keeps failures
 * non-blocking for the rest of the database page.
 */
export const RuntimeBanner: React.FC = () => {
  const { t } = useI18n();
  const [state, setState] = React.useState<DbRuntimeState | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const mounted = React.useRef(true);
  const pollsRef = React.useRef(0);

  const refresh = React.useCallback(async () => {
    try {
      const next = await requestDbRuntime(runtimeFetch);
      if (mounted.current) setState(next);
    } catch {
      // A missing or failing runtime route must not disturb the database page.
    }
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  React.useEffect(() => {
    if (!state || state.phase !== 'installing') {
      pollsRef.current = 0;
      return;
    }
    if (pollsRef.current >= MAX_POLLS) return;
    pollsRef.current += 1;
    const timer = setTimeout(() => {
      void refresh();
    }, POLL_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [state, refresh]);

  const install = async (registry?: 'npmmirror') => {
    setBusy(true);
    setActionError(null);
    const result = await requestDbRuntimeInstall(runtimeFetch, registry ? { registry } : {});
    if (!mounted.current) return;
    if (result.ok) {
      pollsRef.current = 0;
      setState(result.state);
    } else {
      setActionError(result.error);
    }
    setBusy(false);
  };

  if (!state) return null;

  const installing = state.phase === 'installing';
  // `phase` tracks an install started in this server process. A runtime found
  // through the override, PATH, global install or managed directory is already
  // usable after a restart, even while phase is still `idle`.
  const installed = state.phase === 'success'
    || (state.phase === 'idle' && state.source !== undefined && state.source !== 'npx');
  const disabled = busy || installing;

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2">
      <span className="typography-meta font-medium">{t('settings.db.runtime.label')}</span>

      {installed ? (
        <span className="typography-micro text-emerald-600 dark:text-emerald-400">
          {t('settings.db.runtime.installed', { version: state.version })}
        </span>
      ) : state.phase === 'installing' ? (
        <span className="typography-micro text-muted-foreground">
          {t('settings.db.runtime.installing', { version: state.version })}
        </span>
      ) : state.phase === 'failed' ? (
        <span className="typography-micro text-destructive">
          {t('settings.db.runtime.failed', { error: state.error ?? '' })}
        </span>
      ) : (
        <span className="typography-micro text-muted-foreground">
          {t('settings.db.runtime.missing')}
        </span>
      )}

      {state.phase === 'idle' && !installed ? (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void install()}>
          {t('settings.db.runtime.install')}
        </Button>
      ) : null}
      {state.phase === 'failed' ? (
        <>
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void install()}>
            {t('settings.db.runtime.retry')}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => void install('npmmirror')}>
            {t('settings.db.runtime.retryMirror')}
          </Button>
        </>
      ) : null}

      {actionError ? (
        <span className="typography-micro text-destructive">
          {t('settings.db.runtime.installFailed', { error: actionError })}
        </span>
      ) : null}
    </div>
  );
};

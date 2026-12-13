/**
 * Naming an automation session, from the surface that lists it.
 *
 * The session is hidden from the main sidebar, so its title is the only handle
 * a person has on it; the dialog therefore shows the title the server currently
 * holds, keeps the typed words when the save fails, and reports a read failure
 * instead of offering an empty field that would silently overwrite the name.
 */
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { renameUnlistedSession } from '@/sync/session-actions';

import { rememberSessionTitle } from './useSessionTitles';

export type RenameTarget = {
  sessionId: string;
  /** The worktree the session runs in; it has no entry in any live store. */
  directory: string | null;
  iid: number;
  currentTitle: string | null;
  /** Whether `currentTitle` was actually read; false starts the field empty. */
  titleKnown: boolean;
};

export const SessionRenameDialog: React.FC<{
  target: RenameTarget | null;
  onClose: () => void;
  onRenamed?: (sessionId: string, title: string) => void;
}> = ({ target, onClose, onRenamed }) => {
  const { t } = useI18n();
  const [title, setTitle] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  const sessionId = target?.sessionId ?? null;
  React.useEffect(() => {
    if (!sessionId) return;
    setTitle(target?.currentTitle ?? '');
    setFailed(false);
    // Only the session being renamed resets the field; a re-render of the list
    // behind the dialog must not erase what was typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const trimmed = title.trim();
  const canSave = trimmed.length > 0 && !saving;

  const save = async () => {
    if (!target || !canSave) return;
    setSaving(true);
    setFailed(false);
    try {
      await renameUnlistedSession(target.sessionId, trimmed, target.directory);
      rememberSessionTitle(target.sessionId, trimmed);
      onRenamed?.(target.sessionId, trimmed);
      toast.success(t('gitlabRuns.session.rename.done'));
      onClose();
    } catch {
      setFailed(true);
      toast.error(t('gitlabRuns.session.rename.failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-w-md">
        {target ? (
          <form
            onSubmit={(event) => { event.preventDefault(); void save(); }}
          >
            <DialogHeader>
              <DialogTitle>{t('gitlabRuns.session.rename.title')}</DialogTitle>
              <DialogDescription>{t('gitlabRuns.session.rename.aria', { iid: target.iid })}</DialogDescription>
            </DialogHeader>
            <label className="mt-3 block typography-meta text-muted-foreground" htmlFor="automation-session-title">
              {t('gitlabRuns.session.rename.field')}
            </label>
            <Input
              id="automation-session-title"
              autoFocus
              value={title}
              disabled={saving}
              onChange={(event) => setTitle(event.target.value)}
            />
            {failed ? (
              <p role="alert" className="mt-2 typography-meta text-[var(--status-error-text)]">
                {t('gitlabRuns.session.rename.failed')}
              </p>
            ) : !target.titleKnown ? (
              <p className="mt-2 typography-meta text-muted-foreground">
                {t('gitlabRuns.session.rename.loadFailed')}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-9" onClick={onClose} disabled={saving}>
                {t('gitlabRuns.session.rename.cancel')}
              </Button>
              <Button type="submit" className="h-9" disabled={!canSave}>
                {t('gitlabRuns.session.rename.save')}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

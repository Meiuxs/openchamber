import React from 'react';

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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { isValidBindingAlias, type DbBindingView } from '@/lib/db-bindings/dsn';
import { copyBindingRequest } from '@/lib/db-bindings/api';
import { locationOf } from '@/lib/locations/location';

import { projectLabelOf } from './databaseSharedLogic';

interface CopyBindingDialogProps {
  binding: DbBindingView | null;
  directory: string | null;
  onClose: () => void;
  onCopied?: (targetDirectory: string, copied: DbBindingView | null) => void | Promise<void>;
}

export const CopyBindingDialog: React.FC<CopyBindingDialogProps> = ({
  binding,
  directory,
  onClose,
  onCopied,
}) => {
  const [copying, setCopying] = React.useState(false);
  return (
    <Dialog open={binding !== null} onOpenChange={(open) => { if (!open && !copying) onClose(); }}>
      <DialogContent className="max-w-md">
        {binding ? (
          <CopyBindingForm
            key={`${directory ?? ''}:${binding.id}`}
            binding={binding}
            directory={directory}
            copying={copying}
            onCopyingChange={setCopying}
            onClose={onClose}
            onCopied={onCopied}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

interface CopyBindingFormProps {
  binding: DbBindingView;
  directory: string | null;
  copying: boolean;
  onCopyingChange: (copying: boolean) => void;
  onClose: () => void;
  onCopied?: (targetDirectory: string, copied: DbBindingView | null) => void | Promise<void>;
}

const CopyBindingForm: React.FC<CopyBindingFormProps> = ({
  binding,
  directory,
  copying,
  onCopyingChange,
  onClose,
  onCopied,
}) => {
  const { t } = useI18n();
  const projects = useProjectsStore((state) => state.projects);
  const localProjects = React.useMemo(
    () => projects.filter((project) => locationOf(project.path).kind === 'local' && project.path !== directory),
    [directory, projects],
  );
  const [target, setTarget] = React.useState(localProjects[0]?.path ?? '');
  const [alias, setAlias] = React.useState(binding.alias);

  const aliasValid = isValidBindingAlias(alias.trim());
  const canCopy = directory !== null && target !== '' && aliasValid && !copying;
  const targetProject = localProjects.find((project) => project.path === target);

  const handleCopy = async () => {
    if (!directory || !canCopy) return;
    onCopyingChange(true);
    try {
      const result = await copyBindingRequest(runtimeFetch, {
        fromDirectory: directory,
        bindingId: binding.id,
        toDirectory: target,
        newAlias: alias.trim(),
      });
      if (!result.ok) {
        toast.error(t('settings.db.toast.copyFailed'), { description: result.error });
        return;
      }
      const targetLabel = targetProject ? projectLabelOf(targetProject) : target;
      toast.success(t('settings.db.toast.copied', {
        name: result.binding?.alias ?? alias.trim(),
        project: targetLabel,
      }));
      await onCopied?.(target, result.binding);
      onClose();
    } catch (error) {
      toast.error(t('settings.db.toast.copyFailed'), {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      onCopyingChange(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('settings.db.copyDialog.title', { name: binding.alias })}</DialogTitle>
        <DialogDescription>{t('settings.db.copyDialog.description')}</DialogDescription>
      </DialogHeader>

      {localProjects.length === 0 ? (
        <p className="typography-meta text-muted-foreground">{t('settings.db.copyDialog.noProjects')}</p>
      ) : (
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="typography-meta text-muted-foreground">{t('settings.db.copyDialog.projectLabel')}</span>
            <Select value={target} onValueChange={(value) => { if (value) setTarget(value); }}>
              <SelectTrigger aria-label={t('settings.db.copyDialog.projectPlaceholder')}>
                <SelectValue placeholder={t('settings.db.copyDialog.projectPlaceholder')}>
                  {targetProject ? projectLabelOf(targetProject) : undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent fitContent>
                {localProjects.map((project) => (
                  <SelectItem key={project.id} value={project.path} className="max-w-[22rem] truncate">
                    {projectLabelOf(project)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="block space-y-1">
            <span className="typography-meta text-muted-foreground">
              {t('settings.db.copyDialog.aliasLabel', { name: binding.alias })}
            </span>
            <Input
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              spellCheck={false}
              aria-label={t('settings.db.copyDialog.aliasLabel', { name: binding.alias })}
            />
            <span className="block typography-micro text-muted-foreground">
              {aliasValid
                ? t('settings.db.copyDialog.aliasHint', { name: binding.alias })
                : t('settings.db.copyDialog.aliasInvalid')}
            </span>
          </label>
        </div>
      )}

      <DialogFooter>
        <Button variant="outline" size="sm" onClick={onClose} disabled={copying}>
          {t('settings.common.actions.cancel')}
        </Button>
        <Button size="sm" onClick={() => void handleCopy()} disabled={!canCopy}>
          {copying ? t('settings.db.copyDialog.copying') : t('settings.db.copyDialog.confirm')}
        </Button>
      </DialogFooter>
    </>
  );
};

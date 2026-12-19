import * as React from 'react';
import { canRequestNativeDirectoryAccess, requestDirectoryAccess } from '@/lib/desktop';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';

export const useWorktreeLocationSetting = () => {
  const [value, setValue] = React.useState('');
  const [perProjectFolder, setPerProjectFolderState] = React.useState(true);
  const [isLoading, setIsLoading] = React.useState(true);
  const savedValue = React.useRef('');
  const savedPerProjectFolder = React.useRef(true);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const data = await loadDesktopSettings().catch(() => null);
      if (cancelled || !data) return;
      const directory = data.worktreeDirectory ?? '';
      const nested = data.worktreePerProjectFolder !== false;
      savedValue.current = directory;
      savedPerProjectFolder.current = nested;
      setValue(directory);
      setPerProjectFolderState(nested);
    };
    void load().finally(() => {
      if (!cancelled) setIsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const commitDirectory = React.useCallback(async (next: string) => {
    const trimmed = next.trim();
    if (trimmed === savedValue.current) return;
    savedValue.current = trimmed;
    setValue(trimmed);
    await updateDesktopSettings({ worktreeDirectory: trimmed }).catch(() => {});
  }, []);

  const setPerProjectFolder = React.useCallback(async (next: boolean) => {
    if (next === savedPerProjectFolder.current) return;
    savedPerProjectFolder.current = next;
    setPerProjectFolderState(next);
    await updateDesktopSettings({ worktreePerProjectFolder: next }).catch(() => {});
  }, []);

  const browse = React.useCallback(async () => {
    if (!canRequestNativeDirectoryAccess()) return;
    const selected = await requestDirectoryAccess(value.trim()).catch(() => null);
    if (selected?.success && selected.path) {
      await commitDirectory(selected.path);
    }
  }, [commitDirectory, value]);

  return {
    value,
    setValue,
    perProjectFolder,
    setPerProjectFolder,
    isLoading,
    commitDirectory,
    browse,
  };
};

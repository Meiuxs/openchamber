import * as React from 'react';
import { canRequestNativeDirectoryAccess, requestDirectoryAccess } from '@/lib/desktop';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';

export const useArtifactsDirectorySetting = () => {
  const [value, setValue] = React.useState('');
  const [isLoading, setIsLoading] = React.useState(true);
  const savedValue = React.useRef('');

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const data = await loadDesktopSettings().catch(() => null);
      if (cancelled || !data) return;
      const current = data.artifactsDirectory ?? '';
      savedValue.current = current;
      setValue(current);
    };
    void load().finally(() => {
      if (!cancelled) setIsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const commit = React.useCallback(async (next: string) => {
    const trimmed = next.trim();
    if (trimmed === savedValue.current) return;
    savedValue.current = trimmed;
    setValue(trimmed);
    await updateDesktopSettings({ artifactsDirectory: trimmed }).catch(() => {});
  }, []);

  const browse = React.useCallback(async () => {
    if (!canRequestNativeDirectoryAccess()) return;
    const selected = await requestDirectoryAccess(value.trim()).catch(() => null);
    if (selected?.success && selected.path) {
      await commit(selected.path);
    }
  }, [commit, value]);

  return { value, setValue, isLoading, commit, browse };
};

const codeGraphDirectoryKey = (directory: string): string => {
  const replaced = directory.replace(/\\/g, '/');
  const trimmed = replaced.length > 1 ? replaced.replace(/\/+$/, '') : replaced;
  if (/^[a-zA-Z]:\//.test(trimmed) || trimmed.startsWith('//')) return trimmed.toLowerCase();
  return trimmed;
};

export const sameCodeGraphDirectory = (left: string | null | undefined, right: string | null | undefined): boolean => {
  if (!left || !right) return false;
  return codeGraphDirectoryKey(left) === codeGraphDirectoryKey(right);
};

export const findCodeGraphStatus = <Status extends { directory: string }>(
  statusByDirectory: Record<string, Status>,
  directory: string,
): Status | undefined => {
  if (!directory) return undefined;
  const direct = statusByDirectory[directory];
  if (direct) return direct;
  const key = codeGraphDirectoryKey(directory);
  for (const [candidate, status] of Object.entries(statusByDirectory)) {
    if (codeGraphDirectoryKey(candidate) === key) return status;
  }
  return undefined;
};

export const isCodeGraphStatusEventForDirectory = (
  event: { type?: string; directory?: string | null },
  directory: string,
): boolean => (
  event.type === 'codegraph-status'
  && sameCodeGraphDirectory(event.directory, directory)
);

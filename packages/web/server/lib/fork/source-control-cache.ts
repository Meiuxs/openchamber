import { invalidateStatusCache } from '../git/service.js';

export const invalidateSourceControlStatus = (directory: string) => {
  invalidateStatusCache(directory);
};

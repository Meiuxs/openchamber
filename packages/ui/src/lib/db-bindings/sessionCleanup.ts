import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useSqlExecutionStore } from '@/stores/useSqlExecutionStore';
import { useInputStore } from '@/sync/input-store';

export const cleanupDeletedDbSessionState = (sessionId: string): void => {
  useDbBindingStore.getState().forgetSession(sessionId);
  useSqlExecutionStore.getState().clearSession(sessionId);
  useInputStore.getState().dropSessionSyntheticParts(sessionId);
};

import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbHealthStore } from '@/stores/useDbHealthStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import { useSqlExecutionStore } from '@/stores/useSqlExecutionStore';
import { useInputStore } from '@/sync/input-store';

export const resetDbRuntimeStateForRuntimeSwitch = (): void => {
  useDbBindingStore.getState().resetForRuntimeSwitch();
  useDbSharedStore.getState().resetForRuntimeSwitch();
  useDbHealthStore.getState().resetForRuntimeSwitch();
  useSqlExecutionStore.getState().clearAll();
  useInputStore.getState().resetSyntheticPartsForRuntimeSwitch();
};

import type { DbBindingView } from './types.js';

export const isUsableBindingView = (binding: Pick<DbBindingView, 'disabled' | 'status'>): boolean =>
  !binding.disabled && binding.status === 'ready';

export const chooseBindingForSession = <T extends Pick<DbBindingView, 'id' | 'disabled' | 'status'>>(
  bindings: readonly T[],
  primaryId: string | null,
  selectedId: string | null,
): T | null => {
  const byId = (id: string | null): T | null => (id ? bindings.find((binding) => binding.id === id) ?? null : null);
  const selected = byId(selectedId);
  const primary = byId(primaryId);
  const usable = (binding: T | null): binding is T => binding !== null && isUsableBindingView(binding);
  return (usable(selected) ? selected : null)
    ?? (usable(primary) ? primary : null)
    ?? bindings.find(isUsableBindingView)
    ?? selected
    ?? primary
    ?? bindings[0]
    ?? null;
};

export const effectiveBindingIdOf = <T extends Pick<DbBindingView, 'id' | 'disabled' | 'status'>>(
  bindings: readonly T[],
  primaryId: string | null,
  selectedId: string | null,
): string | null => {
  const chosen = chooseBindingForSession(bindings, primaryId, selectedId);
  return chosen !== null && isUsableBindingView(chosen) ? chosen.id : null;
};

/**
 * Carries a "edit this shared definition" request across the settings page
 * switch from a project binding card to the shared library view. The shared
 * library keeps the request until the matching definition is loaded, so a
 * stale or not-yet-refreshed library neither drops it nor opens the wrong one.
 */
let pendingSharedSlug: string | null = null;

export const requestSharedEdit = (slug?: string): void => {
  pendingSharedSlug = slug ?? null;
};

export const peekSharedEdit = (): string | null => pendingSharedSlug;

export const clearSharedEdit = (): void => {
  pendingSharedSlug = null;
};

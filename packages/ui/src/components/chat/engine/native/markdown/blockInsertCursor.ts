interface BlockWrapper {
  wrapper: HTMLElement | null;
}

export const resolveBlockInsertCursor = (
  blocks: readonly BlockWrapper[],
  index: number,
  previousWrapper: HTMLElement | null,
  hasWrapper: boolean,
  root: HTMLElement,
): Node | null => {
  if (index + 1 >= blocks.length || previousWrapper || !hasWrapper) return null;
  let before = index - 1;
  while (before >= 0 && !blocks[before].wrapper) before--;
  const anchor = blocks[before]?.wrapper;
  return anchor ? anchor.nextSibling : root.firstChild;
};

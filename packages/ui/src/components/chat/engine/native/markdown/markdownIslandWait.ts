interface MarkdownIslandView {
  readonly element: HTMLElement;
}

const waiting = new WeakMap<MarkdownIslandView, boolean>();

export const resetIslandWait = (view: MarkdownIslandView): void => {
  waiting.set(view, false);
};

export const noteIslandWait = (view: MarkdownIslandView, brought: boolean): void => {
  if (brought) waiting.set(view, true);
};

export const markdownAwaitsIslands = (view: MarkdownIslandView): boolean => waiting.get(view) === true;

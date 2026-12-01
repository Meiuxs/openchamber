export const codeGraphRestartHint = ({ external, skipStart }: { external: boolean; skipStart: boolean }): string | null =>
  external || skipStart ? 'Restart OpenCode to load the new CodeGraph runtime.' : null;

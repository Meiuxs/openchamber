export type CliSymbol = {
  name: string;
  kind: string;
  filePath: string;
  startLine?: number;
};

export type CliNodeDetail = {
  node: (CliSymbol & { endLine?: number; signature?: string | null }) | null;
  source: string | null;
  callers: CliSymbol[];
  callees: CliSymbol[];
};

const HEADER = /^\*\*(.+?)\*\*\s+\(([A-Za-z][A-Za-z ]{0,30})\)\s*$/;
const LOCATION = /^\*\*Location:\*\*\s+(.+):(\d+)\s*$/;
const SIGNATURE = /^\*\*Signature:\*\*\s+`(.*)`\s*$/;
const CALLED_BY = /^\*\*Called by ←\*\*\s*(.*)$/;
const CALLS = /^\*\*Calls →\*\*\s*(.*)$/;
const TRAIL_ENTRY = /([^,()]+?)\s+\(([^()]+):(\d+)\)/g;
const FENCE = /^```/;
const LINE_NUMBER = /^\s*\d+\t/;

const trailSymbols = (line: string): CliSymbol[] => {
  const symbols: CliSymbol[] = [];
  for (const match of line.matchAll(TRAIL_ENTRY)) {
    const name = match[1]?.trim();
    const filePath = match[2]?.trim();
    const startLine = Number.parseInt(match[3] ?? '', 10);
    if (!name || !filePath || !Number.isInteger(startLine)) continue;
    symbols.push({ name, kind: '', filePath, startLine });
  }
  return symbols;
};

export const parseNodeOutput = (stdout: string): CliNodeDetail => {
  const detail: CliNodeDetail = { node: null, source: null, callers: [], callees: [] };
  const source: string[] = [];
  let inFence = false;
  let sawFence = false;

  for (const raw of stdout.split(/\r?\n/)) {
    if (FENCE.test(raw)) {
      if (inFence) {
        inFence = false;
      } else if (!sawFence) {
        sawFence = true;
        inFence = true;
      }
      continue;
    }
    if (inFence) {
      source.push(raw.replace(LINE_NUMBER, ''));
      continue;
    }

    const calledBy = CALLED_BY.exec(raw);
    if (calledBy) {
      detail.callers.push(...trailSymbols(calledBy[1] ?? ''));
      continue;
    }
    const calls = CALLS.exec(raw);
    if (calls) {
      detail.callees.push(...trailSymbols(calls[1] ?? ''));
      continue;
    }

    if (!detail.node) {
      const header = HEADER.exec(raw);
      if (header?.[1] && header[2]) {
        detail.node = { name: header[1].trim(), kind: header[2].trim(), filePath: '', startLine: 1 };
        continue;
      }
    }
    if (!detail.node) continue;

    const location = LOCATION.exec(raw);
    if (location?.[1]) {
      detail.node.filePath = location[1].trim();
      detail.node.startLine = Number.parseInt(location[2] ?? '', 10) || 1;
      continue;
    }
    const signature = SIGNATURE.exec(raw);
    if (signature) {
      detail.node.signature = signature[1] ?? '';
    }
  }

  while (source.length > 0 && source[source.length - 1]?.trim() === '') source.pop();
  detail.source = source.length > 0 ? source.join('\n') : null;
  return detail;
};

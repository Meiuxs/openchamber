import { resolveCodeGraphProject } from './resolve.js';
import type { CodeGraphResolution } from './contracts.js';

export const INSTRUCTIONS_MAX = 4096;
export const INSTRUCTIONS_TTL_MS = 10_000;

type Resolver = (directory: string) => Promise<CodeGraphResolution>;

export type GuestInstruction = { guestId: string; text: string };

const resolveProject: Resolver = (directory) => resolveCodeGraphProject(directory);

const bounded = (text: string) => (text.length <= INSTRUCTIONS_MAX ? text : `${text.slice(0, INSTRUCTIONS_MAX - 1)}…`);

const CANDIDATE_HEADER = 'CodeGraph indexes each subproject of this workspace separately:';
const CANDIDATE_GUIDANCE = 'When you call codegraph_explore, pass projectPath with the absolute path of one of these subprojects so the tool reads its index.';

const renderCandidates = (candidates: Array<{ path: string }>): string => {
  const lines = candidates.map((candidate) => `- ${candidate.path}`);
  const full = [CANDIDATE_HEADER, ...lines, CANDIDATE_GUIDANCE].join('\n');
  if (full.length <= INSTRUCTIONS_MAX) return full;
  const kept: string[] = [];
  for (const line of lines) {
    const next = [CANDIDATE_HEADER, ...kept, line, '…', CANDIDATE_GUIDANCE].join('\n');
    if (next.length > INSTRUCTIONS_MAX) break;
    kept.push(line);
  }
  return bounded([CANDIDATE_HEADER, ...kept, '…', CANDIDATE_GUIDANCE].join('\n'));
};

const render = (resolution: CodeGraphResolution): string => {
  if (resolution.kind === 'candidates') return renderCandidates(resolution.candidates);
  if (resolution.kind === 'indexed' && resolution.viaSubScan) {
    return `CodeGraph indexes this workspace at ${resolution.root} (a subproject of the opened directory). When you call codegraph_explore, pass projectPath="${resolution.root}" so the tool reads that index.`;
  }
  return '';
};

export const codegraphInstructionText = async (directory: string, resolve: Resolver = resolveProject): Promise<string> => {
  try {
    return bounded(render(await resolve(directory)));
  } catch {
    return '';
  }
};

export const createCodeGraphInstructions = ({
  resolve = resolveProject,
  ttlMs = INSTRUCTIONS_TTL_MS,
}: {
  resolve?: Resolver;
  ttlMs?: number;
}) => {
  const cache = new Map<string, { at: number; text: Promise<string> }>();
  const CACHE_LIMIT = 256;
  const text = (directory: string): Promise<string> => {
    const cached = cache.get(directory);
    if (cached && Date.now() - cached.at < ttlMs) return cached.text;
    const answer = codegraphInstructionText(directory, resolve);
    cache.delete(directory);
    cache.set(directory, { at: Date.now(), text: answer });
    while (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
    return answer;
  };
  return { text };
};

export const withCodeGraphInstruction = (base: GuestInstruction[], guestId: string, text: string): GuestInstruction[] => {
  const existing = base.find((entry) => entry.guestId === guestId);
  if (!existing) return [...base, { guestId, text }];
  return base.map((entry) => (entry.guestId === guestId ? { ...entry, text: entry.text.trim() ? `${entry.text.trim()}\n\n${text}` : text } : entry));
};

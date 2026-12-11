import { stripAnsi } from '../markdown/highlightsEngine';
import { useInputStore } from '@/sync/input-store';

export const EXPLAIN_CODE_MAX_CHARS = 6000;
export const EXPLAIN_OUTPUT_MAX_CHARS = 2000;

type ExplainPromptInput =
    | { kind: 'code'; instruction: string; language: string; code: string }
    | { kind: 'command'; instruction: string; command: string; output?: string | null };

const normalize = (text: string): string => text.replace(/\r\n?/g, '\n');

const fenceFor = (text: string): string => {
    let longest = 0;
    for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
    return '`'.repeat(Math.max(3, longest + 1));
};

const fenced = (text: string, language: string): string => {
    const fence = fenceFor(text);
    return `${fence}${language}\n${text}\n${fence}`;
};

const clipStart = (text: string, limit: number): string =>
    text.length > limit ? `${text.slice(0, limit)}\n…` : text;

const clipEnd = (text: string, limit: number): string =>
    text.length > limit ? `…\n${text.slice(-limit)}` : text;

export const buildExplainPrompt = (input: ExplainPromptInput): string => {
    if (input.kind === 'code') {
        const code = stripAnsi(normalize(input.code)).replace(/\n+$/, '');
        return `${input.instruction}\n\n${fenced(clipStart(code, EXPLAIN_CODE_MAX_CHARS), input.language || 'text')}`;
    }
    const command = stripAnsi(normalize(input.command)).trimEnd();
    const output = stripAnsi(normalize(input.output ?? '')).trimEnd();
    const blocks = [fenced(command, 'bash')];
    if (output) blocks.push(fenced(clipEnd(output, EXPLAIN_OUTPUT_MAX_CHARS), 'text'));
    return `${input.instruction}\n\n${blocks.join('\n\n')}`;
};

export const requestBtwExplanation = (parentSessionId: string, prompt: string): void => {
    useInputStore.getState().requestBtwComposer({
        parentSessionId,
        text: prompt,
        submit: true,
    });
};

type CodeExplainActionInput = {
    surface: string;
    proposal: boolean | undefined;
    settledReply: { sessionId: string } | null | undefined;
    incomplete: boolean | undefined;
    language: string;
    source: string;
    instruction: string;
};

export const btwCodeExplainAction = (input: CodeExplainActionInput): (() => void) | null => {
    if (input.surface === 'peek' || input.proposal || !input.settledReply || input.incomplete || !input.source.trim()) return null;
    const { settledReply, language, source, instruction } = input;
    return () => {
        requestBtwExplanation(settledReply.sessionId, buildExplainPrompt({
            kind: 'code',
            instruction,
            language: language.toLowerCase() === 'ansi' ? 'text' : language,
            code: source,
        }));
    };
};

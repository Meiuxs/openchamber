import { beforeEach, describe, expect, test } from 'bun:test';
import { useInputStore } from '@/sync/input-store';
import {
    EXPLAIN_CODE_MAX_CHARS,
    EXPLAIN_OUTPUT_MAX_CHARS,
    buildExplainPrompt,
    requestBtwExplanation,
} from './btwExplain';

const INSTRUCTION = 'Explain the code below.';

describe('buildExplainPrompt', () => {
    test('wraps code in a fence with its language', () => {
        expect(buildExplainPrompt({
            kind: 'code',
            instruction: INSTRUCTION,
            language: 'ts',
            code: 'const answer = 42;',
        })).toBe(`${INSTRUCTION}\n\n\`\`\`ts\nconst answer = 42;\n\`\`\``);
    });

    test('uses a longer fence when the code contains backticks', () => {
        const prompt = buildExplainPrompt({
            kind: 'code',
            instruction: INSTRUCTION,
            language: 'md',
            code: 'Use ```bash to open a fence.',
        });
        expect(prompt).toContain('````md\nUse ```bash to open a fence.\n````');
    });

    test('strips ANSI escapes', () => {
        const prompt = buildExplainPrompt({
            kind: 'code',
            instruction: INSTRUCTION,
            language: 'text',
            code: '\u001B[32mok\u001B[0m',
        });
        expect(prompt).toContain('```text\nok\n```');
    });

    test('keeps the beginning of an oversized code block', () => {
        const code = `${'a'.repeat(EXPLAIN_CODE_MAX_CHARS)}tail`;
        const prompt = buildExplainPrompt({ kind: 'code', instruction: INSTRUCTION, language: 'text', code });
        expect(prompt).toContain('a'.repeat(EXPLAIN_CODE_MAX_CHARS));
        expect(prompt).not.toContain('tail');
        expect(prompt).toContain('\n…\n');
    });

    test('quotes the command and its output', () => {
        const prompt = buildExplainPrompt({
            kind: 'command',
            instruction: INSTRUCTION,
            command: 'ls -la',
            output: 'total 0',
        });
        expect(prompt).toBe(`${INSTRUCTION}\n\n\`\`\`bash\nls -la\n\`\`\`\n\n\`\`\`text\ntotal 0\n\`\`\``);
    });

    test('omits the output fence when the command printed nothing', () => {
        const prompt = buildExplainPrompt({
            kind: 'command',
            instruction: INSTRUCTION,
            command: 'true',
            output: '',
        });
        expect(prompt.match(/```/g)).toHaveLength(2);
    });

    test('keeps the end of an oversized output', () => {
        const output = `BEGIN-${'x'.repeat(EXPLAIN_OUTPUT_MAX_CHARS)}fatal: not a git repository`;
        const prompt = buildExplainPrompt({ kind: 'command', instruction: INSTRUCTION, command: 'git status', output });
        expect(prompt).not.toContain('BEGIN-');
        expect(prompt).toContain('…\n');
        expect(prompt.endsWith('fatal: not a git repository\n```')).toBe(true);
        expect(prompt).toContain(output.slice(-EXPLAIN_OUTPUT_MAX_CHARS));
    });
});

describe('requestBtwExplanation', () => {
    beforeEach(() => {
        useInputStore.setState({ pendingBtwComposerRequest: null });
    });

    test('asks the side chat to submit the explanation', () => {
        requestBtwExplanation('parent-1', 'Explain this command.');
        expect(useInputStore.getState().consumePendingBtwComposerRequest('parent-1')).toEqual({
            parentSessionId: 'parent-1',
            text: 'Explain this command.',
            submit: true,
        });
    });
});

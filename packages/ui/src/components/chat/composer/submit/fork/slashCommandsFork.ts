import type { LocalSlashCommandPlan, MagicPromptCommand, ParsedSlashCommand } from '../slashCommands';

const localIssuesVariables = (argument: string) => ({
    visible: { arguments_block: argument ? `\n\nHere is what I want to do:\n${argument}` : '' },
    instructions: { arguments_block: argument ? `\n\nThe user's request for this invocation:\n${argument}` : '' },
});

const issueWorkVariables = (argument: string) => ({
    visible: { focus_block: argument ? ` Focus: ${argument}.` : '' },
    instructions: { focus_block: argument ? ` ${argument}` : '' },
});

export const FORK_MAGIC_PROMPT_COMMANDS: readonly MagicPromptCommand[] = [
    {
        name: 'local-issues',
        visiblePrompt: 'session.localIssues.visible',
        instructionsPrompt: 'session.localIssues.instructions',
        errorToastKey: 'chat.chatInput.toast.localIssuesFailed',
        requires: 'session-or-draft',
        buildVariables: localIssuesVariables,
    },
    {
        name: 'issue-work',
        visiblePrompt: 'session.issueWork.visible',
        instructionsPrompt: 'session.issueWork.instructions',
        errorToastKey: 'chat.chatInput.toast.issueWorkFailed',
        requires: 'session-or-draft',
        buildVariables: issueWorkVariables,
    },
];

const GITLAB_ISSUE_COMMAND = 'gitlab-issue';

export const isForkSessionlessAction = (name: string): boolean => name === GITLAB_ISSUE_COMMAND;

export const planForkSlashCommand = (
    command: ParsedSlashCommand,
    hasAttachedContext: boolean,
): LocalSlashCommandPlan | null => {
    if (!isForkSessionlessAction(command.name)) return null;
    return {
        command,
        kind: 'action',
        attachedContext: hasAttachedContext ? 'retain' : 'none',
    };
};

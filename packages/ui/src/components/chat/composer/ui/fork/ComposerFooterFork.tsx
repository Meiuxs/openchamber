import React from 'react';
import { ComposerEnhanceButton } from '../ComposerEnhanceButton';
import { SessionDbBindingPicker } from '../SessionDbBindingPicker';

export interface ComposerFooterEnhancePrompt {
    state: 'hidden' | 'disabled' | 'ready' | 'loading';
    disabledReason?: string;
    onClick: () => void;
}

interface ComposerFooterDbBindingSlotProps {
    directory?: string;
    sessionId: string | null;
    footerIconButtonClass: string;
    iconSizeClass: string;
    isBtw: boolean;
    parallelRun: boolean;
}

interface ComposerFooterEnhanceSlotProps {
    footerIconButtonClass: string;
    iconSizeClass: string;
    enhancePrompt: ComposerFooterEnhancePrompt;
}

export const ComposerFooterDbBindingSlot: React.FC<ComposerFooterDbBindingSlotProps> = ({
    directory, sessionId, footerIconButtonClass, iconSizeClass, isBtw, parallelRun,
}) => {
    if (isBtw || parallelRun) return null;
    return (
        <SessionDbBindingPicker
            directory={directory}
            sessionId={sessionId}
            footerIconButtonClass={footerIconButtonClass}
            iconSizeClass={iconSizeClass}
        />
    );
};

export const ComposerFooterEnhanceSlot: React.FC<ComposerFooterEnhanceSlotProps> = ({
    enhancePrompt, footerIconButtonClass, iconSizeClass,
}) => {
    if (enhancePrompt.state === 'hidden') return null;
    return (
        <ComposerEnhanceButton
            state={enhancePrompt.state}
            disabledReason={enhancePrompt.disabledReason}
            footerIconButtonClass={footerIconButtonClass}
            iconSizeClass={iconSizeClass}
            onClick={enhancePrompt.onClick}
        />
    );
};

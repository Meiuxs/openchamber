import React from 'react';

import { useI18n } from '@/lib/i18n';
import type { I18nKey } from '@/lib/i18n/messages/en';

type MentionSection = 'agents' | 'files' | 'sessions' | 'extensions' | 'databases';

const SECTION_KEYS = {
  agents: 'chat.fileMentionAutocomplete.section.agents',
  files: 'chat.fileMentionAutocomplete.section.files',
  sessions: 'chat.fileMentionAutocomplete.section.sessions',
  extensions: 'chat.fileMentionAutocomplete.section.extensions',
  databases: 'chat.fileMentionAutocomplete.section.databases',
} as const satisfies Record<MentionSection, I18nKey>;

export const MentionSectionLabel: React.FC<{ section: MentionSection }> = ({ section }) => {
  const { t } = useI18n();
  return (
    <div className="px-2 pt-2 pb-1 typography-meta text-muted-foreground" role="presentation">
      {t(SECTION_KEYS[section])}
    </div>
  );
};

export const MentionEmptyState: React.FC<{ query: string }> = ({ query }) => {
  const { t } = useI18n();
  return (
    <div className="px-2 py-1.5 typography-ui-label text-muted-foreground">
      {t(query.length === 0 ? 'chat.fileMentionAutocomplete.emptyIdle' : 'chat.fileMentionAutocomplete.empty')}
    </div>
  );
};

import * as React from 'react';

import { RepositoryAcrossNote } from '@/components/sourceControl/RepositoryAcrossNote';

import type { ReferenceBrowser } from '../useReferenceBrowser';

export const ReferenceAcrossForkNote: React.FC<{ browser: ReferenceBrowser; directory: string | null }> = ({ browser, directory }) => (
    browser.across && directory ? (
        <RepositoryAcrossNote leftOut={browser.leftOut} root={directory} askedProvider={browser.acrossProvider} />
    ) : null
);

import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { RepositoryPicker } from '@/components/sourceControl/RepositoryPicker';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { useRememberedRepositoryChoice, useRepositoryScope, type RepositoryChoice } from '@/lib/source-control/repositoryScope';

import type { ReferencePickerSource } from '../referencePickerItems';
import { listDirectoriesOf, listDirectoryOf, repositoryChoiceFromPicker, scopesRepositories } from './repositoryScope';

type NestedReferenceScopeOptions = {
    source: ReferencePickerSource;
    directory: string | null;
    directories: readonly string[] | null;
    nestedRepositories: boolean;
    isMobile: boolean;
};

type NestedReferenceScope = {
    directory: string | null;
    directories: readonly string[] | null;
    repositoryPicker: React.ReactNode;
    discoveryPanel: React.ReactNode;
};

export function useNestedReferenceScope({
    source,
    directory,
    directories,
    nestedRepositories,
    isMobile,
}: NestedReferenceScopeOptions): NestedReferenceScope {
    const { t } = useI18n();
    const scoped = scopesRepositories(source, nestedRepositories);
    const rememberedChoice = useRememberedRepositoryChoice(scoped ? directory : null);
    const [choice, setChoice] = React.useState<RepositoryChoice>(rememberedChoice);
    const [repositoryChosen, setRepositoryChosen] = React.useState(false);
    React.useEffect(() => {
        if (!repositoryChosen) setChoice(rememberedChoice);
    }, [rememberedChoice, repositoryChosen]);
    const scope = useRepositoryScope(scoped ? directory : null, choice);

    const repositoryPicker = scoped && scope.choosable && directory ? (
        <RepositoryPicker
            repositories={scope.repositories}
            selected={scope.all ? null : scope.directory}
            root={directory}
            allAvailable={scope.allAvailable}
            onSelect={(repository) => {
                setRepositoryChosen(true);
                setChoice(repositoryChoiceFromPicker(repository));
            }}
            sheet={isMobile}
            size="inline"
        />
    ) : null;
    const discoveryPanel = scoped && (scope.discoveryFailed || scope.status !== 'ready') ? (
        <div role="status" className="flex h-full min-h-[12rem] flex-col items-center justify-center gap-3 px-6 py-10 text-center typography-meta text-muted-foreground">
            {scope.status !== 'failed' ? <Icon name="loader-4" className="size-5 animate-spin" /> : null}
            <span>{t(scope.discoveryFailed || scope.status === 'failed' ? 'gitView.empty.discoverFailed' : 'gitView.empty.discoveringRepositories')}</span>
            {scope.discoveryFailed || scope.status === 'failed' ? (
                <Button size="sm" variant="outline" onClick={scope.retry}>
                    <Icon name="refresh" className="size-3.5" />
                    {t('gitView.empty.retryDiscovery')}
                </Button>
            ) : null}
        </div>
    ) : null;

    return {
        directory: listDirectoryOf(scope, directory),
        directories: scoped ? listDirectoriesOf(scope) : directories,
        repositoryPicker,
        discoveryPanel,
    };
}

import type { RepositoryChoice, RepositoryScope } from '@/lib/source-control/repositoryScope';

import type { ReferencePickerItem, ReferencePickerSelection, ReferencePickerSource } from '../referencePickerItems';

type RepositoryPickerItem = Extract<ReferencePickerItem, { source: 'repository' }>;

export const DEFAULT_REPOSITORY_CHOICE: RepositoryChoice = { path: null, all: undefined };

export const scopesRepositories = (source: ReferencePickerSource, nestedRepositories: boolean): boolean => (
    nestedRepositories && source === 'repository'
);

export const listDirectoryOf = (scope: RepositoryScope | null, directory: string | null): string | null => (
    scope?.directory ?? directory
);

export const listDirectoriesOf = (scope: RepositoryScope | null): readonly string[] | null => (
    scope?.all ? scope.repositories : null
);

export const repositoryChoiceFromPicker = (repository: string | null): RepositoryChoice => (
    repository === null ? { path: null, all: true } : { path: repository, all: false }
);

export const itemWithDirectory = (item: RepositoryPickerItem, directory: string | null): RepositoryPickerItem => (
    item.directory || !directory ? item : { ...item, directory }
);

export const repositorySelection = (item: RepositoryPickerItem, includeDiff: boolean, directory: string | null): ReferencePickerSelection => ({
    source: 'repository',
    reference: item.reference,
    includeDiff,
    directory: item.directory ?? directory ?? undefined,
});

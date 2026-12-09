import { isExtensionProviderId } from './provider-id.js';
import type { AuthSection, AuthState } from './auth-storage.js';

type SectionInstances = (state: AuthState, provider: string) => AuthSection['instances'];

export const listExtensionTokenEntries = (state: AuthState, sectionInstances: SectionInstances) => Object.keys(state.providers)
    .filter(isExtensionProviderId)
    .flatMap((provider) => Object.entries(sectionInstances(state, provider)).flatMap(([origin, instance]) =>
        instance.credentials.flatMap(({ source, credentialId, token, user, scope }) => source === 'pat' && token
            ? [{ provider, credentialId, value: { origin, token, user, scope } }] : [])));

export const listOAuthAccountEntries = (state: AuthState, sectionInstances: SectionInstances) => ['github', 'gitlab', 'gitea', 'forgejo'].flatMap((provider) => {
    const instances: AuthSection['instances'] = provider === 'github' ? state.providers.github.instances : sectionInstances(state, provider);
    return Object.entries(instances).flatMap(([instance, { credentials }]) => credentials
        .filter(({ source, status }) => source === 'oauth' && status === 'valid')
        .map(({ providerUserId, user }) => ({ provider, instance, account: providerUserId, label: user.login })));
});

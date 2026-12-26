/**
 * Fork-owned locale strings merged into every locale's main dictionary through one
 * `forkI18n` import and one spread. Merge order matches the individual fragments so
 * the resulting dictionary stays identical to spreading them one by one.
 */
import { codegraphI18n } from './codegraph.i18n';
import { dbBindingsI18n } from './db-bindings.i18n';
import { dbMentionI18n } from './db-mention.i18n';
import { forkUiI18n } from './fork-ui.i18n';
import { gitlabIssueI18n } from './gitlab-issue.i18n';
import { gitlabRunsI18n } from './gitlab-runs.i18n';
import { promptEnhancementI18n } from './prompt-enhancement.i18n';
import { rateGateI18n } from './rate-gate.i18n';
import { repositoryBindingsI18n } from './repository-bindings.i18n';
import { sqlExecuteI18n } from './sql-execute.i18n';

type ForkMessageLocale =
  | 'ar'
  | 'de'
  | 'en'
  | 'es'
  | 'fr'
  | 'gl'
  | 'he'
  | 'it'
  | 'ja'
  | 'ko'
  | 'nl'
  | 'pl'
  | 'pt-BR'
  | 'tr'
  | 'uk'
  | 'zh-CN'
  | 'zh-TW';

function createForkMessages<L extends ForkMessageLocale>(locale: L) {
  return {
    ...rateGateI18n[locale],
    ...promptEnhancementI18n[locale],
    ...repositoryBindingsI18n[locale],
    ...dbBindingsI18n.en,
    ...dbBindingsI18n[locale],
    ...dbMentionI18n[locale],
    ...sqlExecuteI18n[locale],
    ...codegraphI18n[locale],
    ...gitlabIssueI18n[locale],
    ...gitlabRunsI18n[locale],
    ...forkUiI18n[locale],
  };
}

const en = createForkMessages('en');

type ForkMessageKey = keyof typeof en;
type ForkMessages = Record<ForkMessageKey, string>;

const mergeForkLocale = <L extends Exclude<ForkMessageLocale, 'en'>>(locale: L): ForkMessages => createForkMessages(locale);

export const forkI18n = {
  en,
  ar: mergeForkLocale('ar'),
  de: mergeForkLocale('de'),
  es: mergeForkLocale('es'),
  fr: mergeForkLocale('fr'),
  gl: mergeForkLocale('gl'),
  he: mergeForkLocale('he'),
  it: mergeForkLocale('it'),
  ja: mergeForkLocale('ja'),
  ko: mergeForkLocale('ko'),
  nl: mergeForkLocale('nl'),
  pl: mergeForkLocale('pl'),
  'pt-BR': mergeForkLocale('pt-BR'),
  tr: mergeForkLocale('tr'),
  uk: mergeForkLocale('uk'),
  'zh-CN': mergeForkLocale('zh-CN'),
  'zh-TW': mergeForkLocale('zh-TW'),
};

import { describe, expect, test } from 'bun:test';

import { codegraphI18n } from './codegraph.i18n';

const locales = [
  'en', 'de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl',
  'zh-CN', 'zh-TW', 'tr', 'ar', 'he', 'it', 'gl',
] as const;

const sameInEveryLocale = new Set([
  'codegraph.runtime.version',
  'codegraph.runtime.source.path',
  'codegraph.install.registry',
]);

const placeholdersOf = (text: string): string[] =>
  [...text.matchAll(/\{[^{}]+\}/g)].map((match) => match[0]).sort();

describe('code graph translations', () => {
  test('every locale has every key, translated and with its placeholders', () => {
    const english = Object.entries(codegraphI18n.en);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(codegraphI18n[locale]));
      expect(`${locale}: ${[...dictionary.keys()].sort().join(',')}`)
        .toBe(`${locale}: ${english.map(([key]) => key).sort().join(',')}`);
      for (const [key, englishText] of english) {
        const text = dictionary.get(key) ?? '';
        expect(`${locale} ${key}: ${text.trim().length > 0}`).toBe(`${locale} ${key}: true`);
        if (locale !== 'en' && !sameInEveryLocale.has(key)) {
          expect(`${locale} ${key}: ${text}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
        expect(`${locale} ${key} placeholders: ${placeholdersOf(text).join('|')}`)
          .toBe(`${locale} ${key} placeholders: ${placeholdersOf(englishText).join('|')}`);
      }
    }
  });
});

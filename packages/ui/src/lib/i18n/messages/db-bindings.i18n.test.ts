import { describe, expect, test } from 'bun:test';

import { dbBindingsI18n } from './db-bindings.i18n';

const locales = [
  'en', 'de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl',
  'zh-CN', 'zh-TW', 'tr', 'ar', 'he', 'it', 'gl',
] as const;

const placeholdersOf = (text: string): string[] =>
  [...text.matchAll(/\{[^{}]+\}/g)].map((match) => match[0]).sort();

describe('database binding translations', () => {
  test('every locale has every key, translated and with its placeholders', () => {
    const english = Object.entries(dbBindingsI18n.en);
    for (const locale of locales) {
      const dictionary = dbBindingsI18n[locale];
      expect(`${locale}: ${Object.keys(dictionary).sort().join(',')}`)
        .toBe(`${locale}: ${english.map(([key]) => key).sort().join(',')}`);
      for (const [key, englishText] of english) {
        // SAFETY: the key parity assertion above proves every locale carries the English key set.
        const text = (dictionary as Record<string, string>)[key] ?? '';
        expect(`${locale} ${key}: ${text.trim().length > 0}`).toBe(`${locale} ${key}: true`);
        if (locale !== 'en') {
          expect(`${locale} ${key}: ${text}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
        expect(`${locale} ${key} placeholders: ${placeholdersOf(text).join('|')}`)
          .toBe(`${locale} ${key} placeholders: ${placeholdersOf(englishText).join('|')}`);
        expect(`${locale} ${key} newlines: ${(text.match(/\n/g) ?? []).length}`)
          .toBe(`${locale} ${key} newlines: ${(englishText.match(/\n/g) ?? []).length}`);
      }
    }
  });
});

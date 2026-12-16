import { describe, expect, test } from 'bun:test';

import { sqlExecuteI18n } from './sql-execute.i18n';

const locales = [
  'en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR',
  'nl', 'pl', 'tr', 'uk', 'ar', 'he', 'it', 'gl',
] as const;

const placeholdersOf = (text: string): string[] =>
  [...text.matchAll(/\{[^{}]+\}/g)].map((match) => match[0]).sort();

describe('SQL execution translations', () => {
  test('every locale has every key, translated and with its placeholders', () => {
    const english = Object.entries(sqlExecuteI18n.en);
    for (const locale of locales) {
      const dictionary = sqlExecuteI18n[locale];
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
